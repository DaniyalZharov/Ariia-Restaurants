import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { MenuItem, Restaurant } from "@/lib/domain/types";
import { MAX_CART_LINE_QUANTITY } from "@/lib/cart/types";
import { TABLE_SESSION_TTL_MS } from "@/lib/session/table-session";
import {
  CLOCK_SKEW_TOLERANCE_MS,
  MAX_ORDER_COMMENT_LENGTH,
  MAX_ORDER_IDEMPOTENCY_KEY_LENGTH,
  MAX_ORDER_LINES,
  MAX_ORDER_TABLE_CODE_LENGTH,
  MIN_ORDER_IDEMPOTENCY_KEY_LENGTH,
} from "./constants";
import {
  parseOrderRequest,
  validateOrder,
  type OrderValidationContext,
} from "./validate-order";
import type {
  OrderRequest,
  OrderValidationResult,
  ValidatedOrderDraft,
} from "./types";

/**
 * Synthetic fixtures throughout — never the Ariia menu. Trust-boundary
 * tests must not break when someone edits a dish price, and the real
 * fixture cannot exercise the cases that matter most here anyway: it has no
 * negative priceDelta and only one multi-select group.
 */

const RESTAURANT_ID = "rst_test";
const RESTAURANT_SLUG = "test-bistro";
const MINUTE = 60_000;

// Deliberately a fixed instant in the past. Every "valid session" test
// below would fail with INVALID_TABLE_SESSION if the validator read the
// real clock instead of the injected `now`, so the whole suite doubles as
// proof that it never calls Date.now().
const NOW = 1_700_000_000_000;

function text(value: string) {
  return { en: value, ru: value, kk: value };
}

const restaurant: Restaurant = {
  id: RESTAURANT_ID,
  slug: RESTAURANT_SLUG,
  name: "Test Bistro",
  subtitle: text("Fixture"),
  logoUrl: "/test/logo.svg",
  currency: "KZT",
  defaultLocale: "ru",
  supportedLocales: ["ru", "kk"],
  colorScheme: "dark",
  theme: {},
  serviceRequestsEnabled: true,
};

function makeItem(overrides: Partial<MenuItem> & { id: string }): MenuItem {
  return {
    restaurantId: RESTAURANT_ID,
    categoryId: "cat_test",
    slug: overrides.id,
    name: text(overrides.id),
    description: text(overrides.id),
    price: 1000,
    media: { posterUrl: "/test/poster.jpg" },
    badges: [],
    isActive: true,
    isAvailable: true,
    sortOrder: 10,
    ...overrides,
  };
}

const MENU: MenuItem[] = [
  makeItem({ id: "tea", price: 1000 }),

  // One required single-choice group, with a default.
  makeItem({
    id: "soup",
    price: 2000,
    modifierGroups: [
      {
        id: "size",
        name: text("Size"),
        minSelections: 1,
        maxSelections: 1,
        options: [
          { id: "small", name: text("Small"), priceDelta: 0, isDefault: true },
          { id: "large", name: text("Large"), priceDelta: 500 },
        ],
      },
    ],
  }),

  // Required with NO default, optional single-choice, and a multi-select
  // with a binding max — mirrors the three real shapes.
  makeItem({
    id: "steak",
    price: 5000,
    modifierGroups: [
      {
        id: "doneness",
        name: text("Doneness"),
        minSelections: 1,
        maxSelections: 1,
        options: [
          { id: "rare", name: text("Rare"), priceDelta: 0 },
          { id: "well", name: text("Well done"), priceDelta: 0 },
        ],
      },
      {
        id: "sauce",
        name: text("Sauce"),
        minSelections: 0,
        maxSelections: 1,
        options: [
          { id: "pepper", name: text("Pepper"), priceDelta: 0 },
          { id: "truffle", name: text("Truffle"), priceDelta: 700 },
        ],
      },
      {
        id: "extras",
        name: text("Extras"),
        minSelections: 0,
        maxSelections: 2,
        options: [
          { id: "fries", name: text("Fries"), priceDelta: 400 },
          { id: "salad", name: text("Salad"), priceDelta: 300 },
          { id: "egg", name: text("Egg"), priceDelta: 200 },
        ],
      },
    ],
  }),

  makeItem({ id: "retired", isActive: false }),
  makeItem({ id: "sold-out", isAvailable: false }),
  makeItem({ id: "other-tenant", restaurantId: "rst_other" }),

  // Trusted-but-broken server data: a signed priceDelta large enough to
  // drive the unit price below zero.
  makeItem({
    id: "broken-price",
    price: 100,
    modifierGroups: [
      {
        id: "discount",
        name: text("Discount"),
        minSelections: 1,
        maxSelections: 1,
        options: [{ id: "huge", name: text("Huge"), priceDelta: -200 }],
      },
    ],
  }),

  makeItem({ id: "fractional-price", price: 100.5 }),
];

function makeContext(
  overrides: Partial<OrderValidationContext> = {},
): OrderValidationContext {
  const items = new Map(MENU.map((item) => [item.id, item]));
  return {
    restaurant,
    findItem: (itemId: string) => items.get(itemId),
    now: NOW,
    ...overrides,
  };
}

type Raw = Record<string, unknown>;

function rawLine(overrides: Raw = {}): Raw {
  return { itemId: "tea", quantity: 1, selectedModifiers: [], ...overrides };
}

const VALID_KEY = "aBcD1234-_wxyz5678";

function rawRequest(overrides: Raw = {}): Raw {
  return {
    restaurantSlug: RESTAURANT_SLUG,
    idempotencyKey: VALID_KEY,
    table: { tableCode: "12", startedAt: NOW - MINUTE },
    expectedSubtotal: 1000,
    lines: [rawLine()],
    ...overrides,
  };
}

function parsed(raw: unknown): OrderRequest {
  const result = parseOrderRequest(raw);
  if (!result.ok) {
    throw new Error(`expected the request to parse, got ${result.code}`);
  }
  return result.request;
}

function rejectsParse(raw: unknown): void {
  const result = parseOrderRequest(raw);
  if (result.ok) {
    throw new Error("expected INVALID_REQUEST, but the request parsed");
  }
  assert.equal(result.code, "INVALID_REQUEST");
}

function validate(
  raw: unknown,
  context: OrderValidationContext = makeContext(),
): OrderValidationResult {
  return validateOrder(parsed(raw), context);
}

function expectCode(result: OrderValidationResult, code: string): void {
  if (result.ok) {
    throw new Error(`expected ${code}, got a valid draft`);
  }
  assert.equal(result.code, code);
}

function expectDraft(result: OrderValidationResult): ValidatedOrderDraft {
  if (!result.ok) {
    throw new Error(`expected a valid draft, got ${result.code}`);
  }
  return result.draft;
}

function expectPriceChanged(
  result: OrderValidationResult,
): ValidatedOrderDraft {
  if (result.ok) {
    throw new Error("expected PRICE_CHANGED, got a valid draft");
  }
  if (result.code !== "PRICE_CHANGED") {
    throw new Error(`expected PRICE_CHANGED, got ${result.code}`);
  }
  return result.draft;
}

// ---------------------------------------------------------------------------

describe("Step 11A contract constants", () => {
  // Catch changes to the published limits even when tests use the constants.
  it("pins Step 11A contract constants", () => {
    assert.equal(MAX_ORDER_LINES, 50);
    assert.equal(MAX_ORDER_COMMENT_LENGTH, 250);
    assert.equal(MAX_ORDER_TABLE_CODE_LENGTH, 64);
    assert.equal(CLOCK_SKEW_TOLERANCE_MS, 5 * 60 * 1000);
  });
});

describe("parseOrderRequest — accepted", () => {
  it("parses a well-formed request", () => {
    const request = parsed(rawRequest());
    assert.equal(request.restaurantSlug, RESTAURANT_SLUG);
    assert.equal(request.table.tableCode, "12");
    assert.equal(request.table.startedAt, NOW - MINUTE);
    assert.equal(request.expectedSubtotal, 1000);
    assert.equal(request.lines.length, 1);
    assert.deepEqual(request.lines[0], {
      itemId: "tea",
      quantity: 1,
      selectedModifiers: [],
    });
  });

  it("trims every identifier string", () => {
    const request = parsed(
      rawRequest({
        restaurantSlug: `  ${RESTAURANT_SLUG}  `,
        table: { tableCode: "  12  ", startedAt: NOW },
        lines: [
          rawLine({
            itemId: "  steak  ",
            selectedModifiers: [
              { groupId: "  doneness  ", optionIds: ["  rare  "] },
            ],
          }),
        ],
      }),
    );
    assert.equal(request.restaurantSlug, RESTAURANT_SLUG);
    assert.equal(request.table.tableCode, "12");
    assert.equal(request.lines[0].itemId, "steak");
    assert.deepEqual(request.lines[0].selectedModifiers, [
      { groupId: "doneness", optionIds: ["rare"] },
    ]);
  });

  it("accepts a table code of exactly the maximum length", () => {
    const tableCode = "t".repeat(MAX_ORDER_TABLE_CODE_LENGTH);
    const request = parsed(
      rawRequest({ table: { tableCode, startedAt: NOW } }),
    );
    assert.equal(request.table.tableCode, tableCode);
  });

  it("accepts a quantity of exactly the maximum", () => {
    const request = parsed(
      rawRequest({
        lines: [rawLine({ quantity: MAX_CART_LINE_QUANTITY })],
      }),
    );
    assert.equal(request.lines[0].quantity, MAX_CART_LINE_QUANTITY);
  });

  it("accepts expectedSubtotal of zero", () => {
    assert.equal(parsed(rawRequest({ expectedSubtotal: 0 })).expectedSubtotal, 0);
  });
});

describe("parseOrderRequest — structural rejection", () => {
  it("rejects a non-object", () => {
    rejectsParse(null);
    rejectsParse("{}");
    rejectsParse(42);
    rejectsParse([]);
  });

  it("rejects a missing restaurantSlug", () => {
    const raw = rawRequest();
    delete raw.restaurantSlug;
    rejectsParse(raw);
  });

  it("rejects a non-string restaurantSlug", () => {
    rejectsParse(rawRequest({ restaurantSlug: 7 }));
  });

  it("rejects a whitespace-only restaurantSlug", () => {
    rejectsParse(rawRequest({ restaurantSlug: "   " }));
  });

  it("rejects an extra top-level property", () => {
    rejectsParse(rawRequest({ note: "hello" }));
  });

  it("rejects a non-object table", () => {
    rejectsParse(rawRequest({ table: "12" }));
  });

  it("rejects an extra table property", () => {
    rejectsParse(
      rawRequest({ table: { tableCode: "12", startedAt: NOW, floor: 2 } }),
    );
  });

  it("rejects a missing table property", () => {
    rejectsParse(rawRequest({ table: { startedAt: NOW } }));
  });

  it("rejects an empty tableCode", () => {
    rejectsParse(rawRequest({ table: { tableCode: "", startedAt: NOW } }));
    rejectsParse(rawRequest({ table: { tableCode: "   ", startedAt: NOW } }));
  });

  it("rejects an oversized tableCode", () => {
    rejectsParse(
      rawRequest({
        table: {
          tableCode: "t".repeat(MAX_ORDER_TABLE_CODE_LENGTH + 1),
          startedAt: NOW,
        },
      }),
    );
  });

  it("rejects a non-number startedAt", () => {
    rejectsParse(rawRequest({ table: { tableCode: "12", startedAt: "123" } }));
  });

  it("rejects a non-finite startedAt", () => {
    rejectsParse(rawRequest({ table: { tableCode: "12", startedAt: NaN } }));
    rejectsParse(
      rawRequest({ table: { tableCode: "12", startedAt: Infinity } }),
    );
  });

  it("rejects a fractional startedAt", () => {
    rejectsParse(
      rawRequest({ table: { tableCode: "12", startedAt: NOW + 0.5 } }),
    );
  });

  it("rejects lines that are not an array", () => {
    rejectsParse(rawRequest({ lines: {} }));
    rejectsParse(rawRequest({ lines: null }));
  });

  it("rejects a non-object line", () => {
    rejectsParse(rawRequest({ lines: ["tea"] }));
  });

  it("rejects an extra line property", () => {
    rejectsParse(rawRequest({ lines: [rawLine({ note: "x" })] }));
  });

  it("rejects an empty itemId", () => {
    rejectsParse(rawRequest({ lines: [rawLine({ itemId: "   " })] }));
  });

  it("rejects a missing selectedModifiers", () => {
    const line = rawLine();
    delete line.selectedModifiers;
    rejectsParse(rawRequest({ lines: [line] }));
  });

  it("rejects selectedModifiers that are not an array", () => {
    rejectsParse(rawRequest({ lines: [rawLine({ selectedModifiers: {} })] }));
  });

  it("rejects a non-object modifier entry", () => {
    rejectsParse(
      rawRequest({ lines: [rawLine({ selectedModifiers: ["size"] })] }),
    );
  });

  it("rejects an extra modifier-entry property", () => {
    rejectsParse(
      rawRequest({
        lines: [
          rawLine({
            selectedModifiers: [
              { groupId: "size", optionIds: ["small"], priceDelta: 0 },
            ],
          }),
        ],
      }),
    );
  });

  it("rejects an empty groupId", () => {
    rejectsParse(
      rawRequest({
        lines: [rawLine({ selectedModifiers: [{ groupId: " ", optionIds: [] }] })],
      }),
    );
  });

  it("rejects optionIds that are not an array", () => {
    rejectsParse(
      rawRequest({
        lines: [
          rawLine({ selectedModifiers: [{ groupId: "size", optionIds: "small" }] }),
        ],
      }),
    );
  });

  it("rejects an empty or non-string optionId", () => {
    rejectsParse(
      rawRequest({
        lines: [
          rawLine({ selectedModifiers: [{ groupId: "size", optionIds: ["  "] }] }),
        ],
      }),
    );
    rejectsParse(
      rawRequest({
        lines: [
          rawLine({ selectedModifiers: [{ groupId: "size", optionIds: [7] }] }),
        ],
      }),
    );
  });

  it("rejects quantity below one", () => {
    rejectsParse(rawRequest({ lines: [rawLine({ quantity: 0 })] }));
    rejectsParse(rawRequest({ lines: [rawLine({ quantity: -1 })] }));
  });

  it("rejects quantity above the cart maximum", () => {
    rejectsParse(
      rawRequest({
        lines: [rawLine({ quantity: MAX_CART_LINE_QUANTITY + 1 })],
      }),
    );
  });

  it("rejects a fractional or non-number quantity", () => {
    rejectsParse(rawRequest({ lines: [rawLine({ quantity: 1.5 })] }));
    rejectsParse(rawRequest({ lines: [rawLine({ quantity: "2" })] }));
  });

  it("rejects a missing expectedSubtotal", () => {
    const raw = rawRequest();
    delete raw.expectedSubtotal;
    rejectsParse(raw);
  });

  it("rejects a non-number expectedSubtotal", () => {
    rejectsParse(rawRequest({ expectedSubtotal: "1000" }));
  });

  it("rejects a fractional expectedSubtotal", () => {
    rejectsParse(rawRequest({ expectedSubtotal: 1000.5 }));
  });

  it("rejects a negative expectedSubtotal", () => {
    rejectsParse(rawRequest({ expectedSubtotal: -1 }));
  });

  it("rejects a non-finite expectedSubtotal", () => {
    rejectsParse(rawRequest({ expectedSubtotal: NaN }));
    rejectsParse(rawRequest({ expectedSubtotal: Infinity }));
  });
});

describe("parseOrderRequest — injected trust-sensitive fields", () => {
  it("rejects an injected line unitPrice", () => {
    rejectsParse(rawRequest({ lines: [rawLine({ unitPrice: 1 })] }));
  });

  it("rejects an injected line key", () => {
    rejectsParse(rawRequest({ lines: [rawLine({ key: "forged" })] }));
  });

  it("rejects an injected line lineTotal", () => {
    rejectsParse(rawRequest({ lines: [rawLine({ lineTotal: 1 })] }));
  });

  it("rejects an injected line restaurantId", () => {
    rejectsParse(rawRequest({ lines: [rawLine({ restaurantId: "rst_x" })] }));
  });

  it("rejects an injected top-level restaurantId", () => {
    rejectsParse(rawRequest({ restaurantId: RESTAURANT_ID }));
  });

  it("rejects an injected top-level subtotal", () => {
    rejectsParse(rawRequest({ subtotal: 1 }));
  });

  it("rejects injected localized labels", () => {
    rejectsParse(rawRequest({ lines: [rawLine({ name: "Tea" })] }));
  });
});

describe("comment validation and normalization", () => {
  it("rejects a non-string comment", () => {
    rejectsParse(rawRequest({ lines: [rawLine({ comment: 7 })] }));
    rejectsParse(rawRequest({ lines: [rawLine({ comment: null })] }));
  });

  it("rejects a raw comment one character over the maximum", () => {
    rejectsParse(
      rawRequest({
        lines: [
          rawLine({ comment: "c".repeat(MAX_ORDER_COMMENT_LENGTH + 1) }),
        ],
      }),
    );
  });

  it("measures the raw comment BEFORE trimming", () => {
    // 246 real characters plus 10 surrounding spaces: 256 raw, 246 trimmed.
    // Trimming first would have let this through.
    const padded = `${" ".repeat(5)}${"c".repeat(246)}${" ".repeat(5)}`;
    assert.equal(padded.length, 256);
    assert.equal(padded.trim().length, 246);
    rejectsParse(rawRequest({ lines: [rawLine({ comment: padded })] }));
  });

  it("accepts a raw comment of exactly the maximum length", () => {
    const comment = "c".repeat(MAX_ORDER_COMMENT_LENGTH);
    const request = parsed(rawRequest({ lines: [rawLine({ comment })] }));
    assert.equal(request.lines[0].comment, comment);
  });

  it("drops a whitespace-only comment entirely", () => {
    const request = parsed(rawRequest({ lines: [rawLine({ comment: "   " })] }));
    assert.equal(request.lines[0].comment, undefined);
    assert.ok(!("comment" in request.lines[0]));
  });

  it("trims outer whitespace only", () => {
    const request = parsed(
      rawRequest({ lines: [rawLine({ comment: "  no onions  " })] }),
    );
    assert.equal(request.lines[0].comment, "no onions");
  });

  it("preserves internal whitespace and newlines", () => {
    const comment = "no  onions\nextra   hot";
    const request = parsed(
      rawRequest({ lines: [rawLine({ comment: `  ${comment}  ` })] }),
    );
    assert.equal(request.lines[0].comment, comment);
  });

  it("carries the normalized comment into the canonical draft", () => {
    const draft = expectDraft(
      validate(
        rawRequest({ lines: [rawLine({ comment: "  no onions  " })] }),
      ),
    );
    assert.equal(draft.lines[0].comment, "no onions");
  });

  it("leaves a whitespace-only comment absent from the canonical draft", () => {
    const draft = expectDraft(
      validate(rawRequest({ lines: [rawLine({ comment: "   " })] })),
    );
    assert.ok(!("comment" in draft.lines[0]));
  });
});

describe("validateOrder — accepted orders", () => {
  it("validates a simple item", () => {
    const draft = expectDraft(validate(rawRequest()));
    assert.equal(draft.restaurantId, RESTAURANT_ID);
    assert.equal(draft.restaurantSlug, RESTAURANT_SLUG);
    assert.equal(draft.currency, "KZT");
    assert.deepEqual(draft.table, { tableCode: "12", startedAt: NOW - MINUTE });
    assert.equal(draft.subtotal, 1000);
    assert.equal(draft.lines.length, 1);
    assert.equal(draft.lines[0].unitPrice, 1000);
    assert.equal(draft.lines[0].lineTotal, 1000);
    assert.ok(draft.lines[0].key.length > 0);
  });

  it("validates a required modifier group", () => {
    const draft = expectDraft(
      validate(
        rawRequest({
          expectedSubtotal: 2500,
          lines: [
            rawLine({
              itemId: "soup",
              selectedModifiers: [{ groupId: "size", optionIds: ["large"] }],
            }),
          ],
        }),
      ),
    );
    assert.equal(draft.lines[0].unitPrice, 2500);
  });

  it("accepts an optional group omitted", () => {
    const draft = expectDraft(
      validate(
        rawRequest({
          expectedSubtotal: 5000,
          lines: [
            rawLine({
              itemId: "steak",
              selectedModifiers: [{ groupId: "doneness", optionIds: ["rare"] }],
            }),
          ],
        }),
      ),
    );
    assert.equal(draft.lines[0].unitPrice, 5000);
    assert.deepEqual(draft.lines[0].selectedModifiers, [
      { groupId: "doneness", optionIds: ["rare"] },
    ]);
  });

  it("accepts an optional group selected", () => {
    const draft = expectDraft(
      validate(
        rawRequest({
          expectedSubtotal: 5700,
          lines: [
            rawLine({
              itemId: "steak",
              selectedModifiers: [
                { groupId: "doneness", optionIds: ["rare"] },
                { groupId: "sauce", optionIds: ["truffle"] },
              ],
            }),
          ],
        }),
      ),
    );
    assert.equal(draft.lines[0].unitPrice, 5700);
  });

  it("accepts a multi-select group at its maximum", () => {
    const draft = expectDraft(
      validate(
        rawRequest({
          expectedSubtotal: 5700,
          lines: [
            rawLine({
              itemId: "steak",
              selectedModifiers: [
                { groupId: "doneness", optionIds: ["rare"] },
                { groupId: "extras", optionIds: ["fries", "salad"] },
              ],
            }),
          ],
        }),
      ),
    );
    assert.equal(draft.lines[0].unitPrice, 5700);
  });

  it("accepts an explicit empty selection for an optional group and canonicalizes it away", () => {
    const draft = expectDraft(
      validate(
        rawRequest({
          expectedSubtotal: 5000,
          lines: [
            rawLine({
              itemId: "steak",
              selectedModifiers: [
                { groupId: "doneness", optionIds: ["rare"] },
                { groupId: "sauce", optionIds: [] },
              ],
            }),
          ],
        }),
      ),
    );
    assert.deepEqual(draft.lines[0].selectedModifiers, [
      { groupId: "doneness", optionIds: ["rare"] },
    ]);
  });

  it("multiplies by quantity", () => {
    const draft = expectDraft(
      validate(
        rawRequest({
          expectedSubtotal: 3000,
          lines: [rawLine({ quantity: 3 })],
        }),
      ),
    );
    assert.equal(draft.lines[0].quantity, 3);
    assert.equal(draft.lines[0].unitPrice, 1000);
    assert.equal(draft.lines[0].lineTotal, 3000);
    assert.equal(draft.subtotal, 3000);
  });

  it("canonically sorts modifier groups and options", () => {
    const draft = expectDraft(
      validate(
        rawRequest({
          expectedSubtotal: 5700,
          lines: [
            rawLine({
              itemId: "steak",
              selectedModifiers: [
                { groupId: "extras", optionIds: ["salad", "fries"] },
                { groupId: "doneness", optionIds: ["rare"] },
              ],
            }),
          ],
        }),
      ),
    );
    assert.deepEqual(draft.lines[0].selectedModifiers, [
      { groupId: "doneness", optionIds: ["rare"] },
      { groupId: "extras", optionIds: ["fries", "salad"] },
    ]);
  });

  it("preserves request line order", () => {
    const draft = expectDraft(
      validate(
        rawRequest({
          expectedSubtotal: 1000 + 2000 + 5000,
          lines: [
            rawLine({ itemId: "tea" }),
            rawLine({
              itemId: "soup",
              selectedModifiers: [{ groupId: "size", optionIds: ["small"] }],
            }),
            rawLine({
              itemId: "steak",
              selectedModifiers: [{ groupId: "doneness", optionIds: ["rare"] }],
            }),
          ],
        }),
      ),
    );
    assert.deepEqual(
      draft.lines.map((line) => line.itemId),
      ["tea", "soup", "steak"],
    );
  });
});

describe("validateOrder — item validation", () => {
  it("rejects an unknown item", () => {
    expectCode(
      validate(rawRequest({ lines: [rawLine({ itemId: "ghost" })] })),
      "INVALID_ITEM",
    );
  });

  it("rejects an item belonging to another restaurant", () => {
    expectCode(
      validate(rawRequest({ lines: [rawLine({ itemId: "other-tenant" })] })),
      "INVALID_ITEM",
    );
  });

  it("rejects an inactive item", () => {
    expectCode(
      validate(rawRequest({ lines: [rawLine({ itemId: "retired" })] })),
      "INVALID_ITEM",
    );
  });

  it("rejects an unavailable item with its own code", () => {
    expectCode(
      validate(rawRequest({ lines: [rawLine({ itemId: "sold-out" })] })),
      "ITEM_UNAVAILABLE",
    );
  });

  it("rejects the whole order when only one line is bad", () => {
    expectCode(
      validate(
        rawRequest({
          expectedSubtotal: 2000,
          lines: [rawLine({ itemId: "tea" }), rawLine({ itemId: "sold-out" })],
        }),
      ),
      "ITEM_UNAVAILABLE",
    );
  });
});

describe("validateOrder — modifier validation", () => {
  function steakLines(selectedModifiers: unknown): Raw {
    return rawRequest({
      expectedSubtotal: 5000,
      lines: [rawLine({ itemId: "steak", selectedModifiers })],
    });
  }

  it("rejects an unknown group", () => {
    expectCode(
      validate(
        steakLines([
          { groupId: "doneness", optionIds: ["rare"] },
          { groupId: "ghost", optionIds: ["rare"] },
        ]),
      ),
      "INVALID_MODIFIERS",
    );
  });

  it("rejects a duplicate group", () => {
    expectCode(
      validate(
        steakLines([
          { groupId: "doneness", optionIds: ["rare"] },
          { groupId: "doneness", optionIds: ["well"] },
        ]),
      ),
      "INVALID_MODIFIERS",
    );
  });

  it("rejects an unknown option", () => {
    expectCode(
      validate(steakLines([{ groupId: "doneness", optionIds: ["burnt"] }])),
      "INVALID_MODIFIERS",
    );
  });

  it("rejects an option belonging to another group", () => {
    expectCode(
      validate(steakLines([{ groupId: "doneness", optionIds: ["truffle"] }])),
      "INVALID_MODIFIERS",
    );
  });

  it("rejects a duplicated option", () => {
    expectCode(
      validate(
        steakLines([
          { groupId: "doneness", optionIds: ["rare"] },
          { groupId: "extras", optionIds: ["fries", "fries"] },
        ]),
      ),
      "INVALID_MODIFIERS",
    );
  });

  it("rejects a selection below minSelections", () => {
    expectCode(
      validate(steakLines([{ groupId: "doneness", optionIds: [] }])),
      "INVALID_MODIFIERS",
    );
  });

  it("rejects a selection above maxSelections", () => {
    expectCode(
      validate(
        steakLines([
          { groupId: "doneness", optionIds: ["rare"] },
          { groupId: "extras", optionIds: ["fries", "salad", "egg"] },
        ]),
      ),
      "INVALID_MODIFIERS",
    );
  });

  it("rejects a required group omitted entirely", () => {
    expectCode(validate(steakLines([])), "INVALID_MODIFIERS");
  });

  it("rejects a required group omitted even when it has a default option", () => {
    // `soup`'s size group is required AND has isDefault: "small". The
    // server still refuses — a UI default is not authority for an absent
    // request, and defaults are never injected.
    expectCode(
      validate(
        rawRequest({
          expectedSubtotal: 2000,
          lines: [rawLine({ itemId: "soup", selectedModifiers: [] })],
        }),
      ),
      "INVALID_MODIFIERS",
    );
  });

  it("never injects a default option into a submitted group", () => {
    const draft = expectDraft(
      validate(
        rawRequest({
          expectedSubtotal: 5000,
          lines: [
            rawLine({
              itemId: "steak",
              selectedModifiers: [{ groupId: "doneness", optionIds: ["rare"] }],
            }),
          ],
        }),
      ),
    );
    // sauce and extras are optional and were not sent: they must be absent,
    // not filled in.
    assert.equal(draft.lines[0].selectedModifiers.length, 1);
    assert.equal(draft.lines[0].unitPrice, 5000);
  });
});

describe("validateOrder — authoritative pricing", () => {
  it("prices from current menu data, never from anything the client sent", () => {
    // The request carries no unitPrice at all (the parser would reject
    // one), so the only possible source for 5700 is the menu: 5000 base +
    // 700 truffle.
    const draft = expectDraft(
      validate(
        rawRequest({
          expectedSubtotal: 5700,
          lines: [
            rawLine({
              itemId: "steak",
              selectedModifiers: [
                { groupId: "doneness", optionIds: ["rare"] },
                { groupId: "sauce", optionIds: ["truffle"] },
              ],
            }),
          ],
        }),
      ),
    );
    assert.equal(draft.lines[0].unitPrice, 5700);
  });

  it("reflects a menu price change rather than a stale captured price", () => {
    const repriced = MENU.map((item) =>
      item.id === "tea" ? { ...item, price: 1400 } : item,
    );
    const items = new Map(repriced.map((item) => [item.id, item]));
    const draft = expectDraft(
      validate(
        rawRequest({ expectedSubtotal: 1400 }),
        makeContext({ findItem: (itemId: string) => items.get(itemId) }),
      ),
    );
    assert.equal(draft.lines[0].unitPrice, 1400);
  });

  it("sums line totals into the subtotal", () => {
    const draft = expectDraft(
      validate(
        rawRequest({
          expectedSubtotal: 2000 + 5400,
          lines: [
            rawLine({ itemId: "tea", quantity: 2 }),
            rawLine({
              itemId: "steak",
              selectedModifiers: [
                { groupId: "doneness", optionIds: ["well"] },
                { groupId: "extras", optionIds: ["fries"] },
              ],
            }),
          ],
        }),
      ),
    );
    assert.equal(draft.lines[0].lineTotal, 2000);
    assert.equal(draft.lines[1].unitPrice, 5400);
    assert.equal(draft.lines[1].lineTotal, 5400);
    assert.equal(draft.subtotal, 7400);
  });
});

describe("validateOrder — expectedSubtotal and PRICE_CHANGED", () => {
  it("accepts an exactly matching expectedSubtotal", () => {
    const draft = expectDraft(validate(rawRequest({ expectedSubtotal: 1000 })));
    assert.equal(draft.subtotal, 1000);
  });

  it("returns PRICE_CHANGED when the expected subtotal is stale", () => {
    const draft = expectPriceChanged(
      validate(rawRequest({ expectedSubtotal: 900 })),
    );
    assert.equal(draft.subtotal, 1000);
  });

  it("returns PRICE_CHANGED when the expected subtotal is too high", () => {
    const draft = expectPriceChanged(
      validate(rawRequest({ expectedSubtotal: 1100 })),
    );
    assert.equal(draft.subtotal, 1000);
  });

  it("returns a complete authoritative draft alongside PRICE_CHANGED", () => {
    const draft = expectPriceChanged(
      validate(
        rawRequest({
          expectedSubtotal: 1,
          lines: [
            rawLine({
              itemId: "steak",
              quantity: 2,
              comment: "  medium please  ",
              selectedModifiers: [
                { groupId: "extras", optionIds: ["salad", "fries"] },
                { groupId: "doneness", optionIds: ["rare"] },
              ],
            }),
          ],
        }),
      ),
    );
    assert.equal(draft.restaurantId, RESTAURANT_ID);
    assert.equal(draft.currency, "KZT");
    assert.equal(draft.lines.length, 1);
    assert.equal(draft.lines[0].unitPrice, 5700);
    assert.equal(draft.lines[0].lineTotal, 11400);
    assert.equal(draft.subtotal, 11400);
    assert.equal(draft.lines[0].comment, "medium please");
    assert.deepEqual(draft.lines[0].selectedModifiers, [
      { groupId: "doneness", optionIds: ["rare"] },
      { groupId: "extras", optionIds: ["fries", "salad"] },
    ]);
    assert.ok(draft.lines[0].key.length > 0);
  });

  it("carries no order identity — a draft is not an order", () => {
    const draft = expectDraft(validate(rawRequest()));
    assert.ok(!("orderId" in draft));
    assert.ok(!("acceptedAt" in draft));
    assert.ok(!("status" in draft));
  });
});

describe("validateOrder — duplicate canonical lines", () => {
  it("rejects two request lines with the same canonical configuration", () => {
    expectCode(
      validate(
        rawRequest({
          expectedSubtotal: 2000,
          lines: [rawLine({ itemId: "tea" }), rawLine({ itemId: "tea" })],
        }),
      ),
      "DUPLICATE_LINE",
    );
  });

  it("rejects duplicates that differ only in submitted modifier order", () => {
    const selections = [
      { groupId: "doneness", optionIds: ["rare"] },
      { groupId: "extras", optionIds: ["fries", "salad"] },
    ];
    const reversed = [
      { groupId: "extras", optionIds: ["salad", "fries"] },
      { groupId: "doneness", optionIds: ["rare"] },
    ];
    expectCode(
      validate(
        rawRequest({
          expectedSubtotal: 11400,
          lines: [
            rawLine({ itemId: "steak", selectedModifiers: selections }),
            rawLine({ itemId: "steak", selectedModifiers: reversed }),
          ],
        }),
      ),
      "DUPLICATE_LINE",
    );
  });

  it("does not merge duplicates into one line", () => {
    // Proof that the rejection is not a silent merge: a merged result would
    // have been a valid single line of quantity 2 and subtotal 2000.
    const result = validate(
      rawRequest({
        expectedSubtotal: 2000,
        lines: [rawLine({ itemId: "tea" }), rawLine({ itemId: "tea" })],
      }),
    );
    assert.equal(result.ok, false);
  });

  it("accepts two lines that differ by modifier selection", () => {
    const draft = expectDraft(
      validate(
        rawRequest({
          expectedSubtotal: 2000 + 2500,
          lines: [
            rawLine({
              itemId: "soup",
              selectedModifiers: [{ groupId: "size", optionIds: ["small"] }],
            }),
            rawLine({
              itemId: "soup",
              selectedModifiers: [{ groupId: "size", optionIds: ["large"] }],
            }),
          ],
        }),
      ),
    );
    assert.equal(draft.lines.length, 2);
    assert.equal(draft.subtotal, 4500);
  });

  it("accepts two lines that differ by normalized comment", () => {
    const draft = expectDraft(
      validate(
        rawRequest({
          expectedSubtotal: 2000,
          lines: [
            rawLine({ itemId: "tea", comment: "hot" }),
            rawLine({ itemId: "tea", comment: "iced" }),
          ],
        }),
      ),
    );
    assert.equal(draft.lines.length, 2);
    assert.notEqual(draft.lines[0].key, draft.lines[1].key);
  });
});

describe("validateOrder — order policy", () => {
  it("rejects an empty order", () => {
    expectCode(validate(rawRequest({ lines: [] })), "EMPTY_ORDER");
  });

  it("accepts exactly MAX_ORDER_LINES lines", () => {
    // Unique comments keep every canonical key distinct, so this exercises
    // the line-count boundary rather than tripping DUPLICATE_LINE.
    const lines = Array.from({ length: MAX_ORDER_LINES }, (_unused, index) =>
      rawLine({ itemId: "tea", comment: `line ${index}` }),
    );
    const draft = expectDraft(
      validate(
        rawRequest({ expectedSubtotal: 1000 * MAX_ORDER_LINES, lines }),
      ),
    );
    assert.equal(draft.lines.length, MAX_ORDER_LINES);
    assert.equal(draft.subtotal, 50_000);
  });

  it("rejects one line over MAX_ORDER_LINES", () => {
    const lines = Array.from({ length: MAX_ORDER_LINES + 1 }, (_unused, index) =>
      rawLine({ itemId: "tea", comment: `line ${index}` }),
    );
    expectCode(validate(rawRequest({ lines })), "TOO_MANY_LINES");
  });
});

describe("validateOrder — table session freshness", () => {
  function withStartedAt(startedAt: number): OrderValidationResult {
    return validate(
      rawRequest({
        table: { tableCode: "12", startedAt },
        expectedSubtotal: 1000,
      }),
    );
  }

  it("accepts a session started right now", () => {
    expectDraft(withStartedAt(NOW));
  });

  it("accepts a device four minutes fast", () => {
    expectDraft(withStartedAt(NOW + 4 * MINUTE));
  });

  it("rejects a device six minutes fast", () => {
    expectCode(withStartedAt(NOW + 6 * MINUTE), "INVALID_TABLE_SESSION");
  });

  it("accepts a session exactly at the TTL", () => {
    expectDraft(withStartedAt(NOW - TABLE_SESSION_TTL_MS));
  });

  it("accepts a session four minutes past the TTL", () => {
    expectDraft(withStartedAt(NOW - TABLE_SESSION_TTL_MS - 4 * MINUTE));
  });

  it("rejects a session six minutes past the TTL", () => {
    expectCode(
      withStartedAt(NOW - TABLE_SESSION_TTL_MS - 6 * MINUTE),
      "INVALID_TABLE_SESSION",
    );
  });

  it("depends only on the injected now, never the real clock", () => {
    // NOW is years in the past. If the validator called Date.now() this
    // would be far beyond the TTL and would fail.
    assert.ok(Date.now() - NOW > TABLE_SESSION_TTL_MS);
    expectDraft(withStartedAt(NOW));
  });
});

describe("validateOrder — restaurant consistency", () => {
  it("rejects a slug that does not match the resolved restaurant", () => {
    expectCode(
      validate(rawRequest({ restaurantSlug: "someone-else" })),
      "INVALID_REQUEST",
    );
  });

  it("takes restaurantId and currency from the context, not the request", () => {
    const draft = expectDraft(validate(rawRequest()));
    assert.equal(draft.restaurantId, restaurant.id);
    assert.equal(draft.currency, restaurant.currency);
  });
});

describe("validateOrder — server pricing integrity", () => {
  it("throws when trusted menu data produces a negative unit price", () => {
    assert.throws(
      () =>
        validate(
          rawRequest({
            expectedSubtotal: 0,
            lines: [
              rawLine({
                itemId: "broken-price",
                selectedModifiers: [
                  { groupId: "discount", optionIds: ["huge"] },
                ],
              }),
            ],
          }),
        ),
      /pricing integrity failure/,
    );
  });

  it("throws when trusted menu data produces a non-integer price", () => {
    assert.throws(
      () =>
        validate(
          rawRequest({
            expectedSubtotal: 100,
            lines: [rawLine({ itemId: "fractional-price" })],
          }),
        ),
      /pricing integrity failure/,
    );
  });

  it("does not disguise a data defect as a guest error", () => {
    // The distinction that matters: this is an internal failure for the
    // route to map to a 500, never a 4xx blaming the guest.
    let thrown: unknown;
    try {
      validate(
        rawRequest({
          expectedSubtotal: 0,
          lines: [
            rawLine({
              itemId: "broken-price",
              selectedModifiers: [{ groupId: "discount", optionIds: ["huge"] }],
            }),
          ],
        }),
      );
    } catch (error) {
      thrown = error;
    }
    assert.ok(thrown instanceof Error);
  });
});

describe("parseOrderRequest — idempotency key", () => {
  it("accepts a key at the alphabet's edges and both generator lengths", () => {
    // 32 hex from getRandomValues, 36 from randomUUID, plus - and _ which
    // the URL-safe alphabet allows.
    for (const key of [
      "a".repeat(MIN_ORDER_IDEMPOTENCY_KEY_LENGTH),
      "0123456789abcdef0123456789abcdef",
      "3f2b9c7e-11a4-4d6e-9b3c-0a1b2c3d4e5f",
      "A-_0".repeat(4),
      "z".repeat(MAX_ORDER_IDEMPOTENCY_KEY_LENGTH),
    ]) {
      assert.equal(parsed(rawRequest({ idempotencyKey: key })).idempotencyKey, key);
    }
  });

  it("rejects a missing key rather than generating one", () => {
    // A server-generated substitute would be a key the client cannot reuse,
    // so its next attempt would create a second order.
    const raw = rawRequest();
    delete raw.idempotencyKey;
    rejectsParse(raw);
  });

  it("rejects a non-string key", () => {
    for (const key of [null, undefined, 1234567890123456, true, {}, [], ["a"]]) {
      rejectsParse(rawRequest({ idempotencyKey: key }));
    }
  });

  it("rejects a key that is too short to be unguessable", () => {
    rejectsParse(
      rawRequest({
        idempotencyKey: "a".repeat(MIN_ORDER_IDEMPOTENCY_KEY_LENGTH - 1),
      }),
    );
    rejectsParse(rawRequest({ idempotencyKey: "" }));
  });

  it("rejects a key beyond the length bound", () => {
    rejectsParse(
      rawRequest({
        idempotencyKey: "a".repeat(MAX_ORDER_IDEMPOTENCY_KEY_LENGTH + 1),
      }),
    );
  });

  it("rejects characters outside the URL-safe alphabet", () => {
    for (const bad of [
      "key with spaces 0000",
      "key/with/slashes0000",
      "key:with:colons:0000",
      "key%20encoded%200000",
      "ключ-на-кириллице-0000",
      "key\nwith\nnewline00",
      "key.with.dots.00000",
      "key+with+plus+00000",
    ]) {
      rejectsParse(rawRequest({ idempotencyKey: bad }));
    }
  });

  it("does not trim or normalize a key", () => {
    // An exact-match lookup value: accepting " abc " as "abc" would make two
    // different client strings collide on one stored order. Surrounding
    // whitespace is outside the alphabet, so it is rejected rather than
    // silently repaired.
    rejectsParse(rawRequest({ idempotencyKey: `  ${VALID_KEY}  ` }));
  });

  it("still rejects an unknown extra key alongside a valid one", () => {
    rejectsParse(rawRequest({ unexpected: "x" }));
  });
});
