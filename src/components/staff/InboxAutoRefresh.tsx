"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { Locale } from "@/lib/i18n/locales";
import { t } from "@/lib/i18n/t";
import {
  advancesFullSuccess,
  decideRefresh,
  missesAfter,
  stepAttempt,
  type Attempt,
  type AttemptEvent,
  type AttemptOutcome,
  type RefreshStatus,
} from "@/lib/ui/inbox-refresh-policy";

/**
 * The staff inbox's automatic updates — the ONLY client component in the
 * staff tree, and deliberately a progressive enhancement.
 *
 * Without JavaScript the inbox is exactly what it was: a server-rendered page
 * whose «Обновить» link and native acknowledgement POST form both work.
 * Nothing on the page depends on this component. Before it has run once it
 * shows only the server's "updated at" time — a fact — and never claims a
 * live feed it is not providing.
 *
 * **How a refresh is made.** `router.refresh()` re-requests the current URL,
 * so the server component re-runs and the protected layout re-runs with it:
 * every update carries a full session read and a LIVE membership query, and
 * there is no polling endpoint to secure separately. The installed router
 * wraps its own dispatch in `startTransition`, so it is nested inside ours
 * here in order to observe pending state.
 *
 * **How completion is established — never by a timer.** A dispatch closes a
 * latch, and the latch opens only when that attempt has been CLASSIFIED, by
 * one of exactly two paths:
 *
 *   - a new `renderToken` arrives — the render reached us, and the same
 *     render carries `listOk`/`countOk`, so the outcome is inseparable from
 *     the arrival and cannot be counted twice;
 *   - the transition settles with the token unchanged AND a short grace
 *     window passes without a token arriving — a transport failure.
 *
 * The grace window exists only so effect ordering cannot make a success look
 * like a failure. It never opens the latch by itself. If neither path fires,
 * the loop stays stopped and says so rather than starting a second request to
 * find out what happened to the first.
 *
 * **Why every `setState` happens in a timer or event callback.** React's
 * rules forbid impure calls and ref access during render and flag
 * synchronous `setState` inside an effect. So the classification effects
 * touch refs only, and the heartbeat publishes what they computed — which
 * also means the display can never be more than one heartbeat stale.
 */

/** Effect-ordering grace before a settled transition counts as a failure. */
const CLASSIFY_GRACE_MS = 200;

/** How often the policy is re-evaluated. It owns no cadence of its own. */
const HEARTBEAT_MS = 1_000;

/** `in-flight` and `live` share wording: a request in flight is not news. */
const STATUS_LABELS: Record<RefreshStatus, Parameters<typeof t>[1]> = {
  off: "staffOrdersAutoUpdateOffLabel",
  "paused-hidden": "staffOrdersAutoUpdatePausedHiddenLabel",
  "paused-offline": "staffOrdersAutoUpdateOfflineLabel",
  "paused-interaction": "staffOrdersAutoUpdatePausedInteractionLabel",
  "in-flight": "staffOrdersAutoUpdateLiveLabel",
  live: "staffOrdersAutoUpdateLiveLabel",
  delayed: "staffOrdersAutoUpdateDelayedLabel",
  unavailable: "staffOrdersAutoUpdateUnavailableLabel",
  stale: "staffOrdersAutoUpdateStaleLabel",
  partial: "staffOrdersAutoUpdatePartialLabel",
};

/** Statuses meaning "updates are not currently arriving". */
const WARNING_STATUSES: ReadonlySet<RefreshStatus> = new Set<RefreshStatus>([
  "delayed",
  "unavailable",
  "stale",
  "paused-offline",
]);

export type InboxAutoRefreshProps = {
  locale: Locale;
  /**
   * Changes on every server render. An opaque change-detector, NOT a
   * timestamp: no client logic treats it as time.
   */
  renderToken: string;
  /** This render read the order list successfully. */
  listOk: boolean;
  /** This render read the restaurant-wide count successfully. */
  countOk: boolean;
  /** Server-formatted, server-zoned. Display only. */
  serverTimeLabel: string;
  /** True on any cursor page: those must stay still while they are read. */
  olderPage: boolean;
};

export function InboxAutoRefresh({
  locale,
  renderToken,
  listOk,
  countOk,
  serverTimeLabel,
  olderPage,
}: InboxAutoRefreshProps) {
  const router = useRouter();
  const [transitionPending, startTransition] = useTransition();

  /**
   * `status: null` is the pre-run state the server renders, so an unhydrated
   * page shows the time and no claim about updating. The first heartbeat
   * replaces it within a second — which also means the claim only appears
   * once the loop has demonstrably run.
   */
  const [display, setDisplay] = useState<{
    status: RefreshStatus | null;
    label: string | null;
  }>({ status: null, label: listOk && countOk ? serverTimeLabel : null });

  /**
   * One open attempt at a time. All of its rules live in `stepAttempt`; this
   * ref only holds the value that function returns, so there is no second
   * copy of the lifecycle to drift.
   */
  const attempt = useRef<Attempt | null>(null);
  const attemptSeq = useRef(0);
  const graceTimer = useRef<number | null>(null);
  const inFlightSince = useRef<number | null>(null);
  const lastDispatchAt = useRef<number | null>(null);
  const lastFullSuccessAt = useRef<number | null>(null);
  const successLabel = useRef<string | null>(null);
  const misses = useRef(0);
  /** Tracked independently so a focus change cannot clear a live pointer. */
  const pointerActive = useRef(false);
  const focusInList = useRef(false);
  const submitted = useRef(false);
  /** Mirrors props for the listeners and the heartbeat. Written in an effect. */
  const latest = useRef({ renderToken, listOk, countOk, olderPage, serverTimeLabel });
  const pending = useRef(false);

  useEffect(() => {
    latest.current = { renderToken, listOk, countOk, olderPage, serverTimeLabel };
  }, [renderToken, listOk, countOk, olderPage, serverTimeLabel]);

  useEffect(() => {
    pending.current = transitionPending;
  }, [transitionPending]);

  /** Applies a classification. Refs only; the heartbeat publishes to the UI. */
  const applyOutcome = useCallback((outcome: AttemptOutcome, label: string) => {
    // Classified: release the latch, and cancel any deferred check — which is
    // obsolete by identity anyway, since the attempt is now closed.
    inFlightSince.current = null;
    if (graceTimer.current !== null) {
      window.clearTimeout(graceTimer.current);
      graceTimer.current = null;
    }
    misses.current = missesAfter(outcome, misses.current);
    if (advancesFullSuccess(outcome)) {
      lastFullSuccessAt.current = performance.now();
      successLabel.current = label;
    }
  }, []);

  /**
   * Feeds one event to `stepAttempt` and applies whatever it decides.
   *
   * The deferred check does not re-enter this function: a `grace` event can
   * only classify or be ignored, never schedule another check, so it is
   * stepped directly in the timer. That keeps the lifecycle rules in one pure
   * place with no recursion here.
   */
  const applyAttemptEvent = useCallback(
    (event: AttemptEvent, label: string) => {
      const step = stepAttempt(attempt.current, event);
      attempt.current = step.attempt;

      if (step.outcome !== null) {
        applyOutcome(step.outcome, label);
        return;
      }

      if (!step.scheduleGrace || step.attempt === null) return;
      if (graceTimer.current !== null) return;

      const attemptId = step.attempt.id;
      graceTimer.current = window.setTimeout(() => {
        graceTimer.current = null;
        // Re-read the CURRENT observations. Identity, token, pending state and
        // the observed lifecycle are all rechecked inside `stepAttempt`, which
        // ignores an obsolete call rather than concluding anything from it.
        const deferred = stepAttempt(attempt.current, {
          kind: "grace",
          attemptId,
          token: latest.current.renderToken,
          pending: pending.current,
        });
        attempt.current = deferred.attempt;
        if (deferred.outcome !== null) {
          applyOutcome(deferred.outcome, latest.current.serverTimeLabel);
        }
      }, CLASSIFY_GRACE_MS);
    },
    [applyOutcome],
  );

  /**
   * The ONE guarded dispatch. Every automatic trigger — the heartbeat,
   * becoming visible, coming back online — goes through it, and every one of
   * them is subject to the same spacing, including the failure backoff.
   */
  const requestRefresh = useCallback(() => {
    const current = latest.current;
    const decision = decideRefresh({
      now: performance.now(),
      visible: document.visibilityState === "visible",
      online: navigator.onLine,
      olderPage: current.olderPage,
      pointerActive: pointerActive.current,
      focusInList: focusInList.current,
      submitted: submitted.current,
      inFlightSince: inFlightSince.current,
      transitionPending: pending.current,
      lastDispatchAt: lastDispatchAt.current,
      lastFullSuccessAt: lastFullSuccessAt.current,
      misses: misses.current,
      listUnavailable: !current.listOk,
      countUnknown: !current.countOk,
    });

    setDisplay({ status: decision.status, label: successLabel.current });
    if (decision.action !== "dispatch") return;

    // The latch closes BEFORE React is told anything, so two triggers in one
    // tick cannot both get through.
    const now = performance.now();
    inFlightSince.current = now;
    lastDispatchAt.current = now;
    attemptSeq.current += 1;
    attempt.current = {
      id: attemptSeq.current,
      tokenAtDispatch: current.renderToken,
      observedPendingTrue: false,
    };
    startTransition(() => {
      router.refresh();
    });
  }, [router]);

  // A render arrived. If it answers the open attempt, `stepAttempt`
  // classifies it; otherwise this seeds the first success. Refs only.
  useEffect(() => {
    if (attempt.current === null) {
      if (listOk && countOk) {
        lastFullSuccessAt.current = performance.now();
        successLabel.current = serverTimeLabel;
      }
      return;
    }
    applyAttemptEvent({ kind: "render", token: renderToken, listOk, countOk }, serverTimeLabel);
  }, [renderToken, listOk, countOk, serverTimeLabel, applyAttemptEvent]);

  // Every transition change is reported, so the attempt records the lifecycle
  // it actually observed. A settled transition only EARNS a deferred check;
  // it never classifies anything on its own.
  useEffect(() => {
    applyAttemptEvent(
      { kind: "pending", pending: transitionPending },
      latest.current.serverTimeLabel,
    );
  }, [transitionPending, applyAttemptEvent]);

  // Timers and listeners. Every trigger calls the same guarded dispatch, and
  // every state update below happens in a callback rather than in this body.
  useEffect(() => {
    const inList = (node: EventTarget | null): boolean =>
      node instanceof Element && node.closest("[data-inbox-list]") !== null;

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        requestRefresh();
      } else {
        // A touch can be lost when the tab is backgrounded and no release
        // event ever arrives, so the pointer flag is cleared here too. Without
        // this it could stay stuck and silently stop all updates.
        pointerActive.current = false;
        setDisplay({ status: "paused-hidden", label: successLabel.current });
      }
    };
    const onOnline = () => requestRefresh();
    const onOffline = () =>
      setDisplay({ status: "paused-offline", label: successLabel.current });

    // Pointer and focus are tracked SEPARATELY and combined by the policy. A
    // single shared flag let `focusout` clear an active pointer interaction.
    const onPointerDown = () => {
      pointerActive.current = true;
    };
    const releasePointer = () => {
      pointerActive.current = false;
    };
    const onFocusChange = () => {
      focusInList.current = inList(document.activeElement);
    };
    // Same stuck-flag reasoning as backgrounding: a pointer release can be
    // swallowed when the window loses focus mid-gesture.
    const onWindowBlur = () => {
      pointerActive.current = false;
    };
    const onSubmit = () => {
      submitted.current = true;
      setDisplay({ status: "off", label: successLabel.current });
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointerup", releasePointer, true);
    document.addEventListener("pointercancel", releasePointer, true);
    document.addEventListener("touchend", releasePointer, true);
    document.addEventListener("touchcancel", releasePointer, true);
    document.addEventListener("focusin", onFocusChange, true);
    document.addEventListener("focusout", onFocusChange, true);
    document.addEventListener("submit", onSubmit, true);
    window.addEventListener("blur", onWindowBlur);

    const heartbeat = window.setInterval(requestRefresh, HEARTBEAT_MS);

    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointerup", releasePointer, true);
      document.removeEventListener("pointercancel", releasePointer, true);
      document.removeEventListener("touchend", releasePointer, true);
      document.removeEventListener("touchcancel", releasePointer, true);
      document.removeEventListener("focusin", onFocusChange, true);
      document.removeEventListener("focusout", onFocusChange, true);
      document.removeEventListener("submit", onSubmit, true);
      window.removeEventListener("blur", onWindowBlur);
      window.clearInterval(heartbeat);
      if (graceTimer.current !== null) {
        window.clearTimeout(graceTimer.current);
        graceTimer.current = null;
      }
    };
  }, [requestRefresh]);

  const label = display.label ?? (listOk && countOk ? serverTimeLabel : null);
  const warning = display.status !== null && WARNING_STATUSES.has(display.status);

  return (
    <p
      role="status"
      className={`text-xs ${warning ? "text-amber-300" : "text-neutral-500"}`}
    >
      {label && (
        <span>
          {t(locale, "staffOrdersAutoUpdatedAtLabel")} {label}
        </span>
      )}
      {/* Only once the loop has actually run: an unhydrated page shows the
          time and nothing about automatic updates, because none are running. */}
      {display.status !== null && (
        <>
          {label ? " · " : ""}
          <span>{t(locale, STATUS_LABELS[display.status])}</span>
        </>
      )}
    </p>
  );
}
