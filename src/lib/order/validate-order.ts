import type { LocalizedText } from "@/lib/domain/types";
import type {
  MenuItem,
  ModifierOption,
  Restaurant,
} from "@/lib/domain/types";
import { MAX_CART_LINE_QUANTITY } from "@/lib/cart/types";
import { TABLE_SESSION_TTL_MS } from "@/lib/session/table-session";
import {
  canonicalizeSelectedModifiers,
  getCartLineKey,
  normalizeCartComment,
} from "@/lib/cart/cart-line";
import {
  CLOCK_SKEW_TOLERANCE_MS,
  MAX_ORDER_COMMENT_LENGTH,
  MAX_ORDER_IDEMPOTENCY_KEY_LENGTH,
  MAX_ORDER_LINES,
  MAX_ORDER_TABLE_CODE_LENGTH,
  MIN_ORDER_IDEMPOTENCY_KEY_LENGTH,
  ORDER_IDEMPOTENCY_KEY_PATTERN,
} from "./constants";
import type {
  OrderLineLabels,
  OrderLineModifierSelection,
  OrderRequest,
  OrderRequestLine,
  OrderRequestModifierSelection,
  OrderValidationResult,
  ParseOrderRequestResult,
  ValidatedOrderDraft,
  ValidatedOrderLine,
} from "./types";

/**
 * Ariia's first server trust boundary for orders, in two deliberately
 * separate stages.
 *
 * The browser describes what the guest wants. It does not get to say what
 * exists, what is available, or what anything costs. Nothing the client
 * sends is used as pricing: `unitPrice`, `lineTotal` and `key` are not even
 * accepted into the request type, so there is no stale or forged value here
 * to accidentally trust — every price is recomputed from current menu data
 * on every submission, including a cart that restored cleanly from
 * localStorage (Step 10F storage validation is UI caching, never authority).
 *
 * Stage A, `parseOrderRequest`, turns unknown JSON into a typed
 * OrderRequest. It is separate because Step 11B's route needs
 * `restaurantSlug` before it can call `resolveTenant`, and resolving the
 * tenant is exactly what produces the context Stage B requires. Splitting
 * here is what stops 11B from growing its own second parser.
 *
 * Stage B, `validateOrder`, is pure business logic over an
 * already-resolved, server-owned context. It imports no tenant registry, no
 * menu source, no fixtures, and no browser or framework APIs, and it never
 * reads the clock — `now` is injected, which is what makes the clock-skew
 * rules testable rather than flaky.
 */

// ---------------------------------------------------------------------------
// Stage A — structural parsing of unknown input
// ---------------------------------------------------------------------------

const REQUEST_KEYS = [
  "restaurantSlug",
  "idempotencyKey",
  "table",
  "expectedSubtotal",
  "lines",
] as const;
const TABLE_KEYS = ["tableCode", "startedAt"] as const;
const LINE_REQUIRED_KEYS = ["itemId", "quantity", "selectedModifiers"] as const;
const LINE_OPTIONAL_KEYS = ["comment"] as const;
const MODIFIER_SELECTION_KEYS = ["groupId", "optionIds"] as const;

const INVALID_REQUEST: ParseOrderRequestResult = {
  ok: false,
  code: "INVALID_REQUEST",
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Exact-key checking, matching the service-request route's approach: an
 * unexpected property is a rejection, never something to ignore. That
 * strictness is the enforcement mechanism behind the request contract — a
 * payload carrying `unitPrice`, `key`, `restaurantId` or `lineTotal` fails
 * here rather than being silently dropped, so a client attempting to assert
 * pricing gets told no instead of quietly getting its way ignored.
 *
 * Optional keys are allowed but never required, which is how a line with a
 * comment and a line without one are both exactly-shaped.
 */
function hasOnlyKeys(
  candidate: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const keys = Object.keys(candidate);
  if (!required.every((key) => keys.includes(key))) return false;
  const allowed = new Set<string>([...required, ...optional]);
  return keys.every((key) => allowed.has(key));
}

/** Trims, then rejects anything that was empty or whitespace-only. */
function parseNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/** Money and timestamps are integers project-wide; no floats, ever. */
function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function parseModifierSelection(
  value: unknown,
): OrderRequestModifierSelection | null {
  if (!isPlainObject(value)) return null;
  if (!hasOnlyKeys(value, MODIFIER_SELECTION_KEYS)) return null;

  const groupId = parseNonEmptyString(value.groupId);
  if (groupId === null) return null;

  if (!Array.isArray(value.optionIds)) return null;
  const optionIds: string[] = [];
  for (const rawOptionId of value.optionIds) {
    const optionId = parseNonEmptyString(rawOptionId);
    if (optionId === null) return null;
    optionIds.push(optionId);
  }

  // Whether the group or option exists, and whether the selection count is
  // legal, needs MenuItem data and belongs to Stage B.
  return { groupId, optionIds };
}

function parseOrderRequestLine(value: unknown): OrderRequestLine | null {
  if (!isPlainObject(value)) return null;
  if (!hasOnlyKeys(value, LINE_REQUIRED_KEYS, LINE_OPTIONAL_KEYS)) return null;

  const itemId = parseNonEmptyString(value.itemId);
  if (itemId === null) return null;

  const { quantity } = value;
  if (
    typeof quantity !== "number" ||
    !Number.isInteger(quantity) ||
    quantity < 1 ||
    quantity > MAX_CART_LINE_QUANTITY
  ) {
    return null;
  }

  if (!Array.isArray(value.selectedModifiers)) return null;
  const selectedModifiers: OrderRequestModifierSelection[] = [];
  for (const rawSelection of value.selectedModifiers) {
    const selection = parseModifierSelection(rawSelection);
    if (selection === null) return null;
    selectedModifiers.push(selection);
  }

  const { comment } = value;
  if (comment === undefined) {
    return { itemId, quantity, selectedModifiers };
  }
  if (typeof comment !== "string") return null;

  // Measured RAW, before trimming, on purpose. Trimming first would let a
  // 300-character payload through whenever 60 of those characters happened
  // to be trailing spaces — the bound exists to cap what the server
  // accepts, not to cap what survives normalization. `String.length`
  // counts UTF-16 code units, which is the same thing the browser
  // textarea's maxlength counts, so client and server agree on where the
  // limit falls.
  if (comment.length > MAX_ORDER_COMMENT_LENGTH) return null;

  const normalizedComment = normalizeCartComment(comment);
  return {
    itemId,
    quantity,
    selectedModifiers,
    ...(normalizedComment !== undefined ? { comment: normalizedComment } : {}),
  };
}

/**
 * Stage A. Structural only: shape, allowed keys, primitive types, and
 * bounds that need no menu data. Everything that requires knowing the
 * restaurant, the item, or the clock is Stage B's.
 */
export function parseOrderRequest(value: unknown): ParseOrderRequestResult {
  if (!isPlainObject(value)) return INVALID_REQUEST;
  if (!hasOnlyKeys(value, REQUEST_KEYS)) return INVALID_REQUEST;

  const restaurantSlug = parseNonEmptyString(value.restaurantSlug);
  if (restaurantSlug === null) return INVALID_REQUEST;

  // Type, bounded length and alphabet, all checked explicitly. NOT trimmed
  // and NOT normalized: the key is an exact-match lookup value, so accepting
  // " abc " as "abc" would make two different client strings collide on one
  // stored order. A key failing any rule is rejected outright — the server
  // never substitutes a generated one, because the client could not then
  // reuse it and its next attempt would duplicate the order.
  const { idempotencyKey } = value;
  if (
    typeof idempotencyKey !== "string" ||
    idempotencyKey.length < MIN_ORDER_IDEMPOTENCY_KEY_LENGTH ||
    idempotencyKey.length > MAX_ORDER_IDEMPOTENCY_KEY_LENGTH ||
    !ORDER_IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)
  ) {
    return INVALID_REQUEST;
  }

  const rawTable = value.table;
  if (!isPlainObject(rawTable)) return INVALID_REQUEST;
  if (!hasOnlyKeys(rawTable, TABLE_KEYS)) return INVALID_REQUEST;

  const tableCode = parseNonEmptyString(rawTable.tableCode);
  if (tableCode === null || tableCode.length > MAX_ORDER_TABLE_CODE_LENGTH) {
    return INVALID_REQUEST;
  }

  // A timestamp, so integer and finite — but not bounded here. Whether it
  // is plausibly recent is a freshness question needing `now`, which only
  // Stage B has.
  const { startedAt } = rawTable;
  if (typeof startedAt !== "number" || !Number.isInteger(startedAt)) {
    return INVALID_REQUEST;
  }

  if (!isNonNegativeInteger(value.expectedSubtotal)) return INVALID_REQUEST;

  // Only "is an array" here. Empty and oversized orders are structurally
  // well-formed requests that violate order policy, so they get their own
  // business codes from Stage B rather than a generic INVALID_REQUEST.
  if (!Array.isArray(value.lines)) return INVALID_REQUEST;
  const lines: OrderRequestLine[] = [];
  for (const rawLine of value.lines) {
    const line = parseOrderRequestLine(rawLine);
    if (line === null) return INVALID_REQUEST;
    lines.push(line);
  }

  return {
    ok: true,
    request: {
      restaurantSlug,
      idempotencyKey,
      table: { tableCode, startedAt },
      expectedSubtotal: value.expectedSubtotal,
      lines,
    },
  };
}

// ---------------------------------------------------------------------------
// Stage B — business validation and authoritative repricing
// ---------------------------------------------------------------------------

/**
 * Everything the validator is allowed to treat as authoritative, supplied
 * by the caller rather than imported. Injection (instead of reaching for
 * `resolveTenant`/`getMenu` directly) is what keeps this module free of
 * data and framework dependencies: there is no import path by which menu
 * fixtures could reach a client bundle through the validator, and tests run
 * against small synthetic menus instead of production content.
 *
 * `findItem` returns the item as the restaurant's current menu defines it.
 * `now` is injected so freshness is deterministic under test.
 */
export type OrderValidationContext = {
  restaurant: Restaurant;
  findItem: (itemId: string) => MenuItem | undefined;
  now: number;
};

/**
 * Plausibility, NOT authentication. `tableCode` and `startedAt` both come
 * from localStorage on a device we do not control, so anyone can send any
 * table and a current timestamp and pass this check. It proves only that
 * the submission looks like it belongs to an active dine-in visit rather
 * than a tab left open since last week. It does not prove the table exists
 * (there is no table registry in Phase 1), that a guest is physically
 * present, or that Ariia issued the timestamp. A signed, server-verified
 * table token in the QR is the real fix and remains future work.
 *
 * The window is two-sided and wider than the client's own rule because the
 * phone that wrote `startedAt` and the server reading it are different
 * clocks — see CLOCK_SKEW_TOLERANCE_MS.
 */
function isTableSessionPlausible(startedAt: number, now: number): boolean {
  const age = now - startedAt;
  return (
    age >= -CLOCK_SKEW_TOLERANCE_MS &&
    age <= TABLE_SESSION_TTL_MS + CLOCK_SKEW_TOLERANCE_MS
  );
}

/**
 * Validates one line's modifier selections against the item that owns them
 * and returns the authoritative options to price from, or null if anything
 * is wrong.
 *
 * Lookups go through `item.modifierGroups` and then `group.options`
 * specifically because ids are narrowly scoped: a ModifierGroup id is
 * unique only within its MenuItem and a ModifierOption id only within its
 * group. Searching inside the named group is therefore also what rejects an
 * option borrowed from a different group — it simply is not found there, so
 * one lookup covers both rules.
 *
 * Nothing here is repaired. A duplicate option is rejected rather than
 * de-duplicated, which matters: silently collapsing it would let a forged
 * payload produce a valid, plausibly-priced order and hide the
 * manipulation, and summing a repeated priceDelta would inflate the price.
 *
 * Deliberately stricter than DishSheet's `calculateModifierDelta`, which
 * lets an unknown id contribute 0 so the UI can never show NaN. Same
 * arithmetic, opposite failure policy: a display can afford to shrug, a
 * trust boundary cannot.
 */
function resolveSelectedOptions(
  item: MenuItem,
  selections: readonly OrderRequestModifierSelection[],
): ModifierOption[] | null {
  const groups = item.modifierGroups ?? [];
  const seenGroupIds = new Set<string>();
  const selectedOptions: ModifierOption[] = [];

  for (const selection of selections) {
    const group = groups.find((candidate) => candidate.id === selection.groupId);
    if (!group) return null;
    if (seenGroupIds.has(selection.groupId)) return null;
    seenGroupIds.add(selection.groupId);

    const seenOptionIds = new Set<string>();
    for (const optionId of selection.optionIds) {
      const option = group.options.find((candidate) => candidate.id === optionId);
      if (!option) return null;
      if (seenOptionIds.has(optionId)) return null;
      seenOptionIds.add(optionId);
      selectedOptions.push(option);
    }

    // Applied to submitted groups; omitted groups are covered below. An
    // explicit empty selection for an optional group is legal and simply
    // canonicalizes away, so it behaves identically to omitting it.
    const selectedCount = selection.optionIds.length;
    if (
      selectedCount < group.minSelections ||
      selectedCount > group.maxSelections
    ) {
      return null;
    }
  }

  // A required group left out is rejected, never filled in from isDefault.
  // DishSheet preselects defaults and emits them, so a legitimate client
  // always sends a satisfied required group — and Ariia's own Ribeye
  // doneness group is required with no default at all, so injection isn't
  // even a coherent policy. The server must not order a choice the guest
  // never made.
  for (const group of groups) {
    if (!seenGroupIds.has(group.id) && group.minSelections > 0) return null;
  }

  return selectedOptions;
}

/**
 * Guards computed money against impossible values. This is not schema
 * validation over the menu fixtures — those are trusted, hand-authored
 * server data and do not get a runtime validator. It is one assertion at
 * the point where a data defect would otherwise become a wrong bill:
 * `priceDelta` is explicitly signed and unclamped, so a mis-authored
 * modifier really can drive a unit price negative.
 *
 * It throws rather than returning a validation code because the guest did
 * nothing wrong — answering a malformed menu with a 4xx would blame them
 * for our defect. Any throw out of validateOrder is by construction an
 * internal failure for Step 11B to map to a 500; the validator is otherwise
 * total. The message carries only numbers and a label, never guest input.
 */
function assertAuthoritativeMoney(amount: number, label: string): void {
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new Error(
      `Order pricing integrity failure: ${label} resolved to ${amount} from trusted menu data`,
    );
  }
}

/**
 * Stage B. Reprices the entire order from current menu data and returns the
 * canonical draft, or the first business reason it cannot.
 *
 * One bad line rejects the whole order — there is no partial acceptance. A
 * guest who sees a success must be able to assume every dish is coming, and
 * a partially-accepted order would no longer match the subtotal they
 * consented to.
 */
/**
 * Captures display labels from the menu item the validator already resolved.
 *
 * Built from `item` — the SERVER-AUTHORITATIVE menu object — and from the
 * canonical selections, never from anything the client sent. `OrderRequest`
 * has no name field for a client label to arrive in, so this is enforced by
 * the type rather than by remembering to ignore one.
 *
 * Driven from the canonical selections so the stored label order matches the
 * stored `selectedModifiers` order exactly, which lets the staff inbox pair
 * them up positionally or by id without a second convention.
 *
 * A group or option that cannot be found is simply omitted. That is
 * unreachable here — `resolveSelectedOptions` has already proven every id
 * exists in the group it was submitted under, and this runs after that check
 * — so the guard exists to avoid inventing a name, never to paper over a
 * validation gap.
 */
function captureLineLabels(
  item: MenuItem,
  canonicalModifiers: readonly OrderLineModifierSelection[],
): OrderLineLabels<LocalizedText> {
  const modifiers: OrderLineLabels<LocalizedText>["modifiers"] = [];

  for (const selection of canonicalModifiers) {
    const group = item.modifierGroups?.find(
      (candidate) => candidate.id === selection.groupId,
    );
    if (!group) continue;

    const options: OrderLineLabels<LocalizedText>["modifiers"][number]["options"] = [];
    for (const optionId of selection.optionIds) {
      const option = group.options.find((candidate) => candidate.id === optionId);
      if (!option) continue;
      options.push({ optionId, optionName: option.name });
    }

    modifiers.push({
      groupId: group.id,
      groupName: group.name,
      options,
    });
  }

  return { itemName: item.name, modifiers };
}

export function validateOrder(
  request: OrderRequest,
  context: OrderValidationContext,
): OrderValidationResult {
  // The route resolves the tenant from the slug before calling this, so a
  // mismatch means the caller wired something wrong rather than the guest
  // sending something interesting. Cheap to assert, and it makes the
  // tenant boundary explicit at the point of use.
  if (request.restaurantSlug !== context.restaurant.slug) {
    return { ok: false, code: "INVALID_REQUEST" };
  }

  if (!isTableSessionPlausible(request.table.startedAt, context.now)) {
    return { ok: false, code: "INVALID_TABLE_SESSION" };
  }

  if (request.lines.length === 0) {
    return { ok: false, code: "EMPTY_ORDER" };
  }
  if (request.lines.length > MAX_ORDER_LINES) {
    return { ok: false, code: "TOO_MANY_LINES" };
  }

  const lines: ValidatedOrderLine[] = [];
  const seenCanonicalKeys = new Set<string>();
  let subtotal = 0;

  for (const requestLine of request.lines) {
    const item = context.findItem(requestLine.itemId);
    if (!item) return { ok: false, code: "INVALID_ITEM" };
    if (item.restaurantId !== context.restaurant.id) {
      return { ok: false, code: "INVALID_ITEM" };
    }
    if (item.isActive !== true) return { ok: false, code: "INVALID_ITEM" };

    // Separate from INVALID_ITEM because it is differently actionable: the
    // dish exists and the guest saw it, the kitchen has simply run out. It
    // discloses nothing the public menu does not already show.
    if (item.isAvailable !== true) {
      return { ok: false, code: "ITEM_UNAVAILABLE" };
    }

    const selectedOptions = resolveSelectedOptions(
      item,
      requestLine.selectedModifiers,
    );
    if (selectedOptions === null) {
      return { ok: false, code: "INVALID_MODIFIERS" };
    }

    // Repricing, from current server data only, and only from options
    // already proven to exist in the group they were submitted under.
    const unitPrice = selectedOptions.reduce(
      (total, option) => total + option.priceDelta,
      item.price,
    );
    assertAuthoritativeMoney(unitPrice, `unitPrice for item ${item.id}`);

    const lineTotal = unitPrice * requestLine.quantity;
    assertAuthoritativeMoney(lineTotal, `lineTotal for item ${item.id}`);

    const canonicalModifiers = canonicalizeSelectedModifiers(
      requestLine.selectedModifiers,
    );
    const normalizedComment = normalizeCartComment(requestLine.comment);

    // Entirely server-computed, through the same identity algorithm a live
    // cart addition uses — no second implementation to drift. A client key
    // is impossible rather than merely ignored: OrderRequest has no `key`
    // field for one to arrive in.
    const key = getCartLineKey({
      restaurantId: context.restaurant.id,
      itemId: item.id,
      selectedModifiers: canonicalModifiers,
      comment: normalizedComment,
      unitPrice,
    });

    // Never merged, never summed, never clamped. The cart already merges
    // identical configurations, so two request lines collapsing to one
    // canonical key is malformed or manipulated input. There is one
    // legitimate client path that can produce it — a mid-visit price change
    // leaves two CartLines whose keys differ only by captured unitPrice,
    // which the server excludes from identity — and resolving that is 11C's
    // job before sending, not the server's job to paper over.
    if (seenCanonicalKeys.has(key)) {
      return { ok: false, code: "DUPLICATE_LINE" };
    }
    seenCanonicalKeys.add(key);

    lines.push({
      key,
      itemId: item.id,
      quantity: requestLine.quantity,
      selectedModifiers: canonicalModifiers,
      ...(normalizedComment !== undefined ? { comment: normalizedComment } : {}),
      unitPrice,
      lineTotal,
      // Captured from the menu used for THIS validation, so the ticket still
      // reads correctly after a rename or removal. Display-only: nothing
      // here feeds identity, the fingerprint or pricing.
      labels: captureLineLabels(item, canonicalModifiers),
    });
    subtotal += lineTotal;
  }

  assertAuthoritativeMoney(subtotal, "subtotal");

  // Request line order is preserved. Only the selections inside a line are
  // canonically reordered, because that ordering is identity-bearing.
  const draft: ValidatedOrderDraft = {
    restaurantId: context.restaurant.id,
    restaurantSlug: context.restaurant.slug,
    currency: context.restaurant.currency,
    table: {
      tableCode: request.table.tableCode,
      startedAt: request.table.startedAt,
    },
    lines,
    subtotal,
  };

  // The only place expectedSubtotal is ever read. It is compared, never
  // used in arithmetic: the draft above was already complete and priced
  // before this line ran, so nothing the client sent can influence what
  // anything costs. A mismatch means the guest consented to a different
  // amount than the menu now produces, so the draft comes back with the
  // current pricing for 11C to show them before they submit again.
  //
  // A malicious client can of course send the canonical number and skip its
  // own confirmation UX. That is harmless — this is a consent mechanism,
  // not a security control, and the authoritative price is unchanged either
  // way.
  if (request.expectedSubtotal !== draft.subtotal) {
    return { ok: false, code: "PRICE_CHANGED", draft };
  }

  return { ok: true, draft };
}
