"use client";

import { useEffect, useRef, useState } from "react";
import type { MenuItem, ModifierGroup } from "@/lib/domain/types";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { t } from "@/lib/i18n/t";
import { formatPrice } from "@/lib/domain/money";
import { useTenant } from "@/lib/tenant/TenantProvider";
import { useBodyScrollLock } from "@/lib/ui/useBodyScrollLock";
import { useDialogMotion } from "@/lib/ui/useDialogMotion";
import { ModifierGroupPicker } from "./ModifierGroupPicker";
import { QuantityStepper } from "./QuantityStepper";
import type { ConfiguredDish } from "./types";

export type DishSheetProps = {
  item: MenuItem | null;
  onClose: () => void;
  // Returns whether the configured dish was accepted — DishSheet only
  // needs that boolean, never the caller's own reason/detail for a
  // rejection (that's cart-domain, not dish-configuration, information).
  // true closes the sheet exactly as before; false keeps the current
  // configuration and the sheet open, unchanged.
  onAdd: (configuredDish: ConfiguredDish) => boolean;
};

/** UI-local Step 9C state only — never a domain/global SelectedModifier
 * type. Keyed by ModifierGroup.id, value is that group's selected
 * ModifierOption ids, in no particular required order. */
type SelectedByGroup = Record<string, string[]>;

// UI/prototype guard only — never a domain/MenuItem field, never a POS
// assumption.
const MAX_COMMENT_LENGTH = 250;

function createDefaultSelections(item: MenuItem): SelectedByGroup {
  const selections: SelectedByGroup = {};
  for (const group of item.modifierGroups ?? []) {
    selections[group.id] = group.options
      .filter((option) => option.isDefault)
      .map((option) => option.id);
  }
  return selections;
}

/**
 * Iterates each group's OWN options and tests id membership, rather than
 * iterating selectedIds and calling options.find(...).priceDelta — the
 * latter can return undefined for an unknown/stale id and risk NaN. This
 * way an unknown id simply never matches anything and contributes 0,
 * with no error, no NaN, and no mutation of `selections`.
 */
function calculateModifierDelta(
  item: MenuItem,
  selections: SelectedByGroup,
): number {
  let delta = 0;
  for (const group of item.modifierGroups ?? []) {
    const selectedIds = selections[group.id] ?? [];
    for (const option of group.options) {
      if (selectedIds.includes(option.id)) {
        delta += option.priceDelta;
      }
    }
  }
  return delta;
}

/**
 * A group with minSelections=0 and nothing selected is valid; a dish with
 * no modifier groups is vacuously valid (every([]) === true).
 */
function isGroupValid(group: ModifierGroup, selections: SelectedByGroup): boolean {
  const selectedCount = (selections[group.id] ?? []).length;
  return (
    selectedCount >= group.minSelections && selectedCount <= group.maxSelections
  );
}

/**
 * Poster, localized name/description, base price, an optional per-dish
 * comment, any modifier groups the item has, quantity + live total, and
 * (Step 9E) an Add to Order CTA that emits a ConfiguredDish — still no
 * cart, no line identity, no order API.
 *
 * Always mounted by the caller (even while `item` is null) so this
 * <dialog> DOM node keeps a stable identity across rerenders — open/closed
 * state lives on that node itself via showModal()/close(), never via
 * conditional mounting or a key, so an ordinary MenuFeed rerender (locale
 * change, table session update, ...) can never lose it. Content is
 * conditional on `item`, but the dialog element itself is not — retaining
 * no separate "last item" state, since Step 9B has no close animation for
 * that to matter for.
 */
export function DishSheet({ item, onClose, onAdd }: DishSheetProps) {
  const { locale } = useLocale();
  const restaurant = useTenant();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const modifierGroupRefs = useRef<Map<string, HTMLElement>>(new Map());

  const [selections, setSelections] = useState<SelectedByGroup>({});
  const [quantity, setQuantity] = useState(1);
  const [comment, setComment] = useState("");
  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState(false);

  // Owns the showModal()/close() reconciliation that used to live in its own
  // effect below, plus the enter/exit choreography. `item !== null` is this
  // sheet's open intent. The hook knows nothing about dishes, modifiers or
  // the cart — it only animates; every close decision stays in this file.
  //
  // One deliberate asymmetry it handles: a guest-initiated close animates,
  // but `item` going null externally (ownership lost, teardown, routing)
  // closes immediately, because this sheet's content is conditional on `item`
  // and animating an empty shell would look worse than closing at once.
  const { requestClose, isClosing } = useDialogMotion({
    dialogRef,
    open: item !== null,
  });

  // Reset only for a new dish or a fresh opening, never on a language change.
  const [activeId, setActiveId] = useState<string | undefined>(undefined);
  if (activeId !== item?.id) {
    setActiveId(item?.id);
    if (item) {
      setSelections(createDefaultSelections(item));
      setQuantity(1);
      setComment("");
      setHasAttemptedSubmit(false);
    }
  }

  /**
   * Escape. `preventDefault()` suppresses the browser's own immediate close,
   * so the animated path is the only one that runs — there is no second,
   * native close racing it. Dismissal by Escape is unchanged from the
   * guest's point of view, it simply has weight now.
   */
  function handleCancel(event: { preventDefault: () => void }) {
    event.preventDefault();
    requestClose();
  }

  function handleGroupChange(groupId: string, selectedIds: string[]) {
    setSelections((previous) => ({ ...previous, [groupId]: selectedIds }));
  }

  // Derived every render, never stored: display-only pricing, not
  // authoritative future order pricing. Signed priceDeltas flow through
  // naturally — nothing here clamps to >= 0.
  const modifierDelta = item ? calculateModifierDelta(item, selections) : 0;
  const unitPrice = item ? item.price + modifierDelta : 0;
  const totalPrice = unitPrice * quantity;
  const allModifierGroupsValid = item
    ? (item.modifierGroups ?? []).every((group) => isGroupValid(group, selections))
    : true;

  function scrollToFirstInvalidGroup() {
    const container = scrollAreaRef.current;
    if (!container || !item) return;

    const firstInvalidGroup = (item.modifierGroups ?? []).find(
      (group) => !isGroupValid(group, selections),
    );
    if (!firstInvalidGroup) return;

    const target = modifierGroupRefs.current.get(firstInvalidGroup.id);
    if (!target) return;

    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const alreadyVisible =
      targetRect.top >= containerRect.top && targetRect.bottom <= containerRect.bottom;
    if (alreadyVisible) return;

    // Read the preference right at the moment we need it rather than
    // tracking it as reactive state — nothing else in this component reads
    // reduced-motion, so there's no reason to rerender DishSheet whenever
    // the OS preference changes.
    const prefersReducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    target.scrollIntoView({
      block: "nearest",
      behavior: prefersReducedMotion ? "auto" : "smooth",
    });
  }

  function handleAddClick() {
    // REQUIRED, and not redundant with the exit's pointer-events: none. That
    // CSS stops taps on the leaving surface but not Enter/Space on a button
    // that still holds focus, and requestClose's own idempotency guard would
    // come too late — by then onAdd would already have mutated the cart a
    // second time. This is the guard that makes a duplicate add impossible.
    if (isClosing) return;
    if (!item) return;

    if (!allModifierGroupsValid) {
      setHasAttemptedSubmit(true);
      scrollToFirstInvalidGroup();
      return;
    }

    const trimmedComment = comment.trim();
    const configuredDish: ConfiguredDish = {
      restaurantId: restaurant.id,
      itemId: item.id,
      quantity,
      selectedModifiers: (item.modifierGroups ?? [])
        .map((group) => ({ groupId: group.id, optionIds: selections[group.id] ?? [] }))
        .filter((entry) => entry.optionIds.length > 0),
      unitPrice,
      ...(trimmedComment !== "" ? { comment: trimmedComment } : {}),
    };

    const accepted = onAdd(configuredDish);
    if (accepted) {
      // Same verified close path as the X button — the native `close`
      // event this eventually triggers is what drives onClose, body unlock,
      // scrollY restoration, and trigger focus, exactly as it always has.
      // The cart mutation above is already committed synchronously; only the
      // visual close is deferred to the end of the exit animation. On
      // rejection, everything is deliberately left untouched: quantity,
      // modifier selections, and comment stay exactly as the guest left
      // them, and the sheet stays open.
      requestClose();
    }
  }

  // The dialog's native `close` event is the single source of truth for
  // "this is now closed" — it fires the same way whether triggered by the
  // close button's dialog.close() call, a successful Add, Escape, or the
  // effect above, so React state (selectedItem, owned by the caller) can
  // never drift out of sync with the DOM's own open/closed state.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.addEventListener("close", onClose);
    return () => dialog.removeEventListener("close", onClose);
  }, [onClose]);

  // Background scroll lock while the sheet is open. The capture/restore
  // details (and why overflow:hidden alone was not enough on iPhone) live
  // in the hook. It is not reentrant: DishSheet and CartSheet must never be
  // open simultaneously.
  // Released at the START of the exit, not at the end of it.
  //
  // The lock pins the page with `position: fixed` and restores the exact
  // scroll offset when it releases. That release is where any positional
  // correction happens — unpinning the body, re-establishing the document's
  // scroll height, and scrolling back to the captured offset.
  //
  // Keyed on `item !== null` alone, the release landed on the native `close`
  // event, i.e. AFTER the dialog was already gone. That was invisible before
  // Step 11E because `close()` fired immediately, so the page was revealed
  // and settled within one task. With an animated exit the backdrop has
  // already faded to transparent ~50ms before `close()`, so the guest is
  // looking at the fully visible menu when the correction happens — and on
  // iPhone it reads as the menu jumping vertically after the sheet leaves.
  //
  // Adding `&& !isClosing` moves that correction back under cover: the page
  // settles while the sheet is still travelling and the scrim is still up, so
  // it is already at rest by the time anything can see it. The dialog is
  // `position: fixed` in the top layer, so unpinning the body cannot move it,
  // and the page stays inert for the rest of the exit because a modal dialog
  // blocks input to everything behind it.
  //
  // Under reduced motion `isClosing` never becomes true, so this behaves
  // exactly as it did before — there is no animation to hide anything behind.
  useBodyScrollLock(item !== null && !isClosing);

  // iOS keyboard mitigation for the sheet's FIRST text input (the comment
  // textarea). Does not touch the body lock above at all, and does not
  // resize the dialog/scroll container — it only ever adds EXTRA bottom
  // space inside the existing scroll area's own content, on top of the
  // existing safe-area padding, so the guest can still scroll the last bit
  // of content (including the textarea) up above where the software
  // keyboard occludes the visual viewport.
  //
  // Keyboard/VisualViewport movement is an external browser-layout signal,
  // not something DishSheet needs to rerender for — this writes directly
  // to the existing scroll area's own inline style instead of going
  // through React state, so there is no setState in this effect at all.
  // Gracefully does nothing if VisualViewport or the scroll area ref isn't
  // available.
  useEffect(() => {
    if (!item) return;
    const viewport = window.visualViewport;
    const scrollArea = scrollAreaRef.current;
    if (!viewport || !scrollArea) return;

    const previousPaddingBottom = scrollArea.style.paddingBottom;

    function updateInset() {
      const inset = Math.max(
        0,
        window.innerHeight - viewport!.height - viewport!.offsetTop,
      );
      if (inset > 0) {
        scrollArea!.style.paddingBottom = `calc(env(safe-area-inset-bottom) + ${inset}px)`;
      } else {
        // Nothing left to compensate for — restore the previous inline
        // value so the existing Tailwind safe-area class is the source of
        // truth again, rather than leaving a stale "+0px" override.
        scrollArea!.style.paddingBottom = previousPaddingBottom;
      }
    }

    updateInset();
    viewport.addEventListener("resize", updateInset);
    viewport.addEventListener("scroll", updateInset);
    return () => {
      viewport.removeEventListener("resize", updateInset);
      viewport.removeEventListener("scroll", updateInset);
      scrollArea.style.paddingBottom = previousPaddingBottom;
    };
  }, [item]);

  return (
    <dialog
      ref={dialogRef}
      onCancel={handleCancel}
      aria-labelledby="dish-sheet-title"
      className="dish-sheet fixed inset-x-0 top-auto bottom-0 m-0 hidden max-h-[85dvh] w-full max-w-none flex-col overflow-hidden rounded-t-2xl border-0 bg-[var(--surface)] p-0 text-[var(--foreground)] open:flex md:inset-0 md:m-auto md:max-h-[80dvh] md:w-full md:max-w-md md:rounded-2xl md:border md:border-[var(--border)]"
    >
      {item && (
        <>
          <button
            type="button"
            aria-label={t(locale, "closeLabel")}
            onClick={requestClose}
            className="absolute right-3 top-3 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-[var(--surface)] text-lg text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
          >
            <span aria-hidden="true">×</span>
          </button>

          <div
            ref={scrollAreaRef}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain [padding-bottom:env(safe-area-inset-bottom)]"
          >
            {/* Poster only — no DishMedia here: no video needed for the
                shell, and this deliberately avoids any modal/feed video
                competition or extra coordinator activity. */}
            {/* eslint-disable-next-line @next/next/no-img-element -- reuse the exact poster already cached by the menu */}
            <img
              src={item.media.posterUrl}
              alt={item.name[locale]}
              className="aspect-[4/5] w-full object-cover"
            />
            <div className="flex flex-col gap-3 px-4 py-4">
              <h2
                id="dish-sheet-title"
                className="text-xl font-medium text-[var(--foreground)]"
              >
                {item.name[locale]}
              </h2>
              <p className="text-[var(--muted)]">{item.description[locale]}</p>
              <p className="text-[var(--foreground)]">
                {formatPrice(item.price, locale)}
              </p>

              {/* Special instructions sit high in the content — right
                  after the static dish info, before the modifier groups —
                  specifically so this, the sheet's first text input, isn't
                  buried below several fieldsets on a long dish. */}
              <div className="flex flex-col gap-2 border-t border-[var(--border)] pt-4">
                <label
                  htmlFor="dish-sheet-comment"
                  className="text-sm text-[var(--foreground)]"
                >
                  {t(locale, "commentLabel")}
                </label>
                <textarea
                  id="dish-sheet-comment"
                  value={comment}
                  onChange={(event) => setComment(event.target.value)}
                  maxLength={MAX_COMMENT_LENGTH}
                  placeholder={t(locale, "commentPlaceholder")}
                  rows={3}
                  className="min-h-20 resize-none rounded-md border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-[var(--foreground)] placeholder:text-[var(--muted)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
                />
                {comment.length >= 200 && (
                  <span className="self-end text-xs text-[var(--muted)]">
                    {comment.length} / {MAX_COMMENT_LENGTH}
                  </span>
                )}
              </div>

              {item.modifierGroups?.map((group) => (
                <div
                  key={group.id}
                  ref={(element) => {
                    if (element) modifierGroupRefs.current.set(group.id, element);
                    else modifierGroupRefs.current.delete(group.id);
                  }}
                >
                  <ModifierGroupPicker
                    group={group}
                    selectedIds={selections[group.id] ?? []}
                    onChange={(selectedIds) =>
                      handleGroupChange(group.id, selectedIds)
                    }
                    locale={locale}
                    showError={hasAttemptedSubmit && !isGroupValid(group, selections)}
                  />
                </div>
              ))}

              <div className="flex flex-col gap-3 border-t border-[var(--border)] pt-4">
                <span className="text-sm text-[var(--foreground)]">
                  {t(locale, "quantityLabel")}
                </span>
                <QuantityStepper value={quantity} onChange={setQuantity} />
                <div className="flex items-baseline justify-between pt-1">
                  <span className="text-sm text-[var(--muted)]">
                    {t(locale, "totalLabel")}
                  </span>
                  <span className="text-xl font-medium text-[var(--foreground)]">
                    {formatPrice(totalPrice, locale)}
                  </span>
                </div>
              </div>

              <button
                type="button"
                onClick={handleAddClick}
                className="mt-2 w-full rounded-md bg-[var(--accent)] px-4 py-3 text-center font-medium text-[var(--accent-foreground)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
              >
                {t(locale, "addToOrderLabel")}
              </button>
            </div>
          </div>
        </>
      )}
    </dialog>
  );
}
