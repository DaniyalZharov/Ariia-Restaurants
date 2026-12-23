import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/**
 * Where the dialog ENTERS FROM, and where it EXITS TO — deliberately two
 * separate visual states rather than one bidirectional "away".
 *
 * A single shared state was tried first and failed physical iPhone testing:
 * the distance that feels right to arrive from is far too short to leave
 * through, so a bottom-aligned sheet was still mostly on screen when
 * `close()` ran and closing read as two phases. Keeping them apart lets the
 * exit travel a full sheet-height while the entry stays restrained.
 *
 * The actual geometry lives in globals.css, scoped per dialog and per
 * breakpoint — a centred desktop modal has nowhere to leave through, so its
 * two states legitimately coincide.
 */
const ENTER_START_CLASS = "dialog-motion-enter-start";
const EXIT_CLASS = "dialog-motion-exit";

/**
 * Present only while an exit is in flight. Carries the exit TIMING and makes
 * the surface non-interactive — see the note on `requestClose` about why CSS
 * alone is not enough. Deliberately holds no geometry, so timing and distance
 * can be tuned independently of each other.
 */
const CLOSING_CLASS = "dialog-motion-closing";

/**
 * Purely a safety net, and it must comfortably exceed the longest exit
 * duration declared in globals.css — currently 400ms for CartSheet on mobile,
 * 360ms for DishSheet on mobile, and 150ms at md+. A transition can be
 * interrupted, coalesced, or simply never fire, and a modal that cannot be
 * dismissed is far worse than one that closes a few milliseconds early.
 *
 * Normal completion still comes from the `translate` transitionend at the end
 * of the real transition, so raising this does NOT make a normal close
 * slower; it only widens the margin before the fallback would step in. It
 * must never become the normal close mechanism, which is why it stays clearly
 * above the longest exit — 80ms of headroom over CartSheet's 400ms — rather
 * than racing it.
 */
const EXIT_FALLBACK_MS = 480;

/**
 * The single property the finish listener trusts, and `translate` is a
 * deliberate choice rather than an arbitrary one.
 *
 * The sheet always changes `translate` on exit — on mobile and at md+ alike —
 * so it is never missing. And the native ::backdrop animates `opacity` only,
 * so a backdrop transition can never satisfy this filter. That removes the
 * problem structurally: no pseudo-element check is needed, and nothing
 * depends on TransitionEvent.pseudoElement being supported.
 *
 * Filtering to one property also means a close is "finished" once rather than
 * once per transitioning property — harmless given the idempotency guard, but
 * pointless work and confusing to read.
 */
const FINISH_PROPERTY = "translate";

/**
 * Covers the longest ENTRY in globals.css (280ms on mobile, 200ms at md+)
 * with margin. One value for both breakpoints deliberately: the entry query
 * only gates whether a drag may start, so erring a little long costs nothing
 * and avoids reading the viewport from JavaScript.
 */
const ENTER_FALLBACK_MS = 360;

function prefersReducedMotion(): boolean {
  // Read at the moment it matters rather than tracked as reactive state — the
  // convention DishSheet, DishMedia, CategoryNav and useDragToDismiss all use.
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Enter/exit choreography for a native `<dialog>`, and nothing else.
 *
 * It owns the `open` → `showModal()`/`close()` effect, the class toggling, and
 * the finish detection. It deliberately knows nothing about what the dialog
 * contains: no cart state, no order submission, no price review, no dish
 * configuration, no table session. The caller decides *whether* a close should
 * be requested; this only decides *how* it looks while it happens.
 *
 * It also does not own cleanup. Parent state, focus restoration, form reset
 * and the body scroll lock all continue to hang off the native `close` event,
 * which stays the single convergence point — this hook simply makes sure that
 * event fires at the END of the exit rather than at its start.
 *
 * Property ownership is a hard boundary: this system animates `translate`,
 * `scale` and `opacity` only. `transform` is left entirely alone so a
 * drag gesture can own it on the same element without two writers ever
 * touching one property. The CSS must never transition `transform` or `all`.
 */
export function useDialogMotion(options: {
  dialogRef: RefObject<HTMLDialogElement | null>;
  open: boolean;
}): {
  requestClose: () => void;
  isClosing: boolean;
  /**
   * Synchronous: is the entry transition still running? Driven by the real
   * transition finishing (plus a defensive fallback), not by a timer guess,
   * and readable from an event handler without waiting for a render.
   *
   * Exists so a consumer with its own gesture can refuse to START one while
   * the dialog is still arriving. Nothing else is gated by it.
   */
  isEntering: () => boolean;
} {
  const { dialogRef, open } = options;

  // Real UI state, not a mechanical detail: callers must be able to protect
  // irreversible actions while the dialog is visually leaving. Mechanical
  // bookkeeping stays in refs so none of it causes a render.
  const [isClosing, setIsClosing] = useState(false);
  const closingRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listenerRef = useRef<((event: TransitionEvent) => void) | null>(null);

  const enteringRef = useRef(false);
  const enterTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const enterListenerRef = useRef<((event: TransitionEvent) => void) | null>(
    null,
  );

  const clearPending = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const dialog = dialogRef.current;
    if (dialog && listenerRef.current) {
      dialog.removeEventListener("transitionend", listenerRef.current);
    }
    listenerRef.current = null;
  }, [dialogRef]);

  const clearEnterWatch = useCallback(() => {
    if (enterTimerRef.current !== null) {
      clearTimeout(enterTimerRef.current);
      enterTimerRef.current = null;
    }
    const dialog = dialogRef.current;
    if (dialog && enterListenerRef.current) {
      dialog.removeEventListener("transitionend", enterListenerRef.current);
    }
    enterListenerRef.current = null;
    enteringRef.current = false;
  }, [dialogRef]);

  /** Drops all motion residue. Only ever safe once the dialog is closed. */
  const clearMotion = useCallback(() => {
    dialogRef.current?.classList.remove(
      ENTER_START_CLASS,
      EXIT_CLASS,
      CLOSING_CLASS,
    );
  }, [dialogRef]);

  const finishClose = useCallback(() => {
    // Idempotent: the transitionend and the fallback timer may both arrive,
    // and some other close path may already have run.
    if (!closingRef.current) return;
    closingRef.current = false;
    clearPending();

    // Order is critical. Closing first and clearing residue second is what
    // prevents a closing flash: dropping the away class while the dialog is
    // still open would paint one frame back at the resting position before
    // the dialog disappeared.
    dialogRef.current?.close();
    clearMotion();
    setIsClosing(false);
  }, [clearMotion, clearPending, dialogRef]);

  /**
   * Begins an animated close. Safe to call from any number of paths and any
   * number of times — exactly one exit and one native `close` result.
   *
   * Callers must still guard their own irreversible work against `isClosing`.
   * `pointer-events: none` stops taps during the exit but not a keyboard
   * activation of a still-focused button, and by the time this function's own
   * guard rejects the second close the caller's side effect would already
   * have run twice.
   */
  const requestClose = useCallback(() => {
    if (closingRef.current) return;

    const dialog = dialogRef.current;
    if (!dialog || !dialog.open) return;

    // An entry still in flight is now irrelevant: the CSS transition simply
    // retargets from wherever the sheet currently is toward the exit state,
    // with no snap to the resting position first.
    clearEnterWatch();

    if (prefersReducedMotion()) {
      dialog.close();
      clearMotion();
      return;
    }

    closingRef.current = true;
    setIsClosing(true);

    try {
      clearPending();

      const onTransitionEnd = (event: TransitionEvent) => {
        // transitionend bubbles, so a descendant's transition must not be
        // able to end the dialog's exit early.
        if (event.target !== dialog) return;
        // A ::backdrop transition reports the ORIGINATING element as its
        // target, so target alone cannot distinguish it. The property filter
        // is what does: the backdrop animates `opacity` and the sheet's
        // finish property is `translate`, which the backdrop never
        // transitions. See FINISH_PROPERTY.
        if (event.propertyName !== FINISH_PROPERTY) return;
        finishClose();
      };

      listenerRef.current = onTransitionEnd;
      dialog.addEventListener("transitionend", onTransitionEnd);
      timerRef.current = setTimeout(finishClose, EXIT_FALLBACK_MS);

      // Adding both at once: CLOSING_CLASS swaps in the exit timing before
      // EXIT_CLASS moves the target, so the exit never briefly uses the
      // entry duration. A transition already in flight (an entry the guest
      // closed early) simply retargets from wherever it currently is — no
      // snap to the resting position first.
      dialog.classList.add(CLOSING_CLASS, EXIT_CLASS);
    } catch {
      // Reliability beats motion: anything unexpected here closes outright
      // rather than risking a modal that can never be dismissed.
      finishClose();
    }
  }, [clearEnterWatch, clearMotion, clearPending, dialogRef, finishClose]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      if (dialog.open) return;
      // An exit is still finishing. Exits are never reversed and never
      // auto-reopen: a close transaction completes in full first. The
      // sequence is finishClose → native close() → the queued `close` event
      // → the caller drops whatever it was rendering → `open` goes false. A
      // later genuine selection is then a real false → true transition,
      // which is what reopens the dialog.
      if (closingRef.current) return;

      clearPending();
      clearEnterWatch();
      clearMotion();

      if (prefersReducedMotion()) {
        // Nothing animates, so the dialog is at rest immediately and
        // `isEntering()` must never report true.
        dialog.showModal();
        return;
      }

      // The no-flash sequence. The entry state is established while the
      // dialog is still `display: none`, so its FIRST visible paint is
      // already offset — there is no frame at the resting position to flash.
      // Doing this the other way round (showModal, wait a frame, then set the
      // starting style) is precisely the bug this ordering avoids.
      //
      // Only the entry state is ever added here. The exit state must not
      // appear on this path, or opening would start from a full
      // sheet-height below the viewport.
      dialog.classList.add(ENTER_START_CLASS);
      dialog.showModal();
      // One deliberate layout read so the entry values become the
      // transition's starting point instead of being coalesced with the
      // removal below into a single no-op style change.
      void dialog.getBoundingClientRect();
      dialog.classList.remove(ENTER_START_CLASS);

      // Track the entry so a consumer's gesture can refuse to start mid-flight.
      // Filtered the same way the exit is — this element, this property — and
      // backed by a fallback, because a transition can be interrupted or
      // coalesced and leaving `isEntering()` stuck true would permanently
      // disable the gesture.
      enteringRef.current = true;
      const onEnterEnd = (event: TransitionEvent) => {
        if (event.target !== dialog) return;
        if (event.propertyName !== FINISH_PROPERTY) return;
        clearEnterWatch();
      };
      enterListenerRef.current = onEnterEnd;
      dialog.addEventListener("transitionend", onEnterEnd);
      enterTimerRef.current = setTimeout(clearEnterWatch, ENTER_FALLBACK_MS);
      return;
    }

    if (!dialog.open) return;
    // Our own animated exit is already running; let it finish.
    if (closingRef.current) return;

    // `open` went false without anyone requesting a close, which means the
    // caller lost whatever it was rendering. Its content may already be
    // unmounted, and animating an empty shell for 180ms would look worse
    // than closing now — so this one path is deliberately immediate.
    clearPending();
    clearEnterWatch();
    dialog.close();
    clearMotion();
    // Deliberately NOT dependent on `isClosing`. `close()` clears
    // `dialog.open` synchronously but fires its `close` event from a QUEUED
    // task, so for a short window the caller's `open` is still true while
    // the dialog is already closed. Rerunning this effect on the
    // `setIsClosing(false)` render would hit exactly that window — `open`
    // true, `dialog.open` false, `closingRef` already cleared — and call
    // showModal() again before the queued event let the caller clean up,
    // producing a reopen flicker. Only the external `open` intent drives
    // this effect; `isClosing` is semantic state for callers, and
    // `closingRef` is the mechanical guard.
  }, [open, dialogRef, clearEnterWatch, clearMotion, clearPending]);

  useEffect(() => {
    return () => {
      clearPending();
      clearEnterWatch();
    };
  }, [clearEnterWatch, clearPending]);

  const isEntering = useCallback(() => enteringRef.current, []);

  return { requestClose, isClosing, isEntering };
}
