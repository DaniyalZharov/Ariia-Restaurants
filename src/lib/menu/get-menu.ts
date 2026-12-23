import type { Category, MenuItem, Restaurant } from "@/lib/domain/types";
import { categories as ariiaCategories } from "@/data/restaurants/ariia/categories";
import { menuItems as ariiaMenuItems } from "@/data/restaurants/ariia/menu-items";
import { RESTAURANT_ID as ARIIA_RESTAURANT_ID } from "@/data/restaurants/ariia/restaurant";

// "Popular" is derived from badges.includes("popular"), never a stored
// Category — a popular item still also appears in its own real category
// section below; that duplication is correct product behavior.
export type MenuSectionData =
  | {
      kind: "popular";
      id: string;
      items: MenuItem[];
    }
  | {
      kind: "category";
      id: string;
      category: Category;
      items: MenuItem[];
    };

export type MenuData = {
  sections: MenuSectionData[];
};

type StaticMenuSource = {
  categories: Category[];
  menuItems: MenuItem[];
};

// The only tenant-specific mapping in this file. Everything below reads
// through this registry keyed by restaurant.id and contains no
// restaurant-specific branching — swapping this for a database/API/POS
// lookup later should not require touching the algorithm.
const STATIC_MENU_SOURCES: Record<string, StaticMenuSource> = {
  [ARIIA_RESTAURANT_ID]: {
    categories: ariiaCategories,
    menuItems: ariiaMenuItems,
  },
};

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function byCategoryOrder(a: Category, b: Category): number {
  return a.sortOrder - b.sortOrder || compareIds(a.id, b.id);
}

function byItemOrder(a: MenuItem, b: MenuItem): number {
  return a.sortOrder - b.sortOrder || compareIds(a.id, b.id);
}

/**
 * Resolves a restaurant's menu into presentation-ready sections. Receives an
 * already-resolved Restaurant — never calls resolveTenant itself, that's
 * the route/layout layer's job. Backed by static data today; the public
 * contract (MenuData/MenuSectionData) is meant to stay stable when the
 * source becomes a database/API/POS later.
 *
 * All filtering (tenant ownership, active category, active item, item's
 * category must survive) and all sorting (deterministic, never relying on
 * source array order) happens here — callers never re-check any of it.
 *
 * isActive vs. isAvailable (Step 9F): canonical category membership only
 * ever depends on isActive (published in the guest menu at all) — an
 * active-but-temporarily-unavailable item still belongs to its category,
 * and a category whose active items are all unavailable is NOT emptied by
 * that. Popular is the one place isAvailable also matters: an unavailable
 * item is excluded from Popular even though it keeps its canonical spot.
 */
export async function getMenu(restaurant: Restaurant): Promise<MenuData> {
  const source = STATIC_MENU_SOURCES[restaurant.id];
  if (!source) {
    return { sections: [] };
  }

  const activeCategories = source.categories
    .filter(
      (category) => category.restaurantId === restaurant.id && category.isActive,
    )
    .slice()
    .sort(byCategoryOrder);

  // Grouping by scanning per active category — rather than filtering items
  // independently and looking categories up afterward — is what guarantees
  // an item whose category is unknown or inactive is never selected at all,
  // with no separate "does this category survive" check required.
  const itemsByCategory = activeCategories.map((category) => ({
    category,
    items: source.menuItems
      .filter(
        (item) =>
          item.restaurantId === restaurant.id &&
          item.isActive &&
          item.categoryId === category.id,
      )
      .slice()
      .sort(byItemOrder),
  }));

  const categorySections: MenuSectionData[] = itemsByCategory
    .filter(({ items }) => items.length > 0)
    .map(({ category, items }) => ({
      kind: "category" as const,
      id: category.id,
      category,
      items,
    }));

  const popularItems = itemsByCategory
    .flatMap(({ category, items }) =>
      items
        // Unavailable items are excluded from Popular (Step 9F) — they
        // still belong to their canonical category above, unaffected by
        // this filter, since canonical membership only ever depended on
        // isActive, never isAvailable.
        .filter((item) => item.badges.includes("popular") && item.isAvailable)
        .map((item) => ({ category, item })),
    )
    .sort(
      (a, b) =>
        a.category.sortOrder - b.category.sortOrder ||
        byItemOrder(a.item, b.item),
    )
    .map(({ item }) => item);

  const sections: MenuSectionData[] =
    popularItems.length > 0
      ? [
          { kind: "popular" as const, id: "popular", items: popularItems },
          ...categorySections,
        ]
      : categorySections;

  return { sections };
}
