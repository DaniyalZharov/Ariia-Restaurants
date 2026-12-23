import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { CartLine } from "@/lib/cart/types";
import { buildPriceReview } from "./build-price-review";
import type { ValidatedOrderDraft, ValidatedOrderLine } from "./types";

/**
 * Synthetic cart lines and drafts only. The helper never reads menu data, so
 * coupling these to real content would add brittleness without coverage.
 */

let keyCounter = 0;

function cartLine(overrides: Partial<CartLine> & { itemId: string }): CartLine {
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

function draftLine(
  overrides: Partial<ValidatedOrderLine> & { itemId: string },
): ValidatedOrderLine {
  const quantity = overrides.quantity ?? 1;
  const unitPrice = overrides.unitPrice ?? 1000;
  return {
    key: `draft-key-${overrides.itemId}`,
    quantity,
    selectedModifiers: [],
    unitPrice,
    lineTotal: unitPrice * quantity,
    ...overrides,
  };
}

function draft(lines: ValidatedOrderLine[]): ValidatedOrderDraft {
  return {
    restaurantId: "rst_test",
    restaurantSlug: "test-bistro",
    currency: "KZT",
    table: { tableCode: "12", startedAt: 1_700_000_000_000 },
    lines,
    subtotal: lines.reduce((total, line) => total + line.lineTotal, 0),
  };
}

describe("buildPriceReview — matched comparison", () => {
  it("reports one changed line", () => {
    const review = buildPriceReview({
      lines: [cartLine({ itemId: "tea", quantity: 2, unitPrice: 1000 })],
      draft: draft([draftLine({ itemId: "tea", quantity: 2, unitPrice: 1200 })]),
      previousSubtotal: 2000,
    });

    assert.equal(review.isPartial, false);
    assert.equal(review.previousSubtotal, 2000);
    assert.equal(review.nextSubtotal, 2400);
    assert.equal(review.changedLines.length, 1);
    assert.equal(review.changedLines[0].itemId, "tea");
    assert.equal(review.changedLines[0].quantity, 2);
    assert.equal(review.changedLines[0].previousLineTotal, 2000);
    assert.equal(review.changedLines[0].nextLineTotal, 2400);
  });

  it("excludes a line whose total did not move", () => {
    const review = buildPriceReview({
      lines: [
        cartLine({ itemId: "tea", quantity: 2, unitPrice: 1000 }),
        cartLine({ itemId: "soup", quantity: 1, unitPrice: 2000 }),
      ],
      draft: draft([
        draftLine({ itemId: "tea", quantity: 2, unitPrice: 1200 }),
        draftLine({ itemId: "soup", quantity: 1, unitPrice: 2000 }),
      ]),
      previousSubtotal: 4000,
    });

    assert.equal(review.isPartial, false);
    assert.equal(review.changedLines.length, 1);
    assert.equal(review.changedLines[0].itemId, "tea");
  });

  it("reports an unchanged order as matched with no changed lines", () => {
    // Distinct from isPartial: the comparison succeeded, nothing moved. The
    // UI must be able to tell these apart.
    const review = buildPriceReview({
      lines: [cartLine({ itemId: "tea", quantity: 1, unitPrice: 1000 })],
      draft: draft([draftLine({ itemId: "tea", quantity: 1, unitPrice: 1000 })]),
      previousSubtotal: 1000,
    });

    assert.equal(review.isPartial, false);
    assert.deepEqual(review.changedLines, []);
  });

  it("reports several changed lines", () => {
    const review = buildPriceReview({
      lines: [
        cartLine({ itemId: "tea", quantity: 1, unitPrice: 1000 }),
        cartLine({ itemId: "soup", quantity: 1, unitPrice: 2000 }),
      ],
      draft: draft([
        draftLine({ itemId: "tea", quantity: 1, unitPrice: 1100 }),
        draftLine({ itemId: "soup", quantity: 1, unitPrice: 2500 }),
      ]),
      previousSubtotal: 3000,
    });

    assert.equal(review.isPartial, false);
    assert.equal(review.changedLines.length, 2);
    assert.equal(review.nextSubtotal, 3600);
  });

  it("follows cart first-appearance order, not draft order", () => {
    const review = buildPriceReview({
      lines: [
        cartLine({ itemId: "a", quantity: 1, unitPrice: 100 }),
        cartLine({ itemId: "b", quantity: 1, unitPrice: 200 }),
        cartLine({ itemId: "a", quantity: 1, unitPrice: 100 }),
      ],
      // Deliberately the other way round.
      draft: draft([
        draftLine({ itemId: "b", quantity: 1, unitPrice: 250 }),
        draftLine({ itemId: "a", quantity: 2, unitPrice: 150 }),
      ]),
      previousSubtotal: 400,
    });

    assert.equal(review.isPartial, false);
    assert.deepEqual(
      review.changedLines.map((line) => line.itemId),
      ["a", "b"],
    );
  });
});

describe("buildPriceReview — mixed historical prices", () => {
  it("sums captured totals for one configuration split across prices", () => {
    // The case that makes a unit-price comparison impossible: the same
    // configuration sits in the cart at two different captured prices,
    // because CartLine.key includes unitPrice. 1 x 8990 + 2 x 9490 = 27 970,
    // and there is no honest single "old unit price".
    const review = buildPriceReview({
      lines: [
        cartLine({ itemId: "steak", quantity: 1, unitPrice: 8990 }),
        cartLine({ itemId: "steak", quantity: 2, unitPrice: 9490 }),
      ],
      draft: draft([
        draftLine({ itemId: "steak", quantity: 3, unitPrice: 9990 }),
      ]),
      previousSubtotal: 27_970,
    });

    assert.equal(review.isPartial, false);
    assert.equal(review.changedLines.length, 1);
    assert.equal(review.changedLines[0].previousLineTotal, 27_970);
    assert.equal(review.changedLines[0].nextLineTotal, 29_970);
    assert.equal(review.changedLines[0].quantity, 3);
  });

  it("folds mixed-price lines even when the folded total is unchanged", () => {
    // 1 x 1000 + 1 x 3000 = 4000, and the server prices 2 x 2000 = 4000.
    // Nothing to report, and certainly not a partial result.
    const review = buildPriceReview({
      lines: [
        cartLine({ itemId: "tea", quantity: 1, unitPrice: 1000 }),
        cartLine({ itemId: "tea", quantity: 1, unitPrice: 3000 }),
      ],
      draft: draft([draftLine({ itemId: "tea", quantity: 2, unitPrice: 2000 })]),
      previousSubtotal: 4000,
    });

    assert.equal(review.isPartial, false);
    assert.deepEqual(review.changedLines, []);
  });
});

describe("buildPriceReview — identity matching", () => {
  it("matches across differing modifier ordering", () => {
    const review = buildPriceReview({
      lines: [
        cartLine({
          itemId: "steak",
          quantity: 1,
          unitPrice: 5000,
          selectedModifiers: [
            { groupId: "extras", optionIds: ["salad", "fries"] },
            { groupId: "doneness", optionIds: ["rare"] },
          ],
        }),
      ],
      draft: draft([
        draftLine({
          itemId: "steak",
          quantity: 1,
          unitPrice: 5500,
          selectedModifiers: [
            { groupId: "doneness", optionIds: ["rare"] },
            { groupId: "extras", optionIds: ["fries", "salad"] },
          ],
        }),
      ]),
      previousSubtotal: 5000,
    });

    assert.equal(review.isPartial, false);
    assert.equal(review.changedLines.length, 1);
  });

  it("matches across comment whitespace", () => {
    const review = buildPriceReview({
      lines: [
        cartLine({
          itemId: "tea",
          quantity: 1,
          unitPrice: 1000,
          comment: "  plain  ",
        }),
      ],
      draft: draft([
        draftLine({ itemId: "tea", quantity: 1, unitPrice: 1200, comment: "plain" }),
      ]),
      previousSubtotal: 1000,
    });

    assert.equal(review.isPartial, false);
    assert.equal(review.changedLines[0].comment, "plain");
  });

  it("keeps two configurations of one item separate", () => {
    const review = buildPriceReview({
      lines: [
        cartLine({
          itemId: "steak",
          quantity: 1,
          unitPrice: 5000,
          selectedModifiers: [{ groupId: "doneness", optionIds: ["rare"] }],
        }),
        cartLine({
          itemId: "steak",
          quantity: 1,
          unitPrice: 5000,
          selectedModifiers: [{ groupId: "doneness", optionIds: ["well"] }],
        }),
      ],
      draft: draft([
        draftLine({
          itemId: "steak",
          quantity: 1,
          unitPrice: 5500,
          selectedModifiers: [{ groupId: "doneness", optionIds: ["rare"] }],
        }),
        draftLine({
          itemId: "steak",
          quantity: 1,
          unitPrice: 5000,
          selectedModifiers: [{ groupId: "doneness", optionIds: ["well"] }],
        }),
      ]),
      previousSubtotal: 10_000,
    });

    assert.equal(review.isPartial, false);
    // Only the rare one moved, and it is identifiable by its modifiers.
    assert.equal(review.changedLines.length, 1);
    assert.deepEqual(review.changedLines[0].selectedModifiers, [
      { groupId: "doneness", optionIds: ["rare"] },
    ]);
  });

  it("keeps configurations differing only by comment separate", () => {
    const review = buildPriceReview({
      lines: [
        cartLine({ itemId: "tea", quantity: 1, unitPrice: 1000, comment: "hot" }),
        cartLine({ itemId: "tea", quantity: 1, unitPrice: 1000, comment: "iced" }),
      ],
      draft: draft([
        draftLine({ itemId: "tea", quantity: 1, unitPrice: 1200, comment: "hot" }),
        draftLine({ itemId: "tea", quantity: 1, unitPrice: 1000, comment: "iced" }),
      ]),
      previousSubtotal: 2000,
    });

    assert.equal(review.isPartial, false);
    assert.equal(review.changedLines.length, 1);
    assert.equal(review.changedLines[0].comment, "hot");
  });
});

describe("buildPriceReview — totals-only fallback", () => {
  it("degrades when a draft line has no cart configuration", () => {
    const review = buildPriceReview({
      lines: [cartLine({ itemId: "tea", quantity: 1, unitPrice: 1000 })],
      draft: draft([draftLine({ itemId: "ghost", quantity: 1, unitPrice: 1200 })]),
      previousSubtotal: 1000,
    });

    assert.equal(review.isPartial, true);
    assert.deepEqual(review.changedLines, []);
    assert.equal(review.previousSubtotal, 1000);
    assert.equal(review.nextSubtotal, 1200);
  });

  it("degrades when a cart configuration has no draft line", () => {
    const review = buildPriceReview({
      lines: [
        cartLine({ itemId: "tea", quantity: 1, unitPrice: 1000 }),
        cartLine({ itemId: "soup", quantity: 1, unitPrice: 2000 }),
      ],
      draft: draft([draftLine({ itemId: "tea", quantity: 1, unitPrice: 1200 })]),
      previousSubtotal: 3000,
    });

    assert.equal(review.isPartial, true);
    assert.deepEqual(review.changedLines, []);
  });

  it("degrades on a quantity mismatch", () => {
    // Identity excludes quantity, so these pair up — but comparing totals
    // across different quantities would read as a price change that is not
    // one.
    const review = buildPriceReview({
      lines: [cartLine({ itemId: "tea", quantity: 2, unitPrice: 1000 })],
      draft: draft([draftLine({ itemId: "tea", quantity: 3, unitPrice: 1000 })]),
      previousSubtotal: 2000,
    });

    assert.equal(review.isPartial, true);
    assert.deepEqual(review.changedLines, []);
    assert.equal(review.nextSubtotal, 3000);
  });

  it("degrades when the cart does not add up to the submitted subtotal", () => {
    // Means `lines` is not the cart that produced this draft, so the
    // old-vs-new framing would be misleading.
    const review = buildPriceReview({
      lines: [cartLine({ itemId: "tea", quantity: 1, unitPrice: 1000 })],
      draft: draft([draftLine({ itemId: "tea", quantity: 1, unitPrice: 1200 })]),
      previousSubtotal: 9999,
    });

    assert.equal(review.isPartial, true);
    assert.deepEqual(review.changedLines, []);
    assert.equal(review.previousSubtotal, 9999);
    assert.equal(review.nextSubtotal, 1200);
  });

  it("degrades when the draft repeats a configuration", () => {
    const review = buildPriceReview({
      lines: [cartLine({ itemId: "tea", quantity: 2, unitPrice: 1000 })],
      draft: draft([
        draftLine({ itemId: "tea", quantity: 1, unitPrice: 1200 }),
        draftLine({ itemId: "tea", quantity: 1, unitPrice: 1200 }),
      ]),
      previousSubtotal: 2000,
    });

    assert.equal(review.isPartial, true);
    assert.deepEqual(review.changedLines, []);
  });

  it("always reports real totals even when partial", () => {
    const review = buildPriceReview({
      lines: [],
      draft: draft([draftLine({ itemId: "tea", quantity: 1, unitPrice: 1200 })]),
      previousSubtotal: 0,
    });

    assert.equal(review.isPartial, true);
    assert.equal(review.previousSubtotal, 0);
    assert.equal(review.nextSubtotal, 1200);
  });
});

describe("buildPriceReview — purity", () => {
  it("mutates neither the cart lines nor the draft", () => {
    const lines = [
      cartLine({
        itemId: "steak",
        quantity: 1,
        unitPrice: 8990,
        selectedModifiers: [
          { groupId: "extras", optionIds: ["salad", "fries"] },
          { groupId: "doneness", optionIds: ["rare"] },
        ],
        comment: "  no salt  ",
      }),
      cartLine({
        itemId: "steak",
        quantity: 2,
        unitPrice: 9490,
        selectedModifiers: [
          { groupId: "doneness", optionIds: ["rare"] },
          { groupId: "extras", optionIds: ["fries", "salad"] },
        ],
        comment: "no salt",
      }),
    ];
    const incoming = draft([
      draftLine({
        itemId: "steak",
        quantity: 3,
        unitPrice: 9990,
        selectedModifiers: [
          { groupId: "doneness", optionIds: ["rare"] },
          { groupId: "extras", optionIds: ["fries", "salad"] },
        ],
        comment: "no salt",
      }),
    ]);

    const linesSnapshot = structuredClone(lines);
    const draftSnapshot = structuredClone(incoming);

    buildPriceReview({ lines, draft: incoming, previousSubtotal: 27_970 });

    assert.deepEqual(lines, linesSnapshot);
    assert.deepEqual(incoming, draftSnapshot);
  });
});
