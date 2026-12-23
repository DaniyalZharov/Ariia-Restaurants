import type { Locale } from "@/lib/i18n/locales";
import { t } from "@/lib/i18n/t";
import { formatPrice } from "@/lib/domain/money";
import type { ModifierGroup } from "@/lib/domain/types";

export type ModifierGroupPickerProps = {
  group: ModifierGroup;
  selectedIds: string[];
  onChange: (selectedIds: string[]) => void;
  /** DishSheet already resolves locale for its own content; passing it
   * through avoids a second, redundant useLocale() context read for what
   * is otherwise a pure, easily-reasoned-about function of its props. */
  locale: Locale;
  /** DishSheet owns validity (selectedCount vs. min/maxSelections) and
   * hasAttemptedSubmit — this component only renders whatever it's told,
   * it never derives or stores validity itself. */
  showError?: boolean;
};

/**
 * Renders one ModifierGroup's native radio/checkbox controls and turns a
 * click into the next selectedIds array — DishSheet owns and stores the
 * actual selection state, this component only derives the next value.
 *
 * Control choice is derived from min/max, never a stored `type` field (the
 * domain model deliberately has none):
 *   - minSelections=1, maxSelections=1 -> radio (required single choice)
 *   - minSelections=0, maxSelections=1 -> checkbox, at most one selected
 *     (native radios can't deselect themselves, so a plain checkbox is
 *     used instead of inventing a synthetic "None" option)
 *   - maxSelections>1                  -> checkbox, up to maxSelections
 */
export function ModifierGroupPicker({
  group,
  selectedIds,
  onChange,
  locale,
  showError = false,
}: ModifierGroupPickerProps) {
  const isRequiredSingle =
    group.minSelections === 1 && group.maxSelections === 1;
  const isMulti = group.maxSelections > 1;
  const inputType = isRequiredSingle ? "radio" : "checkbox";
  const errorId = `modifier-group-error-${group.id}`;

  function handleOptionToggle(optionId: string) {
    if (isRequiredSingle) {
      onChange([optionId]);
      return;
    }

    const isSelected = selectedIds.includes(optionId);
    if (isSelected) {
      onChange(selectedIds.filter((id) => id !== optionId));
      return;
    }

    if (!isMulti) {
      // Optional single: selecting a new option always replaces whatever
      // (if anything) was selected before — never a second selection.
      onChange([optionId]);
      return;
    }

    // Multi-choice: the selectedIds.length <= maxSelections invariant is
    // enforced right here, not just visually — an attempt to add past the
    // max is silently ignored rather than ever producing an invalid array.
    if (selectedIds.length >= group.maxSelections) {
      return;
    }
    onChange([...selectedIds, optionId]);
  }

  return (
    <fieldset
      className={`flex flex-col gap-3 border-t pt-4 ${
        showError ? "border-[var(--accent)]" : "border-[var(--border)]"
      }`}
      aria-describedby={showError ? errorId : undefined}
    >
      <legend className="mb-1 flex items-baseline gap-2 text-sm text-[var(--foreground)]">
        <span>{group.name[locale]}</span>
        {group.minSelections > 0 && (
          <span className="text-xs text-[var(--muted)]">
            {t(locale, "requiredLabel")}
          </span>
        )}
      </legend>

      <div className="flex flex-col gap-2">
        {group.options.map((option) => {
          const checked = selectedIds.includes(option.id);
          const maxReached =
            isMulti && !checked && selectedIds.length >= group.maxSelections;

          return (
            <label
              key={option.id}
              className={`flex items-center justify-between gap-3 py-1 ${
                maxReached ? "cursor-not-allowed opacity-50" : "cursor-pointer"
              }`}
            >
              <span className="flex items-center gap-2 text-[var(--foreground)]">
                <input
                  type={inputType}
                  name={isRequiredSingle ? group.id : undefined}
                  checked={checked}
                  aria-disabled={maxReached || undefined}
                  aria-invalid={showError || undefined}
                  onChange={() => handleOptionToggle(option.id)}
                  className="h-4 w-4 accent-[var(--accent)]"
                />
                {option.name[locale]}
              </span>
              {option.priceDelta !== 0 && (
                <span className="text-sm text-[var(--muted)]">
                  {option.priceDelta > 0 ? "+" : "-"}
                  {formatPrice(Math.abs(option.priceDelta), locale)}
                </span>
              )}
            </label>
          );
        })}
      </div>

      {showError && (
        <p id={errorId} role="alert" className="text-xs text-[var(--accent)]">
          {t(locale, "chooseRequiredOptionLabel")}
        </p>
      )}
    </fieldset>
  );
}
