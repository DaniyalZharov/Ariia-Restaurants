/**
 * Shared media-visibility coordinator.
 *
 * One IntersectionObserver, one ranking pass, shared by every DishMedia
 * instance on the page — not one observer per component plus an
 * uncoordinated shared Set. This module owns eligibility tracking (which
 * dishes are visible enough to be candidates), ranking (which of those
 * candidates are closest to viewport center), and slot bookkeeping (which
 * ones actually get to attempt video playback right now).
 *
 * DishMedia never talks to this file directly — see useVideoVisibility.ts
 * for the thin React hook wrapper.
 */

const MAX_CONCURRENT_VIDEOS = 3;

/**
 * Eligibility hysteresis band, as IntersectionObserver ratios. A dish
 * becomes eligible to play at/above ENTER_RATIO and only becomes
 * ineligible again below EXIT_RATIO. The dead zone between the two stops
 * a dish hovering near a single cutoff value from rapidly flipping
 * eligible/ineligible on sub-pixel scroll jitter.
 */
const ENTER_RATIO = 0.6;
const EXIT_RATIO = 0.4;

/**
 * How much closer to viewport-center a challenger must be than the
 * current worst winner before it takes that winner's slot, expressed as a
 * fraction of viewport height. This is what keeps an existing winner from
 * being bumped by a dish that is only marginally closer, while still
 * letting a meaningfully closer dish take over. An incumbent that is no
 * longer eligible at all is never protected by this margin — it releases
 * immediately, regardless of any challenger.
 *
 * PROVISIONAL: ~5% of viewport height is a reasonable starting point, not
 * yet tuned against a real mobile device or real menu photography/video.
 * This is the ONLY place this number is defined — do not hardcode a
 * duplicate of it elsewhere. The dev-only DishMedia preview route this was
 * meant to be tuned against (src/app/dev/dish-media-preview) was deleted in
 * Step 6E without that tuning having happened — revisit this value once
 * real content and real-device scrolling are available to observe actual
 * swap behavior some other way.
 */
const WINNER_SWITCH_MARGIN_RATIO = 0.05;

type Registration = {
  id: string;
  element: Element;
  eligible: boolean;
  distanceToCenter: number;
};

type Listener = () => void;
type Unsubscribe = () => void;

class MediaVisibilityCoordinator {
  private observer: IntersectionObserver | null = null;
  private registrations = new Map<string, Registration>();
  private elementToId = new Map<Element, string>();
  private winners = new Set<string>();
  private listeners = new Set<Listener>();
  private viewportHeight =
    typeof window !== "undefined" ? window.innerHeight : 0;
  private scrollListenersAttached = false;
  private rafHandle: number | null = null;

  /** Registers a dish's root element. Returns an unsubscribe function. */
  register(id: string, element: Element): Unsubscribe {
    this.registrations.set(id, {
      id,
      element,
      eligible: false,
      distanceToCenter: Infinity,
    });
    this.elementToId.set(element, id);
    this.ensureObserver();
    this.observer?.observe(element);
    return () => this.unregister(id);
  }

  private unregister(id: string) {
    const registration = this.registrations.get(id);
    if (!registration) return;

    this.observer?.unobserve(registration.element);
    this.elementToId.delete(registration.element);
    this.registrations.delete(id);
    const wasWinner = this.winners.delete(id);

    if (this.registrations.size === 0) {
      // Lazily created, lazily torn down: no observer/listeners linger
      // once nothing is left to watch.
      this.teardown();
    } else {
      this.updateScrollListenerAttachment();
    }

    if (wasWinner) this.notify();
  }

  private ensureObserver() {
    if (this.observer || typeof IntersectionObserver === "undefined") return;
    this.observer = new IntersectionObserver(this.handleIntersect, {
      threshold: [0, EXIT_RATIO, ENTER_RATIO, 1],
    });
  }

  private handleIntersect = (entries: IntersectionObserverEntry[]) => {
    let membershipChanged = false;

    for (const entry of entries) {
      const id = this.elementToId.get(entry.target);
      const registration = id ? this.registrations.get(id) : undefined;
      if (!registration) continue;

      const ratio = entry.intersectionRatio;
      if (!registration.eligible && ratio >= ENTER_RATIO) {
        registration.eligible = true;
        membershipChanged = true;
      } else if (registration.eligible && ratio < EXIT_RATIO) {
        registration.eligible = false;
        membershipChanged = true;
      }

      if (entry.rootBounds) {
        this.viewportHeight = entry.rootBounds.height;
        const targetCenter =
          entry.boundingClientRect.top + entry.boundingClientRect.height / 2;
        const rootCenter = entry.rootBounds.top + entry.rootBounds.height / 2;
        registration.distanceToCenter = Math.abs(targetCenter - rootCenter);
      }
    }

    // Reranking is triggered ONLY by an eligibility-membership change (a
    // threshold crossing), never by scroll position alone while the
    // eligible set stays the same size — the second anti-thrashing
    // mechanism, alongside the hysteresis band above.
    if (membershipChanged) {
      this.updateScrollListenerAttachment();
      this.rerank();
    }
  };

  /**
   * A shared scroll/resize listener is only attached while MORE than
   * MAX_CONCURRENT_VIDEOS dishes are eligible at once — the only
   * situation where "nearest to center" can meaningfully change without
   * an eligibility threshold crossing, since contending dishes can
   * reshuffle their relative distances purely by continued scrolling
   * within an already-stable eligible set. With <= MAX_CONCURRENT_VIDEOS
   * eligible, every eligible dish gets a slot regardless of distance, so
   * there is nothing to rerank from scroll position and no listener is
   * attached at all.
   */
  private updateScrollListenerAttachment() {
    const shouldAttach = this.countEligible() > MAX_CONCURRENT_VIDEOS;

    if (shouldAttach && !this.scrollListenersAttached) {
      window.addEventListener("scroll", this.scheduleRerankFromScroll, {
        passive: true,
      });
      window.addEventListener("resize", this.scheduleRerankFromScroll, {
        passive: true,
      });
      this.scrollListenersAttached = true;
    } else if (!shouldAttach && this.scrollListenersAttached) {
      window.removeEventListener("scroll", this.scheduleRerankFromScroll);
      window.removeEventListener("resize", this.scheduleRerankFromScroll);
      this.scrollListenersAttached = false;
      if (this.rafHandle !== null) {
        cancelAnimationFrame(this.rafHandle);
        this.rafHandle = null;
      }
    }
  }

  private countEligible(): number {
    let count = 0;
    for (const registration of this.registrations.values()) {
      if (registration.eligible) count++;
    }
    return count;
  }

  private scheduleRerankFromScroll = () => {
    if (this.rafHandle !== null) return;
    this.rafHandle = requestAnimationFrame(() => {
      this.rafHandle = null;
      this.refreshEligibleDistances();
      this.rerank();
    });
  };

  /** Recomputes distance-to-center for currently-eligible dishes using
   * fresh DOM positions. Only called from the throttled scroll/resize
   * path (see above) — the IntersectionObserver callback refreshes
   * distances for free from entry data and doesn't need this. */
  private refreshEligibleDistances() {
    this.viewportHeight = window.innerHeight;
    const viewportCenter = this.viewportHeight / 2;
    for (const registration of this.registrations.values()) {
      if (!registration.eligible) continue;
      const rect = registration.element.getBoundingClientRect();
      const targetCenter = rect.top + rect.height / 2;
      registration.distanceToCenter = Math.abs(targetCenter - viewportCenter);
    }
  }

  /** DOM order as the deterministic tie-breaker when two dishes are
   * exactly equidistant from center — stable and reproducible, since it
   * mirrors visual top-to-bottom order in the single-column feed. */
  private compareDomOrder(a: Registration, b: Registration): number {
    const position = a.element.compareDocumentPosition(b.element);
    if (position & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
    if (position & Node.DOCUMENT_POSITION_PRECEDING) return 1;
    return 0;
  }

  private rerank() {
    const eligible = [...this.registrations.values()].filter(
      (r) => r.eligible,
    );

    let newWinnerIds: string[];

    if (eligible.length <= MAX_CONCURRENT_VIDEOS) {
      // No contention: every eligible dish may own a slot.
      newWinnerIds = eligible.map((r) => r.id);
    } else {
      // An ineligible former winner is filtered out here unconditionally —
      // it is never margin-protected, it just releases.
      const incumbents = eligible.filter((r) => this.winners.has(r.id));
      const challengers = eligible
        .filter((r) => !this.winners.has(r.id))
        .sort(
          (a, b) =>
            a.distanceToCenter - b.distanceToCenter ||
            this.compareDomOrder(a, b),
        );

      // Fill any genuinely empty slots first — no margin needed, nothing
      // is being displaced.
      while (
        incumbents.length < MAX_CONCURRENT_VIDEOS &&
        challengers.length > 0
      ) {
        incumbents.push(challengers.shift()!);
      }

      // Only now, with all slots full, does the winner-switch margin
      // apply: a challenger must beat the current worst incumbent by more
      // than marginPx to take its slot.
      const marginPx = WINNER_SWITCH_MARGIN_RATIO * this.viewportHeight;
      while (challengers.length > 0) {
        let worstIndex = 0;
        for (let i = 1; i < incumbents.length; i++) {
          if (
            incumbents[i].distanceToCenter >
            incumbents[worstIndex].distanceToCenter
          ) {
            worstIndex = i;
          }
        }
        const worst = incumbents[worstIndex];
        const bestChallenger = challengers[0];
        if (bestChallenger.distanceToCenter < worst.distanceToCenter - marginPx) {
          incumbents[worstIndex] = bestChallenger;
          challengers.shift();
        } else {
          // Challengers are sorted ascending — if the closest one doesn't
          // clear the margin, none of the rest will either.
          break;
        }
      }

      newWinnerIds = incumbents.map((r) => r.id);
    }

    const newWinners = new Set(newWinnerIds);
    let changed = newWinners.size !== this.winners.size;
    if (!changed) {
      for (const id of newWinners) {
        if (!this.winners.has(id)) {
          changed = true;
          break;
        }
      }
    }

    if (changed) {
      this.winners = newWinners;
      this.notify();
    }
  }

  private teardown() {
    this.observer?.disconnect();
    this.observer = null;
    if (this.scrollListenersAttached) {
      window.removeEventListener("scroll", this.scheduleRerankFromScroll);
      window.removeEventListener("resize", this.scheduleRerankFromScroll);
      this.scrollListenersAttached = false;
    }
    if (this.rafHandle !== null) {
      cancelAnimationFrame(this.rafHandle);
      this.rafHandle = null;
    }
    this.winners = new Set();
  }

  isWinner(id: string): boolean {
    return this.winners.has(id);
  }

  subscribe(listener: Listener): Unsubscribe {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify() {
    for (const listener of this.listeners) listener();
  }

  /** Debug snapshot for the Step 5/6 tuning preview route only — not used
   * by DishMedia itself, which only ever needs isWinner(id). */
  getDebugSnapshot() {
    return {
      eligibleIds: [...this.registrations.values()]
        .filter((r) => r.eligible)
        .map((r) => r.id),
      winnerIds: [...this.winners],
      registeredCount: this.registrations.size,
    };
  }
}

/** One instance for the whole app — the "shared" in shared coordinator. */
export const mediaVisibilityCoordinator = new MediaVisibilityCoordinator();
