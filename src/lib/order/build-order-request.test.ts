import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MAX_CART_LINE_QUANTITY, type CartLine } from "@/lib/cart/types";
import {
  buildOrderRequest,
  type BuildOrderRequestInput,
  type BuildOrderRequestResult,
} from "./build-order-request";
import { parseOrderRequest } from "./validate-order";
import type { OrderRequest } from "./types";

/**
 * Synthetic cart lines only — never the Ariia menu. The builder never looks
 * at menu data, so coupling these to real content would add brittleness
 * without adding coverage.
 */

const SLUG = "test-bistro";
const TABLE = { tableCode: "12", startedAt: 1_700_000_000_000 };

let keyCounter = 0;

/**
 * `key` is deliberately just a unique string: the builder must ignore it
 * entirely, and giving each line a distinct one is what makes the folding
 * tests meaningful — two lines that fold together have different keys.
 */
function makeCartLine(overrides: Partial<CartLine> & { itemId: string }): CartLine {
  keyCounter += 1;
  return {
    key: `cart-key-${keyCounter}`,
    restaurantId: "rst_test",
    quantity: 1,
    selectedModifiers: [],
    unitPrice: 1000,
    ...overrides,
  };
}

function makeInput(
  lines: CartLine[],
  overrides: Partial<BuildOrderRequestInput> = {},
): BuildOrderRequestInput {
  return {
    restaurantSlug: SLUG,
    idempotencyKey: "build-request-default-key-1",
    table: TABLE,
    lines,
    expectedSubtotal: 1000,
    ...overrides,
  };
}

function expectRequest(result: BuildOrderRequestResult): OrderRequest {
  if (!result.ok) {
    throw new Error(`expected a request, got ${result.reason}`);
  }
  return result.request;
}

function build(
  lines: CartLine[],
  overrides: Partial<BuildOrderRequestInput> = {},
): OrderRequest {
  return expectRequest(buildOrderRequest(makeInput(lines, overrides)));
}

describe("buildOrderRequest — basic mapping", () => {
  it("maps one cart line to one request line", () => {
    const request = build([makeCartLine({ itemId: "tea", quantity: 2 })]);

    assert.equal(request.lines.length, 1);
    assert.equal(request.lines[0].itemId, "tea");
    assert.equal(request.lines[0].quantity, 2);
  });

  it("copies restaurantSlug, idempotencyKey, tableCode and startedAt", () => {
    const request = build([makeCartLine({ itemId: "tea" })], {
      restaurantSlug: "another-place",
      idempotencyKey: "build-request-test-key-01",
      table: { tableCode: "A-7", startedAt: 1_700_000_999_000 },
    });

    assert.equal(request.restaurantSlug, "another-place");
    // Carried through verbatim and never regenerated here — a rebuilt
    // request for the same submission must keep its original key.
    assert.equal(request.idempotencyKey, "build-request-test-key-01");
    assert.equal(request.table.tableCode, "A-7");
    assert.equal(request.table.startedAt, 1_700_000_999_000);
  });

  it("copies expectedSubtotal exactly", () => {
    const request = build([makeCartLine({ itemId: "tea" })], {
      expectedSubtotal: 24_470,
    });

    assert.equal(request.expectedSubtotal, 24_470);
  });

  it("produces exactly the request shape and nothing more", () => {
    // Deep equality rather than field-by-field checks: an accidental extra
    // property anywhere fails here rather than silently reaching the strict
    // server parser.
    const request = build(
      [
        makeCartLine({
          itemId: "steak",
          quantity: 2,
          selectedModifiers: [{ groupId: "doneness", optionIds: ["rare"] }],
          comment: "no salt",
          unitPrice: 5000,
        }),
      ],
      { expectedSubtotal: 10_000 },
    );

    assert.deepEqual(request, {
      restaurantSlug: SLUG,
      idempotencyKey: "build-request-default-key-1",
      table: { tableCode: "12", startedAt: 1_700_000_000_000 },
      expectedSubtotal: 10_000,
      lines: [
        {
          itemId: "steak",
          quantity: 2,
          selectedModifiers: [{ groupId: "doneness", optionIds: ["rare"] }],
          comment: "no salt",
        },
      ],
    });
  });
});

describe("buildOrderRequest — trust-sensitive omissions", () => {
  it("omits key, restaurantId, unitPrice and lineTotal from the line", () => {
    const request = build([
      makeCartLine({ itemId: "tea", quantity: 3, unitPrice: 4321 }),
    ]);
    const line = request.lines[0];

    assert.ok(!("key" in line));
    assert.ok(!("restaurantId" in line));
    assert.ok(!("unitPrice" in line));
    assert.ok(!("lineTotal" in line));
    assert.deepEqual(Object.keys(line).sort(), [
      "itemId",
      "quantity",
      "selectedModifiers",
    ]);
  });

  it("omits cart fields from the top-level request", () => {
    const request = build([makeCartLine({ itemId: "tea" })]);

    assert.deepEqual(Object.keys(request).sort(), [
      "expectedSubtotal",
      "idempotencyKey",
      "lines",
      "restaurantSlug",
      "table",
    ]);
    assert.ok(!("restaurantId" in request));
    assert.ok(!("subtotal" in request));
  });

  it("never lets a captured unitPrice reach the payload", () => {
    const request = build([
      makeCartLine({ itemId: "tea", unitPrice: 987_654 }),
    ]);

    assert.ok(!JSON.stringify(request).includes("987654"));
  });
});

describe("buildOrderRequest — modifier canonicalization", () => {
  it("canonicalizes group and option ordering", () => {
    const request = build([
      makeCartLine({
        itemId: "steak",
        selectedModifiers: [
          { groupId: "extras", optionIds: ["salad", "fries"] },
          { groupId: "doneness", optionIds: ["rare"] },
        ],
      }),
    ]);

    assert.deepEqual(request.lines[0].selectedModifiers, [
      { groupId: "doneness", optionIds: ["rare"] },
      { groupId: "extras", optionIds: ["fries", "salad"] },
    ]);
  });

  it("leaves the source line's modifier ordering untouched", () => {
    const line = makeCartLine({
      itemId: "steak",
      selectedModifiers: [
        { groupId: "extras", optionIds: ["salad", "fries"] },
        { groupId: "doneness", optionIds: ["rare"] },
      ],
    });

    build([line]);

    assert.deepEqual(line.selectedModifiers, [
      { groupId: "extras", optionIds: ["salad", "fries"] },
      { groupId: "doneness", optionIds: ["rare"] },
    ]);
  });

  it("drops a group whose selection is empty", () => {
    const request = build([
      makeCartLine({
        itemId: "steak",
        selectedModifiers: [
          { groupId: "doneness", optionIds: ["rare"] },
          { groupId: "sauce", optionIds: [] },
        ],
      }),
    ]);

    assert.deepEqual(request.lines[0].selectedModifiers, [
      { groupId: "doneness", optionIds: ["rare"] },
    ]);
  });
});

describe("buildOrderRequest — comment normalization", () => {
  it("trims outer whitespace", () => {
    const request = build([
      makeCartLine({ itemId: "tea", comment: "  no onions  " }),
    ]);

    assert.equal(request.lines[0].comment, "no onions");
  });

  it("omits the comment property entirely when whitespace-only", () => {
    const request = build([makeCartLine({ itemId: "tea", comment: "   " })]);

    assert.equal(request.lines[0].comment, undefined);
    assert.ok(!("comment" in request.lines[0]));
  });

  it("omits the comment property when absent", () => {
    const request = build([makeCartLine({ itemId: "tea" })]);

    assert.ok(!("comment" in request.lines[0]));
  });

  it("preserves internal whitespace and newlines", () => {
    const comment = "no  onions\nextra   hot";
    const request = build([
      makeCartLine({ itemId: "tea", comment: `  ${comment}  ` }),
    ]);

    assert.equal(request.lines[0].comment, comment);
  });
});

describe("buildOrderRequest — price-independent fold", () => {
  it("folds two lines that differ only by captured unitPrice", () => {
    // The Step 11A DUPLICATE_LINE trap, closed on the client: a mid-visit
    // price change leaves two cart lines whose keys differ only because
    // unitPrice is part of CartLine.key. The server excludes price from
    // identity, so these must arrive as one line.
    const request = build(
      [
        makeCartLine({ itemId: "steak", quantity: 1, unitPrice: 8990 }),
        makeCartLine({ itemId: "steak", quantity: 2, unitPrice: 9490 }),
      ],
      { expectedSubtotal: 8990 + 2 * 9490 },
    );

    assert.equal(request.lines.length, 1);
    assert.equal(request.lines[0].itemId, "steak");
    assert.equal(request.lines[0].quantity, 3);
    assert.ok(!("unitPrice" in request.lines[0]));
  });

  it("keeps expectedSubtotal at the supplied pre-fold amount", () => {
    const expectedSubtotal = 8990 + 2 * 9490;
    const request = build(
      [
        makeCartLine({ itemId: "steak", quantity: 1, unitPrice: 8990 }),
        makeCartLine({ itemId: "steak", quantity: 2, unitPrice: 9490 }),
      ],
      { expectedSubtotal },
    );

    // Folding changes how the order is expressed, never what the guest
    // agreed to pay. The server reprices and answers PRICE_CHANGED if it
    // disagrees.
    assert.equal(request.expectedSubtotal, expectedSubtotal);
    assert.equal(request.expectedSubtotal, 27_970);
  });

  it("folds lines whose comments normalize to the same value", () => {
    const request = build([
      makeCartLine({ itemId: "tea", quantity: 1, comment: "plain" }),
      makeCartLine({ itemId: "tea", quantity: 2, comment: "  plain  " }),
    ]);

    assert.equal(request.lines.length, 1);
    assert.equal(request.lines[0].quantity, 3);
    assert.equal(request.lines[0].comment, "plain");
  });

  it("folds lines whose modifiers canonicalize to the same selection", () => {
    const request = build([
      makeCartLine({
        itemId: "steak",
        quantity: 1,
        selectedModifiers: [
          { groupId: "doneness", optionIds: ["rare"] },
          { groupId: "extras", optionIds: ["fries", "salad"] },
        ],
      }),
      makeCartLine({
        itemId: "steak",
        quantity: 4,
        selectedModifiers: [
          { groupId: "extras", optionIds: ["salad", "fries"] },
          { groupId: "doneness", optionIds: ["rare"] },
        ],
      }),
    ]);

    assert.equal(request.lines.length, 1);
    assert.equal(request.lines[0].quantity, 5);
  });

  it("folds an absent comment with a whitespace-only one", () => {
    const request = build([
      makeCartLine({ itemId: "tea", quantity: 1 }),
      makeCartLine({ itemId: "tea", quantity: 1, comment: "   " }),
    ]);

    assert.equal(request.lines.length, 1);
    assert.equal(request.lines[0].quantity, 2);
    assert.ok(!("comment" in request.lines[0]));
  });
});

describe("buildOrderRequest — does not over-fold", () => {
  it("keeps different items separate", () => {
    const request = build([
      makeCartLine({ itemId: "tea" }),
      makeCartLine({ itemId: "soup" }),
    ]);

    assert.equal(request.lines.length, 2);
    assert.deepEqual(
      request.lines.map((line) => line.itemId),
      ["tea", "soup"],
    );
  });

  it("keeps different modifier selections separate", () => {
    const request = build([
      makeCartLine({
        itemId: "soup",
        selectedModifiers: [{ groupId: "size", optionIds: ["small"] }],
      }),
      makeCartLine({
        itemId: "soup",
        selectedModifiers: [{ groupId: "size", optionIds: ["large"] }],
      }),
    ]);

    assert.equal(request.lines.length, 2);
  });

  it("keeps different normalized comments separate", () => {
    const request = build([
      makeCartLine({ itemId: "tea", comment: "hot" }),
      makeCartLine({ itemId: "tea", comment: "iced" }),
    ]);

    assert.equal(request.lines.length, 2);
  });

  it("does not use price to decide separation", () => {
    // Same price, different configuration: still two lines. The mirror of
    // the fold test above — price plays no part in either direction.
    const request = build([
      makeCartLine({ itemId: "tea", comment: "hot", unitPrice: 1000 }),
      makeCartLine({ itemId: "tea", comment: "iced", unitPrice: 1000 }),
    ]);

    assert.equal(request.lines.length, 2);
  });
});

describe("buildOrderRequest — quantity bound", () => {
  it("accepts a folded quantity of exactly the maximum", () => {
    const request = build([
      makeCartLine({ itemId: "tea", quantity: 50 }),
      makeCartLine({ itemId: "tea", quantity: 49 }),
    ]);

    assert.equal(request.lines.length, 1);
    assert.equal(request.lines[0].quantity, MAX_CART_LINE_QUANTITY);
    assert.equal(request.lines[0].quantity, 99);
  });

  it("rejects a folded quantity one over the maximum", () => {
    const result = buildOrderRequest(
      makeInput([
        makeCartLine({ itemId: "tea", quantity: 50 }),
        makeCartLine({ itemId: "tea", quantity: 50 }),
      ]),
    );

    assert.equal(result.ok, false);
    if (result.ok) throw new Error("expected QUANTITY_OVERFLOW");
    assert.equal(result.reason, "QUANTITY_OVERFLOW");
    assert.equal(result.itemId, "tea");
  });

  it("never returns a clamped or partial request on overflow", () => {
    const result = buildOrderRequest(
      makeInput([
        makeCartLine({ itemId: "soup", quantity: 1 }),
        makeCartLine({ itemId: "tea", quantity: 60 }),
        makeCartLine({ itemId: "tea", quantity: 60 }),
        makeCartLine({ itemId: "steak", quantity: 1 }),
      ]),
    );

    // Whole-order semantics: the earlier valid lines are not returned, and
    // nothing was clamped down to 99.
    assert.equal(result.ok, false);
    assert.ok(!("request" in result));
    if (!result.ok) {
      assert.equal(result.reason, "QUANTITY_OVERFLOW");
      assert.equal(result.itemId, "tea");
    }
  });

  it("rejects a single line already over the maximum", () => {
    // Unreachable through the cart, which caps additions — but the builder
    // applies one uniform rule to whatever the outgoing line would become,
    // so a corrupt line cannot produce a request the server would reject.
    const result = buildOrderRequest(
      makeInput([makeCartLine({ itemId: "tea", quantity: 150 })]),
    );

    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, "QUANTITY_OVERFLOW");
  });
});

describe("buildOrderRequest — line order", () => {
  it("preserves first-appearance order across a fold", () => {
    const request = build([
      makeCartLine({ itemId: "a", quantity: 1, unitPrice: 100 }),
      makeCartLine({ itemId: "b", quantity: 1 }),
      makeCartLine({ itemId: "a", quantity: 2, unitPrice: 200 }),
      makeCartLine({ itemId: "c", quantity: 1 }),
    ]);

    assert.deepEqual(
      request.lines.map((line) => line.itemId),
      ["a", "b", "c"],
    );
    assert.equal(request.lines[0].quantity, 3);
  });

  it("does not sort lines", () => {
    const request = build([
      makeCartLine({ itemId: "zebra" }),
      makeCartLine({ itemId: "apple" }),
    ]);

    assert.deepEqual(
      request.lines.map((line) => line.itemId),
      ["zebra", "apple"],
    );
  });

  it("returns no lines for an empty cart", () => {
    // Empty is not the builder's error to raise — the UI gates it and the
    // server answers EMPTY_ORDER.
    const request = build([]);

    assert.deepEqual(request.lines, []);
  });
});

describe("buildOrderRequest — input immutability", () => {
  it("does not mutate the cart lines, their modifiers, or their optionIds", () => {
    const lines = [
      makeCartLine({
        itemId: "steak",
        quantity: 1,
        selectedModifiers: [
          { groupId: "extras", optionIds: ["salad", "fries"] },
          { groupId: "doneness", optionIds: ["rare"] },
        ],
        comment: "  no salt  ",
        unitPrice: 8990,
      }),
      makeCartLine({
        itemId: "steak",
        quantity: 2,
        selectedModifiers: [
          { groupId: "doneness", optionIds: ["rare"] },
          { groupId: "extras", optionIds: ["fries", "salad"] },
        ],
        comment: "no salt",
        unitPrice: 9490,
      }),
    ];
    const snapshot = structuredClone(lines);

    buildOrderRequest(makeInput(lines));

    assert.deepEqual(lines, snapshot);
  });

  it("does not mutate the input on the overflow path", () => {
    const lines = [
      makeCartLine({ itemId: "tea", quantity: 60 }),
      makeCartLine({ itemId: "tea", quantity: 60 }),
    ];
    const snapshot = structuredClone(lines);

    buildOrderRequest(makeInput(lines));

    assert.deepEqual(lines, snapshot);
  });
});

describe("buildOrderRequest — server parser compatibility", () => {
  it("produces a request the Step 11A parser accepts", () => {
    // Pins the client builder to the server's strict exact-key contract
    // using the real parser, so a drift in either one fails here rather
    // than as a 400 in production.
    const request = build(
      [
        makeCartLine({
          itemId: "steak",
          quantity: 2,
          selectedModifiers: [
            { groupId: "extras", optionIds: ["salad", "fries"] },
            { groupId: "doneness", optionIds: ["rare"] },
          ],
          comment: "  no salt  ",
          unitPrice: 8990,
        }),
        makeCartLine({ itemId: "tea", quantity: 1, comment: "   " }),
      ],
      { expectedSubtotal: 18_980 },
    );

    const parsed = parseOrderRequest(request);

    if (!parsed.ok) {
      throw new Error(`the parser rejected the request: ${parsed.code}`);
    }
    assert.deepEqual(parsed.request, request);
  });

  it("produces a maximum-quantity request the parser still accepts", () => {
    const request = build([
      makeCartLine({ itemId: "tea", quantity: 50 }),
      makeCartLine({ itemId: "tea", quantity: 49 }),
    ]);

    assert.equal(parseOrderRequest(request).ok, true);
  });
});
