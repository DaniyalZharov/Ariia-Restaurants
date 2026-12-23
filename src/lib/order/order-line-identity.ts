import {
  canonicalizeSelectedModifiers,
  normalizeCartComment,
} from "@/lib/cart/cart-line";

/**
 * "Is this the same thing to order?" — the one identity shared by everything
 * that has to pair a cart line up with a server order line.
 *
 * It contains exactly `itemId`, canonical selected modifiers, and the
 * normalized comment. It deliberately contains **no price**: `CartLine.key`
 * includes `unitPrice`, so a mid-visit price change leaves two cart lines
 * that are the same order to the server and different lines to the cart.
 * Excluding price is what lets those fold into one request line (Step 11C.1)
 * and what lets a server draft line be matched back to them (Step 11C.3).
 *
 * It also contains no `quantity` — quantity is part of a line's value, not
 * of its configuration — and no `restaurantId` or `lineTotal`.
 *
 * Canonicalization happens INSIDE rather than being a precondition on the
 * caller. That costs `buildOrderRequest` one redundant canonicalize per line
 * (it needs the canonical form for its outgoing payload anyway), which is a
 * sort of at most a few elements. The alternative — a "pass me canonical
 * input" contract — is the kind of precondition a future caller forgets
 * exactly once, and the failure mode is silent: identities stop matching and
 * price review quietly degrades. Both helpers used here are idempotent, so
 * passing already-canonical server data through is harmless.
 */
export function getOrderLineIdentity(input: {
  itemId: string;
  selectedModifiers: ReadonlyArray<{ groupId: string; optionIds: string[] }>;
  comment?: string;
}): string {
  const selectedModifiers = canonicalizeSelectedModifiers([
    ...input.selectedModifiers,
  ]);
  const comment = normalizeCartComment(input.comment);

  // A fixed-property-order object through JSON.stringify rather than a
  // hand-delimited string: comment is free guest text, and stringify already
  // escapes every JSON-structural character inside string values, so two
  // different configurations cannot be crafted to collide.
  return JSON.stringify({
    itemId: input.itemId,
    selectedModifiers,
    comment: comment ?? null,
  });
}
