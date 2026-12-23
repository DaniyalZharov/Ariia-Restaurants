import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { InMemoryOrderStore } from "./in-memory-order-store";
import { runOrderStoreContract } from "./order-store-contract";

/**
 * Runs the shared OrderStore contract against the TEST adapter.
 *
 * This proves the contract, not durability. The in-memory store keeps rows in
 * one process's heap, so nothing here says anything about surviving a restart
 * — that is what the PostgreSQL integration suite exists for, and a green run
 * of this file must never be reported as database verification.
 */
runOrderStoreContract({
  label: "InMemoryOrderStore",
  restaurantIdPrefix: "rst_mem_",
  makeStore: async () => ({ store: new InMemoryOrderStore() }),
});

describe("InMemoryOrderStore — ownership and injection", () => {
  it("does not hand out a reference into its own rows", async () => {
    const store = new InMemoryOrderStore();
    const created = await store.acceptOrder({
      restaurantId: "rst_own",
      idempotencyKey: "k",
      fingerprint: "ofp1:a",
      draft: {
        restaurantId: "rst_own",
        restaurantSlug: "s",
        currency: "KZT",
        table: { tableCode: "1", startedAt: 1 },
        lines: [],
        subtotal: 0,
      },
    });
    assert.equal(created.outcome, "created");
    if (created.outcome !== "created") return;

    // Mutating what we were handed must not rewrite accepted history.
    created.stored.order.subtotal = 999_999;
    const found = await store.findByIdempotencyKey("rst_own", "k");
    assert.equal(found?.order.subtotal, 0);
  });

  it("uses injected clock and id factory so tests can assert exact values", async () => {
    const store = new InMemoryOrderStore({
      now: () => 1_234_567,
      newOrderId: () => "ord_fixed",
    });
    const result = await store.acceptOrder({
      restaurantId: "rst_inject",
      idempotencyKey: "k",
      fingerprint: "ofp1:a",
      draft: {
        restaurantId: "rst_inject",
        restaurantSlug: "s",
        currency: "KZT",
        table: { tableCode: "1", startedAt: 1 },
        lines: [],
        subtotal: 0,
      },
    });
    assert.equal(result.outcome, "created");
    if (result.outcome !== "created") return;
    assert.equal(result.stored.orderId, "ord_fixed");
    assert.equal(result.stored.acceptedAt, 1_234_567);
    assert.deepEqual(result.stored.response, {
      ok: true,
      order: result.stored.order,
    });
  });
});
