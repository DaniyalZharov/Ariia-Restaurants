"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCart } from "@/lib/cart/CartProvider";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { t } from "@/lib/i18n/t";
import { formatPrice } from "@/lib/domain/money";
import { useBodyScrollLock } from "@/lib/ui/useBodyScrollLock";
import { useDialogMotion } from "@/lib/ui/useDialogMotion";
import { useDragToDismiss } from "@/lib/ui/useDragToDismiss";
import { useTenant } from "@/lib/tenant/TenantProvider";
import { useTableSession } from "@/lib/session/TableSessionProvider";
import { isTableSessionFresh } from "@/lib/session/table-session";
import {
  buildPriceReview,
  type PriceReviewLine,
} from "@/lib/order/build-price-review";
import { submitOrder, type AcceptedOrder } from "@/lib/order/submit-order";
import { shortOrderReference } from "@/lib/order/short-order-reference";
import { createIdempotencyKey } from "@/lib/order/idempotency-key";
import {
  clearPendingOrder,
  isSameVisit,
  readPendingOrder,
  writePendingOrder,
  type PendingOrderV1,
} from "@/lib/order/pending-order";
import {
  cartStillMatches,
  runOrderSubmission,
  type SubmissionIo,
  type SubmissionInput,
  type SubmissionOutcome,
} from "@/lib/order/run-order-submission";
import type { ValidatedOrderDraft } from "@/lib/order/types";
import type { CartLine } from "@/lib/cart/types";
import type { MenuItem } from "@/lib/domain/types";
import type { MenuData } from "@/lib/menu/get-menu";
import { CartLineRow } from "./CartLineRow";
import { resolveModifierLabels } from "./modifier-labels";

export type CartSheetProps = {
  data: MenuData;
  open: boolean;
  /** Owned by CartSurface so a confirmation outlives the cart clear. */
  acceptedOrder: AcceptedOrder | null;
  onAccepted: (order: AcceptedOrder) => void;
  onClose: () => void;
};

/**
 * Everything a price-change consent decision needs, captured from the exact
 * submission that was rejected.
 *
 * `linesAtReview` is the array identity of the cart that produced this draft.
 * The guest may accept the new total only for THAT cart — accepting an amount
 * calculated for a different set of dishes would be consent to something they
 * never saw. `previousSubtotal` is the `expectedSubtotal` actually sent, not a
 * value re-read from a later render, so "old total" is always the number the
 * server really compared against.
 */
type PriceReviewState = {
  draft: ValidatedOrderDraft;
  linesAtReview: readonly CartLine[];
  previousSubtotal: number;
};

/**
 * Mutually exclusive by construction, as a discriminated union rather than a
 * set of independent booleans — separate flags would let "network failure"
 * and "prices changed" both be true.
 *
 * `submitting.review` answers "which body stays on screen while the request is
 * unresolved": non-null keeps the price review visible with its primary action
 * in a pending state, null is an ordinary pending cart. That one field
 * replaces a second "which view" enum.
 *
 * A price change is a PHASE, not an error kind: it is a decision point with
 * its own actions, not a message. `itemName` exists only for the overflow
 * error, which is the one message that can name a dish.
 */
type SubmitState =
  | { phase: "idle" }
  | { phase: "submitting"; review: PriceReviewState | null }
  | { phase: "priceChanged"; review: PriceReviewState }
  | {
      phase: "error";
      kind:
        | "session"
        | "unavailable"
        | "overflow"
        | "uncertain"
        | "generic"
        | "keyUnavailable"
        | "notPersisted"
        | "keyConflict";
      itemName?: string;
    };


/**
 * Displays the cart's lines with quantity/remove controls, submits them to
 * POST /api/orders, and (Step 11C.3) handles a server price change as an
 * explicit consent step. Resolves each line's itemId against the current menu
 * for display labels only; the line's own captured unitPrice stays the pricing
 * truth here, and the SERVER reprices everything from current menu data on
 * submission — nothing shown in this component is authoritative order pricing.
 *
 * The cart is NEVER repriced in place. `CartLine.key` includes `unitPrice`, so
 * rewriting prices would change line identity, remount every row, and could
 * merge two previously distinct lines into a quantity that silently clamps.
 * A price-change draft is therefore temporary review truth held here, not
 * something written back into CartProvider.
 *
 * Deliberately mirrors DishSheet's proven native-dialog lifecycle rather
 * than inventing a second one: the <dialog> node is always mounted so it
 * keeps a stable DOM identity, `open` is the single React intent, and the
 * node's own open/closed state is the DOM truth the two effects below
 * reconcile. Both `dialog.open` guards are what prevent redundant
 * showModal/close calls and close-event loops.
 *
 * Tapping the dimmed area outside the sheet closes it (see
 * `handleBackdropPointerDown`) — unlike DishSheet, which still has no
 * backdrop dismissal. The divergence is deliberate: this sheet is a
 * draggable bottom sheet whose other dismissals are both spatial, so a
 * backdrop tap reads as the same gesture family. Escape stays native EXCEPT
 * while an order POST is unresolved; see `handleCancel`.
 */
export function CartSheet({
  data,
  open,
  acceptedOrder,
  onAccepted,
  onClose,
}: CartSheetProps) {
  const { lines, totalQuantity, subtotal, increment, decrement, remove, clear } =
    useCart();
  const { locale } = useLocale();
  const restaurant = useTenant();
  const { tableSession, hasHydrated, clearTableSession } = useTableSession();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [submitState, setSubmitState] = useState<SubmitState>({ phase: "idle" });

  // Guards against a second tap starting a second POST before React has
  // committed the disabled state. The server has no idempotency, so a second
  // request would create a second real order. One ref for BOTH the normal
  // submission and price acceptance — there is deliberately no second request
  // lifecycle. Same pattern as ServiceActions' own duplicate-press guard.
  const submitInFlightRef = useRef(false);

  // Used for exactly one thing: reading the cart AFTER an await, where the
  // handler's own closure is stale by definition. It must never be the
  // source of what gets submitted — see submitCart — because an effect
  // updates it a beat behind the render that changed `lines`.
  const linesRef = useRef(lines);
  useEffect(() => {
    linesRef.current = lines;
  }, [lines]);

  const isSubmitting = submitState.phase === "submitting";
  const isAccepted = acceptedOrder !== null;

  // A submission that was SENT but whose outcome is unknown. Read from
  // storage, never acted on by itself: mounting or opening the sheet must not
  // POST anything, or a reload would turn an uncertain order into a fresh
  // submission. Only an explicit tap resolves it.
  //
  // Read during render rather than through an effect, so there is no
  // setState-in-effect and no cascading render. Safe despite touching
  // localStorage because it is gated on `open`, which CartSurface initializes
  // to false: the read therefore cannot happen during a server render or
  // during hydration, so it cannot produce a markup mismatch. The revision
  // counter is how a submission invalidates it without an effect.
  const [pendingRevision, setPendingRevision] = useState(0);
  const pending = useMemo<PendingOrderV1 | null>(() => {
    // Read explicitly so the dependency is real rather than suppressed: its
    // only job is to re-run this read after a submission changed storage.
    void pendingRevision;
    return open ? readPendingOrder(restaurant.id) : null;
  }, [open, restaurant.id, pendingRevision]);

  // The IO this component's submissions run against. Grouped so the decision
  // flow lives in `runOrderSubmission` rather than here — CartSheet decides
  // WHEN to submit and renders the result; it is not a persistence layer.
  const submissionIo: SubmissionIo = useMemo(
    () => ({
      submitOrder,
      writePendingOrder,
      clearPendingOrder,
      createIdempotencyKey,
      now: Date.now,
    }),
    [],
  );

  // Owns the showModal()/close() reconciliation that used to live in its own
  // effect here, plus the enter/exit choreography. One owner of native-open
  // choreography; every close DECISION stays in this file.
  const { requestClose, isClosing, isEntering } = useDialogMotion({
    dialogRef,
    open,
  });

  // The single synchronous "an ordinary close owns this sheet" flag — true
  // from the moment a close is requested, through any wait for drag
  // settlement, until the native close event. Synchronous because the guards
  // that read it (submission, new gestures) must not wait for a render.
  const closeRequestRef = useRef(false);
  // The one extra state value, purely so controls can render disabled during
  // the queued window; `isClosing` covers the exit itself.
  const [closePending, setClosePending] = useState(false);

  // Increments on every opening. A callback queued in one cycle must never
  // act on a later one — the <dialog> node is reused, so identity alone
  // cannot distinguish them.
  const openCycleRef = useRef(0);
  useEffect(() => {
    if (open) openCycleRef.current += 1;
  }, [open]);

  // CartLine deliberately stores ids and the configured price, not
  // duplicated localized labels, so display names are resolved against the
  // current menu here. A popular item appears in two sections but is the
  // same MenuItem object reference (see getMenu), so the plain Map overwrite
  // collapses that duplication with no canonical-vs-Popular ambiguity.
  const itemsById = useMemo(() => {
    const map = new Map<string, MenuItem>();
    for (const section of data.sections) {
      for (const item of section.items) {
        map.set(item.id, item);
      }
    }
    return map;
  }, [data.sections]);

  // Re-derived on every render rather than stored: nothing forces a rerender
  // purely from the clock advancing, so this is a display hint only and the
  // real decision is taken again at click time.
  const hasValidSession =
    tableSession !== null &&
    tableSession.restaurantSlug === restaurant.slug &&
    isTableSessionFresh(tableSession);

  // Which review (if any) is on screen. Derived during render rather than
  // stored, so a review whose cart has changed can never be shown even for a
  // single frame — and this needs no effect, which keeps the component clear
  // of setState-in-effect entirely.
  //
  // While submitting, the identity check is skipped on purpose: editing is
  // locked for the duration, and dropping the panel mid-request would leave
  // the guest watching a pending spinner with no context.
  const visibleReview =
    submitState.phase === "submitting"
      ? submitState.review
      : submitState.phase === "priceChanged" &&
          submitState.review.linesAtReview === lines
        ? submitState.review
        : null;

  const priceReview = useMemo(
    () =>
      visibleReview
        ? buildPriceReview({
            // The snapshot, not the current cart: it is the exact set of
            // lines this draft was priced against.
            lines: visibleReview.linesAtReview,
            draft: visibleReview.draft,
            previousSubtotal: visibleReview.previousSubtotal,
          })
        : null,
    [visibleReview],
  );

  // Mobile drag-to-dismiss. The handlers are spread onto the dedicated handle
  // row only — never the dialog, the scroll region or the footer — so a drag
  // physically cannot begin from the cart list, and scrolling stays entirely
  // independent of the gesture.
  //
  // `onDismiss` goes through dialog.close() rather than touching CartSurface,
  // so the native close event stays the single convergence point for submit
  // state, price-review discard, accepted-order cleanup, focus restoration
  // and the body scroll unlock. The gesture duplicates none of that.
  //
  // The hook writes `style.transform` on this dialog imperatively, which is
  // only safe because React does not also own it: do NOT add a `style` prop
  // to the <dialog> below, or a rerender would clobber an in-progress drag.
  const {
    handlers: dragHandlers,
    whenGestureSettled,
    cancelSettlement,
    isDismissing,
  } = useDragToDismiss({
    sheetRef: dialogRef,
    open,
    // Deliberately ONLY isSubmitting. This prop also governs mid-gesture
    // takeover, where snapping back to rest is the correct response; feeding
    // a queued close into it would cancel a live drag instead of letting it
    // resolve. New gestures are refused by `canStart` instead.
    disabled: isSubmitting,
    onDismiss: () => dialogRef.current?.close(),
    canStart: () => {
      // Read synchronously at pointerdown: all three of these change without
      // a render, so a boolean prop would be stale.
      //
      // The in-flight ref is checked here as well as through `disabled`
      // because it flips BEFORE the `submitting` render commits. In that
      // window `disabled` is still false, so a pointerdown would start a
      // gesture on a sheet that already has an unresolved POST. Refusing to
      // start is all this does — a drag already in flight when a submission
      // begins still takes the existing `disabled` takeover path and snaps
      // back to rest.
      if (submitInFlightRef.current) return false;
      if (closeRequestRef.current) return false;
      if (isEntering()) return false;
      return true;
    },
  });

  /**
   * The one way an ordinary close is requested — ×, backdrop, Escape, Done.
   *
   * It never cancels anything in flight. If a gesture or its snap-back is
   * still running the close WAITS for rest, because cancelling an in-flight
   * transform transition snaps the sheet to rest in a single visible frame.
   * If the drag commits to a dismissal instead, the queued close is discarded
   * by the drag hook and the dismissal's own animation is the only exit.
   */
  const requestOrdinaryClose = useCallback(() => {
    if (closeRequestRef.current) return;
    if (submitInFlightRef.current || isSubmitting) return;
    if (isDismissing()) return;

    const dialog = dialogRef.current;
    if (!dialog || !dialog.open) return;

    closeRequestRef.current = true;
    setClosePending(true);

    const cycle = openCycleRef.current;
    whenGestureSettled(() => {
      // Rechecked at settlement, which may be up to a snap-back later.
      if (openCycleRef.current !== cycle) return;
      if (!closeRequestRef.current) return;
      if (submitInFlightRef.current) return;
      if (isDismissing()) return;

      const current = dialogRef.current;
      if (!current || !current.open) return;

      requestClose();
    });
  }, [isDismissing, isSubmitting, requestClose, whenGestureSettled]);

  /**
   * Synchronously: does a close already own this sheet? True from the moment
   * an ordinary close is requested — through the queued wait and the exit
   * animation — and for a committed drag dismissal, with no wait for a render.
   *
   * It guards everything that would change what is on screen, not only the
   * irreversible POST. `pointer-events: none` arrives with the exit and stops
   * taps, but it does not stop Enter or Space on a button that still holds
   * focus, and during the QUEUED window the sheet is deliberately still fully
   * interactive. Content must not move in either window: `translate: 0 100%`
   * resolves against the element's own box, so a row removed or a panel
   * swapped part-way through the exit retargets the animation mid-flight and
   * the sheet visibly jumps.
   *
   * Deliberately a guard on the handlers rather than a `disabled` prop on the
   * controls — disabling them would dim the whole cart for the length of the
   * exit, which is a visible change to normal cart behaviour for a window the
   * guest cannot usefully act in anyway.
   */
  const isCloseOwned = useCallback(
    () => closeRequestRef.current || isClosing || isDismissing(),
    [isClosing, isDismissing],
  );

  // The native `close` event is the single convergence point for every
  // close path — the × button, Escape, or the parent flipping `open` — so
  // no close path needs its own cleanup. Resetting submit state here is what
  // discards a price review on close and makes reopening always start clean,
  // with no effect watching `open`.
  const handleDialogClose = useCallback(() => {
    // The close has happened, so nothing queued may still be waiting to run
    // against the next opening.
    cancelSettlement();
    closeRequestRef.current = false;
    setClosePending(false);
    setSubmitState({ phase: "idle" });
    onClose();
  }, [cancelSettlement, onClose]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.addEventListener("close", handleDialogClose);
    return () => dialog.removeEventListener("close", handleDialogClose);
  }, [handleDialogClose]);

  // Shared, non-reentrant lock. Safe because the one-modal product rule
  // holds by construction: while DishSheet is open the rest of the page
  // (CartBar's trigger included) is inert, and this sheet offers no path
  // to DishSheet.
  // Matches the committed DishSheet timing: the lock's release performs all
  // positional correction, so it must happen while the sheet still covers the
  // page rather than after it has gone. `isClosing` is false while a close is
  // only QUEUED, so the lock correctly stays engaged until the exit actually
  // starts — and the drag-dismiss path never sets it, keeping Step 11D's
  // release-on-native-close behaviour exactly as it was.
  useBodyScrollLock(open && !isClosing);


  /**
   * The one deliberate divergence from "Escape stays native": while a POST
   * is unresolved, the guest must not be able to dismiss the sheet. The
   * request may already have created a real order, and hiding it would
   * leave them with no idea whether it exists. Outside that window Escape
   * behaves exactly as before, price review included.
   */
  function handleCancel(event: { preventDefault: () => void }) {
    // Always prevented: while submitting the sheet must stay open, and
    // otherwise the animated path is the only one that may run, so the
    // browser's own immediate close must not also fire.
    event.preventDefault();
    if (isSubmitting) return;
    requestOrdinaryClose();
  }

  /**
   * Tapping the dimmed area outside the sheet closes it.
   *
   * `::backdrop` is a pseudo-element and cannot carry its own handler, and
   * events on it are retargeted to the <dialog> itself — so `event.target` is
   * the dialog for both a backdrop tap and a tap on the sheet's own chrome,
   * and only geometry can tell them apart.
   *
   * Deliberately `pointerdown` rather than `click`, for two reasons that both
   * produce real bugs with `click`:
   *   - A keyboard-activated button inside the sheet synthesises a click with
   *     clientX/clientY of 0, which lies outside the sheet's rect — pressing
   *     Enter on Place order would dismiss the sheet.
   *   - A drag that releases below the sheet produces a click at the release
   *     point (pointer capture keeps the handle as the target), which can also
   *     land outside the rect — a snapped-back drag would dismiss instead.
   * `pointerdown` has neither problem: keyboard activation emits no pointer
   * event, and a gesture's single pointerdown happens on the handle, which is
   * inside the rect.
   */
  function handleBackdropPointerDown(event: {
    clientX: number;
    clientY: number;
  }) {
    // Aligned with × being disabled and Escape being prevented: no
    // interaction may hide an unresolved order POST.
    if (isSubmitting) return;

    const dialog = dialogRef.current;
    if (!dialog) return;

    const rect = dialog.getBoundingClientRect();
    const isInside =
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom;

    // Nothing else: the native close event remains the single convergence
    // point for submit state, price-review discard, accepted-order cleanup,
    // focus restoration and the body scroll unlock.
    if (!isInside) {
      requestOrdinaryClose();
    }
  }

  // A cart edit invalidates whatever the previous attempt reported, so the
  // message goes at the point of change rather than through an effect
  // watching `lines`.
  function clearStaleError() {
    if (submitState.phase === "error") {
      setSubmitState({ phase: "idle" });
    }
  }

  // Each editing handler re-asks the same synchronous question rather than
  // trusting a rendered flag: a close can be requested between the render
  // that drew these buttons and the activation that reaches them.

  function handleIncrement(key: string) {
    if (isCloseOwned()) return;
    clearStaleError();
    increment(key);
  }

  function handleDecrement(key: string) {
    if (isCloseOwned()) return;
    clearStaleError();
    decrement(key);
  }

  function handleRemove(key: string) {
    // Also the guard that stops this path's direct `dialog.close()` from
    // firing during an animated exit, which would cut it short.
    if (isCloseOwned()) return;
    clearStaleError();

    // Read off the current render's snapshot — after a successful remove
    // the button is gone with its row, so there is no stale-read window
    // worth an effect or a remove-result API.
    const isFinalLine = lines.length === 1 && lines[0].key === key;

    if (isFinalLine) {
      remove(key);
      // Closing here rather than reacting to an empty cart keeps the native
      // close event as the single convergence point: it fires onClose,
      // which flips CartSurface's open state, releases the body lock, and
      // decides focus. By the time that queued event runs, CartBar has
      // unmounted, so CartSurface sees a disconnected trigger and falls
      // back to the menu landmark.
      dialogRef.current?.close();
      return;
    }

    // Focus must land on something stable BEFORE React unmounts the row
    // this button lives in — otherwise focus falls to <body>. The heading
    // is stable, meaningful, and re-orients a screen reader to the still
    // open sheet. preventScroll keeps the list from jumping to the top.
    headingRef.current?.focus({ preventScroll: true });
    remove(key);
  }

  /**
   * The single submission lifecycle, shared by the normal Place Order button
   * and by accepting a changed price. Only the consent amount and whether a
   * review panel stays visible differ, so there is exactly one in-flight
   * guard, one session revalidation, one builder call, one safe-clear path
   * and one response mapping.
   */
  async function submitCart({
    expectedSubtotal,
    pendingReview,
  }: {
    expectedSubtotal: number;
    pendingReview: PriceReviewState | null;
  }) {
    if (submitInFlightRef.current) return;
    // An ordinary close (queued or running) or a committed drag dismissal
    // already owns the sheet. Blocks a keyboard activation of a still-focused
    // CTA, which pointer-events: none cannot. Covers BOTH entry points —
    // Place order and Accept new total — because both route through here
    // before anything is sent.
    if (isCloseOwned()) return;

    // The render that last showed this button may be hours old — nothing
    // forces a rerender purely from the clock advancing, so freshness is
    // re-checked right now rather than trusted from that render. Accepting a
    // price is a NEW submission and gets the same check. Clearing a stale
    // session also moves the UI straight to its table-required state instead
    // of leaving a button that would fail identically on every tap. The CART
    // is deliberately left untouched.
    if (
      !tableSession ||
      tableSession.restaurantSlug !== restaurant.slug ||
      !isTableSessionFresh(tableSession)
    ) {
      clearTableSession();
      setSubmitState({ phase: "error", kind: "session" });
      return;
    }

    // Read from this render's `lines`, NOT from linesRef. The ref is only
    // brought up to date by an effect, so immediately after a cart edit
    // there is a window where the ref still holds the previous array while
    // `subtotal` is already the new one — submitting those together would
    // send old lines with a new consent amount. Taking both from the same
    // committed render closes that window entirely.
    const linesAtSubmit = lines;

    await send(
      {
        kind: "new",
        restaurantSlug: restaurant.slug,
        scope: {
          restaurantId: restaurant.id,
          tableCode: tableSession.tableCode,
          startedAt: tableSession.startedAt,
        },
        lines: linesAtSubmit,
        // On a normal submission this is the subtotal on screen, from the
        // guest's captured prices. On a price acceptance it is the subtotal
        // the SERVER just quoted. Either way it is a consent value the server
        // never prices from.
        expectedSubtotal,
      },
      { linesAtSubmit, pendingReview },
    );
  }

  /**
   * Runs one submission — new or resumed — and maps its outcome onto state.
   *
   * The decision flow itself lives in `runOrderSubmission`: which key to use,
   * what must be persisted before the request goes out, and whether an
   * outcome is definite enough to forget the attempt. This only renders the
   * answer.
   */
  async function send(
    input: SubmissionInput,
    context: {
      /** Null when a resumed request no longer corresponds to the cart. */
      linesAtSubmit: readonly CartLine[] | null;
      pendingReview: PriceReviewState | null;
    },
  ) {
    // Move focus somewhere stable before the controls it might be sitting on
    // become disabled — otherwise focus is stranded on a disabled element or
    // dropped to <body>.
    headingRef.current?.focus({ preventScroll: true });

    // The ref flips BEFORE any await, which is the half that actually stops a
    // double tap; the state below is only what makes it visible.
    submitInFlightRef.current = true;
    setSubmitState({ phase: "submitting", review: context.pendingReview });

    let outcome: SubmissionOutcome;
    try {
      outcome = await runOrderSubmission(input, submissionIo);
    } finally {
      submitInFlightRef.current = false;
    }

    // Storage may have changed either way, so the banner is re-derived from
    // it rather than assumed.
    setPendingRevision((revision) => revision + 1);

    if (outcome.kind === "accepted") {
      // Order of operations matters. The confirmation is captured by
      // CartSurface FIRST, so clearing the cart below can never leave the
      // guest with nothing to see.
      onAccepted(outcome.order);
      setSubmitState({ phase: "idle" });

      // Content comparison, never array identity: a submission recovered
      // from storage after a reload shares no reference with anything, so
      // reference equality would always say "different" and a legitimately
      // unchanged cart would never clear. Later edits, or a different
      // table/session whose cart was restored separately, keep the cart.
      if (cartStillMatches(linesRef.current, outcome.submittedCartSignature)) {
        clear();
      }

      // LAST, once success is fully handled: clearing earlier would risk
      // losing the only record of an order we had not yet rendered.
      clearPendingOrder(restaurant.id);
      setPendingRevision((revision) => revision + 1);
      return;
    }

    if (outcome.kind === "priceChanged") {
      // The review needs the cart array its consent amount belongs to. A
      // resumed request whose cart has since changed has no such array, so it
      // degrades to a generic error rather than asking the guest to approve a
      // total for dishes they may no longer be looking at.
      if (!context.linesAtSubmit) {
        setSubmitState({ phase: "error", kind: "generic" });
        return;
      }
      // Captured from THIS submission, so a second price change reads as
      // "the amount you just accepted" then "the newest amount", with no
      // retry counter and no automatic resubmission.
      setSubmitState({
        phase: "priceChanged",
        review: {
          draft: outcome.draft,
          linesAtReview: context.linesAtSubmit,
          previousSubtotal: outcome.previousSubtotal,
        },
      });
      headingRef.current?.focus({ preventScroll: true });
      return;
    }

    // Every remaining outcome leaves the review behind: once the order is
    // unavailable, the session is gone, or the result is unknown, the problem
    // is no longer price consent.
    if (outcome.kind === "uncertain") {
      // An order may exist, so the guest is told we could not confirm it
      // rather than that it failed. The pending record is retained by
      // runOrderSubmission, which is what makes the next explicit attempt a
      // replay instead of a duplicate.
      setSubmitState({ phase: "error", kind: "uncertain" });
      return;
    }

    if (outcome.kind === "keyConflict") {
      // The key is bound to a different submission. Nothing rotates the key
      // and no other order is confirmed — the copy sends the guest to staff.
      setSubmitState({ phase: "error", kind: "keyConflict" });
      return;
    }

    if (outcome.kind === "keyUnavailable") {
      setSubmitState({ phase: "error", kind: "keyUnavailable" });
      return;
    }

    if (outcome.kind === "notPersisted") {
      // Nothing was sent. Submitting without a recoverable record would trade
      // a visible, retryable error for a possible duplicate order.
      setSubmitState({ phase: "error", kind: "notPersisted" });
      return;
    }

    if (outcome.kind === "quantityOverflow") {
      const item = itemsById.get(outcome.itemId);
      setSubmitState({
        phase: "error",
        kind: "overflow",
        ...(item ? { itemName: item.name[locale] } : {}),
      });
      return;
    }

    if (outcome.code === "INVALID_TABLE_SESSION") {
      // The server rejected the session, so the local copy is worthless.
      // Clearing it flips the UI to its table-required state. The cart is
      // kept — the guest's order is still valid, they just need to rescan.
      clearTableSession();
      setSubmitState({ phase: "error", kind: "session" });
      return;
    }

    if (outcome.code === "ITEM_UNAVAILABLE") {
      setSubmitState({ phase: "error", kind: "unavailable" });
      return;
    }

    setSubmitState({ phase: "error", kind: "generic" });
  }

  /**
   * Resolves a saved submission whose outcome is unknown, by re-sending the
   * EXACT original request under its original key. Never rebuilt from the
   * current cart: a rebuilt request has a different fingerprint and would be
   * answered with a conflict instead of the original confirmation.
   *
   * Only ever reached by an explicit tap. Nothing resumes on mount.
   */
  function handleResumePending() {
    if (isCloseOwned()) return;
    if (submitInFlightRef.current || isSubmitting) return;
    const record = pending;
    if (!record) return;

    void send(
      { kind: "resume", record },
      {
        linesAtSubmit: cartStillMatches(lines, record.submittedCartSignature)
          ? lines
          : null,
        pendingReview: null,
      },
    );
  }

  function handlePlaceOrder() {
    void submitCart({ expectedSubtotal: subtotal, pendingReview: null });
  }

  function handleAcceptNewPrice() {
    // Ahead of the identity check below, not only inside submitCart: the
    // mismatch branch swaps the review panel for the cart body, which is a
    // large height change, and it never reaches submitCart.
    if (isCloseOwned()) return;
    if (submitState.phase !== "priceChanged") return;
    const review = submitState.review;

    // Checked again here, not only during render, so there is no
    // render/commit window in which a changed cart could be submitted under
    // the old consent amount.
    if (review.linesAtReview !== lines) {
      setSubmitState({ phase: "idle" });
      return;
    }

    void submitCart({
      expectedSubtotal: review.draft.subtotal,
      pendingReview: review,
    });
  }

  function handleBackToCart() {
    // Replaces the review panel with the cart body — the largest content
    // change this sheet can make — so it is refused once a close owns it.
    if (isCloseOwned()) return;

    // Declining leaves the cart — and its stale captured prices — completely
    // untouched. A later normal Place Order therefore sends the visible stale
    // subtotal again and will very likely be answered with another price
    // change. That is correct: the rejected amount must never be reused
    // silently as consent.
    setSubmitState({ phase: "idle" });
    headingRef.current?.focus({ preventScroll: true });
  }

  function statusMessage(): string | null {
    if (submitState.phase === "error") {
      switch (submitState.kind) {
        case "session":
          return t(locale, "orderSessionExpiredLabel");
        case "unavailable":
          return t(locale, "orderItemUnavailableLabel");
        case "uncertain":
          return t(locale, "orderNetworkUncertainLabel");
        case "overflow": {
          const message = t(locale, "orderQuantityOverflowLabel");
          return submitState.itemName
            ? `${submitState.itemName} — ${message}`
            : message;
        }
        case "keyUnavailable":
          // Nothing was sent: the browser could not produce a secure key.
          return t(locale, "orderKeyUnavailableLabel");
        case "notPersisted":
          // Nothing was sent: the attempt could not be recorded locally, so
          // a lost response would have been unrecoverable.
          return t(locale, "orderNotSavedLocallyLabel");
        case "keyConflict":
          return t(locale, "orderKeyConflictLabel");
        case "generic":
          return t(locale, "orderGenericFailureLabel");
      }
    }

    // Only once hydration has settled: before that, `tableSession === null`
    // means "not read yet", and showing "scan the QR" to a guest who is
    // already at a table would be a visible lie for one render.
    if (hasHydrated && !hasValidSession) {
      return t(locale, "orderTableRequiredLabel");
    }

    return null;
  }

  /**
   * The changed-configuration rows, or null when they cannot be shown
   * honestly — a partial review, nothing changed, or an item that no longer
   * resolves against the menu. A raw id must never reach the guest, and a
   * row missing its name would be worse than no list, so the whole section
   * degrades to totals-only. This never affects whether the guest can accept.
   */
  function changedRows(): Array<{ line: PriceReviewLine; item: MenuItem }> | null {
    if (!priceReview || priceReview.isPartial) return null;
    if (priceReview.changedLines.length === 0) return null;

    const rows: Array<{ line: PriceReviewLine; item: MenuItem }> = [];
    for (const line of priceReview.changedLines) {
      const item = itemsById.get(line.itemId);
      if (!item) return null;
      rows.push({ line, item });
    }
    return rows;
  }

  const status = statusMessage();
  const rows = changedRows();
  // An unresolved submission blocks a fresh one for this restaurant, whether
  // it belongs to this visit or an earlier one. Minting a new key while an
  // earlier outcome is unknown is precisely how an accepted order gets
  // duplicated, so the guest resolves the saved attempt first.
  const pendingBlocksSubmission = pending !== null;
  const pendingIsOtherVisit =
    pending !== null &&
    !isSameVisit(pending, {
      restaurantId: restaurant.id,
      tableCode: tableSession?.tableCode ?? "",
      startedAt: tableSession?.startedAt ?? 0,
    });

  const canPlaceOrder =
    hasHydrated &&
    hasValidSession &&
    lines.length > 0 &&
    !isSubmitting &&
    !pendingBlocksSubmission;

  // Display only — never used for lookup, storage or matching. Null means the
  // id was not the expected shape, and the full id is shown instead.
  const shortReference = acceptedOrder
    ? shortOrderReference(acceptedOrder.orderId)
    : null;

  const headingText = isAccepted
    ? t(locale, "orderAcceptedTitle")
    : visibleReview
      ? t(locale, "orderPriceChangedTitle")
      : t(locale, "cartSheetTitle");

  return (
    <dialog
      ref={dialogRef}
      onCancel={handleCancel}
      onPointerDown={handleBackdropPointerDown}
      aria-labelledby="cart-sheet-title"
      className="cart-sheet fixed inset-x-0 top-auto bottom-0 m-0 hidden max-h-[85dvh] w-full max-w-none flex-col overflow-hidden rounded-t-2xl border-0 bg-[var(--surface)] p-0 text-[var(--foreground)] open:flex md:inset-0 md:m-auto md:max-h-[80dvh] md:w-full md:max-w-md md:rounded-2xl md:border md:border-[var(--border)]"
    >
      {/* The one gesture surface. Hidden at md+, where the sheet is a centred
          modal and a drag handle would be a false affordance — and because a
          display:none element receives no pointer events, that single class
          scopes both the affordance and the behaviour with no media-query
          JavaScript. (It only changes `display`; the row stays mounted, so
          nothing here relies on a breakpoint change unmounting it.)
          touch-none stops the browser claiming the gesture for scrolling
          before pointermove arrives; select-none stops a desktop drag
          starting a text selection.
          THE WHOLE ROW IS THE HIT TARGET — min-h-11 gives it a full 44px of
          grabbable height across the sheet's full width, and the 40x4 pill
          inside is purely decorative with no handlers of its own. An earlier
          28px strip failed physical iPhone testing: the pill dominated it
          visually, so the gesture felt like it only started on the pill. */}
      <div
        {...dragHandlers}
        className="flex min-h-11 w-full shrink-0 touch-none items-center justify-center select-none md:hidden"
      >
        <span
          aria-hidden="true"
          className="h-1 w-10 rounded-full bg-[var(--border)]"
        />
      </div>

      {/* No top padding on mobile: the handle row's own lower half already
          provides ~20px of clearance above the title, so adding more would
          make the sheet's top chrome oversized. Desktop keeps the original
          pt-3, since no handle renders there. */}
      <div className="flex items-center justify-between gap-3 border-b border-[var(--border)] px-4 pt-0 pb-3 md:pt-3">
        {/* Same node, same id, same ref across every branch — the dialog's
            accessible name and the focus target stay stable whether the
            guest is looking at their cart, a price change, or a
            confirmation. */}
        <h2
          ref={headingRef}
          id="cart-sheet-title"
          tabIndex={-1}
          className="text-lg font-medium text-[var(--foreground)]"
        >
          {headingText}
        </h2>
        <button
          type="button"
          aria-label={t(locale, "closeLabel")}
          disabled={isSubmitting || closePending}
          onClick={requestOrdinaryClose}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--surface)] text-lg text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-40"
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>

      {isAccepted ? (
        /* The dialog's own <h2> is already `orderAcceptedTitle`, so this body
           deliberately does NOT repeat it as visible text — it used to, which
           showed and announced the same sentence twice.

           Everything here is either existing dictionary copy or server data.
           There is deliberately no "sent to the kitchen", no preparation
           status, no progress and no ETA, because the order sink has none of
           those things to report: a 201 means MockPOSProvider holds a
           non-durable in-memory record, delivered to nobody. */
        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 pt-6 [padding-bottom:calc(1rem+env(safe-area-inset-bottom))]">
          {/* Keeps exactly the polite announcement the removed paragraph
              provided. Not redundant with the heading: focus is already on
              that <h2> by the time this state renders, and a focused
              element whose text content changes underneath it is not
              reliably re-announced. */}
          <p aria-live="polite" className="sr-only">
            {t(locale, "orderAcceptedTitle")}
          </p>

          {/* Purely decorative, hence aria-hidden — the heading already
              carries the meaning. A text glyph rather than an SVG or an icon
              package: the same approach as × on the close button, and ✓
              already ships inside `serviceRequestSentShortLabel`, so this
              font's coverage of it is proven rather than assumed. A ring
              rather than a filled disc, and no animation, so it reads as
              restrained confirmation instead of celebration. */}
          <div
            aria-hidden="true"
            className="mx-auto flex h-14 w-14 shrink-0 items-center justify-center rounded-full border border-[var(--accent)] text-2xl text-[var(--accent)]"
          >
            ✓
          </div>

          {/* A short reference the guest can read aloud, with the server's
              exact id one tap away. The short form is DISPLAY ONLY — see
              shortOrderReference. The disclosure is native <details>, so
              expanding it needs no React state and nothing in the close path
              can collapse it. */}
          <div className="flex flex-col items-center gap-2">
            <span className="text-sm text-[var(--muted)]">
              {t(locale, "orderAcceptedIdLabel")}
            </span>

            {shortReference ? (
              <>
                <span className="font-mono text-2xl tracking-widest text-[var(--foreground)]">
                  № {shortReference}
                </span>

                <details className="w-full">
                  {/* Left as display:list-item so the native disclosure
                      triangle survives — any flex/inline-flex display would
                      remove it. Padding rather than a display change gets it
                      to a 44px target. */}
                  <summary className="min-h-11 cursor-pointer rounded-md px-3 py-3 text-center text-sm text-[var(--muted)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]">
                    {t(locale, "orderFullIdLabel")}
                  </summary>
                  {/* Verbatim and never truncated. break-all keeps a long
                      ord_<uuid> inside a 320px sheet; select-all makes one tap
                      select the whole thing to copy. */}
                  <span className="block px-3 pb-1 text-center font-mono text-sm break-all text-[var(--foreground)] select-all">
                    {acceptedOrder.orderId}
                  </span>
                </details>
              </>
            ) : (
              /* Unexpected id shape: show it in full rather than invent a
                 short reference that would not correspond to anything. */
              <span className="w-full px-3 text-center font-mono text-sm break-all text-[var(--foreground)] select-all">
                {acceptedOrder.orderId}
              </span>
            )}
          </div>

          <div className="flex items-center justify-between gap-3 border-t border-[var(--border)] pt-4">
            <span className="text-sm text-[var(--muted)]">
              {t(locale, "totalLabel")}
            </span>
            <span className="font-medium text-[var(--foreground)]">
              {formatPrice(acceptedOrder.subtotal, locale)}
            </span>
          </div>

          <button
            type="button"
            disabled={closePending}
            onClick={requestOrdinaryClose}
            className="mt-auto inline-flex min-h-11 w-full items-center justify-center rounded-md bg-[var(--accent)] px-4 text-sm font-medium text-[var(--accent-foreground)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
          >
            {t(locale, "orderDoneLabel")}
          </button>
        </div>
      ) : priceReview ? (
        /* The price review REPLACES the cart body — no quantity steppers and
           no remove buttons while it is up. That is what makes the consent
           snapshot safe: the guest cannot desynchronise the cart from the
           amount they are being asked to approve, so the identity checks are
           defensive rather than load-bearing. */
        <>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-4">
            <p aria-live="polite" className="text-sm text-[var(--muted)]">
              {t(locale, "orderPriceChangedExplanation")}
            </p>

            {/* Both totals carry a visible label rather than relying on
                position, so they stay comprehensible read linearly. */}
            <div className="mt-4 flex flex-col gap-2 border-t border-[var(--border)] pt-4">
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm text-[var(--muted)]">
                  {t(locale, "orderPreviousTotalLabel")}
                </span>
                <span className="text-sm text-[var(--muted)] line-through">
                  {formatPrice(priceReview.previousSubtotal, locale)}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm text-[var(--foreground)]">
                  {t(locale, "orderNewTotalLabel")}
                </span>
                <span className="text-lg font-medium text-[var(--foreground)]">
                  {formatPrice(priceReview.nextSubtotal, locale)}
                </span>
              </div>
            </div>

            {rows && (
              <div className="mt-4 border-t border-[var(--border)] pt-4">
                <p className="text-sm text-[var(--muted)]">
                  {t(locale, "orderChangedItemsLabel")}
                </p>
                <ul className="mt-2 divide-y divide-[var(--border)]">
                  {rows.map(({ line, item }) => {
                    const modifierLabels = resolveModifierLabels(
                      item,
                      line.selectedModifiers,
                      locale,
                    );
                    return (
                      <li
                        key={`${line.itemId}:${line.previousLineTotal}:${line.nextLineTotal}:${modifierLabels.join("|")}:${line.comment ?? ""}`}
                        className="flex flex-col gap-1 py-3"
                      >
                        <span className="text-[var(--foreground)]">
                          {item.name[locale]}
                        </span>
                        {/* Modifier labels and the comment are what
                            distinguish two configurations of one dish —
                            "Ribeye medium" from "Ribeye well-done", or two
                            lines differing only by a note. */}
                        {modifierLabels.length > 0 && (
                          <span className="text-sm text-[var(--muted)]">
                            {modifierLabels.join(" · ")}
                          </span>
                        )}
                        {line.comment !== undefined && (
                          <span className="text-sm text-[var(--muted)]">
                            {line.comment}
                          </span>
                        )}
                        <span className="text-sm text-[var(--foreground)]">
                          <span className="text-[var(--muted)] line-through">
                            {formatPrice(line.previousLineTotal, locale)}
                          </span>{" "}
                          → {formatPrice(line.nextLineTotal, locale)}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>

          <div className="flex flex-col gap-2 border-t border-[var(--border)] px-4 pt-3 [padding-bottom:calc(0.75rem+env(safe-area-inset-bottom))]">
            <button
              type="button"
              disabled={isSubmitting}
              aria-busy={isSubmitting}
              onClick={handleAcceptNewPrice}
              className="inline-flex min-h-11 w-full items-center justify-center rounded-md bg-[var(--accent)] px-4 text-sm font-medium text-[var(--accent-foreground)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-50"
            >
              {isSubmitting
                ? t(locale, "orderPlacingLabel")
                : t(locale, "orderAcceptNewTotalLabel")}
            </button>
            <button
              type="button"
              disabled={isSubmitting}
              onClick={handleBackToCart}
              className="inline-flex min-h-11 w-full items-center justify-center rounded-md border border-[var(--border)] px-4 text-sm text-[var(--foreground)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-50"
            >
              {t(locale, "orderBackToCartLabel")}
            </button>
          </div>
        </>
      ) : (
        <>
          {/* The only scrolling region — header and footer stay pinned.
              Lines render in CartProvider order, which is the guest's cart
              order: never sorted by name, price, or category here. */}
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4">
            <ul className="divide-y divide-[var(--border)]">
              {lines.map((line) => (
                <CartLineRow
                  key={line.key}
                  line={line}
                  item={itemsById.get(line.itemId) ?? null}
                  locale={locale}
                  disabled={isSubmitting}
                  onIncrement={() => handleIncrement(line.key)}
                  onDecrement={() => handleDecrement(line.key)}
                  onRemove={() => handleRemove(line.key)}
                />
              ))}
            </ul>
          </div>

          <div className="flex flex-col gap-3 border-t border-[var(--border)] px-4 pt-3 [padding-bottom:calc(0.75rem+env(safe-area-inset-bottom))]">
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm text-[var(--muted)]">
                {t(locale, "cartSummaryLabel")}: {totalQuantity}
              </span>
              <span className="font-medium text-[var(--foreground)]">
                {formatPrice(subtotal, locale)}
              </span>
            </div>

            {/* One status region for every message this sheet can produce —
                table-required, validation feedback, and the ambiguous
                network case — so they can never announce over each other. */}
            <p
              aria-live="polite"
              className="min-h-4 text-sm text-[var(--muted)]"
            >
              {status ?? ""}
            </p>

            {/* The unresolved-submission recovery control. Present only when a
                saved attempt exists, and it re-sends that exact saved request
                rather than the current cart. Naming the original table matters
                when the guest has since rescanned at a different one — the
                order in question is not the one in front of them. */}
            {pending && (
              <div className="flex flex-col gap-2 rounded-md border border-[var(--border)] px-3 py-3">
                <p aria-live="polite" className="text-sm text-[var(--muted)]">
                  {pendingIsOtherVisit
                    ? `${t(locale, "orderPendingOtherTableLabel")} ${pending.scope.tableCode}. ${t(locale, "orderPendingUnresolvedLabel")}`
                    : t(locale, "orderPendingUnresolvedLabel")}
                </p>
                <button
                  type="button"
                  disabled={isSubmitting || closePending}
                  onClick={handleResumePending}
                  className="inline-flex min-h-11 w-full items-center justify-center rounded-md border border-[var(--accent)] px-4 text-sm font-medium text-[var(--accent)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-50"
                >
                  {t(locale, "orderResumeLabel")}
                </button>
              </div>
            )}

            <button
              type="button"
              disabled={!canPlaceOrder}
              aria-busy={isSubmitting}
              onClick={handlePlaceOrder}
              className="inline-flex min-h-11 w-full items-center justify-center rounded-md bg-[var(--accent)] px-4 text-sm font-medium text-[var(--accent-foreground)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-50"
            >
              {isSubmitting
                ? t(locale, "orderPlacingLabel")
                : t(locale, "orderPlaceLabel")}
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
