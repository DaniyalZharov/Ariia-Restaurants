/**
 * The staff inbox's automatic-update policy, as one pure function.
 *
 * Every decision lives here — whether to dispatch, and what the staff member
 * is told — so the decisions are testable without a browser, timers or a
 * database. The component above it owns only the wiring: listeners, a
 * heartbeat timer, and React's transition state. Same split as
 * `useDragToDismiss`, whose physics are tested while the hook is not.
 *
 * Two rules shape everything below:
 *
 * 1. **Nothing here ever unlocks an unresolved request.** A dispatch is
 *    latched by the caller and released only when that attempt has been
 *    classified. An elapsed timeout can change what the UI SAYS; it can never
 *    permit another dispatch. So a request whose completion is unknown stops
 *    the loop rather than being joined by a second one.
 * 2. **Time is client-local and monotonic.** `now` is a `performance.now()`
 *    reading, never a wall clock and never compared with a server timestamp.
 *    The server's formatted time is display text only.
 */

/** The approved target. NOT a worst-case delivery guarantee — see `decideRefresh`. */
export const REFRESH_INTERVAL_MS = 20_000;

/** After repeated completed failures, slow down but keep trying. */
export const BACKOFF_INTERVAL_MS = 60_000;

/** Consecutive completed failures before backing off. */
export const BACKOFF_AFTER_MISSES = 3;

/**
 * There is deliberately NO shorter floor for event-driven requests.
 *
 * An earlier version gave visibility and online events a 2-second floor so
 * returning to a tab felt immediate. That let an event bypass both the normal
 * cadence and, far worse, the failure backoff: during an outage, switching
 * tabs could hammer a struggling server every two seconds. Every automatic
 * trigger now respects the SAME spacing — 20 s normally, 60 s after three
 * completed failures — so becoming visible or online refreshes immediately
 * only when that spacing has already elapsed.
 */

/** In flight longer than this: say so. Display only — no new dispatch. */
export const DELAYED_AFTER_MS = 60_000;

/** No fully successful update for this long: say so. Display only. */
export const STALE_AFTER_MS = 120_000;

/**
 * What the staff member is told. One of these, never a guess assembled in
 * JSX — the wording is chosen here so it can be tested.
 */
export type RefreshStatus =
  /** Not polling at all: an older page, or a submission is navigating away. */
  | "off"
  | "paused-hidden"
  | "paused-offline"
  /** Deliberately waiting while someone works in the list. */
  | "paused-interaction"
  /** A request is out and has not been classified yet. */
  | "in-flight"
  /** In flight far too long. The loop is stopped until it resolves. */
  | "delayed"
  /** The last render was an outage render. */
  | "unavailable"
  /** Nothing fully succeeded recently. */
  | "stale"
  /** The list is current but the count could not be read. */
  | "partial"
  | "live";

export type RefreshInputs = {
  /** Client-local monotonic milliseconds. */
  now: number;
  visible: boolean;
  online: boolean;
  /** True on any page reached by a cursor. Those must never move. */
  olderPage: boolean;
  /**
   * Tracked SEPARATELY from focus on purpose. One shared flag written by both
   * pointer and focus handlers let a focus change clear an active pointer
   * interaction — a `focusout` while a finger was still down reopened the
   * window the pause exists to close.
   */
  pointerActive: boolean;
  /** Keyboard focus is currently inside the order list. */
  focusInList: boolean;
  /** A native form submission has begun; the document is leaving. */
  submitted: boolean;
  /** The latch: when the dispatch was made, or null when free. */
  inFlightSince: number | null;
  /** React's observed transition state, used ALONGSIDE the latch. */
  transitionPending: boolean;
  lastDispatchAt: number | null;
  /** Client-local time of the last list+count success. */
  lastFullSuccessAt: number | null;
  /** Consecutive completed failures: outage renders and transport failures. */
  misses: number;
  /** The render currently on screen could not read the order list. */
  listUnavailable: boolean;
  /** The render currently on screen could not read the count. */
  countUnknown: boolean;
};

export type RefreshDecision = {
  action: "dispatch" | "wait";
  status: RefreshStatus;
  /** The spacing the next timer-driven dispatch must respect. */
  intervalMs: number;
};

/** Normal cadence, or the backoff cadence after repeated failures. */
export function intervalFor(misses: number): number {
  return misses >= BACKOFF_AFTER_MISSES ? BACKOFF_INTERVAL_MS : REFRESH_INTERVAL_MS;
}

/**
 * Classifies one completed attempt.
 *
 * A partial outcome — list read, count failed — is deliberately NOT a
 * failure: the server is reachable and the read that matters worked, so the
 * loop keeps its normal cadence. It is also deliberately not a full success,
 * so it must not advance the "updated at" time.
 */
export type AttemptOutcome =
  /** List and count both read. */
  | "full"
  /** List read, count unknown. */
  | "partial"
  /** A render arrived, but it could not read the list. */
  | "outage"
  /** No render arrived for this attempt. */
  | "transport";

export function missesAfter(outcome: AttemptOutcome, misses: number): number {
  switch (outcome) {
    case "full":
    case "partial":
      // Reset: the server answered and the list read worked.
      return 0;
    case "outage":
    case "transport":
      return misses + 1;
  }
}

/** Only a full success moves the time staff read as "updated at". */
export function advancesFullSuccess(outcome: AttemptOutcome): boolean {
  return outcome === "full";
}

/**
 * One dispatch, tracked by identity.
 *
 * `observedPendingTrue` is the load-bearing field. A deferred classification
 * may only call a transport failure for an attempt whose transition was
 * actually SEEN to start and then finish. If pending never went true we never
 * observed a lifecycle at all, so nothing is concluded: the attempt stays
 * open, the latch stays closed, and the UI says the update is delayed. Being
 * honestly stuck is the correct outcome there — guessing "failed" would
 * license another request on no evidence.
 */
export type Attempt = {
  /** Distinguishes this dispatch from any later one. */
  id: number;
  /** The render token on screen when this attempt was dispatched. */
  tokenAtDispatch: string;
  /** The transition for this attempt was observed pending. */
  observedPendingTrue: boolean;
};

export type AttemptEvent =
  /** React's transition state changed. */
  | { kind: "pending"; pending: boolean }
  /** A server render arrived, carrying its own outcome. */
  | { kind: "render"; token: string; listOk: boolean; countOk: boolean }
  /**
   * A deferred check fired. It carries the identity it was scheduled for and
   * the CURRENT observations, so an obsolete callback can be recognised.
   */
  | { kind: "grace"; attemptId: number; token: string; pending: boolean };

export type AttemptStep = {
  /** The attempt after this event; null once it has been classified. */
  attempt: Attempt | null;
  /** Non-null exactly on the event that classified the attempt. */
  outcome: AttemptOutcome | null;
  /** The caller should schedule one deferred check for `attempt.id`. */
  scheduleGrace: boolean;
};

/**
 * The attempt lifecycle, as a pure step function — so completion rules are
 * tested here rather than re-implemented in a test, and the component holds
 * no logic of its own beyond applying the result.
 *
 * Classification is exactly-once because classifying closes the attempt:
 * every later event for that id finds `null` or a different id and is
 * ignored. Neither elapsed grace time nor `pending === false` alone is ever
 * treated as proof — the grace event must still match the identity, find the
 * token unchanged, find pending still false, and find a pending lifecycle
 * that was actually observed.
 */
export function stepAttempt(
  attempt: Attempt | null,
  event: AttemptEvent,
): AttemptStep {
  const idle: AttemptStep = { attempt, outcome: null, scheduleGrace: false };
  if (attempt === null) return idle;

  switch (event.kind) {
    case "render": {
      // A new token is the answer to this attempt, and it carries the
      // outcome — arrival and result are one observation, so an attempt can
      // never be counted twice.
      if (event.token === attempt.tokenAtDispatch) return idle;
      return {
        attempt: null,
        outcome: event.listOk ? (event.countOk ? "full" : "partial") : "outage",
        scheduleGrace: false,
      };
    }

    case "pending": {
      if (event.pending) {
        if (attempt.observedPendingTrue) return idle;
        return {
          attempt: { ...attempt, observedPendingTrue: true },
          outcome: null,
          scheduleGrace: false,
        };
      }
      // Settled. Only worth a deferred look if we saw it start; otherwise we
      // have observed nothing and must conclude nothing.
      return {
        attempt,
        outcome: null,
        scheduleGrace: attempt.observedPendingTrue,
      };
    }

    case "grace": {
      // Obsolete callback: a different attempt, or a render arrived after
      // all, or the transition is pending again.
      if (event.attemptId !== attempt.id) return idle;
      if (event.token !== attempt.tokenAtDispatch) return idle;
      if (event.pending) return idle;
      if (!attempt.observedPendingTrue) return idle;
      return { attempt: null, outcome: "transport", scheduleGrace: false };
    }
  }
}

/**
 * The single decision: dispatch or wait, and what to display.
 *
 * Dispatch requires EVERY one of: no submission in progress, not an older
 * page, visible, online, not interacting, nothing latched, no transition
 * pending, and enough elapsed time since the last dispatch. Timer ticks use
 * the full interval; events use a short floor so returning to the tab feels
 * immediate without allowing a burst.
 *
 * The interval is a target. Hidden tabs, offline, interaction, an unresolved
 * request and backoff all extend it, so no upper bound on time-to-visibility
 * is promised anywhere.
 */
export function decideRefresh(inputs: RefreshInputs): RefreshDecision {
  const intervalMs = intervalFor(inputs.misses);
  const status = statusFor(inputs);
  const eligible =
    !inputs.submitted &&
    !inputs.olderPage &&
    inputs.visible &&
    inputs.online &&
    !isInteracting(inputs) &&
    inputs.inFlightSince === null &&
    !inputs.transitionPending &&
    spacingSatisfied(inputs, intervalMs);

  return { action: eligible ? "dispatch" : "wait", status, intervalMs };
}

/** Either kind of interaction is enough to hold an update back. */
function isInteracting(inputs: RefreshInputs): boolean {
  return inputs.pointerActive || inputs.focusInList;
}

/**
 * One spacing rule for every trigger, including visibility and online.
 * Critically, the backoff interval applies to events too.
 */
function spacingSatisfied(inputs: RefreshInputs, intervalMs: number): boolean {
  if (inputs.lastDispatchAt === null) return true;
  return inputs.now - inputs.lastDispatchAt >= intervalMs;
}

/**
 * Status precedence, chosen so the headline is the most actionable fact.
 *
 * **Starting a request must not hide a warning that is still true.** An
 * earlier version checked `inFlightSince` first and reported `in-flight`,
 * which maps to the healthy "updating automatically" wording — so every
 * retry during an outage briefly told staff everything was fine, and with a
 * 20-second cadence that flicker was most of the time. The data conditions
 * now come first and only change when a received outcome justifies it: a
 * retry is not an outcome.
 *
 * `delayed` is the one in-flight state that outranks them, because a request
 * stuck for a minute is itself the thing to act on.
 *
 * `stale` outranks `partial`: if nothing has fully succeeded for two minutes,
 * "this may be out of date" is what matters, regardless of which half failed.
 * `in-flight` is reported with the `live` wording, because an attempt being
 * in flight is not news when everything else is healthy.
 */
function statusFor(inputs: RefreshInputs): RefreshStatus {
  if (inputs.submitted || inputs.olderPage) return "off";
  if (!inputs.online) return "paused-offline";
  if (!inputs.visible) return "paused-hidden";

  if (
    inputs.inFlightSince !== null &&
    inputs.now - inputs.inFlightSince >= DELAYED_AFTER_MS
  ) {
    return "delayed";
  }

  // The data conditions, ahead of anything about a request in progress.
  if (inputs.listUnavailable) return "unavailable";
  if (
    inputs.lastFullSuccessAt !== null &&
    inputs.now - inputs.lastFullSuccessAt >= STALE_AFTER_MS
  ) {
    return "stale";
  }
  if (inputs.countUnknown) return "partial";

  if (isInteracting(inputs)) return "paused-interaction";
  return inputs.inFlightSince !== null ? "in-flight" : "live";
}
