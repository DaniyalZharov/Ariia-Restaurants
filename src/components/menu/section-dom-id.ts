import type { MenuSectionData } from "@/lib/menu/get-menu";

/**
 * Stable DOM id for a section — built from Category.slug, never translated
 * display text or Category.id. Shared by MenuFeed (renders the target) and
 * CategoryNav (resolves + scrolls to the target), so both always agree on
 * the same id for the same section.
 */
export function sectionDomId(section: MenuSectionData): string {
  return section.kind === "popular"
    ? "menu-section-popular"
    : `menu-section-${section.category.slug}`;
}
