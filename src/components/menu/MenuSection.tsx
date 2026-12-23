import { DishRow, type LocalizedDish } from "./DishRow";

/**
 * Receives already-localized display data from MenuFeed — no locale
 * context, no sorting/filtering, no knowledge of getMenu or src/data.
 * Two gap values (not accumulated child margins) produce the required
 * heading-to-first-dish vs dish-to-dish rhythm: the outer flex-col's gap
 * governs heading→list, the inner flex-col's gap governs dish→dish.
 *
 * scroll-margin-top uses the same --category-nav-height the sticky
 * CategoryNav consumes for its own height (defined once on the tenant
 * wrapper), plus a small fixed gap — so a section a user jumps/scrolls to
 * always lands fully below the nav, never partially hidden under it.
 *
 * onSelectItem is threaded straight through to each DishRow's onSelect —
 * MenuSection gains no state of its own, it only forwards which item id
 * was tapped and the exact trigger button (needed for focus return, since
 * the same MenuItem can appear twice — Popular plus its canonical
 * category — each with its own distinct trigger element). unavailableLabel
 * is likewise just forwarded through, not derived here — MenuFeed remains
 * the sole locale-resolution point.
 */
export function MenuSection({
  id,
  title,
  items,
  unavailableLabel,
  onSelectItem,
}: {
  id: string;
  title: string;
  items: LocalizedDish[];
  unavailableLabel: string;
  onSelectItem: (itemId: string, trigger: HTMLButtonElement) => void;
}) {
  return (
    <section
      id={id}
      style={{ scrollMarginTop: "calc(var(--category-nav-height) + 12px)" }}
      className="flex flex-col gap-5"
    >
      <h2 className="text-lg text-[var(--foreground)]">{title}</h2>
      <div className="flex flex-col gap-8">
        {items.map((item) => (
          <DishRow
            key={item.id}
            dish={item}
            unavailableLabel={unavailableLabel}
            onSelect={(trigger) => onSelectItem(item.id, trigger)}
          />
        ))}
      </div>
    </section>
  );
}
