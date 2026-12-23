/** `ord_` followed by a standard 8-4-4-4-12 UUID — the only shape the order
 *  store issues, and the only one a short reference is derived from. */
const ORDER_ID_PATTERN =
  /^ord_([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A short, readable form of the order id — DISPLAY ONLY.
 *
 * Eight hex characters are not unique and this value must never be used for
 * an API call, lookup, storage or matching; the exact `orderId` stays the only
 * reference for any of that. Returns null for anything that is not the
 * expected shape, so an unrecognised id falls back to being shown in full
 * rather than producing a misleading reference. A real human-readable order
 * number has to be issued by the backend; that is later persistence/POS work.
 *
 * Extracted from CartSheet in Step 13C.2 so the guest confirmation and the
 * staff inbox read the same reference for the same order. Behaviour is
 * unchanged — same pattern, same uppercase, same null fallback — and the
 * pinning tests live beside it.
 */
export function shortOrderReference(orderId: string): string | null {
  const match = ORDER_ID_PATTERN.exec(orderId);
  return match ? match[1].toUpperCase() : null;
}

/** `ord_` plus a 36-character UUID. Exact, so it is also a length bound. */
const ORDER_ID_LENGTH = 40;

/**
 * True when a string has the exact shape the order store issues.
 *
 * Added so a submitted order id can be bounded and shape-checked before it
 * reaches SQL, without duplicating the pattern above or re-purposing the
 * display helper as a validator. The length test comes first so an
 * arbitrarily long submitted value is rejected without running the regex at
 * all.
 *
 * This is a SHAPE check and nothing more: a well-formed id that belongs to
 * another restaurant, or to no order at all, still has to be rejected by the
 * query that is scoped to the caller's restaurant.
 */
export function isOrderId(value: string): boolean {
  return value.length === ORDER_ID_LENGTH && ORDER_ID_PATTERN.test(value);
}
