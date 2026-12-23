import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { PostgresOrderStore } from "./postgres-order-store";
import { closePool, databaseUrl, getPool } from "./db/pool";
import { OrderStoreError } from "./types";

/**
 * Failure behaviour of the PostgreSQL store, provable WITHOUT a database.
 *
 * These are not database verification — they never reach one. They pin the
 * one property that must hold when PostgreSQL is unavailable: the store fails
 * loudly and never, under any circumstance, degrades to in-memory or mock
 * persistence. That matters most in the lookup case, where returning `null`
 * would be indistinguishable from "this key has no order" and could let a
 * guest be charged twice.
 */

/** Port 1 refuses immediately, so these tests fail fast rather than hang. */
const UNREACHABLE = "postgresql://nobody:nothing@127.0.0.1:1/none";

function unreachableStore(): { store: PostgresOrderStore; pool: Pool } {
  const pool = new Pool({
    connectionString: UNREACHABLE,
    connectionTimeoutMillis: 2000,
  });
  // Without this, a failing idle client surfaces as an uncaught exception and
  // takes the test runner down instead of failing one test.
  pool.on("error", () => {});
  return { store: new PostgresOrderStore(pool), pool };
}

const DRAFT = {
  restaurantId: "rst_unreachable",
  restaurantSlug: "test-bistro",
  currency: "KZT" as const,
  table: { tableCode: "1", startedAt: 1_700_000_000_000 },
  lines: [],
  subtotal: 0,
};

describe("PostgresOrderStore — database failure never degrades", () => {
  it("throws OrderStoreError from acceptOrder rather than storing elsewhere", async () => {
    const { store, pool } = unreachableStore();
    try {
      await assert.rejects(
        () =>
          store.acceptOrder({
            restaurantId: "rst_unreachable",
            idempotencyKey: "k",
            fingerprint: "ofp1:a",
            draft: DRAFT,
          }),
        OrderStoreError,
      );
    } finally {
      await pool.end();
    }
  });

  it("throws from findByIdempotencyKey instead of answering null", async () => {
    const { store, pool } = unreachableStore();
    try {
      // The dangerous alternative: reporting "no such order" while the
      // database is merely unreachable. A caller would then accept a
      // duplicate submission as if it were the first.
      await assert.rejects(
        () => store.findByIdempotencyKey("rst_unreachable", "k"),
        OrderStoreError,
      );
    } finally {
      await pool.end();
    }
  });

  it("keeps failing on retry — there is no in-memory fallback to find", async () => {
    const { store, pool } = unreachableStore();
    try {
      await assert.rejects(
        () =>
          store.acceptOrder({
            restaurantId: "rst_unreachable",
            idempotencyKey: "k2",
            fingerprint: "ofp1:a",
            draft: DRAFT,
          }),
        OrderStoreError,
      );
      // A second call must not "succeed" by reading something a first call
      // stashed in the process.
      await assert.rejects(
        () => store.findByIdempotencyKey("rst_unreachable", "k2"),
        OrderStoreError,
      );
    } finally {
      await pool.end();
    }
  });
});

describe("db/pool — configuration", () => {
  it("reports a missing DATABASE_URL as a storage error, not a crash", async () => {
    const previous = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      assert.throws(() => databaseUrl(), OrderStoreError);
      assert.throws(() => getPool(), OrderStoreError);
    } finally {
      if (previous === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = previous;
      // getPool() threw before assigning, so nothing is open; this is a
      // belt-and-braces reset so test order cannot matter.
      await closePool();
    }
  });

  it("importing storage modules does not require a database", () => {
    // Reaching this line at all is the assertion: every module in this file's
    // import graph loaded with no DATABASE_URL and no reachable server, which
    // is what keeps `next build`, tsc and eslint working without one.
    assert.ok(PostgresOrderStore);
  });
});
