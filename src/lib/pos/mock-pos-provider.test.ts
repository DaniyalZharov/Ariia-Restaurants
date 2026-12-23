import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ValidatedOrderDraft } from "@/lib/order/types";
import { MockPOSProvider } from "./mock-pos-provider";
import type { SubmittedOrder } from "./types";

/**
 * Synthetic drafts only. The provider is deliberately menu-agnostic — it
 * never validates or reprices — so these tests must not depend on real
 * content to prove storage behaviour.
 *
 * Every test builds its own MockPOSProvider, so no test can observe another
 * test's records and there is no shared state to reset.
 */

function makeDraft(): ValidatedOrderDraft {
  return {
    restaurantId: "rst_test",
    restaurantSlug: "test-bistro",
    currency: "KZT",
    table: { tableCode: "12", startedAt: 1_700_000_000_000 },
    lines: [
      {
        key: "line-key-1",
        itemId: "tea",
        quantity: 2,
        selectedModifiers: [{ groupId: "size", optionIds: ["large", "small"] }],
        comment: "hot",
        unitPrice: 1000,
        lineTotal: 2000,
      },
    ],
    subtotal: 2000,
  };
}

function expectStored(
  provider: MockPOSProvider,
  orderId: string,
): SubmittedOrder {
  const stored = provider.getOrder(orderId);
  if (!stored) {
    throw new Error(`expected order ${orderId} to be held by the store`);
  }
  return stored;
}

describe("MockPOSProvider — acceptance", () => {
  it("returns a submitted order record", async () => {
    const provider = new MockPOSProvider();
    const submitted = await provider.submitOrder(makeDraft());

    assert.equal(typeof submitted.orderId, "string");
    assert.equal(typeof submitted.acceptedAt, "number");
    assert.equal(submitted.subtotal, 2000);
  });

  it("issues a prefixed order id", async () => {
    const provider = new MockPOSProvider();
    const submitted = await provider.submitOrder(makeDraft());

    assert.ok(
      submitted.orderId.startsWith("ord_"),
      `expected an ord_ prefix, got ${submitted.orderId}`,
    );
    assert.ok(submitted.orderId.length > "ord_".length);
  });

  it("issues a distinct id per submission", async () => {
    const provider = new MockPOSProvider();
    const first = await provider.submitOrder(makeDraft());
    const second = await provider.submitOrder(makeDraft());

    assert.notEqual(first.orderId, second.orderId);
    assert.equal(expectStored(provider, first.orderId).orderId, first.orderId);
    assert.equal(expectStored(provider, second.orderId).orderId, second.orderId);
  });

  it("stamps acceptedAt from the server clock", async () => {
    const provider = new MockPOSProvider();

    const before = Date.now();
    const submitted = await provider.submitOrder(makeDraft());
    const after = Date.now();

    assert.ok(
      submitted.acceptedAt >= before && submitted.acceptedAt <= after,
      `acceptedAt ${submitted.acceptedAt} outside [${before}, ${after}]`,
    );
    // Never the guest's clock: the draft's own timestamp is unrelated and
    // must not have been copied into acceptedAt.
    assert.notEqual(submitted.acceptedAt, makeDraft().table.startedAt);
  });

  it("carries the canonical draft through unchanged", async () => {
    const provider = new MockPOSProvider();
    const draft = makeDraft();
    const submitted = await provider.submitOrder(draft);

    const { orderId, acceptedAt, ...orderFields } = submitted;
    void orderId;
    void acceptedAt;
    assert.deepEqual(orderFields, makeDraft());
  });
});

describe("MockPOSProvider — store ownership", () => {
  it("holds the submitted order under its id", async () => {
    const provider = new MockPOSProvider();
    const submitted = await provider.submitOrder(makeDraft());

    assert.deepEqual(expectStored(provider, submitted.orderId), submitted);
  });

  it("returns undefined for an unknown id", async () => {
    const provider = new MockPOSProvider();
    await provider.submitOrder(makeDraft());

    assert.equal(provider.getOrder("ord_does-not-exist"), undefined);
    assert.equal(provider.getOrder(""), undefined);
  });

  it("does not mutate the caller's draft", async () => {
    const provider = new MockPOSProvider();
    const draft = makeDraft();
    await provider.submitOrder(draft);

    assert.deepEqual(draft, makeDraft());
  });

  it("is unaffected by later mutation of the submitted draft", async () => {
    // The point of the snapshot: once an order is accepted, nothing the
    // caller does to the object it submitted may rewrite history. A shallow
    // copy would fail every assertion below except `lines.length`.
    const provider = new MockPOSProvider();
    const draft = makeDraft();
    const submitted = await provider.submitOrder(draft);

    draft.table.tableCode = "999";
    draft.table.startedAt = 1;
    draft.subtotal = 1;
    draft.lines[0].quantity = 99;
    draft.lines[0].comment = "rewritten";
    draft.lines[0].unitPrice = 1;
    draft.lines[0].selectedModifiers[0].optionIds.push("injected");
    draft.lines[0].selectedModifiers.push({ groupId: "forged", optionIds: [] });
    draft.lines.push({
      key: "line-key-2",
      itemId: "forged",
      quantity: 1,
      selectedModifiers: [],
      unitPrice: 1,
      lineTotal: 1,
    });

    const stored = expectStored(provider, submitted.orderId);
    assert.deepEqual(stored.table, { tableCode: "12", startedAt: 1_700_000_000_000 });
    assert.equal(stored.subtotal, 2000);
    assert.equal(stored.lines.length, 1);
    assert.equal(stored.lines[0].quantity, 2);
    assert.equal(stored.lines[0].comment, "hot");
    assert.equal(stored.lines[0].unitPrice, 1000);
    assert.deepEqual(stored.lines[0].selectedModifiers, [
      { groupId: "size", optionIds: ["large", "small"] },
    ]);

    // The returned record is its own copy, so it is equally immune.
    assert.equal(submitted.table.tableCode, "12");
    assert.equal(submitted.lines.length, 1);
    assert.equal(submitted.subtotal, 2000);
  });

  it("is unaffected by mutation of the record submitOrder returned", async () => {
    // The write boundary. Handing back the stored object would let a caller
    // rewrite accepted history through the value it just received.
    const provider = new MockPOSProvider();
    const submitted = await provider.submitOrder(makeDraft());
    const originalOrderId = submitted.orderId;

    submitted.table.tableCode = "999";
    submitted.table.startedAt = 1;
    submitted.subtotal = 1;
    submitted.orderId = "ord_forged";
    submitted.acceptedAt = 1;
    submitted.lines[0].quantity = 99;
    submitted.lines[0].comment = "rewritten";
    submitted.lines[0].selectedModifiers[0].optionIds.push("injected");
    submitted.lines.push({
      key: "line-key-2",
      itemId: "forged",
      quantity: 1,
      selectedModifiers: [],
      unitPrice: 1,
      lineTotal: 1,
    });

    // Look the order up by the id it was actually stored under, not the
    // forged one written above.
    assert.equal(provider.getOrder("ord_forged"), undefined);

    const stored = expectStored(provider, originalOrderId);
    assert.deepEqual(stored.table, {
      tableCode: "12",
      startedAt: 1_700_000_000_000,
    });
    assert.equal(stored.subtotal, 2000);
    assert.equal(stored.lines.length, 1);
    assert.equal(stored.lines[0].quantity, 2);
    assert.equal(stored.lines[0].comment, "hot");
    assert.deepEqual(stored.lines[0].selectedModifiers, [
      { groupId: "size", optionIds: ["large", "small"] },
    ]);
  });

  it("is unaffected by mutation of a record getOrder returned", async () => {
    // The read boundary. Two independent reads must not be able to observe
    // each other's mutations.
    const provider = new MockPOSProvider();
    const { orderId } = await provider.submitOrder(makeDraft());

    const firstRead = expectStored(provider, orderId);
    firstRead.table.tableCode = "999";
    firstRead.subtotal = 1;
    firstRead.acceptedAt = 1;
    firstRead.lines[0].quantity = 99;
    firstRead.lines[0].comment = "rewritten";
    firstRead.lines[0].selectedModifiers[0].optionIds.push("injected");
    firstRead.lines.push({
      key: "line-key-2",
      itemId: "forged",
      quantity: 1,
      selectedModifiers: [],
      unitPrice: 1,
      lineTotal: 1,
    });

    const secondRead = expectStored(provider, orderId);
    assert.deepEqual(secondRead.table, {
      tableCode: "12",
      startedAt: 1_700_000_000_000,
    });
    assert.equal(secondRead.subtotal, 2000);
    assert.equal(secondRead.lines.length, 1);
    assert.equal(secondRead.lines[0].quantity, 2);
    assert.equal(secondRead.lines[0].comment, "hot");
    assert.deepEqual(secondRead.lines[0].selectedModifiers, [
      { groupId: "size", optionIds: ["large", "small"] },
    ]);
    assert.notEqual(secondRead.acceptedAt, 1);
  });

  it("keeps separate submissions independent", async () => {
    const provider = new MockPOSProvider();
    const first = await provider.submitOrder(makeDraft());

    const secondDraft = makeDraft();
    secondDraft.lines[0].quantity = 5;
    secondDraft.lines[0].lineTotal = 5000;
    secondDraft.subtotal = 5000;
    const second = await provider.submitOrder(secondDraft);

    assert.equal(expectStored(provider, first.orderId).subtotal, 2000);
    assert.equal(expectStored(provider, second.orderId).subtotal, 5000);
  });
});
