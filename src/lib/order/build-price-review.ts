import { getCartLineTotal } from "@/lib/cart/cart-line";
import type { CartLine } from "@/lib/cart/types";
import { getOrderLineIdentity } from "./order-line-identity";
import type {
  OrderLineModifierSelection,
  ValidatedOrderDraft,
  ValidatedOrderLine,
} from "./types";

/**
 * One configuration whose price moved. The configuration fields come from the
 * SERVER's draft line (already canonical, and the server's own view of what
 * was ordered); only `previousLineTotal` is derived from the cart.
 *
 * Read-only display data — nothing mutates it, and nothing in it is pricing
 * authority. `nextLineTotal` is simply the server's own number, repeated so
 * the UI can show a comparison.
 */
export type PriceReviewLine = {
  itemId: string;
  selectedModifiers: OrderLineModifierSelection[];
  comment?: string;
  quantity: number;
  previousLineTotal: number;
  nextLineTotal: number;
};

/**
 * `isPartial` means "the per-line comparison could not be made honestly, so
 * only the totals are shown". It is a DISPLAY signal and must never gate the
 * accept action: consent validity depends on the cart snapshot still matching
 * and on the server revalidating the second submission, not on whether a
 * pretty diff could be rendered. Refusing to let a guest order because we
 * could not label which dish changed would be the worst failure mode here.
 */
export type PriceReview = {
  previousSubtotal: number;
  nextSubtotal: number;
  changedLines: PriceReviewLine[];
  isPartial: boolean;
};

type FoldedCartGroup = {
  quantity: number;
  previousLineTotal: number;
};

/**
 * Explains a PRICE_CHANGED response to the guest: what they were about to
 * pay, what the server now says, and — when it can be established safely —
 * which configurations moved.
 *
 * The comparison is deliberately per FOLDED CONFIGURATION and per LINE TOTAL,
 * never per unit price. One configuration can exist in the cart as several
 * CartLines with different captured unit prices (price is part of
 * `CartLine.key`), so there is no single honest "old unit price" to show:
 * 1 × 8 990 plus 2 × 9 490 has no meaningful unit price, and the weighted
 * average is not even an integer. The sum — 27 970 — is unambiguous.
 *
 * Pure: neither `lines` nor `draft` is mutated, and no price is invented.
 */
export function buildPriceReview(input: {
  lines: readonly CartLine[];
  draft: ValidatedOrderDraft;
  previousSubtotal: number;
}): PriceReview {
  // Returned from every path that cannot produce an honest per-line
  // comparison. The totals are always real: both come from values the guest
  // or the server actually stated.
  const totalsOnly: PriceReview = {
    previousSubtotal: input.previousSubtotal,
    nextSubtotal: input.draft.subtotal,
    changedLines: [],
    isPartial: true,
  };

  // Fold the cart exactly as buildOrderRequest does, through the same shared
  // identity, so the groups here correspond one-to-one with the request lines
  // that produced this draft.
  const identityOrder: string[] = [];
  const cartGroups = new Map<string, FoldedCartGroup>();

  for (const line of input.lines) {
    const identity = getOrderLineIdentity({
      itemId: line.itemId,
      selectedModifiers: line.selectedModifiers,
      comment: line.comment,
    });
    const existing = cartGroups.get(identity);
    if (existing) {
      existing.quantity += line.quantity;
      existing.previousLineTotal += getCartLineTotal(line);
    } else {
      cartGroups.set(identity, {
        quantity: line.quantity,
        previousLineTotal: getCartLineTotal(line),
      });
      identityOrder.push(identity);
    }
  }

  const draftByIdentity = new Map<string, ValidatedOrderLine>();
  for (const line of input.draft.lines) {
    const identity = getOrderLineIdentity({
      itemId: line.itemId,
      selectedModifiers: line.selectedModifiers,
      comment: line.comment,
    });
    // The server rejects duplicate canonical lines outright, so two draft
    // lines sharing an identity would mean the contract has drifted.
    if (draftByIdentity.has(identity)) return totalsOnly;
    draftByIdentity.set(identity, line);
  }

  // A different number of configurations on each side means the two are not
  // describing the same order, so no pairing can be trusted.
  if (draftByIdentity.size !== cartGroups.size) return totalsOnly;

  // If the cart's own captured totals do not add up to the amount that was
  // actually submitted, then `lines` is not the cart that produced this
  // draft and the old-vs-new framing would be misleading.
  let computedCartSubtotal = 0;
  for (const group of cartGroups.values()) {
    computedCartSubtotal += group.previousLineTotal;
  }
  if (computedCartSubtotal !== input.previousSubtotal) return totalsOnly;

  const changedLines: PriceReviewLine[] = [];

  // First-appearance order, matching the cart the guest was just looking at.
  for (const identity of identityOrder) {
    const group = cartGroups.get(identity);
    const draftLine = draftByIdentity.get(identity);
    if (!group || !draftLine) return totalsOnly;

    // Identity excludes quantity on purpose — quantity is a line's value,
    // not its configuration. But the server is expected to preserve what was
    // requested, so a disagreement here means comparing totals would mix two
    // different quantities and read as a price change that is not one.
    if (draftLine.quantity !== group.quantity) return totalsOnly;

    if (group.previousLineTotal === draftLine.lineTotal) continue;

    changedLines.push({
      itemId: draftLine.itemId,
      selectedModifiers: draftLine.selectedModifiers,
      ...(draftLine.comment !== undefined ? { comment: draftLine.comment } : {}),
      quantity: draftLine.quantity,
      previousLineTotal: group.previousLineTotal,
      nextLineTotal: draftLine.lineTotal,
    });
  }

  return {
    previousSubtotal: input.previousSubtotal,
    nextSubtotal: input.draft.subtotal,
    changedLines,
    isPartial: false,
  };
}
