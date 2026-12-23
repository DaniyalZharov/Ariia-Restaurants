import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { ValidatedOrderDraft } from "@/lib/order/types";
import type { AcceptOrderResult, OrderStore, StoredOrder } from "./types";

/**
 * The ONE behavioural contract both adapters must satisfy, written once and
 * run against each.
 *
 * Sharing the suite is the point: if the in-memory test adapter and the
 * PostgreSQL store were tested separately they would drift, and the in-memory
 * one would quietly stop being a useful stand-in. Passing here proves the
 * CONTRACT holds. It proves nothing about durability — only the PostgreSQL
 * integration suite, with its own pool-closure and failure cases, can do that.
 *
 * Every test mints its own `restaurantId`, so no test can observe another's
 * rows and a shared database needs no reset between tests. That also means
 * the caller can delete exactly its own rows afterwards and never touch
 * anything else.
 */

export type ContractStore = {
  store: OrderStore;
  dispose?: () => Promise<void>;
};

export type OrderStoreContractOptions = {
  /** Appears in the test names, e.g. "InMemoryOrderStore". */
  label: string;
  /**
   * Prefix for every generated restaurantId. A durable adapter's harness uses
   * a run-unique prefix so its cleanup can target precisely these rows.
   */
  restaurantIdPrefix: string;
  makeStore: () => Promise<ContractStore>;
};

let counter = 0;

function makeDraft(
  restaurantId: string,
  overrides: Partial<ValidatedOrderDraft> = {},
): ValidatedOrderDraft {
  return {
    restaurantId,
    restaurantSlug: "test-bistro",
    currency: "KZT",
    table: { tableCode: "12", startedAt: 1_700_000_000_000 },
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
    ...overrides,
  };
}

function expectCreated(result: AcceptOrderResult): StoredOrder {
  assert.equal(result.outcome, "created");
  if (result.outcome !== "created") throw new Error("unreachable");
  return result.stored;
}

function expectReplayed(result: AcceptOrderResult): StoredOrder {
  assert.equal(result.outcome, "replayed");
  if (result.outcome !== "replayed") throw new Error("unreachable");
  return result.stored;
}

export function runOrderStoreContract(
  options: OrderStoreContractOptions,
): void {
  const { label, restaurantIdPrefix, makeStore } = options;

  describe(`${label} — OrderStore contract`, () => {
    let store: OrderStore;
    let dispose: (() => Promise<void>) | undefined;

    before(async () => {
      const created = await makeStore();
      store = created.store;
      dispose = created.dispose;
    });

    after(async () => {
      if (dispose) await dispose();
    });

    /** A restaurant id no other test uses, so tests cannot interfere. */
    function scope(): string {
      counter += 1;
      return `${restaurantIdPrefix}${counter}`;
    }

    it("creates an order and finds it again by its key", async () => {
      const restaurantId = scope();
      const created = expectCreated(
        await store.acceptOrder({
          restaurantId,
          idempotencyKey: "key-create-lookup",
          fingerprint: "ofp1:aaa",
          draft: makeDraft(restaurantId),
        }),
      );

      assert.match(created.orderId, /^ord_[0-9a-f-]{36}$/);
      assert.ok(Number.isSafeInteger(created.acceptedAt));

      const found = await store.findByIdempotencyKey(
        restaurantId,
        "key-create-lookup",
      );
      assert.ok(found, "expected the stored order to be found");
      assert.equal(found.orderId, created.orderId);
      assert.equal(found.acceptedAt, created.acceptedAt);
      assert.equal(found.fingerprint, "ofp1:aaa");
    });

    it("returns null for a key that was never used", async () => {
      assert.equal(
        await store.findByIdempotencyKey(scope(), "never-used"),
        null,
      );
    });

    it("preserves prices, quantities and table-session details verbatim", async () => {
      const restaurantId = scope();
      const draft = makeDraft(restaurantId);
      const created = expectCreated(
        await store.acceptOrder({
          restaurantId,
          idempotencyKey: "key-snapshot",
          fingerprint: "ofp1:snapshot",
          draft,
        }),
      );

      // The snapshot is the draft plus exactly the two facts acceptance adds.
      assert.deepEqual(created.order, {
        ...draft,
        orderId: created.orderId,
        acceptedAt: created.acceptedAt,
      });

      const found = await store.findByIdempotencyKey(restaurantId, "key-snapshot");
      assert.deepEqual(found?.order, created.order);
    });

    it("replays the original response exactly, with no second order", async () => {
      const restaurantId = scope();
      const draft = makeDraft(restaurantId);
      const first = expectCreated(
        await store.acceptOrder({
          restaurantId,
          idempotencyKey: "key-replay",
          fingerprint: "ofp1:replay",
          draft,
        }),
      );

      const second = expectReplayed(
        await store.acceptOrder({
          restaurantId,
          idempotencyKey: "key-replay",
          fingerprint: "ofp1:replay",
          draft,
        }),
      );

      // Identical id AND timestamp: a replay must not re-stamp the order, or
      // the guest would see a different acceptance time for the same order.
      assert.equal(second.orderId, first.orderId);
      assert.equal(second.acceptedAt, first.acceptedAt);
      assert.deepEqual(second.response, first.response);
      assert.deepEqual(second.order, first.order);
    });

    it("rejects conflicting reuse and leaves the original untouched", async () => {
      const restaurantId = scope();
      const first = expectCreated(
        await store.acceptOrder({
          restaurantId,
          idempotencyKey: "key-conflict",
          fingerprint: "ofp1:original",
          draft: makeDraft(restaurantId),
        }),
      );

      const conflicting = await store.acceptOrder({
        restaurantId,
        idempotencyKey: "key-conflict",
        fingerprint: "ofp1:different",
        draft: makeDraft(restaurantId, { subtotal: 9999 }),
      });

      assert.equal(conflicting.outcome, "conflict");
      // No order is attached to a conflict, so a caller cannot confirm the
      // wrong one by reaching into the result.
      assert.ok(!("stored" in conflicting));

      const stillThere = await store.findByIdempotencyKey(
        restaurantId,
        "key-conflict",
      );
      assert.deepEqual(stillThere?.order, first.order);
      assert.equal(stillThere?.fingerprint, "ofp1:original");
    });

    it("isolates restaurants using the same key", async () => {
      const a = scope();
      const b = scope();

      const first = expectCreated(
        await store.acceptOrder({
          restaurantId: a,
          idempotencyKey: "shared-key",
          fingerprint: "ofp1:a",
          draft: makeDraft(a),
        }),
      );
      // Same key, different restaurant: a real second order, not a replay and
      // not a conflict.
      const second = expectCreated(
        await store.acceptOrder({
          restaurantId: b,
          idempotencyKey: "shared-key",
          fingerprint: "ofp1:b",
          draft: makeDraft(b),
        }),
      );

      assert.notEqual(first.orderId, second.orderId);
      assert.equal(
        (await store.findByIdempotencyKey(a, "shared-key"))?.orderId,
        first.orderId,
      );
      assert.equal(
        (await store.findByIdempotencyKey(b, "shared-key"))?.orderId,
        second.orderId,
      );
      // A key from one restaurant must not resolve in the other.
      assert.notEqual(
        (await store.findByIdempotencyKey(b, "shared-key"))?.orderId,
        first.orderId,
      );
    });

    it("stores one order for concurrent matching requests", async () => {
      const restaurantId = scope();
      const draft = makeDraft(restaurantId);
      const attempt = () =>
        store.acceptOrder({
          restaurantId,
          idempotencyKey: "key-concurrent-same",
          fingerprint: "ofp1:concurrent",
          draft,
        });

      const results = await Promise.all([
        attempt(),
        attempt(),
        attempt(),
        attempt(),
      ]);

      const created = results.filter((r) => r.outcome === "created");
      const replayed = results.filter((r) => r.outcome === "replayed");
      assert.equal(created.length, 1, "exactly one attempt may create");
      assert.equal(replayed.length, 3, "every loser must receive a replay");

      // Every caller must be told about the SAME order.
      const ids = new Set(
        results.flatMap((r) => ("stored" in r ? [r.stored.orderId] : [])),
      );
      assert.equal(ids.size, 1);

      const found = await store.findByIdempotencyKey(
        restaurantId,
        "key-concurrent-same",
      );
      assert.equal(found?.orderId, [...ids][0]);
    });

    it("produces exactly one winner for concurrent conflicting requests", async () => {
      const restaurantId = scope();
      const results = await Promise.all(
        ["ofp1:x", "ofp1:y", "ofp1:z"].map((fingerprint, index) =>
          store.acceptOrder({
            restaurantId,
            idempotencyKey: "key-concurrent-conflict",
            fingerprint,
            draft: makeDraft(restaurantId, { subtotal: 1000 * (index + 1) }),
          }),
        ),
      );

      const created = results.filter((r) => r.outcome === "created");
      const conflicts = results.filter((r) => r.outcome === "conflict");
      assert.equal(created.length, 1, "exactly one attempt may create");
      assert.equal(conflicts.length, 2, "the others must conflict, not replay");

      // The stored row is the winner's, and the losers changed nothing.
      const winner = expectCreated(created[0]);
      const found = await store.findByIdempotencyKey(
        restaurantId,
        "key-concurrent-conflict",
      );
      assert.equal(found?.orderId, winner.orderId);
      assert.equal(found?.fingerprint, winner.fingerprint);
    });

    it("issues a distinct order id per accepted order", async () => {
      const restaurantId = scope();
      const ids = new Set<string>();
      for (const key of ["one", "two", "three"]) {
        const created = expectCreated(
          await store.acceptOrder({
            restaurantId,
            idempotencyKey: key,
            fingerprint: `ofp1:${key}`,
            draft: makeDraft(restaurantId),
          }),
        );
        ids.add(created.orderId);
      }
      assert.equal(ids.size, 3);
    });
  });
}
