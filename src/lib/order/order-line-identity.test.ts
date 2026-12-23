import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getOrderLineIdentity } from "./order-line-identity";

/**
 * The identity shared by order-request folding and price review. If these two
 * ever disagree about what "the same configuration" means, price review
 * silently degrades to totals-only and duplicate folding breaks — so the
 * contract is pinned here directly rather than only through its callers.
 */

describe("getOrderLineIdentity — canonicalization", () => {
  it("ignores the order groups were submitted in", () => {
    const a = getOrderLineIdentity({
      itemId: "steak",
      selectedModifiers: [
        { groupId: "extras", optionIds: ["fries"] },
        { groupId: "doneness", optionIds: ["rare"] },
      ],
    });
    const b = getOrderLineIdentity({
      itemId: "steak",
      selectedModifiers: [
        { groupId: "doneness", optionIds: ["rare"] },
        { groupId: "extras", optionIds: ["fries"] },
      ],
    });

    assert.equal(a, b);
  });

  it("ignores the order options were tapped in", () => {
    const a = getOrderLineIdentity({
      itemId: "steak",
      selectedModifiers: [{ groupId: "extras", optionIds: ["salad", "fries"] }],
    });
    const b = getOrderLineIdentity({
      itemId: "steak",
      selectedModifiers: [{ groupId: "extras", optionIds: ["fries", "salad"] }],
    });

    assert.equal(a, b);
  });

  it("treats an empty selection as the group being absent", () => {
    const a = getOrderLineIdentity({
      itemId: "steak",
      selectedModifiers: [
        { groupId: "doneness", optionIds: ["rare"] },
        { groupId: "sauce", optionIds: [] },
      ],
    });
    const b = getOrderLineIdentity({
      itemId: "steak",
      selectedModifiers: [{ groupId: "doneness", optionIds: ["rare"] }],
    });

    assert.equal(a, b);
  });

  it("normalizes the comment", () => {
    const trimmed = getOrderLineIdentity({
      itemId: "tea",
      selectedModifiers: [],
      comment: "plain",
    });
    const padded = getOrderLineIdentity({
      itemId: "tea",
      selectedModifiers: [],
      comment: "  plain  ",
    });

    assert.equal(trimmed, padded);
  });

  it("treats a whitespace-only comment as no comment", () => {
    const blank = getOrderLineIdentity({
      itemId: "tea",
      selectedModifiers: [],
      comment: "   ",
    });
    const absent = getOrderLineIdentity({ itemId: "tea", selectedModifiers: [] });

    assert.equal(blank, absent);
  });

  it("is idempotent for already-canonical input", () => {
    // Server draft lines arrive canonical; running them through again must
    // not change the result, which is what lets one function serve both
    // sides of the comparison.
    const once = getOrderLineIdentity({
      itemId: "steak",
      selectedModifiers: [
        { groupId: "doneness", optionIds: ["rare"] },
        { groupId: "extras", optionIds: ["fries", "salad"] },
      ],
      comment: "no salt",
    });
    const twice = getOrderLineIdentity({
      itemId: "steak",
      selectedModifiers: [
        { groupId: "doneness", optionIds: ["rare"] },
        { groupId: "extras", optionIds: ["fries", "salad"] },
      ],
      comment: "no salt",
    });

    assert.equal(once, twice);
  });
});

describe("getOrderLineIdentity — separation", () => {
  it("separates different items", () => {
    assert.notEqual(
      getOrderLineIdentity({ itemId: "tea", selectedModifiers: [] }),
      getOrderLineIdentity({ itemId: "soup", selectedModifiers: [] }),
    );
  });

  it("separates different option selections", () => {
    assert.notEqual(
      getOrderLineIdentity({
        itemId: "soup",
        selectedModifiers: [{ groupId: "size", optionIds: ["small"] }],
      }),
      getOrderLineIdentity({
        itemId: "soup",
        selectedModifiers: [{ groupId: "size", optionIds: ["large"] }],
      }),
    );
  });

  it("separates different normalized comments", () => {
    assert.notEqual(
      getOrderLineIdentity({
        itemId: "tea",
        selectedModifiers: [],
        comment: "hot",
      }),
      getOrderLineIdentity({
        itemId: "tea",
        selectedModifiers: [],
        comment: "iced",
      }),
    );
  });

  it("cannot be influenced by quantity or price", () => {
    // Neither is accepted by the API at all, so the identity of one
    // configuration is the same however many were ordered or whatever they
    // cost when they were added. This is the property the whole
    // price-independent fold depends on.
    const identity = getOrderLineIdentity({
      itemId: "steak",
      selectedModifiers: [{ groupId: "doneness", optionIds: ["rare"] }],
    });

    assert.equal(
      identity,
      getOrderLineIdentity({
        itemId: "steak",
        selectedModifiers: [{ groupId: "doneness", optionIds: ["rare"] }],
      }),
    );
    assert.ok(!identity.includes("quantity"));
    assert.ok(!identity.includes("unitPrice"));
  });

  it("does not mutate its input arrays", () => {
    const selectedModifiers = [
      { groupId: "extras", optionIds: ["salad", "fries"] },
      { groupId: "doneness", optionIds: ["rare"] },
    ];
    const snapshot = structuredClone(selectedModifiers);

    getOrderLineIdentity({ itemId: "steak", selectedModifiers });

    assert.deepEqual(selectedModifiers, snapshot);
  });
});
