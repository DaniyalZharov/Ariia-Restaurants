"use client";

import { useMemo, useRef, useState } from "react";
import { formatPrice } from "@/lib/domain/money";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import type { Locale } from "@/lib/i18n/locales";
import { t } from "@/lib/i18n/t";
import type { MenuData, MenuSectionData } from "@/lib/menu/get-menu";
import type { MenuItem } from "@/lib/domain/types";
import { MenuSection } from "./MenuSection";
import type { LocalizedDish } from "./DishRow";
import { sectionDomId } from "./section-dom-id";
import { MENU_MAIN_ID } from "./menu-main-id";
import { DishSheet } from "@/components/dish/DishSheet";
import type { ConfiguredDish } from "@/components/dish/types";
import { useCart } from "@/lib/cart/CartProvider";

function localizeItems(
  items: MenuSectionData["items"],
  locale: Locale,
): LocalizedDish[] {
  return items.map((item) => ({
    id: item.id,
    slug: item.slug,
    name: item.name[locale],
    description: item.description[locale],
    price: formatPrice(item.price, locale),
    media: item.media,
    isAvailable: item.isAvailable,
  }));
}

/**
 * The single locale-sensitive client boundary for the menu. Calls
 * useLocale() exactly once and resolves every LocalizedText field to a
 * plain string here — MenuSection and DishRow beneath it never call
 * useLocale and never see a LocalizedText. Renders MenuData's sections in
 * exactly the order getMenu provides: no sorting, filtering, deduplication,
 * or Popular derivation happens here — a Popular dish is intentionally
 * rendered again in its own canonical category below.
 *
 * The tenant layout's own wrapper owns the page background and minimum
 * viewport height (see src/app/r/[restaurant]/layout.tsx) — this component
 * is responsible only for the editorial feed/content layout, not the page
 * canvas.
 *
 * Also owns the Step 9B DishSheet: `selectedItem` (the full, pre-
 * localization MenuItem — MenuSection/DishRow only ever see the already-
 * localized shape) and the ref to whichever exact trigger button was
 * tapped, since the same MenuItem can appear twice (Popular plus its
 * canonical category) and focus must return to the one actually pressed,
 * never a lookup by id alone.
 */
export function MenuFeed({ data }: { data: MenuData }) {
  const { locale } = useLocale();
  const { add } = useCart();
  const [selectedItem, setSelectedItem] = useState<MenuItem | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  // Keyed by id from the original (pre-localization) items getMenu
  // produced — a Popular duplicate shares its id with the same item in its
  // canonical category, so the Map naturally collapses that to one entry,
  // which is correct: it's the same underlying MenuItem either way.
  const itemsById = useMemo(() => {
    const map = new Map<string, MenuItem>();
    for (const section of data.sections) {
      for (const item of section.items) {
        map.set(item.id, item);
      }
    }
    return map;
  }, [data.sections]);

  function handleSelectItem(itemId: string, trigger: HTMLButtonElement) {
    const item = itemsById.get(itemId);
    if (!item) return;
    // Defense-in-depth only (Step 9F) — DishRow already never renders an
    // interactive trigger for an unavailable dish, so this should be
    // unreachable in normal operation. Silent, no console/toast/new state.
    if (!item.isAvailable) return;
    triggerRef.current = trigger;
    setSelectedItem(item);
  }

  function handleClose() {
    setSelectedItem(null);
    const trigger = triggerRef.current;
    if (trigger && trigger.isConnected) {
      // preventScroll: DishSheet's own scroll-lock cleanup is already
      // responsible for returning the page to its exact pre-open position
      // — this focus call must not additionally scroll the trigger into
      // view itself, which could fight that restoration.
      trigger.focus({ preventScroll: true });
    }
  }

  // The cart seam (Step 10C): MenuFeed owns useCart() so DishSheet never
  // has to import cart code at all. Only `result.ok` crosses back into
  // DishSheet — capped/reason/key are cart-domain details DishSheet has no
  // business knowing about. CartProvider owns all merge/cap/validation
  // logic; this is deliberately not reimplemented here.
  function handleAdd(configuredDish: ConfiguredDish): boolean {
    const result = add(configuredDish);
    return result.ok;
  }

  if (data.sections.length === 0) {
    return (
      <main
        id={MENU_MAIN_ID}
        tabIndex={-1}
        className="px-4 py-16 text-center text-sm text-[var(--muted)]"
      >
        {t(locale, "emptyMenu")}
      </main>
    );
  }

  const unavailableLabel = t(locale, "unavailableLabel");

  return (
    <>
      {/* tabIndex={-1} makes this landmark programmatically focusable
          without entering the Tab order — CartSurface focuses it when the
          cart empties and the CartBar trigger unmounts. */}
      <main id={MENU_MAIN_ID} tabIndex={-1}>
        <div className="mx-auto flex w-full flex-col gap-24 px-4 py-12 md:max-w-[500px]">
          {data.sections.map((section) => (
            <MenuSection
              key={section.id}
              id={sectionDomId(section)}
              title={
                section.kind === "popular"
                  ? t(locale, "popularSectionTitle")
                  : section.category.name[locale]
              }
              items={localizeItems(section.items, locale)}
              unavailableLabel={unavailableLabel}
              onSelectItem={handleSelectItem}
            />
          ))}
        </div>
      </main>
      <DishSheet item={selectedItem} onClose={handleClose} onAdd={handleAdd} />
    </>
  );
}
