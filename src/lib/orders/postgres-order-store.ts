import type { Pool, PoolClient } from "pg";
import { buildAcceptance, type AcceptanceFactories } from "./accepted-order";
import { ORDER_FINGERPRINT_VERSION } from "./order-fingerprint";
import {
  OrderStoreError,
  type AcceptOrderInput,
  type AcceptOrderResult,
  type AcceptedOrderRecord,
  type AcceptedOrderResponse,
  type OrderStore,
  type StoredOrder,
} from "./types";

/**
 * The production order store. Durable, PostgreSQL-backed, and the only thing
 * in this project that may be called durable storage.
 *
 * It contains no domain validation: it never reprices, never consults the
 * menu, and never judges a table session. By the time a draft reaches here it
 * is already server-validated and server-priced, and this module's only job is
 * to record it exactly once per (restaurant, idempotency key).
 *
 * There is NO fallback. If PostgreSQL cannot answer, every method throws
 * `OrderStoreError` — nothing degrades to `MockPOSProvider` or to an
 * in-memory map, because quietly losing an accepted order is far worse than
 * visibly failing the request that would have created it.
 */

const SELECTED_COLUMNS = `
  restaurant_id, idempotency_key, fingerprint, order_id, accepted_at,
  order_snapshot, response_payload
`;

/**
 * Insert-or-resolve in ONE statement, which is what makes concurrency safe.
 *
 * `ON CONFLICT DO NOTHING` means a losing racer never raises a uniqueness
 * error, so there is no exception to catch and no aborted transaction to
 * recover inside — exactly the trap this avoids. The `UNION ALL` branch reads
 * whatever already holds the key, guarded by `NOT EXISTS (SELECT 1 FROM
 * inserted)` so only one of the two branches can ever produce a row, and
 * `created` tells the caller which one did.
 *
 * Uniqueness is enforced by the constraint in migration 001, never by reading
 * first and then inserting: a JavaScript pre-check cannot hold across
 * concurrent requests, separate instances, or a restart.
 */
const ACCEPT_SQL = `
  WITH inserted AS (
    INSERT INTO orders (
      restaurant_id, idempotency_key, fingerprint, fingerprint_version,
      order_id, accepted_at, order_snapshot, response_payload
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)
    ON CONFLICT (restaurant_id, idempotency_key) DO NOTHING
    RETURNING ${SELECTED_COLUMNS}
  )
  SELECT ${SELECTED_COLUMNS}, true AS created FROM inserted
  UNION ALL
  SELECT ${SELECTED_COLUMNS}, false AS created FROM orders
   WHERE restaurant_id = $1
     AND idempotency_key = $2
     AND NOT EXISTS (SELECT 1 FROM inserted)
`;

const FIND_SQL = `
  SELECT ${SELECTED_COLUMNS} FROM orders
   WHERE restaurant_id = $1 AND idempotency_key = $2
`;

type OrderRow = {
  restaurant_id: string;
  idempotency_key: string;
  fingerprint: string;
  order_id: string;
  /** `bigint` reaches the driver as a STRING — see `toStoredOrder`. */
  accepted_at: string | number;
  order_snapshot: unknown;
  response_payload: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Maps a row back to a `StoredOrder`.
 *
 * The JSON columns are our own writes, so they are not revalidated field by
 * field — that would be a second schema to drift from the first. But nothing
 * is blind-destructured either: a row whose JSON is not even an object means
 * the table was corrupted or hand-edited, and that must surface as a storage
 * failure rather than as a malformed order handed to a guest. Same reasoning
 * as `submit-order`'s response reading.
 *
 * `accepted_at` is `bigint`, which `pg` returns as a string to avoid silent
 * precision loss above `Number.MAX_SAFE_INTEGER`. A millisecond epoch is far
 * below that, so converting is safe — but it has to be explicit, or the API
 * would start answering `acceptedAt` as a string.
 */
function toStoredOrder(row: OrderRow): StoredOrder {
  const acceptedAt = Number(row.accepted_at);
  if (!Number.isSafeInteger(acceptedAt)) {
    throw new OrderStoreError(
      `Stored order ${row.order_id} has an unusable accepted_at`,
    );
  }
  if (!isRecord(row.order_snapshot) || !isRecord(row.response_payload)) {
    throw new OrderStoreError(
      `Stored order ${row.order_id} has unusable JSON columns`,
    );
  }

  return {
    restaurantId: row.restaurant_id,
    idempotencyKey: row.idempotency_key,
    fingerprint: row.fingerprint,
    orderId: row.order_id,
    acceptedAt,
    order: row.order_snapshot as unknown as AcceptedOrderRecord,
    response: row.response_payload as unknown as AcceptedOrderResponse,
  };
}

export class PostgresOrderStore implements OrderStore {
  constructor(
    private readonly pool: Pool,
    private readonly factories: AcceptanceFactories = {},
  ) {}

  async findByIdempotencyKey(
    restaurantId: string,
    idempotencyKey: string,
  ): Promise<StoredOrder | null> {
    try {
      const { rows } = await this.pool.query<OrderRow>(FIND_SQL, [
        restaurantId,
        idempotencyKey,
      ]);
      return rows.length === 0 ? null : toStoredOrder(rows[0]);
    } catch (cause) {
      if (cause instanceof OrderStoreError) throw cause;
      throw new OrderStoreError("Order lookup failed", { cause });
    }
  }

  async acceptOrder(input: AcceptOrderInput): Promise<AcceptOrderResult> {
    // Id and timestamp are generated before the insert, so the row, the
    // snapshot and the replayable response all carry the same values. A
    // losing racer's generated id is simply never written — ids are cheap,
    // and this keeps the whole acceptance a single statement.
    const { order, response } = buildAcceptance(input.draft, this.factories);

    let client: PoolClient;
    try {
      client = await this.pool.connect();
    } catch (cause) {
      throw new OrderStoreError("Could not obtain a database connection", {
        cause,
      });
    }

    try {
      const { rows } = await client.query<OrderRow & { created: boolean }>(
        ACCEPT_SQL,
        [
          input.restaurantId,
          input.idempotencyKey,
          input.fingerprint,
          ORDER_FINGERPRINT_VERSION,
          order.orderId,
          order.acceptedAt,
          JSON.stringify(order),
          JSON.stringify(response),
        ],
      );

      if (rows.length > 0) {
        return resolveOutcome(rows[0], rows[0].created, input.fingerprint);
      }

      // Zero rows is real PostgreSQL behaviour, not a bug: `ON CONFLICT DO
      // NOTHING` waits for the conflicting transaction, but this statement's
      // snapshot was taken before that transaction committed, so the UNION
      // branch cannot see the winning row. A FRESH statement gets a new
      // snapshot under READ COMMITTED and does see it. The retry is bounded
      // at one, because by this point the winner has definitely committed —
      // had it rolled back, our own insert would have succeeded instead.
      const retry = await client.query<OrderRow>(FIND_SQL, [
        input.restaurantId,
        input.idempotencyKey,
      ]);

      if (retry.rows.length === 0) {
        throw new OrderStoreError(
          "Order acceptance neither inserted nor found an existing row",
        );
      }

      return resolveOutcome(retry.rows[0], false, input.fingerprint);
    } catch (cause) {
      if (cause instanceof OrderStoreError) throw cause;
      throw new OrderStoreError("Order acceptance failed", { cause });
    } finally {
      client.release();
    }
  }
}

/**
 * Turns one resolved row into an outcome. A row we did not insert is a replay
 * only when its fingerprint matches; otherwise the key is already bound to a
 * different order, and the answer is `conflict` with no row attached so a
 * caller cannot confirm the wrong order.
 */
function resolveOutcome(
  row: OrderRow,
  created: boolean,
  fingerprint: string,
): AcceptOrderResult {
  const stored = toStoredOrder(row);
  if (created) return { outcome: "created", stored };
  if (stored.fingerprint !== fingerprint) return { outcome: "conflict" };
  return { outcome: "replayed", stored };
}
