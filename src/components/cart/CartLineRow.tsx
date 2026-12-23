import type { MenuItem } from "@/lib/domain/types";
import type { CartLine } from "@/lib/cart/types";
import { getCartLineTotal } from "@/lib/cart/cart-line";
import { formatPrice } from "@/lib/domain/money";
import type { Locale } from "@/lib/i18n/locales";
import { t } from "@/lib/i18n/t";
import { QuantityStepper } from "@/components/dish/QuantityStepper";
import { resolveModifierLabels } from "./modifier-labels";

export type CartLineRowProps = {
  line: CartLine;
  /** null when the id no longer resolves against the current menu — the
   * row still renders everything the CartLine itself carries. */
  item: MenuItem | null;
  /** CartSheet already resolves locale for its own content; passing it
   * through avoids a second, redundant useLocale() context read, matching
   * ModifierGroupPicker's convention for a list-rendered child. */
  locale: Locale;
  /** Pre-bound by CartSheet, which owns the cart keys — this component
   * never sees a key or imports CartProvider. */
  onIncrement: () => void;
  onDecrement: () => void;
  onRemove: () => void;
  /** Freezes this row's controls while CartSheet has an unresolved order
   * POST in flight, so the cart cannot drift away from what was submitted. */
  disabled?: boolean;
};

/**
 * One cart line, display only — no quantity controls, no remove, no click
 * target, no image. Group names are deliberately omitted: "Медиум ·
 * Перечный соус" reads as a restaurant cart, while the labelled form
 * produces redundancies like "Дополнительно: Дополнительное мясо".
 *
 * The dish name gets its own line so long names wrap freely at ~320px
 * instead of competing horizontally with the price; quantity and line total
 * share the bottom row. Step 10E.3's quantity stepper replaces the quantity
 * text in that same bottom-left slot.
 */
export function CartLineRow({
  line,
  item,
  locale,
  onIncrement,
  onDecrement,
  onRemove,
  disabled = false,
}: CartLineRowProps) {
  const name = item ? item.name[locale] : t(locale, "cartUnknownItem");
  const modifierLabels = item
    ? resolveModifierLabels(item, line.selectedModifiers, locale)
    : [];

  return (
    <li className="flex flex-col gap-1 py-4">
      <p className="text-[var(--foreground)]">{name}</p>

      {modifierLabels.length > 0 && (
        <p className="text-sm text-[var(--muted)]">
          {modifierLabels.join(" · ")}
        </p>
      )}

      {line.comment !== undefined && (
        <p className="text-sm text-[var(--muted)]">{line.comment}</p>
      )}

      {/* items-center, not items-baseline: the stepper is a 44px control
          group, which would sit wrong baseline-aligned against the price
          text. */}
      <div className="flex items-center justify-between gap-3 pt-1">
        {/* The stepper only ever emits value ± 1, so comparing against the
            current quantity unambiguously identifies the direction. Its own
            bounds (disabled at 1 and 99) line up with CartProvider's
            no-op guards, so a decrement below 1 never even reaches the
            provider from here. */}
        <QuantityStepper
          value={line.quantity}
          disabled={disabled}
          onChange={(next) => {
            if (next > line.quantity) {
              onIncrement();
            } else if (next < line.quantity) {
              onDecrement();
            }
          }}
        />
        <span className="shrink-0 font-medium text-[var(--foreground)]">
          {formatPrice(getCartLineTotal(line), locale)}
        </span>
      </div>

      {/* Its own row — stepper, price and remove together are too crowded
          at ~320px. Accessible name carries the dish so rows aren't all
          announced identically; the visible label stays just "Удалить". */}
      <button
        type="button"
        aria-label={`${t(locale, "cartRemoveLabel")}: ${name}`}
        disabled={disabled}
        onClick={onRemove}
        className="inline-flex min-h-11 items-center self-start text-sm text-[var(--muted)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-40"
      >
        {t(locale, "cartRemoveLabel")}
      </button>
    </li>
  );
}
