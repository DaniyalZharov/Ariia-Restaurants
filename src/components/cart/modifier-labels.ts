import type { MenuItem } from "@/lib/domain/types";
import type { Locale } from "@/lib/i18n/locales";

/**
 * Resolves selected modifiers into display labels by iterating the MENU's own
 * authored order — groups in `item.modifierGroups` order, options in each
 * group's `options` order — never the order stored on the selection. Stored
 * order is canonicalized (groups and optionIds both sorted) for ORDER
 * IDENTITY only, and using it here would surface lexical id order to the
 * guest.
 *
 * Driving iteration from the menu side is also what makes unknown ids a
 * non-event: an optionId that matches no option is simply never pushed, and a
 * groupId that matches no group is simply never visited — no guard, no
 * placeholder, and no raw id can leak into the UI. Nothing here mutates the
 * selection or any menu array.
 *
 * Shared by CartLineRow and CartSheet's price review, which must label the
 * same configuration identically — two configurations of one dish are only
 * distinguishable by these labels.
 */
export function resolveModifierLabels(
  item: MenuItem,
  selectedModifiers: ReadonlyArray<{ groupId: string; optionIds: string[] }>,
  locale: Locale,
): string[] {
  const labels: string[] = [];

  for (const group of item.modifierGroups ?? []) {
    const selection = selectedModifiers.find(
      (entry) => entry.groupId === group.id,
    );
    if (!selection) continue;

    for (const option of group.options) {
      if (selection.optionIds.includes(option.id)) {
        labels.push(option.name[locale]);
      }
    }
  }

  return labels;
}
