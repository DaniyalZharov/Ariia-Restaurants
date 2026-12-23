import type { MenuData } from "@/lib/menu/get-menu";
import type { MenuItem } from "@/lib/domain/types";
import type { Locale } from "@/lib/i18n/locales";
import type {
  OrderLineLabels,
  StoredText,
  OrderLineModifierSelection,
} from "@/lib/order/types";

/**
 * Use the authentic saved names even if the menu changes. Tickets created
 * before names were recorded use the live menu and carry a visible notice.
 *
 * Why this is not `@/lib/cart/../modifier-labels`: that helper exists to make
 * unknown ids a non-event for guests — an option id matching nothing is
 * simply never pushed, so no raw id can leak into guest UI. For staff that
 * behaviour is actively wrong. A line whose modifier silently vanished reads
 * as a plain dish, and someone would make the wrong food. Here an unresolved
 * id is **kept and flagged**, with enough of the raw id to tell two
 * unresolved selections apart.
 */

/** One resolved or deliberately-unresolved modifier selection. */
export type StaffModifierLabel = {
  /** The group's current name, or null when the group no longer exists. */
  groupName: string | null;
  /** The group's id, carried so an unresolved group is still identifiable. */
  groupId: string;
  options: Array<{
    /** The option's current name, or null when it no longer exists. */
    name: string | null;
    /** Always present, so two unresolved options are distinguishable. */
    optionId: string;
  }>;
};

export type StaffLineLabels = {
  /** Resolved name, or null when no source could supply one. */
  itemName: string | null;
  itemId: string;
  modifiers: StaffModifierLabel[];
  /** True when the dish or any modifier id failed to resolve. */
  hasUnresolved: boolean;
  /**
   * Where the names came from:
   *   "snapshot" — captured at acceptance, so historically accurate;
   *   "legacy"   — the order predates snapshot labels, so names are
   *                present-day lookups and may differ from what the guest saw.
   * Surfaced per line so the inbox can mark legacy orders honestly instead of
   * claiming every order uses current names.
   */
  source: "snapshot" | "legacy";
  usedRussianFallback?: boolean;
};

/**
 * Flattens the menu once per page render. A popular dish appears in two
 * sections as the SAME object reference (see `getMenu`), so the plain Map
 * overwrite collapses that duplication unambiguously — the same approach the
 * order route and CartSheet use.
 */
export function indexMenuItems(menu: MenuData): Map<string, MenuItem> {
  const byId = new Map<string, MenuItem>();
  for (const section of menu.sections) {
    for (const item of section.items) byId.set(item.id, item);
  }
  return byId;
}

/**
 * Resolves one stored line's labels.
 *
 * Iteration is driven from the STORED selection, not from the menu — the
 * opposite of the guest helper. Driving from the menu is what makes an
 * unknown id disappear, and an order ticket must never quietly lose a
 * modifier. Within a group, options are ordered by the menu's authored order
 * when the group resolves, so staff read them the same way twice; unresolved
 * options are appended after, since the menu cannot place them.
 */
export function resolveStaffLineLabels(
  line: {
    itemId: string;
    selectedModifiers: OrderLineModifierSelection[];
    labels?: OrderLineLabels;
  },
  itemsById: Map<string, MenuItem>,
  locale: Locale,
): StaffLineLabels {
  // 1. SAVED LABELS, when the order has them. Historically accurate, and
  //    independent of whether the dish still exists — which is the whole
  //    point: a removed dish still reads correctly.
  if (line.labels) {
    return resolveFromSnapshot(line, line.labels, locale);
  }

  // 2. LEGACY ORDER. Fall back to the current menu, then to raw identifiers.
  //    Names are NOT backfilled into storage — a present-day name is not
  //    evidence of a historical one, so the fallback is computed per render
  //    and the order is marked legacy.
  return resolveFromCurrentMenu(line, itemsById, locale);
}

/**
 * The saved-label path.
 *
 * Pairing is by id rather than position, so a stored label block whose order
 * differs from `selectedModifiers` still matches up. A selection with no
 * corresponding label falls back to the identifier — the label block is
 * display data and must never be able to hide a selection the kitchen needs.
 */
function resolveFromSnapshot(
  line: { itemId: string; selectedModifiers: OrderLineModifierSelection[] },
  labels: OrderLineLabels,
  locale: Locale,
): StaffLineLabels {
  let usedRussianFallback = false;
  function display(text: StoredText) {
    const name = text[locale];
    if (name) return name;
    // Pre-English snapshots have RU + KK. A present-day translation may
    // describe a different dish, so keep the saved name and flag it.
    usedRussianFallback = true;
    return text.ru;
  }

  let hasUnresolved = false;
  const modifiers: StaffModifierLabel[] = [];

  for (const selection of line.selectedModifiers) {
    const saved = labels.modifiers.find(
      (candidate) => candidate.groupId === selection.groupId,
    );
    if (!saved) hasUnresolved = true;

    const options: StaffModifierLabel["options"] = selection.optionIds.map(
      (optionId) => {
        const savedOption = saved?.options.find(
          (candidate) => candidate.optionId === optionId,
        );
        if (!savedOption) hasUnresolved = true;
        return {
          name: savedOption ? display(savedOption.optionName) : null,
          optionId,
        };
      },
    );

    modifiers.push({
      groupName: saved ? display(saved.groupName) : null,
      groupId: selection.groupId,
      options,
    });
  }

  return {
    itemName: display(labels.itemName),
    usedRussianFallback,
    itemId: line.itemId,
    modifiers,
    hasUnresolved,
    source: "snapshot",
  };
}

/**
 * The legacy path: resolve against today's menu, then fall back to ids.
 *
 * Iteration is driven from the STORED selection, not from the menu — the
 * opposite of the guest helper. Driving from the menu is what makes an
 * unknown id disappear, and an order ticket must never quietly lose a
 * modifier. Within a group, options are ordered by the menu's authored order
 * when the group resolves, so staff read them the same way twice; unresolved
 * options are appended after, since the menu cannot place them.
 */
function resolveFromCurrentMenu(
  line: { itemId: string; selectedModifiers: OrderLineModifierSelection[] },
  itemsById: Map<string, MenuItem>,
  locale: Locale,
): StaffLineLabels {
  const item = itemsById.get(line.itemId) ?? null;
  const itemName = item ? item.name[locale] : null;
  let hasUnresolved = item === null;

  const modifiers: StaffModifierLabel[] = [];

  for (const selection of line.selectedModifiers) {
    const group =
      item?.modifierGroups?.find((candidate) => candidate.id === selection.groupId) ??
      null;
    if (!group) hasUnresolved = true;

    const resolved: StaffModifierLabel["options"] = [];
    const unresolved: StaffModifierLabel["options"] = [];

    if (group) {
      for (const option of group.options) {
        if (selection.optionIds.includes(option.id)) {
          resolved.push({ name: option.name[locale], optionId: option.id });
        }
      }
      const known = new Set(group.options.map((option) => option.id));
      for (const optionId of selection.optionIds) {
        if (!known.has(optionId)) {
          unresolved.push({ name: null, optionId });
          hasUnresolved = true;
        }
      }
    } else {
      // The group is gone from the menu, so no option can be named — but
      // every one is still listed rather than dropped.
      for (const optionId of selection.optionIds) {
        unresolved.push({ name: null, optionId });
      }
    }

    modifiers.push({
      groupName: group ? group.name[locale] : null,
      groupId: selection.groupId,
      options: [...resolved, ...unresolved],
    });
  }

  return {
    itemName,
    itemId: line.itemId,
    modifiers,
    hasUnresolved,
    source: "legacy",
  };
}
