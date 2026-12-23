import type { MediaAsset } from "@/lib/domain/types";
import { DishMedia } from "@/components/media/DishMedia";

/** Already localized to a single string per field — never a LocalizedText. */
export type LocalizedDish = {
  id: string;
  slug: string;
  name: string;
  description: string;
  price: string;
  media: MediaAsset;
  isAvailable: boolean;
};

/**
 * Editorial field order is deliberate: media, name, description, price —
 * price closes the row rather than leading it, so this doesn't read as an
 * ecommerce/delivery-app listing. No outer margin here; spacing between
 * rows is MenuSection's job via a parent gap, not this component's.
 *
 * Text fields are a compact nested block (not one flat gap) so name and
 * description read as one tight unit while price still closes the row with
 * a bit more air: name→description and description→price need different
 * gap sizes, which a single `gap` on one flex container can't express —
 * hence the extra nesting rather than per-field margins.
 *
 * Tap target: a single transparent full-row <button> overlay, not the row
 * itself made interactive — its accessible name is the dish name alone
 * (never the description), and it stays a plain sibling of the row's real
 * content rather than a wrapper around it, so there's no nested-button
 * hazard if a future step ever adds another interactive element inside.
 *
 * Unavailable dishes (isAvailable === false, Step 9F) render as ordinary,
 * non-interactive content instead: no full-row button, no onSelect call,
 * poster-only media (DishMedia is reserved for orderable dishes, so an
 * unavailable item never occupies one of the coordinator's limited
 * playback slots), and the unavailable status appears immediately after
 * the name, ahead of the description. Price still renders normally —
 * availability and pricing are separate concerns. This branch is visually
 * unchanged for available dishes: same classes, same structure as before.
 */
export function DishRow({
  dish,
  unavailableLabel,
  onSelect,
}: {
  dish: LocalizedDish;
  unavailableLabel: string;
  onSelect: (trigger: HTMLButtonElement) => void;
}) {
  if (!dish.isAvailable) {
    return (
      <article className="flex flex-col gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element -- deliberate, matches DishMedia's own poster <img> (see Step 5 proposal for the next/image vs img tradeoff). */}
        <img
          src={dish.media.posterUrl}
          alt={dish.name}
          className="aspect-[4/5] w-full object-cover opacity-70"
        />
        <div className="flex flex-col gap-2">
          <div className="flex flex-col gap-1">
            <h3 className="text-[var(--foreground)]">{dish.name}</h3>
            <p className="text-sm text-[var(--muted)]">{unavailableLabel}</p>
          </div>
          <p className="text-[var(--muted)]">{dish.description}</p>
          <p className="text-[var(--foreground)]">{dish.price}</p>
        </div>
      </article>
    );
  }

  return (
    <article className="relative flex flex-col gap-3">
      <DishMedia media={dish.media} alt={dish.name} />
      <div className="flex flex-col gap-2">
        <div className="flex flex-col gap-1">
          <h3 className="text-[var(--foreground)]">{dish.name}</h3>
          <p className="text-[var(--muted)]">{dish.description}</p>
        </div>
        <p className="text-[var(--foreground)]">{dish.price}</p>
      </div>
      <button
        type="button"
        aria-label={dish.name}
        onClick={(event) => onSelect(event.currentTarget)}
        className="absolute inset-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
      />
    </article>
  );
}
