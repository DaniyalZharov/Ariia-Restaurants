import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  advancesFullSuccess,
  decideRefresh,
  intervalFor,
  missesAfter,
  stepAttempt,
  BACKOFF_AFTER_MISSES,
  BACKOFF_INTERVAL_MS,
  DELAYED_AFTER_MS,
  REFRESH_INTERVAL_MS,
  STALE_AFTER_MS,
  type Attempt,
  type RefreshInputs,
} from "./inbox-refresh-policy";

/**
 * The inbox auto-update DECISIONS and the attempt LIFECYCLE, which is all
 * this file can prove.
 *
 * These exercise the production functions — `decideRefresh`, `stepAttempt`,
 * `missesAfter`, `advancesFullSuccess` — with no browser and no timers. They
 * are **not** evidence that `router.refresh()`, `useTransition` pending
 * state, the listeners, the heartbeat or cleanup behave correctly in a real
 * browser. That remains unverified.
 */

/** Healthy baseline: visible, online, idle, nothing in flight. */
function inputs(overrides: Partial<RefreshInputs> = {}): RefreshInputs {
  return {
    now: 1_000_000,
    visible: true,
    online: true,
    olderPage: false,
    pointerActive: false,
    focusInList: false,
    submitted: false,
    inFlightSince: null,
    transitionPending: false,
    lastDispatchAt: null,
    lastFullSuccessAt: 1_000_000,
    misses: 0,
    listUnavailable: false,
    countUnknown: false,
    ...overrides,
  };
}

describe("decideRefresh — the guard", () => {
  it("dispatches when everything is eligible and nothing has run yet", () => {
    const decision = decideRefresh(inputs());
    assert.equal(decision.action, "dispatch");
    assert.equal(decision.intervalMs, REFRESH_INTERVAL_MS);
  });

  it("refuses while a dispatch is latched, however long it has been open", () => {
    // The latch is the whole concurrency guarantee: no elapsed time releases
    // it, so a request whose completion is unknown is never joined by another.
    for (const age of [0, 1_000, DELAYED_AFTER_MS, 10 * DELAYED_AFTER_MS]) {
      assert.equal(
        decideRefresh(inputs({ inFlightSince: 1_000_000 - age })).action,
        "wait",
        `age ${age}`,
      );
    }
  });

  it("refuses while React still reports the transition pending", () => {
    assert.equal(decideRefresh(inputs({ transitionPending: true })).action, "wait");
  });

  it("refuses on an older page, hidden, offline, interacting or submitting", () => {
    for (const override of [
      { olderPage: true },
      { visible: false },
      { online: false },
      { pointerActive: true },
      { focusInList: true },
      { submitted: true },
    ] as Partial<RefreshInputs>[]) {
      assert.equal(
        decideRefresh(inputs(override)).action,
        "wait",
        JSON.stringify(override),
      );
    }
  });

  it("spaces dispatches by the interval", () => {
    assert.equal(
      decideRefresh(
        inputs({ lastDispatchAt: 1_000_000, now: 1_000_000 + REFRESH_INTERVAL_MS - 1 }),
      ).action,
      "wait",
    );
    assert.equal(
      decideRefresh(
        inputs({ lastDispatchAt: 1_000_000, now: 1_000_000 + REFRESH_INTERVAL_MS }),
      ).action,
      "dispatch",
    );
  });
});

describe("decideRefresh — no trigger can bypass spacing or backoff", () => {
  /**
   * The correction this suite exists for. Visibility and online events used
   * to get a 2-second floor, which bypassed the normal cadence AND the
   * failure backoff — so during an outage, switching tabs could hammer a
   * struggling server every two seconds. There is now one spacing rule and
   * no trigger-specific path at all; these cases pin that.
   */
  const OLD_EVENT_FLOOR_MS = 2_000;

  it("refuses at the old event floor, healthy", () => {
    assert.equal(
      decideRefresh(
        inputs({ lastDispatchAt: 1_000_000, now: 1_000_000 + OLD_EVENT_FLOOR_MS }),
      ).action,
      "wait",
    );
  });

  it("refuses at the old event floor while backing off", () => {
    assert.equal(
      decideRefresh(
        inputs({
          misses: BACKOFF_AFTER_MISSES,
          lastDispatchAt: 1_000_000,
          now: 1_000_000 + OLD_EVENT_FLOOR_MS,
        }),
      ).action,
      "wait",
    );
  });

  it("holds the FULL backoff interval before the next dispatch", () => {
    // Becoming visible or online cannot shorten this.
    const base = { misses: BACKOFF_AFTER_MISSES, lastDispatchAt: 1_000_000 };
    for (const elapsed of [
      OLD_EVENT_FLOOR_MS,
      REFRESH_INTERVAL_MS,
      BACKOFF_INTERVAL_MS - 1,
    ]) {
      assert.equal(
        decideRefresh(inputs({ ...base, now: 1_000_000 + elapsed })).action,
        "wait",
        `elapsed ${elapsed}`,
      );
    }
    assert.equal(
      decideRefresh(inputs({ ...base, now: 1_000_000 + BACKOFF_INTERVAL_MS })).action,
      "dispatch",
    );
  });

  it("refreshes immediately on return only when the spacing already elapsed", () => {
    // The legitimate case: away long enough that the interval has passed.
    assert.equal(
      decideRefresh(
        inputs({ lastDispatchAt: 1_000_000, now: 1_000_000 + REFRESH_INTERVAL_MS }),
      ).action,
      "dispatch",
    );
  });
});

describe("decideRefresh — backoff cadence", () => {
  it("keeps the normal interval below the backoff threshold", () => {
    for (let misses = 0; misses < BACKOFF_AFTER_MISSES; misses += 1) {
      assert.equal(intervalFor(misses), REFRESH_INTERVAL_MS, `misses ${misses}`);
    }
  });

  it("slows to the backoff interval at the threshold and beyond", () => {
    for (const misses of [BACKOFF_AFTER_MISSES, 6, 50]) {
      assert.equal(intervalFor(misses), BACKOFF_INTERVAL_MS, `misses ${misses}`);
    }
  });

  it("keeps retrying however many failures there have been", () => {
    const decision = decideRefresh(
      inputs({
        misses: 99,
        lastDispatchAt: 1_000_000,
        now: 1_000_000 + BACKOFF_INTERVAL_MS,
      }),
    );
    assert.equal(decision.action, "dispatch");
    assert.equal(decision.intervalMs, BACKOFF_INTERVAL_MS);
  });
});

describe("decideRefresh — a retry must not hide a warning", () => {
  /**
   * The second correction. `in-flight` used to be checked before the data
   * conditions and maps to the healthy wording, so every retry during an
   * outage briefly claimed everything was fine — which, at a 20-second
   * cadence, was most of the time.
   */
  const STALE = { lastFullSuccessAt: 1_000_000 - STALE_AFTER_MS };

  it("keeps `stale` while a fresh retry is in flight", () => {
    assert.equal(decideRefresh(inputs(STALE)).status, "stale");
    assert.equal(
      decideRefresh(inputs({ ...STALE, inFlightSince: 1_000_000 })).status,
      "stale",
      "starting a request is not an outcome",
    );
  });

  it("keeps `unavailable` while a fresh retry is in flight", () => {
    assert.equal(
      decideRefresh(inputs({ listUnavailable: true, inFlightSince: 1_000_000 })).status,
      "unavailable",
    );
  });

  it("keeps `partial` while a fresh retry is in flight", () => {
    assert.equal(
      decideRefresh(inputs({ countUnknown: true, inFlightSince: 1_000_000 })).status,
      "partial",
    );
  });

  it("still surfaces a genuinely stuck request above the data conditions", () => {
    // A request late by a minute IS the thing to act on.
    assert.equal(
      decideRefresh(
        inputs({ ...STALE, inFlightSince: 1_000_000 - DELAYED_AFTER_MS }),
      ).status,
      "delayed",
    );
  });

  it("survives repeated transport failures and then recovers", () => {
    // Three failures: still stale, now backing off, still retrying.
    let misses = 0;
    for (let i = 0; i < 3; i += 1) misses = missesAfter("transport", misses);
    assert.equal(misses, 3);
    assert.equal(intervalFor(misses), BACKOFF_INTERVAL_MS);
    assert.equal(decideRefresh(inputs({ ...STALE, misses })).status, "stale");

    // A retry starts. The warning must persist.
    assert.equal(
      decideRefresh(inputs({ ...STALE, misses, inFlightSince: 1_000_000 })).status,
      "stale",
    );

    // It succeeds fully: failures reset, the time advances, status is healthy.
    misses = missesAfter("full", misses);
    assert.equal(misses, 0);
    assert.equal(advancesFullSuccess("full"), true);
    assert.equal(intervalFor(misses), REFRESH_INTERVAL_MS);
    assert.equal(
      decideRefresh(inputs({ misses, lastFullSuccessAt: 1_000_000 })).status,
      "live",
    );
  });

  it("never reports live while anything is wrong", () => {
    for (const override of [
      { online: false },
      { visible: false },
      { olderPage: true },
      { submitted: true },
      { listUnavailable: true },
      { countUnknown: true },
      { pointerActive: true },
      { focusInList: true },
      { lastFullSuccessAt: 1_000_000 - STALE_AFTER_MS },
      { inFlightSince: 1_000_000 - DELAYED_AFTER_MS },
      { listUnavailable: true, inFlightSince: 1_000_000 },
      { lastFullSuccessAt: 1_000_000 - STALE_AFTER_MS, inFlightSince: 1_000_000 },
    ] as Partial<RefreshInputs>[]) {
      assert.notEqual(
        decideRefresh(inputs(override)).status,
        "live",
        JSON.stringify(override),
      );
    }
  });
});

describe("decideRefresh — pointer and focus are independent", () => {
  /**
   * The fourth correction. One shared `interacting` flag was written by both
   * pointer and focus handlers, so a `focusout` arriving while a finger was
   * still down cleared the pause.
   */
  it("holds updates back for a pointer alone", () => {
    const decision = decideRefresh(inputs({ pointerActive: true, focusInList: false }));
    assert.equal(decision.action, "wait");
    assert.equal(decision.status, "paused-interaction");
  });

  it("holds updates back for list focus alone", () => {
    const decision = decideRefresh(inputs({ pointerActive: false, focusInList: true }));
    assert.equal(decision.action, "wait");
    assert.equal(decision.status, "paused-interaction");
  });

  it("a focus change cannot clear an active pointer", () => {
    // focusInList false is exactly what a `focusout` produces. The pointer
    // must still hold the pause on its own.
    assert.equal(
      decideRefresh(inputs({ pointerActive: true, focusInList: false })).action,
      "wait",
    );
  });

  it("resumes only when both are clear", () => {
    assert.equal(
      decideRefresh(inputs({ pointerActive: false, focusInList: false })).action,
      "dispatch",
    );
  });
});

describe("decideRefresh — duplicate triggers in one tick", () => {
  it("lets exactly one of two simultaneous triggers through", () => {
    // The component latches `inFlightSince` synchronously before telling
    // React anything, so the second trigger sees the latch.
    assert.equal(decideRefresh(inputs()).action, "dispatch");
    assert.equal(
      decideRefresh(inputs({ inFlightSince: 1_000_000, lastDispatchAt: 1_000_000 }))
        .action,
      "wait",
    );
  });
});

describe("stepAttempt — the lifecycle", () => {
  const open: Attempt = {
    id: 7,
    tokenAtDispatch: "token-a",
    observedPendingTrue: false,
  };
  const observed: Attempt = { ...open, observedPendingTrue: true };

  it("ignores every event when no attempt is open", () => {
    for (const event of [
      { kind: "pending", pending: true },
      { kind: "pending", pending: false },
      { kind: "render", token: "token-b", listOk: true, countOk: true },
      { kind: "grace", attemptId: 7, token: "token-a", pending: false },
    ] as const) {
      const step = stepAttempt(null, event);
      assert.equal(step.outcome, null, event.kind);
      assert.equal(step.attempt, null, event.kind);
      assert.equal(step.scheduleGrace, false, event.kind);
    }
  });

  it("classifies a new render by its own outcome, and closes the attempt", () => {
    for (const [listOk, countOk, expected] of [
      [true, true, "full"],
      [true, false, "partial"],
      [false, false, "outage"],
      [false, true, "outage"],
    ] as const) {
      const step = stepAttempt(observed, {
        kind: "render",
        token: "token-b",
        listOk,
        countOk,
      });
      assert.equal(step.outcome, expected, `${listOk}/${countOk}`);
      assert.equal(step.attempt, null);
    }
  });

  it("ignores a render carrying the SAME token as the dispatch", () => {
    const step = stepAttempt(open, {
      kind: "render",
      token: "token-a",
      listOk: true,
      countOk: true,
    });
    assert.equal(step.outcome, null);
    assert.deepEqual(step.attempt, open, "the attempt stays open");
  });

  it("records that the transition was observed pending", () => {
    const step = stepAttempt(open, { kind: "pending", pending: true });
    assert.equal(step.attempt?.observedPendingTrue, true);
    assert.equal(step.outcome, null);
    assert.equal(step.scheduleGrace, false);
  });

  it("schedules a deferred check only for an observed lifecycle", () => {
    assert.equal(
      stepAttempt(observed, { kind: "pending", pending: false }).scheduleGrace,
      true,
    );
    // Never observed pending: nothing was seen, so nothing is concluded and
    // the attempt stays locked.
    const unobserved = stepAttempt(open, { kind: "pending", pending: false });
    assert.equal(unobserved.scheduleGrace, false);
    assert.equal(unobserved.outcome, null);
    assert.deepEqual(unobserved.attempt, open);
  });

  it("classifies a transport failure only when every check still holds", () => {
    const step = stepAttempt(observed, {
      kind: "grace",
      attemptId: 7,
      token: "token-a",
      pending: false,
    });
    assert.equal(step.outcome, "transport");
    assert.equal(step.attempt, null);
  });

  it("ignores an obsolete deferred check", () => {
    for (const [why, event] of [
      ["a different attempt", { kind: "grace", attemptId: 6, token: "token-a", pending: false }],
      ["a render arrived after all", { kind: "grace", attemptId: 7, token: "token-b", pending: false }],
      ["pending again", { kind: "grace", attemptId: 7, token: "token-a", pending: true }],
    ] as const) {
      const step = stepAttempt(observed, event);
      assert.equal(step.outcome, null, why);
      assert.deepEqual(step.attempt, observed, why);
    }
  });

  it("never calls a transport failure without an observed lifecycle", () => {
    // Elapsed grace time alone is not proof, and neither is pending === false.
    const step = stepAttempt(open, {
      kind: "grace",
      attemptId: 7,
      token: "token-a",
      pending: false,
    });
    assert.equal(step.outcome, null);
    assert.deepEqual(step.attempt, open, "still locked");
  });

  it("classifies exactly once, whatever arrives afterwards", () => {
    const first = stepAttempt(observed, {
      kind: "render",
      token: "token-b",
      listOk: true,
      countOk: true,
    });
    assert.equal(first.outcome, "full");

    // Every later event for that attempt finds it closed.
    for (const event of [
      { kind: "grace", attemptId: 7, token: "token-b", pending: false },
      { kind: "pending", pending: false },
      { kind: "render", token: "token-c", listOk: false, countOk: false },
    ] as const) {
      assert.equal(stepAttempt(first.attempt, event).outcome, null, event.kind);
    }
  });

  it("lets a late render win over a pending deferred check", () => {
    // Settled transition schedules a check...
    const settled = stepAttempt(observed, { kind: "pending", pending: false });
    assert.equal(settled.scheduleGrace, true);
    // ...then the render arrives first and classifies the attempt.
    const late = stepAttempt(settled.attempt, {
      kind: "render",
      token: "token-b",
      listOk: true,
      countOk: false,
    });
    assert.equal(late.outcome, "partial");
    // The deferred check, now obsolete by identity, changes nothing.
    assert.equal(
      stepAttempt(late.attempt, {
        kind: "grace",
        attemptId: 7,
        token: "token-b",
        pending: false,
      }).outcome,
      null,
    );
  });
});

describe("attempt outcomes", () => {
  it("counts an outage render and a transport failure as failures", () => {
    assert.equal(missesAfter("outage", 2), 3);
    assert.equal(missesAfter("transport", 2), 3);
  });

  it("resets failures on a full success AND on a partial one", () => {
    assert.equal(missesAfter("full", 7), 0);
    assert.equal(missesAfter("partial", 7), 0);
  });

  it("advances the full-success time ONLY on a full success", () => {
    assert.equal(advancesFullSuccess("full"), true);
    assert.equal(advancesFullSuccess("partial"), false);
    assert.equal(advancesFullSuccess("outage"), false);
    assert.equal(advancesFullSuccess("transport"), false);
  });
});
