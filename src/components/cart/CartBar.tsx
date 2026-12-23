"use client";

import type { RefObject } from "react";
import { useCart } from "@/lib/cart/CartProvider";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { t } from "@/lib/i18n/t";
import { formatPrice } from "@/lib/domain/money";

export type CartBarProps = {
  onOpen: () => void;
  // The exact element focus returns to when CartSheet closes — owned by
  // CartSurface, not by this component.
  triggerRef: RefObject<HTMLButtonElement | null>;
};

// Shared by both the spacer and the visible bar below so their footprints
// can never drift apart — deliberately a local constant, not a global CSS
// custom property, since both consumers live in this one file.
const CART_BAR_HEIGHT = "3.5rem";

/**
 * Renders nothing at all while the cart is empty — no disabled placeholder,
 * no reserved gap.
 *
 * Renders an in-flow spacer ahead of the fixed bar so the last menu item
 * never ends up hidden behind it — see CART_BAR_HEIGHT above for how the
 * two stay in sync. The bar's own background extends to the true bottom
 * edge (bottom: 0); the safe-area inset is inner padding, not an offset on
 * the box itself, so the surface reads as attached to the edge rather than
 * floating above a gap.
 *
 * Step 10E.1 made it interactive through one explicit CTA button rather
 * than by turning the whole surface into a button: the summary stays
 * readable status, the accessible name stays short and stable instead of
 * becoming the whole "В заказе: 3 18 970 ₸" string, and a 56px-tall
 * full-width pressable strip pinned to the bottom edge can't be hit by
 * accident while scrolling.
 */
export function CartBar({ onOpen, triggerRef }: CartBarProps) {
  const { totalQuantity, subtotal } = useCart();
  const { locale } = useLocale();

  if (totalQuantity <= 0) return null;

  return (
    <>
      <div
        aria-hidden="true"
        style={{
          height: `calc(${CART_BAR_HEIGHT} + env(safe-area-inset-bottom))`,
        }}
      />
      <div
        className="fixed inset-x-0 bottom-0 z-10 border-t border-[var(--border)] bg-[var(--surface)]"
        style={{
          paddingBottom: "env(safe-area-inset-bottom)",
        }}
      >
        {/* Three compact regions have to coexist at ~320px: the count
            truncates first (it degrades most gracefully), while the price
            and the CTA never shrink — the CTA in particular must keep its
            44px touch target. */}
        <div
          className="mx-auto flex w-full items-center gap-3 px-4 md:max-w-[500px]"
          style={{ height: CART_BAR_HEIGHT }}
        >
          <span className="truncate text-sm text-[var(--foreground)]">
            {t(locale, "cartSummaryLabel")}: {totalQuantity}
          </span>
          <span className="ml-auto shrink-0 font-medium text-[var(--foreground)]">
            {formatPrice(subtotal, locale)}
          </span>
          <button
            ref={triggerRef}
            type="button"
            aria-label={t(locale, "cartOpenAriaLabel")}
            onClick={onOpen}
            className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-md bg-[var(--accent)] px-4 text-sm font-medium text-[var(--accent-foreground)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
          >
            {t(locale, "cartOpenLabel")}
          </button>
        </div>
      </div>
    </>
  );
}
