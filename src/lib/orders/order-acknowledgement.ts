import type { Pool, PoolClient } from "pg";
import { OrderStoreError } from "./types";

/**
 * Staff acknowledgement: a named staff member recording that they have SEEN
 * an accepted order.
 *
 * That is the entire meaning, and the only staff write in Ariia. It is NOT
 * kitchen delivery, preparation, payment or completion; there is no second
 * state, no undo, no reassignment, and deliberately no status value that
 * could be widened into a workflow. Recording an acknowledgement says nothing
 * about whether anyone received the order — a row in `orders` still only
 * means Ariia recorded it.
 *
 * Deliberately a separate module from `./types`, which documents the order
 * STORAGE contract as having "no preparation, delivery or payment status
 * anywhere in this module". That stays true: nothing here touches `orders`,
 * its snapshot, or its stored replay response.
 *
 * **No display label is resolved here.** The write path returns the actor's
 * user id and timestamp — the row's own columns — and never an email or any
 * other human label. Resolving a label belongs exclusively to the read path,
 * so a freshly created acknowledgement and a pre-existing one are described
 * by exactly the same fields, and nothing a staff member sees can come from
 * anywhere but a database read.
 */

/** One acknowledgement row, as both successful write outcomes report it. */
export type OrderAcknowledgement = {
  orderId: string;
  /**
   * The acknowledging account, or null when that account has since been
   * DELETED. Never null for an acknowledgement this process just created:
   * the application only ever writes a verified session's user id.
   */
  acknowledgedByUserId: string | null;
  /** Milliseconds since epoch, from the SERVER clock. Never client-supplied. */
  acknowledgedAt: number;
};

export type AcknowledgeOrderInput = {
  /** The id the authorization check RESOLVED — never a slug from a form. */
  restaurantId: string;
  orderId: string;
  /** From the verified session. Never read from the request body. */
  userId: string;
  /** Server clock, injected so a test can pin it. */
  acknowledgedAt: number;
};

/**
 * Three outcomes, and no fourth — a storage failure throws instead:
 *   created — this call recorded the acknowledgement.
 *   already — someone got there first; the WINNER's actor and time come back,
 *             never this caller's.
 *   absent  — no such order for this restaurant. Deliberately ONE outcome for
 *             "no such order" and "another restaurant's order", so a
 *             cross-tenant probe learns nothing from the difference.
 *
 * Both successful outcomes carry an identical shape, read from the same three
 * columns of the same table.
 */
export type AcknowledgeOrderResult =
  | { outcome: "created"; acknowledgement: OrderAcknowledgement }
  | { outcome: "already"; acknowledgement: OrderAcknowledgement }
  | { outcome: "absent" };

/**
 * Insert-or-resolve in ONE statement, with restaurant ownership as a
 * CONDITION of the insert rather than a check preceding it — so there is no
 * window between "is this my order?" and the write.
 *
 * `ON CONFLICT DO NOTHING` means a losing racer never raises a unique
 * violation, so there is no exception to catch and no aborted transaction to
 * recover inside; that is the trap `postgres-order-store` documents. The
 * `UNION ALL` branch reads whatever already holds the key, guarded by `NOT
 * EXISTS (SELECT 1 FROM inserted)` so exactly one branch can produce a row,
 * and `created` says which one did.
 *
 * Both branches select the same three columns from the same table, so a newly
 * created acknowledgement is never described differently from an existing
 * one — in particular it can never come back looking like a deleted account.
 *
 * Every value is a bound parameter.
 */
const ACKNOWLEDGE_SQL = `
  WITH target AS (
    SELECT order_id FROM orders
     WHERE order_id = $1 AND restaurant_id = $2
  ), inserted AS (
    INSERT INTO order_acknowledgement
           (order_id, acknowledged_by_user_id, acknowledged_at)
    SELECT order_id, $3, $4 FROM target
    ON CONFLICT (order_id) DO NOTHING
    RETURNING order_id, acknowledged_by_user_id, acknowledged_at
  )
  SELECT order_id, acknowledged_by_user_id, acknowledged_at, true AS created
    FROM inserted
  UNION ALL
  SELECT a.order_id, a.acknowledged_by_user_id, a.acknowledged_at,
         false AS created
    FROM order_acknowledgement a
    JOIN target t ON t.order_id = a.order_id
   WHERE NOT EXISTS (SELECT 1 FROM inserted)
`;

/**
 * The fresh statement that resolves a zero-row result. See `acknowledgeOrder`
 * for why zero rows is ordinary PostgreSQL behaviour and not a bug.
 *
 * It answers both possible causes at once: no row at all means the order is
 * not this restaurant's, while a row with `acknowledged = false` means the
 * order exists but nothing holds its acknowledgement — which at that point is
 * genuinely impossible, and is raised rather than guessed at.
 */
const RESOLVE_SQL = `
  SELECT o.order_id,
         a.acknowledged_by_user_id,
         a.acknowledged_at,
         (a.order_id IS NOT NULL) AS acknowledged
    FROM orders o
    LEFT JOIN order_acknowledgement a ON a.order_id = o.order_id
   WHERE o.order_id = $1 AND o.restaurant_id = $2
`;

type AckRow = {
  order_id: string;
  acknowledged_by_user_id: string | null;
  /** `bigint` reaches the driver as a STRING — see `toAcknowledgement`. */
  acknowledged_at: string | number;
};

/**
 * `acknowledged_at` is `bigint`, which `pg` returns as a string to avoid
 * silent precision loss. A millisecond epoch is far below the safe-integer
 * limit, so converting is safe — but it has to be explicit, or the value
 * would reach the UI as a string and `formatStaffOrderTime` would render it
 * as an invalid date.
 */
function toAcknowledgement(row: AckRow): OrderAcknowledgement {
  const acknowledgedAt = Number(row.acknowledged_at);
  if (!Number.isSafeInteger(acknowledgedAt)) {
    throw new OrderStoreError(
      `Acknowledgement for ${row.order_id} has an unusable acknowledged_at`,
    );
  }
  return {
    orderId: row.order_id,
    acknowledgedByUserId: row.acknowledged_by_user_id,
    acknowledgedAt,
  };
}

/**
 * Records that a staff member has seen an order, or reports who got there
 * first.
 *
 * Uniqueness is enforced by the primary key in migration 005, never by
 * reading first and then inserting: a JavaScript pre-check cannot hold across
 * concurrent requests, separate instances, or a restart. A duplicate click, a
 * retried request and a second staff member are all the same conflict — which
 * is why no idempotency key is needed anywhere here. `order_id` is the
 * natural key.
 *
 * Takes a `Pool` rather than hiding behind an interface, matching
 * `fetchStaffOrderPage`: there is one implementation, and the orchestration
 * above it is where a test injects anything.
 */
export async function acknowledgeOrder(
  pool: Pool,
  input: AcknowledgeOrderInput,
): Promise<AcknowledgeOrderResult> {
  let client: PoolClient;
  try {
    client = await pool.connect();
  } catch (cause) {
    throw new OrderStoreError("Could not obtain a database connection", {
      cause,
    });
  }

  try {
    const { rows } = await client.query<AckRow & { created: boolean }>(
      ACKNOWLEDGE_SQL,
      [input.orderId, input.restaurantId, input.userId, input.acknowledgedAt],
    );

    if (rows.length > 0) {
      return {
        outcome: rows[0].created ? "created" : "already",
        acknowledgement: toAcknowledgement(rows[0]),
      };
    }

    // Zero rows has two causes and they must not be conflated. Either the
    // ownership condition matched nothing — the ordinary "not your order"
    // answer — or `ON CONFLICT DO NOTHING` waited for a conflicting
    // transaction whose commit this statement's snapshot predates, so the
    // UNION branch could not see the winning row. A FRESH statement gets a
    // new snapshot under READ COMMITTED and does see it. Bounded at one,
    // because by this point the winner has definitely committed — had it
    // rolled back, our own insert would have succeeded instead.
    const resolved = await client.query<AckRow & { acknowledged: boolean }>(
      RESOLVE_SQL,
      [input.orderId, input.restaurantId],
    );

    if (resolved.rows.length === 0) return { outcome: "absent" };

    const row = resolved.rows[0];
    if (!row.acknowledged) {
      throw new OrderStoreError(
        "Order acknowledgement neither inserted nor found an existing row",
      );
    }

    return { outcome: "already", acknowledgement: toAcknowledgement(row) };
  } catch (cause) {
    if (cause instanceof OrderStoreError) throw cause;
    // Thrown, never a quiet success: an acknowledgement that was not written
    // must never be displayed as recorded.
    throw new OrderStoreError("Order acknowledgement failed", { cause });
  } finally {
    client.release();
  }
}
