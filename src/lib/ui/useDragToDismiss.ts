import {
  useCallback,
  useEffect,
  useRef,
  type PointerEventHandler,
  type RefObject,
} from "react";

/**
 * Every tunable number for the gesture, kept together so they can be read and
 * adjusted as one set rather than hunted for inline.
 *
 * The distance threshold is proportional to the sheet but clamped at both
 * ends: a short cart at a bare 25% would be dismissable with a flick of the
 * thumb while reaching for the × button, and a tall 85dvh sheet at 25% would
 * demand an uncomfortably long pull. The flick path additionally requires a
 * real displacement — without that floor, a tap with a few pixels of finger
 * jitter over 3ms computes an enormous velocity and closes the sheet on what
 * the guest experienced as a tap.
 */
const DISTANCE_FRACTION = 0.25;
const MIN_DISTANCE_PX = 96;
const MAX_DISTANCE_PX = 160;
const MIN_FLICK_DISTANCE_PX = 24;
const FLICK_VELOCITY_PX_PER_MS = 0.6;

/** Velocity is measured over a real interval, not between two adjacent events. */
const VELOCITY_SAMPLE_MIN_MS = 40;
const VELOCITY_SAMPLE_MAX_AGE_MS = 250;

type VelocitySample = { y: number; t: number };

/**
 * Downward speed in px/ms across one interval. Upward motion and a
 * non-advancing clock both yield zero, so neither can ever contribute to a
 * dismissal.
 */
export function measureVelocity(
  from: VelocitySample,
  to: VelocitySample,
): number {
  const elapsed = to.t - from.t;
  if (elapsed <= 0) return 0;
  return Math.max(0, (to.y - from.y) / elapsed);
}

/**
 * Which velocity a release should be judged on.
 *
 * Deliberately NOT "the interval from the last pointermove to pointerup": on
 * real pointer streams the final move usually arrives a millisecond or two
 * before the release at effectively the same Y, so that interval reports ~0
 * and a genuinely fast flick would fail the velocity path. Instead the hook
 * measures velocity continuously while dragging and this picks the most
 * recently measured value, as long as it is still recent.
 *
 * `measuredAt === null` means no interval ever reached the sampling minimum —
 * a quick flick that lasted, say, 30ms. Rather than calling that zero, it is
 * measured end to end from the gesture's anchor.
 */
export function resolveReleaseVelocity(input: {
  measuredVelocity: number;
  measuredAt: number | null;
  anchor: VelocitySample;
  release: VelocitySample;
}): number {
  const { measuredVelocity, measuredAt, anchor, release } = input;

  if (measuredAt !== null) {
    // A finger that moved fast and then rested before lifting is not a
    // flick, so a stale measurement counts for nothing.
    const age = release.t - measuredAt;
    if (age < 0 || age > VELOCITY_SAMPLE_MAX_AGE_MS) return 0;
    return measuredVelocity;
  }

  if (release.t - anchor.t > VELOCITY_SAMPLE_MAX_AGE_MS) return 0;
  return measureVelocity(anchor, release);
}

const TRANSITION_MS = 200;
const TRANSITION = `transform ${TRANSITION_MS}ms ease-out`;
/** Slightly longer than the transition, so the fallback never races it. */
const DISMISS_FALLBACK_MS = 260;
/** Same transition, so the same margin. Snap-back needs its own watch. */
const SNAP_FALLBACK_MS = 260;

/**
 * Whether a released drag should dismiss the sheet. Pure and exported so the
 * thresholds above are testable without a browser — this is the only part of
 * the gesture that can be verified any other way.
 *
 * There is deliberately no half-open outcome: a release either dismisses or
 * returns to rest.
 */
export function shouldDismissSheet(input: {
  dragY: number;
  velocity: number;
  sheetHeight: number;
}): boolean {
  const { dragY, velocity, sheetHeight } = input;

  // Upward or unmoved drags never dismiss.
  if (dragY <= 0) return false;

  const distanceThreshold = Math.min(
    MAX_DISTANCE_PX,
    Math.max(MIN_DISTANCE_PX, sheetHeight * DISTANCE_FRACTION),
  );

  if (dragY >= distanceThreshold) return true;

  return dragY >= MIN_FLICK_DISTANCE_PX && velocity >= FLICK_VELOCITY_PX_PER_MS;
}

function prefersReducedMotion(): boolean {
  // Read at the moment it matters rather than tracked as reactive state —
  // the same convention DishSheet, DishMedia and CategoryNav already use.
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Drag-to-dismiss for one vertical bottom sheet.
 *
 * Deliberately narrow: one axis, one pointer, two outcomes. It is not a
 * gesture framework and has no snap points, no upward expansion and no
 * physics.
 *
 * It writes `transform` straight to the sheet element on every pointer move
 * and keeps all gesture bookkeeping in refs, so a drag causes **zero React
 * rerenders** — which is what keeps it tracking the finger smoothly. That
 * imperative ownership only works because React does not also own
 * `style.transform` on the same element: the consumer must not pass a `style`
 * prop to the sheet, or React would clobber the transform on its next render.
 *
 * The hook never closes anything itself. It calls `onDismiss`, and the
 * consumer routes that through the element's own close path, so no state,
 * focus or scroll-lock cleanup is duplicated here.
 */
export function useDragToDismiss(options: {
  sheetRef: RefObject<HTMLElement | null>;
  open: boolean;
  disabled: boolean;
  onDismiss: () => void;
  /**
   * Consulted synchronously at pointerdown only, so it can read refs that
   * change without a render. Deliberately separate from `disabled`: that one
   * also governs mid-gesture takeover (where snapping back to rest is the
   * correct response), whereas this only refuses to START a gesture and can
   * never cancel one already in flight.
   */
  canStart?: () => boolean;
}): {
  handlers: {
    onPointerDown: PointerEventHandler<HTMLDivElement>;
    onPointerMove: PointerEventHandler<HTMLDivElement>;
    onPointerUp: PointerEventHandler<HTMLDivElement>;
    onPointerCancel: PointerEventHandler<HTMLDivElement>;
    onLostPointerCapture: PointerEventHandler<HTMLDivElement>;
  };
  /**
   * Runs `callback` once the gesture and any transform animation it started
   * have reached rest — immediately if nothing is in flight. At most one
   * callback is pending; a later call replaces an earlier one.
   *
   * This is what lets an ordinary dialog close WAIT for a snap-back instead
   * of cancelling it: cancelling an in-flight transform transition would snap
   * the sheet to rest in a single frame, which is visible.
   */
  whenGestureSettled: (callback: () => void) => void;
  /** Drops a pending settlement callback without running it. */
  cancelSettlement: () => void;
  /** Synchronous: has a drag committed to dismissing the sheet? */
  isDismissing: () => boolean;
} {
  const { sheetRef, open, disabled, onDismiss, canStart } = options;

  // Non-null only while a drag is active, so it doubles as the "is dragging"
  // flag and as the guard that makes secondary pointers inert.
  const pointerIdRef = useRef<number | null>(null);
  const startYRef = useRef(0);
  const dragYRef = useRef(0);
  // The anchor the next interval is measured from, plus the most recently
  // measured velocity and when it was measured. Velocity is tracked DURING
  // the drag rather than derived at release — see resolveReleaseVelocity.
  const sampleRef = useRef<VelocitySample>({ y: 0, t: 0 });
  const velocityRef = useRef(0);
  const velocityAtRef = useRef<number | null>(null);
  // Read once per gesture: a resize mid-drag is not worth an observer.
  const sheetHeightRef = useRef(0);
  const dismissingRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const transitionListenerRef = useRef<
    ((event: TransitionEvent) => void) | null
  >(null);

  // Snap-back now has its own completion watch, mirroring the dismissal's.
  // Without it an inline `transition: transform ...` lingered forever after a
  // snap, and any later CSS dialog motion on this element would be suppressed
  // by it — an inline transition shorthand replaces the whole property.
  const snappingRef = useRef(false);
  const snapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const snapListenerRef = useRef<((event: TransitionEvent) => void) | null>(
    null,
  );
  const pendingSettleRef = useRef<(() => void) | null>(null);

  const clearPendingFinish = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const sheet = sheetRef.current;
    if (sheet && transitionListenerRef.current) {
      sheet.removeEventListener("transitionend", transitionListenerRef.current);
    }
    transitionListenerRef.current = null;
  }, [sheetRef]);

  const clearSnapWatch = useCallback(() => {
    if (snapTimerRef.current !== null) {
      clearTimeout(snapTimerRef.current);
      snapTimerRef.current = null;
    }
    const sheet = sheetRef.current;
    if (sheet && snapListenerRef.current) {
      sheet.removeEventListener("transitionend", snapListenerRef.current);
    }
    snapListenerRef.current = null;
  }, [sheetRef]);

  const flushSettled = useCallback(() => {
    const callback = pendingSettleRef.current;
    if (!callback) return;
    // Cleared BEFORE invoking, so a late transitionend arriving after the
    // fallback already fired cannot run it a second time.
    pendingSettleRef.current = null;
    callback();
  }, []);

  /**
   * Snap-back reached rest. Idempotent — the transitionend and the fallback
   * timer may both arrive.
   */
  const finishSnap = useCallback(() => {
    if (!snappingRef.current) return;
    snappingRef.current = false;
    clearSnapWatch();

    const sheet = sheetRef.current;
    if (sheet) {
      // The drag owner restores its OWN declaration. Leaving the inline
      // transition behind would suppress the dialog's CSS enter/exit motion,
      // and clearing the transform costs nothing visually because the snap
      // has already arrived at translateY(0px).
      sheet.style.transition = "";
      sheet.style.transform = "";
    }

    flushSettled();
  }, [clearSnapWatch, flushSettled, sheetRef]);

  /** Forgets the gesture and drops the sheet back to rest with no animation. */
  const resetGesture = useCallback(() => {
    clearPendingFinish();
    clearSnapWatch();
    pointerIdRef.current = null;
    dragYRef.current = 0;
    dismissingRef.current = false;
    snappingRef.current = false;
    // A callback queued in a previous open cycle must never run against a
    // later one. Dropped rather than flushed: the reason this reset is
    // running (an external close, a reopen, unmount) has already decided the
    // dialog's fate.
    pendingSettleRef.current = null;

    const sheet = sheetRef.current;
    if (!sheet) return;
    // Cleared rather than set to translateY(0px), so the element goes back to
    // exactly its stylesheet-defined state with no inline residue.
    sheet.style.transition = "";
    sheet.style.transform = "";
  }, [clearPendingFinish, clearSnapWatch, sheetRef]);

  /** Animates back to rest after a drag that did not earn a dismissal. */
  const snapBack = useCallback(() => {
    clearPendingFinish();
    clearSnapWatch();

    // Read before the reset below: a snap with nothing to travel has no
    // transition to wait for.
    const travelled = dragYRef.current;
    pointerIdRef.current = null;
    dragYRef.current = 0;
    dismissingRef.current = false;

    const sheet = sheetRef.current;

    // Zero-distance and reduced-motion snaps reach rest synchronously, so
    // anything waiting on settlement must not be left hanging for a
    // transitionend that will never fire.
    if (!sheet || travelled === 0 || prefersReducedMotion()) {
      if (sheet) {
        sheet.style.transition = "";
        sheet.style.transform = "";
      }
      snappingRef.current = false;
      flushSettled();
      return;
    }

    snappingRef.current = true;

    const onSnapEnd = (event: TransitionEvent) => {
      // Filtered to this element and this property: transitionend bubbles,
      // and the dialog now also transitions translate/scale/opacity for its
      // own motion plus opacity on ::backdrop.
      if (event.target !== sheet) return;
      if (event.propertyName !== "transform") return;
      finishSnap();
    };

    snapListenerRef.current = onSnapEnd;
    sheet.addEventListener("transitionend", onSnapEnd);
    snapTimerRef.current = setTimeout(finishSnap, SNAP_FALLBACK_MS);

    sheet.style.transition = TRANSITION;
    sheet.style.transform = "translateY(0px)";
  }, [clearPendingFinish, clearSnapWatch, finishSnap, flushSettled, sheetRef]);

  // A transform left over from a previous dismissal must never survive into a
  // newly opened sheet — no reopened sheet may sit halfway down. Purely
  // imperative: no setState, so this is not a setState-in-effect.
  useEffect(() => {
    resetGesture();
  }, [open, resetGesture]);

  useEffect(() => {
    return () => clearPendingFinish();
  }, [clearPendingFinish]);

  function finishDismiss(dismiss: () => void) {
    // Idempotent: a transitionend and the fallback timer may both arrive, and
    // an unrelated close path may already have run.
    if (!dismissingRef.current) return;
    dismissingRef.current = false;
    clearPendingFinish();
    dismiss();
  }

  function startDismiss(dismiss: () => void) {
    dismissingRef.current = true;
    pointerIdRef.current = null;
    // The sheet is now committed to leaving by gesture. A queued ordinary
    // close must be discarded rather than run afterwards, or the dialog would
    // get a second generic exit on top of this one.
    pendingSettleRef.current = null;

    const sheet = sheetRef.current;
    if (!sheet || prefersReducedMotion()) {
      finishDismiss(dismiss);
      return;
    }

    const finish = () => finishDismiss(dismiss);

    const onTransitionEnd = (event: TransitionEvent) => {
      // Only the transform we started counts — any other property animating
      // on this element must not be able to end the dismissal early.
      if (event.propertyName !== "transform") return;
      finish();
    };

    transitionListenerRef.current = onTransitionEnd;
    sheet.addEventListener("transitionend", onTransitionEnd);
    // transitionend can simply never arrive (an interrupted transition, a
    // hidden ancestor, reduced motion switched on mid-gesture). A sheet stuck
    // mid-dismissal would be far worse than closing a few ms early.
    timerRef.current = setTimeout(finish, DISMISS_FALLBACK_MS);

    sheet.style.transition = TRANSITION;
    sheet.style.transform = `translateY(${sheetHeightRef.current}px)`;
  }

  const onPointerDown: PointerEventHandler<HTMLDivElement> = (event) => {
    if (disabled) return;
    // Refuses to START a gesture — read synchronously so it can consult refs
    // the consumer updates without a render (dialog entry in progress, an
    // ordinary close already queued). It never cancels a live gesture.
    if (canStart && !canStart()) return;
    // Secondary pointers are ignored outright; there is no pinch or
    // multi-touch behaviour to coordinate with.
    if (pointerIdRef.current !== null) return;
    if (dismissingRef.current) return;
    if (snappingRef.current) return;

    const sheet = sheetRef.current;
    if (!sheet) return;

    pointerIdRef.current = event.pointerId;
    startYRef.current = event.clientY;
    dragYRef.current = 0;
    sampleRef.current = { y: event.clientY, t: event.timeStamp };
    velocityRef.current = 0;
    velocityAtRef.current = null;
    sheetHeightRef.current = sheet.getBoundingClientRect().height;

    // Direct manipulation must never be animated — a transition here is
    // exactly what makes a sheet feel like it lags behind the finger.
    sheet.style.transition = "";

    // Capture keeps move/up events targeting this element after the finger
    // leaves it, which it does immediately — that is the gesture. Without it
    // this would need window-level listeners.
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove: PointerEventHandler<HTMLDivElement> = (event) => {
    if (pointerIdRef.current !== event.pointerId) return;

    // A submission that began mid-gesture wins: an unresolved order POST must
    // never be dismissable, so the drag is abandoned rather than continued.
    if (disabled) {
      snapBack();
      return;
    }

    const sheet = sheetRef.current;
    if (!sheet) return;

    // Clamped at zero: upward movement produces no transform and no
    // rubber-banding, because there is nothing above to drag towards.
    const dragY = Math.max(0, event.clientY - startYRef.current);
    dragYRef.current = dragY;
    sheet.style.transform = `translateY(${dragY}px)`;

    // Velocity is measured here, over intervals of at least
    // VELOCITY_SAMPLE_MIN_MS, and remembered — so it reflects real recent
    // movement rather than the noise between two adjacent pointer events, and
    // so a release that happens to land on the same Y as the final move
    // cannot erase it.
    const anchor = sampleRef.current;
    const now = { y: event.clientY, t: event.timeStamp };
    if (now.t - anchor.t >= VELOCITY_SAMPLE_MIN_MS) {
      velocityRef.current = measureVelocity(anchor, now);
      velocityAtRef.current = now.t;
      sampleRef.current = now;
    }
  };

  const onPointerUp: PointerEventHandler<HTMLDivElement> = (event) => {
    if (pointerIdRef.current !== event.pointerId) return;

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    if (disabled) {
      snapBack();
      return;
    }

    const dragY = dragYRef.current;
    const velocity = resolveReleaseVelocity({
      measuredVelocity: velocityRef.current,
      measuredAt: velocityAtRef.current,
      anchor: sampleRef.current,
      release: { y: event.clientY, t: event.timeStamp },
    });

    if (
      shouldDismissSheet({
        dragY,
        velocity,
        sheetHeight: sheetHeightRef.current,
      })
    ) {
      startDismiss(onDismiss);
      return;
    }

    snapBack();
  };

  const onPointerCancel: PointerEventHandler<HTMLDivElement> = (event) => {
    if (pointerIdRef.current !== event.pointerId) return;
    if (dismissingRef.current) return;
    snapBack();
  };

  const onLostPointerCapture: PointerEventHandler<HTMLDivElement> = (event) => {
    // Normally fires after pointerup/pointercancel have already resolved the
    // gesture, so this is purely the path for capture being lost without
    // either — it must not be able to dismiss or to strand a transform.
    if (pointerIdRef.current !== event.pointerId) return;
    if (dismissingRef.current) return;
    snapBack();
  };

  const whenGestureSettled = useCallback(
    (callback: () => void) => {
      const settled =
        pointerIdRef.current === null &&
        !snappingRef.current &&
        !dismissingRef.current;

      if (settled) {
        callback();
        return;
      }

      pendingSettleRef.current = callback;
    },
    [],
  );

  const cancelSettlement = useCallback(() => {
    pendingSettleRef.current = null;
  }, []);

  const isDismissing = useCallback(() => dismissingRef.current, []);

  return {
    // Grouped so the consumer can spread ONLY these onto the handle element —
    // the coordination methods below are not DOM props.
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onLostPointerCapture,
    },
    whenGestureSettled,
    cancelSettlement,
    isDismissing,
  };
}
