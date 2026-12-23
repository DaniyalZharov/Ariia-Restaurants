import type { CartLine } from "@/lib/cart/types";
import { getOrderLineIdentity } from "./order-line-identity";

/**
 * A content signature for a set of cart lines, used to decide whether the cart
 * still holds what was actually submitted.
 *
 * Deliberately NOT array-reference identity. The previous success path
 * compared `linesRef.current === linesAtSubmit`, which is correct only while
 * both come from the same render: a submission recovered from storage after a
 * reload has no shared reference with anything, so reference equality would
 * always say "different" and the cart would never clear. Comparing content
 * answers the real question — "is this still the same order?" — regardless of
 * where either side came from.
 *
 * Unlike the server's order fingerprint, this DOES include `unitPrice`,
 * because the cart's own line identity includes it: two lines differing only
 * in captured price are one order to the server but two distinct lines to the
 * cart, and clearing a cart that has since been repriced would discard
 * something the guest did not submit.
 *
 * Quantity is included for the same reason — a guest who added one more tea
 * after submitting must keep that addition.
 */
export function cartContentSignature(lines: readonly CartLine[]): string {
  const entries = lines.map((line) => [
    // The shared identity: itemId plus canonical modifiers plus normalized
    // comment, through the one algorithm the fold and price review also use.
    getOrderLineIdentity({
      itemId: line.itemId,
      selectedModifiers: line.selectedModifiers,
      comment: line.comment,
    }),
    line.quantity,
    line.unitPrice,
  ] as const);

  // Sorted so cart order does not matter, and total on every component so the
  // comparator stays deterministic even if two lines share an identity.
  const sorted = [...entries].sort((a, b) => {
    if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
    if (a[1] !== b[1]) return a[1] - b[1];
    return a[2] - b[2];
  });

  return JSON.stringify(sorted);
}
