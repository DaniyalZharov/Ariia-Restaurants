import { useLocale } from "@/lib/i18n/LocaleProvider";
import { t } from "@/lib/i18n/t";

// UI safety bound only — not inventory, POS, or a restaurant/domain rule.
// One fixed-purpose call site in Step 9D, so these stay component-local
// constants rather than props.
const MIN_QUANTITY = 1;
const MAX_QUANTITY = 99;

export type QuantityStepperProps = {
  value: number;
  onChange: (value: number) => void;
  /** Locks both buttons regardless of bounds — used by CartSheet to freeze
   * cart editing while an order POST is unresolved. Optional and defaulting
   * to false, so DishSheet's existing call site is unaffected. */
  disabled?: boolean;
};

/**
 * [ − ]  value  [ + ] — native buttons only, no editable numeric input, no
 * long-press/press-and-hold repeat. Native `disabled` at the bounds is
 * correct here (unlike ModifierGroupPicker's max-reached checkboxes): a
 * stepper bound genuinely has nothing left to do, there's no sibling
 * option whose discoverability disabling would hurt.
 */
export function QuantityStepper({
  value,
  onChange,
  disabled = false,
}: QuantityStepperProps) {
  const { locale } = useLocale();

  return (
    <div className="flex items-center gap-4">
      <button
        type="button"
        aria-label={t(locale, "decreaseQuantityLabel")}
        disabled={disabled || value <= MIN_QUANTITY}
        onClick={() => onChange(value - 1)}
        className="flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border)] text-lg text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-40"
      >
        <span aria-hidden="true">−</span>
      </button>
      <span className="w-6 text-center text-[var(--foreground)]">{value}</span>
      <button
        type="button"
        aria-label={t(locale, "increaseQuantityLabel")}
        disabled={disabled || value >= MAX_QUANTITY}
        onClick={() => onChange(value + 1)}
        className="flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border)] text-lg text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-40"
      >
        <span aria-hidden="true">+</span>
      </button>
    </div>
  );
}
