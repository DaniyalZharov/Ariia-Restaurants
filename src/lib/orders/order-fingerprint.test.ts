import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { OrderRequest } from "@/lib/order/types";
import {
  ORDER_FINGERPRINT_VERSION,
  computeOrderFingerprint,
} from "./order-fingerprint";

/**
 * Synthetic requests only. The fingerprint is deliberately menu-agnostic — it
 * is computed before menu and session validation — so these tests must not
 * depend on real content to prove canonicalization.
 *
 * Two properties matter and are tested as a pair throughout: equivalent
 * intent must collapse to ONE fingerprint, and any meaningful difference must
 * produce a different one. A test for only the first half would pass for a
 * constant.
 */

const RESTAURANT_ID = "rst_fingerprint_test";

function request(overrides: Partial<OrderRequest> = {}): OrderRequest {
  return {
    restaurantSlug: "test-bistro",
    idempotencyKey: "fingerprint-test-key-0001",
    table: { tableCode: "12", startedAt: 1_700_000_000_000 },
    expectedSubtotal: 5000,
    lines: [
      {
        itemId: "tea",
        quantity: 2,
        selectedModifiers: [{ groupId: "size", optionIds: ["large"] }],
        comment: "hot",
      },
    ],
    ...overrides,
  };
}

function fingerprint(overrides: Partial<OrderRequest> = {}): string {
  return computeOrderFingerprint({
    restaurantId: RESTAURANT_ID,
    request: request(overrides),
  });
}

describe("computeOrderFingerprint — shape", () => {
  it("is version-prefixed so a version change can never read as a match", () => {
    const value = fingerprint();
    assert.ok(
      value.startsWith(`ofp${ORDER_FINGERPRINT_VERSION}:`),
      `expected a version prefix, got ${value}`,
    );
  });

  it("is a hex sha256 digest after the prefix", () => {
    const [, digest] = fingerprint().split(":");
    assert.match(digest, /^[0-9a-f]{64}$/);
  });

  it("is deterministic across repeated calls", () => {
    assert.equal(fingerprint(), fingerprint());
  });
});

describe("computeOrderFingerprint — equivalent intent collapses", () => {
  it("ignores the order lines were added in", () => {
    const lineA = {
      itemId: "tea",
      quantity: 1,
      selectedModifiers: [],
    };
    const lineB = {
      itemId: "cake",
      quantity: 3,
      selectedModifiers: [],
    };

    assert.equal(
      fingerprint({ lines: [lineA, lineB] }),
      fingerprint({ lines: [lineB, lineA] }),
    );
  });

  it("ignores modifier group order", () => {
    const groups = [
      { groupId: "size", optionIds: ["large"] },
      { groupId: "milk", optionIds: ["oat"] },
    ];

    assert.equal(
      fingerprint({
        lines: [{ itemId: "tea", quantity: 1, selectedModifiers: groups }],
      }),
      fingerprint({
        lines: [
          {
            itemId: "tea",
            quantity: 1,
            selectedModifiers: [...groups].reverse(),
          },
        ],
      }),
    );
  });

  it("ignores option order within a group", () => {
    assert.equal(
      fingerprint({
        lines: [
          {
            itemId: "pizza",
            quantity: 1,
            selectedModifiers: [{ groupId: "extras", optionIds: ["a", "b"] }],
          },
        ],
      }),
      fingerprint({
        lines: [
          {
            itemId: "pizza",
            quantity: 1,
            selectedModifiers: [{ groupId: "extras", optionIds: ["b", "a"] }],
          },
        ],
      }),
    );
  });

  it("treats an empty modifier group as that group being absent", () => {
    assert.equal(
      fingerprint({
        lines: [
          {
            itemId: "tea",
            quantity: 1,
            selectedModifiers: [{ groupId: "size", optionIds: [] }],
          },
        ],
      }),
      fingerprint({
        lines: [{ itemId: "tea", quantity: 1, selectedModifiers: [] }],
      }),
    );
  });

  it("normalizes comment whitespace, and an empty comment to no comment", () => {
    const base = {
      itemId: "tea",
      quantity: 1,
      selectedModifiers: [],
    };

    assert.equal(
      fingerprint({ lines: [{ ...base, comment: "  hot  " }] }),
      fingerprint({ lines: [{ ...base, comment: "hot" }] }),
    );
    assert.equal(
      fingerprint({ lines: [{ ...base, comment: "   " }] }),
      fingerprint({ lines: [base] }),
    );
  });
});

describe("computeOrderFingerprint — meaningful differences separate", () => {
  it("separates a different restaurant", () => {
    assert.notEqual(
      computeOrderFingerprint({
        restaurantId: RESTAURANT_ID,
        request: request(),
      }),
      computeOrderFingerprint({
        restaurantId: "rst_other",
        request: request(),
      }),
    );
  });

  it("separates a different table code and a different session start", () => {
    assert.notEqual(
      fingerprint(),
      fingerprint({ table: { tableCode: "13", startedAt: 1_700_000_000_000 } }),
    );
    assert.notEqual(
      fingerprint(),
      fingerprint({ table: { tableCode: "12", startedAt: 1_700_000_000_001 } }),
    );
  });

  it("separates a different consent subtotal", () => {
    assert.notEqual(fingerprint(), fingerprint({ expectedSubtotal: 5001 }));
  });

  it("separates a different quantity", () => {
    assert.notEqual(
      fingerprint(),
      fingerprint({
        lines: [
          {
            itemId: "tea",
            quantity: 3,
            selectedModifiers: [{ groupId: "size", optionIds: ["large"] }],
            comment: "hot",
          },
        ],
      }),
    );
  });

  it("separates a different item, modifier option and comment", () => {
    const base = {
      itemId: "tea",
      quantity: 2,
      selectedModifiers: [{ groupId: "size", optionIds: ["large"] }],
      comment: "hot",
    };

    assert.notEqual(fingerprint(), fingerprint({ lines: [{ ...base, itemId: "coffee" }] }));
    assert.notEqual(
      fingerprint(),
      fingerprint({
        lines: [
          { ...base, selectedModifiers: [{ groupId: "size", optionIds: ["small"] }] },
        ],
      }),
    );
    assert.notEqual(fingerprint(), fingerprint({ lines: [{ ...base, comment: "cold" }] }));
  });

  it("separates an added line", () => {
    assert.notEqual(
      fingerprint(),
      fingerprint({
        lines: [
          ...request().lines,
          { itemId: "cake", quantity: 1, selectedModifiers: [] },
        ],
      }),
    );
  });

  it("does not let a comment forge another line's content", () => {
    // Guest comments are free text, so a hand-delimited serialization could be
    // escaped out of. This pins that two different orders cannot be crafted to
    // serialize identically.
    assert.notEqual(
      fingerprint({
        lines: [{ itemId: "tea", quantity: 1, selectedModifiers: [], comment: '","x' }],
      }),
      fingerprint({
        lines: [{ itemId: "tea", quantity: 1, selectedModifiers: [], comment: '"},{"x' }],
      }),
    );
  });
});

describe("computeOrderFingerprint — excluded inputs", () => {
  it("ignores restaurantSlug, since the resolved id is what scopes a key", () => {
    assert.equal(
      fingerprint(),
      fingerprint({ restaurantSlug: "a-different-slug" }),
    );
  });

  it("ignores the idempotency key itself", () => {
    // Load-bearing: the fingerprint answers "is this the same order?", so
    // including the key would make every key match only itself and the
    // conflict check could never fire.
    assert.equal(
      fingerprint(),
      fingerprint({ idempotencyKey: "a-completely-different-key" }),
    );
  });
});
