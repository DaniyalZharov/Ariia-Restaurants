import { createHash } from "node:crypto";
import { getOrderLineIdentity } from "@/lib/order/order-line-identity";
import type { OrderRequest } from "@/lib/order/types";

/**
 * Canonical fingerprint of a guest's order INTENT, used to decide whether a
 * reused idempotency key is the same logical submission or a different one.
 *
 * Derived from the structurally valid request plus the resolved restaurant id
 * and NOTHING else. It must be computable before fresh menu and session
 * validation, because a replay has to resolve ahead of those checks: an order
 * that was accepted must still return its confirmation even if an item later
 * sold out, a price changed, or the table session has since aged out. If this
 * depended on menu data, a replay would be re-judged against a later world
 * and could be denied.
 *
 * Deliberately EXCLUDED, each for a specific reason:
 *   - the idempotency key itself — the fingerprint answers "is this the same
 *     order?", and including the key would make every key trivially match
 *     itself and nothing else.
 *   - `orderId` and `acceptedAt` — generated at acceptance, so they cannot
 *     exist when the fingerprint is first computed.
 *   - current menu prices, `unitPrice`, `lineTotal`, `subtotal`, and any other
 *     mutable server state — these legitimately change between an acceptance
 *     and its replay. `expectedSubtotal` IS included, because that is the
 *     guest's own consent figure travelling in the request, not server state.
 */

/**
 * Bumped whenever the canonical input set or its serialization changes, and
 * stored as part of the value rather than beside it. An old row therefore
 * never compares equal to a new computation by accident: a version change
 * makes every previously stored fingerprint mismatch, which surfaces as a
 * conflict (safe) rather than a false replay (not safe).
 */
export const ORDER_FINGERPRINT_VERSION = 1;

export type OrderFingerprintInput = {
  /** The RESOLVED canonical id, never the client-supplied slug. */
  restaurantId: string;
  request: OrderRequest;
};

/**
 * One canonical line: the shared order-line identity (itemId + canonical
 * modifiers + normalized comment) paired with its quantity.
 *
 * Identity comes from `getOrderLineIdentity`, the same function the cart's
 * fold and the price review use, so modifier group order, option order and
 * comment whitespace are normalized by exactly one algorithm and these three
 * can never drift apart. Quantity is carried separately because it is part of
 * a line's value, not of its configuration.
 */
function canonicalLines(request: OrderRequest): Array<[string, number]> {
  const lines: Array<[string, number]> = request.lines.map((line) => [
    getOrderLineIdentity({
      itemId: line.itemId,
      selectedModifiers: line.selectedModifiers,
      comment: line.comment,
    }),
    line.quantity,
  ]);

  // Sorted so the order the guest happened to add dishes in does not change
  // the fingerprint. Compared on identity first and quantity second rather
  // than identity alone: identical identities are a validation failure
  // (DUPLICATE_LINE) but this runs BEFORE validation, so the comparator must
  // still be total to stay deterministic.
  return lines.sort((a, b) => {
    if (a[0] < b[0]) return -1;
    if (a[0] > b[0]) return 1;
    return a[1] - b[1];
  });
}

/**
 * Deterministic serialization plus SHA-256, returned version-prefixed.
 *
 * A fixed-property-order object through `JSON.stringify` rather than a
 * hand-delimited string: guest comments are free text, and stringify already
 * escapes every JSON-structural character inside string values, so two
 * different orders cannot be crafted to serialize identically. `node:crypto`
 * keeps this dependency-free.
 */
export function computeOrderFingerprint(
  input: OrderFingerprintInput,
): string {
  const { restaurantId, request } = input;

  const canonical = JSON.stringify({
    v: ORDER_FINGERPRINT_VERSION,
    restaurantId,
    tableCode: request.table.tableCode,
    startedAt: request.table.startedAt,
    expectedSubtotal: request.expectedSubtotal,
    lines: canonicalLines(request),
  });

  const digest = createHash("sha256").update(canonical, "utf8").digest("hex");
  return `ofp${ORDER_FINGERPRINT_VERSION}:${digest}`;
}
