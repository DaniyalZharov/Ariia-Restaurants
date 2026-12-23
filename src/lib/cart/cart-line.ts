import type { ConfiguredDish } from "@/components/dish/types";
import type { CartLine, CartLineModifierSelection } from "./types";

/**
 * Defensive re-normalization at the cart boundary — DishSheet already trims
 * before emitting ConfiguredDish, but this doesn't trust that upstream
 * invariant blindly. Trims outer whitespace only; a whitespace-only or
 * absent comment canonicalizes to `undefined` (no comment at all). Internal
 * whitespace, newlines, and case are never touched — different internal
 * formatting is a genuinely different comment, not the same one restyled.
 */
export function normalizeCartComment(comment?: string): string | undefined {
  if (comment === undefined) return undefined;
  const trimmed = comment.trim();
  return trimmed === "" ? undefined : trimmed;
}

/**
 * Canonicalizes selected modifiers for identity purposes. Group order and
 * option order are both accidental (source/authoring order and tap order
 * respectively — see ModifierGroup's own doc comment: array position is
 * "authoritative display order", nothing more), so both are sorted here,
 * using copies only — the input array and its nested optionIds arrays are
 * never mutated. A group with zero selected options is removed entirely, so
 * an explicit `{ groupId, optionIds: [] }` canonicalizes identically to
 * that group being absent altogether.
 */
export function canonicalizeSelectedModifiers(
  selectedModifiers: ConfiguredDish["selectedModifiers"],
): CartLineModifierSelection[] {
  return selectedModifiers
    .filter((selection) => selection.optionIds.length > 0)
    .map((selection) => ({
      groupId: selection.groupId,
      optionIds: [...selection.optionIds].sort(),
    }))
    .sort((a, b) => (a.groupId < b.groupId ? -1 : a.groupId > b.groupId ? 1 : 0));
}

/**
 * Deterministic identity for "may these two additions occupy the same cart
 * line" — restaurant, item, canonical modifiers, normalized comment, AND
 * unitPrice. Price participates because this key is also the sole line
 * identifier (no separate line id exists): two additions that would price
 * differently must never collapse into one line. Takes already-canonical
 * inputs (see canonicalizeSelectedModifiers/normalizeCartComment) rather
 * than raw ConfiguredDish fields, so it stays a small, independently
 * testable step.
 *
 * Built from a fixed-property-order plain object rather than a
 * hand-delimited string: comment is free guest text, and JSON.stringify
 * already escapes every JSON-structural character inside string values, so
 * two different logical inputs can't be crafted to collide into the same
 * key string the way a hand-rolled delimiter format could.
 */
export function getCartLineKey(input: {
  restaurantId: string;
  itemId: string;
  selectedModifiers: CartLineModifierSelection[];
  comment: string | undefined;
  unitPrice: number;
}): string {
  return JSON.stringify({
    restaurantId: input.restaurantId,
    itemId: input.itemId,
    selectedModifiers: input.selectedModifiers,
    comment: input.comment ?? null,
    unitPrice: input.unitPrice,
  });
}

/**
 * The sole ConfiguredDish -> CartLine constructor. Pure: never mutates
 * `configuredDish` or any of its nested arrays. Quantity and unitPrice pass
 * through unchanged — clamping or merging quantity across additions is a
 * Step 10B concern, not this constructor's.
 */
export function createCartLine(configuredDish: ConfiguredDish): CartLine {
  const canonicalModifiers = canonicalizeSelectedModifiers(
    configuredDish.selectedModifiers,
  );
  const normalizedComment = normalizeCartComment(configuredDish.comment);
  const key = getCartLineKey({
    restaurantId: configuredDish.restaurantId,
    itemId: configuredDish.itemId,
    selectedModifiers: canonicalModifiers,
    comment: normalizedComment,
    unitPrice: configuredDish.unitPrice,
  });

  return {
    key,
    restaurantId: configuredDish.restaurantId,
    itemId: configuredDish.itemId,
    quantity: configuredDish.quantity,
    selectedModifiers: canonicalModifiers,
    unitPrice: configuredDish.unitPrice,
    ...(normalizedComment !== undefined ? { comment: normalizedComment } : {}),
  };
}

/** unitPrice * quantity. No currency formatting — that's a presentation concern (see lib/domain/money.ts). */
export function getCartLineTotal(line: CartLine): number {
  return line.unitPrice * line.quantity;
}
