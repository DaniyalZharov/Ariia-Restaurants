import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { getMenu } from "@/lib/menu/get-menu";
import { resolveTenant } from "@/lib/tenant/resolve-tenant";
import { TABLE_SESSION_TTL_MS } from "@/lib/session/table-session";
import { handleOrderSubmission } from "./handle-order-submission";
import { migrate } from "./db/migrate";
import { PostgresOrderStore } from "./postgres-order-store";
import { runOrderStoreContract } from "./order-store-contract";

/**
 * REAL PostgreSQL verification. Run with `npm run test:db`.
 *
 * Safety rules, in order of importance:
 *
 *  1. It uses its OWN variable, `DATABASE_URL_TEST`. It never reads
 *     `DATABASE_URL`, so no misconfiguration can point it at a development or
 *     production database by omission.
 *  2. If the two variables are equal it refuses to run at all, because that
 *     almost certainly means someone pasted the wrong URL.
 *  3. It never truncates, drops, or resets anything. Every row it writes
 *     carries a run-unique `restaurant_id` prefix, and cleanup deletes
 *     exactly those rows. A database shared with other data is left untouched.
 *  4. With `DATABASE_URL_TEST` unset the whole file is skipped with an
 *     explanatory message rather than failing — and a skipped run must never
 *     be reported as database verification.
 */

const TEST_URL = process.env.DATABASE_URL_TEST ?? "";
const SAME_AS_APP =
  TEST_URL !== "" && TEST_URL === (process.env.DATABASE_URL ?? "");

/** Unique per run, so concurrent runs and leftovers cannot collide. */
const RUN_PREFIX = `rst_it_${randomUUID().slice(0, 8)}_`;

/** The real tenant slug the API tests resolve through production wiring. */
const ARIIA_SLUG = "ariia";

function skipReason(): string | null {
  if (TEST_URL === "") {
    return "DATABASE_URL_TEST is not set — see docs/postgres-setup.md. NOT a pass.";
  }
  if (SAME_AS_APP) {
    return "DATABASE_URL_TEST equals DATABASE_URL — refusing to run against the application database.";
  }
  return null;
}

const skip = skipReason();

if (skip) {
  describe("PostgresOrderStore — integration", () => {
    it("requires a separate test database", { skip }, () => {});
  });
} else {
  /**
   * Deletes only this run's rows. `LIKE` on the run-unique prefix, never a
   * TRUNCATE and never an unqualified DELETE.
   */
  async function cleanup(pool: Pool): Promise<void> {
    await pool.query("DELETE FROM orders WHERE restaurant_id LIKE $1", [
      `${RUN_PREFIX}%`,
    ]);
  }

  // The shared contract, against a real database. Migrations run first so a
  // fresh test database works with no manual setup beyond creating it.
  runOrderStoreContract({
    label: "PostgresOrderStore",
    restaurantIdPrefix: RUN_PREFIX,
    makeStore: async () => {
      const pool = new Pool({ connectionString: TEST_URL });
      pool.on("error", () => {});
      await migrate(pool);
      return {
        store: new PostgresOrderStore(pool),
        dispose: async () => {
          await cleanup(pool);
          await pool.end();
        },
      };
    },
  });

  describe("PostgresOrderStore — durability", () => {
    let pool: Pool;

    before(async () => {
      pool = new Pool({ connectionString: TEST_URL });
      pool.on("error", () => {});
      await migrate(pool);
    });

    after(async () => {
      await cleanup(pool);
      await pool.end();
    });

    it("keeps the order after the writing pool is closed and a new one opens", async () => {
      const restaurantId = `${RUN_PREFIX}durable`;
      const key = "key-across-pools";

      // Pool A writes, then is fully closed — every socket gone.
      const writePool = new Pool({ connectionString: TEST_URL });
      writePool.on("error", () => {});
      const written = await new PostgresOrderStore(writePool).acceptOrder({
        restaurantId,
        idempotencyKey: key,
        fingerprint: "ofp1:durable",
        draft: {
          restaurantId,
          restaurantSlug: "test-bistro",
          currency: "KZT",
          table: { tableCode: "7", startedAt: 1_700_000_000_000 },
          lines: [
            {
              key: "line-key-1",
              itemId: "tea",
              quantity: 2,
              selectedModifiers: [{ groupId: "size", optionIds: ["large"] }],
              comment: "hot",
              unitPrice: 1000,
              lineTotal: 2000,
            },
          ],
          subtotal: 2000,
        },
      });
      assert.equal(written.outcome, "created");
      if (written.outcome !== "created") return;
      await writePool.end();

      // Pool B is a brand-new set of connections and must still see the row —
      // the distinction between a durable store and a per-process map.
      const readPool = new Pool({ connectionString: TEST_URL });
      readPool.on("error", () => {});
      try {
        const readStore = new PostgresOrderStore(readPool);
        const found = await readStore.findByIdempotencyKey(restaurantId, key);
        assert.ok(found, "the order must survive the writing pool's closure");
        assert.equal(found.orderId, written.stored.orderId);
        assert.equal(found.acceptedAt, written.stored.acceptedAt);
        assert.deepEqual(found.order, written.stored.order);
        assert.deepEqual(found.response, written.stored.response);

        // And a retry through the new pool replays rather than duplicating.
        const replay = await readStore.acceptOrder({
          restaurantId,
          idempotencyKey: key,
          fingerprint: "ofp1:durable",
          draft: written.stored.order,
        });
        assert.equal(replay.outcome, "replayed");
      } finally {
        await readPool.end();
      }
    });

    it("enforces uniqueness in the database, not in JavaScript", async () => {
      const restaurantId = `${RUN_PREFIX}constraint`;
      const store = new PostgresOrderStore(pool);
      await store.acceptOrder({
        restaurantId,
        idempotencyKey: "key-constraint",
        fingerprint: "ofp1:c",
        draft: {
          restaurantId,
          restaurantSlug: "test-bistro",
          currency: "KZT",
          table: { tableCode: "1", startedAt: 1_700_000_000_000 },
          lines: [],
          subtotal: 0,
        },
      });

      // Bypasses the store entirely: a raw insert must be rejected by the
      // constraint from migration 001. This is what proves the guarantee does
      // not depend on application code at all.
      await assert.rejects(
        () =>
          pool.query(
            `INSERT INTO orders (
               restaurant_id, idempotency_key, fingerprint, fingerprint_version,
               order_id, accepted_at, order_snapshot, response_payload
             ) VALUES ($1, $2, 'ofp1:other', 1, $3, 1, '{}'::jsonb, '{}'::jsonb)`,
            [restaurantId, "key-constraint", `ord_${randomUUID()}`],
          ),
        /duplicate key value|unique/i,
      );

      const rows = await pool.query(
        "SELECT count(*)::int AS n FROM orders WHERE restaurant_id = $1",
        [restaurantId],
      );
      assert.equal(rows.rows[0].n, 1, "still exactly one row");
    });

    it("stores exactly one row for many concurrent matching requests", async () => {
      const restaurantId = `${RUN_PREFIX}race`;
      const store = new PostgresOrderStore(pool);
      const draft = {
        restaurantId,
        restaurantSlug: "test-bistro",
        currency: "KZT" as const,
        table: { tableCode: "3", startedAt: 1_700_000_000_000 },
        lines: [],
        subtotal: 0,
      };

      const results = await Promise.all(
        Array.from({ length: 12 }, () =>
          store.acceptOrder({
            restaurantId,
            idempotencyKey: "key-race",
            fingerprint: "ofp1:race",
            draft,
          }),
        ),
      );

      assert.equal(results.filter((r) => r.outcome === "created").length, 1);
      assert.equal(results.filter((r) => r.outcome === "replayed").length, 11);

      const ids = new Set(
        results.flatMap((r) => ("stored" in r ? [r.stored.orderId] : [])),
      );
      assert.equal(ids.size, 1, "every caller saw the same order");

      const rows = await pool.query(
        "SELECT count(*)::int AS n FROM orders WHERE restaurant_id = $1",
        [restaurantId],
      );
      assert.equal(rows.rows[0].n, 1);
    });

    it("migrations are idempotent", async () => {
      // Already applied by `before`, so a second run must apply nothing.
      assert.deepEqual(await migrate(pool), []);
    });
  });

  describe("POST /api/orders — through the real database", () => {
    /**
     * The API handler against real PostgreSQL. This is the only place the
     * whole production path is exercised end to end: parse, resolve the real
     * Ariia tenant, load the real menu, reprice, and accept into a durable
     * row.
     *
     * It uses the real `resolveTenant`/`getMenu`, so the restaurant id is
     * Ariia's — not a run-prefixed test id. Cleanup therefore targets this
     * suite's own idempotency keys, which are run-unique, rather than a
     * restaurant prefix. Still only test-owned rows, and still never a
     * TRUNCATE.
     */
    const API_KEY_PREFIX = `api-it-${randomUUID().slice(0, 8)}-`;
    let apiPool: Pool;
    let apiKeySeq = 0;

    function apiKey(): string {
      apiKeySeq += 1;
      return `${API_KEY_PREFIX}${String(apiKeySeq).padStart(6, "0")}`;
    }

    async function orderBody(key: string, quantity = 1): Promise<unknown> {
      const restaurant = await resolveTenant(ARIIA_SLUG);
      assert.ok(restaurant, "the Ariia tenant must resolve");
      const menu = await getMenu(restaurant);
      const item = menu.sections
        .flatMap((section) => section.items)
        .find(
          (candidate) =>
            candidate.isAvailable &&
            (candidate.modifierGroups?.length ?? 0) === 0,
        );
      assert.ok(item, "the fixture needs one available item with no modifiers");
      return {
        restaurantSlug: ARIIA_SLUG,
        idempotencyKey: key,
        table: { tableCode: "99", startedAt: Date.now() },
        expectedSubtotal: item.price * quantity,
        lines: [{ itemId: item.id, quantity, selectedModifiers: [] }],
      };
    }

    function send(body: unknown): Promise<Response> {
      return handleOrderSubmission(
        new Request("http://localhost/api/orders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
        {
          store: new PostgresOrderStore(apiPool),
          resolveTenant,
          getMenu,
          now: Date.now,
        },
      );
    }

    before(async () => {
      apiPool = new Pool({ connectionString: TEST_URL });
      apiPool.on("error", () => {});
      await migrate(apiPool);
    });

    after(async () => {
      // Only this run's keys. Never a TRUNCATE, never an unqualified DELETE.
      await apiPool.query("DELETE FROM orders WHERE idempotency_key LIKE $1", [
        `${API_KEY_PREFIX}%`,
      ]);
      await apiPool.end();
    });

    it("accepts an order and stores it durably", async () => {
      const key = apiKey();
      const response = await send(await orderBody(key));

      assert.equal(response.status, 201);
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      const body = (await response.json()) as { ok: boolean; order: Record<string, unknown> };
      assert.equal(body.ok, true);
      assert.match(String(body.order.orderId), /^ord_[0-9a-f-]{36}$/);

      const rows = await apiPool.query(
        "SELECT order_id, fingerprint_version FROM orders WHERE idempotency_key = $1",
        [key],
      );
      assert.equal(rows.rowCount, 1);
      assert.equal(rows.rows[0].order_id, body.order.orderId);
      assert.equal(rows.rows[0].fingerprint_version, 1);
    });

    it("replays the same key through the handler with one stored row", async () => {
      const key = apiKey();
      const body = await orderBody(key);

      const first = (await (await send(body)).json()) as { order: Record<string, unknown> };
      const second = (await (await send(body)).json()) as { order: Record<string, unknown> };

      assert.equal(second.order.orderId, first.order.orderId);
      assert.equal(second.order.acceptedAt, first.order.acceptedAt);

      const rows = await apiPool.query(
        "SELECT count(*)::int AS n FROM orders WHERE idempotency_key = $1",
        [key],
      );
      assert.equal(rows.rows[0].n, 1);
    });

    it("answers a reused key with a different order as 409", async () => {
      const key = apiKey();
      const accepted = await send(await orderBody(key, 1));
      assert.equal(accepted.status, 201);

      const conflicting = await send(await orderBody(key, 2));
      assert.equal(conflicting.status, 409);
      const body = (await conflicting.json()) as Record<string, unknown>;
      assert.equal((body.error as Record<string, unknown>).code, "IDEMPOTENCY_KEY_REUSED");
      assert.equal(body.order, undefined);
    });

    it("stores one row for concurrent identical submissions", async () => {
      const key = apiKey();
      const body = await orderBody(key);

      // Real contention through the real handler: the database constraint is
      // the only thing serialising these.
      const responses = await Promise.all(
        Array.from({ length: 8 }, () => send(body)),
      );

      for (const response of responses) {
        assert.equal(response.status, 201);
      }
      const ids = new Set<string>();
      for (const response of responses) {
        const parsed = (await response.json()) as { order: { orderId: string } };
        ids.add(parsed.order.orderId);
      }
      assert.equal(ids.size, 1, "every caller must see the same order");

      const rows = await apiPool.query(
        "SELECT count(*)::int AS n FROM orders WHERE idempotency_key = $1",
        [key],
      );
      assert.equal(rows.rows[0].n, 1);
    });

    it("produces one winner for concurrent submissions sharing a key", async () => {
      const key = apiKey();
      const [a, b] = await Promise.all([
        send(await orderBody(key, 1)),
        send(await orderBody(key, 3)),
      ]);

      const statuses = [a.status, b.status].sort();
      // One accepted, one refused — never two orders under one key.
      assert.deepEqual(statuses, [201, 409]);

      const rows = await apiPool.query(
        "SELECT count(*)::int AS n FROM orders WHERE idempotency_key = $1",
        [key],
      );
      assert.equal(rows.rows[0].n, 1);
    });

    it("replays after the session would have expired", async () => {
      const key = apiKey();
      const body = await orderBody(key);
      const first = (await (await send(body)).json()) as { order: { orderId: string } };

      const later = await handleOrderSubmission(
        new Request("http://localhost/api/orders", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
        {
          store: new PostgresOrderStore(apiPool),
          resolveTenant,
          getMenu,
          now: () => Date.now() + TABLE_SESSION_TTL_MS * 10,
        },
      );

      assert.equal(later.status, 201);
      const replayed = (await later.json()) as { order: { orderId: string } };
      assert.equal(replayed.order.orderId, first.order.orderId);
    });
  });
}
