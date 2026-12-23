"use client";

import { usePrefersReducedMotion } from "@/lib/ui/use-prefers-reduced-motion";
import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { t } from "@/lib/i18n/t";
import type { MenuData, MenuSectionData } from "@/lib/menu/get-menu";
import { sectionDomId } from "./section-dom-id";

const BOTTOM_TOLERANCE_PX = 2;
// Long enough to cover a full smooth jump across a tall menu (e.g.
// Popular -> Drinks); short enough that a browser that never fires
// scrollend doesn't leave the spy suppressed for long.
const SUPPRESSION_SAFETY_MS = 1400;

/**
 * Horizontal sticky category nav between MenuHeader and MenuFeed. Renders
 * whatever MenuData contains, in its exact order — no Popular special
 * casing beyond its label/id. One passive rAF-throttled scroll listener
 * drives the active-section spy (no per-section IntersectionObserver);
 * the spy threshold is read from a real section's computed
 * scroll-margin-top so it always agrees with where a jump actually lands.
 */
export function CategoryNav({ data }: { data: MenuData }) {
  const { locale } = useLocale();
  const prefersReducedMotion = usePrefersReducedMotion();

  const navRef = useRef<HTMLElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const [activeId, setActiveId] = useState<string | null>(
    data.sections[0]?.id ?? null,
  );

  // While a programmatic jump is in flight, the scroll listener must not
  // reassign activeId — otherwise the chip would scrub through every
  // section the smooth scroll passes on the way to the tapped target.
  const suppressedRef = useRef(false);
  const cancelPendingResumeRef = useRef<(() => void) | null>(null);

  // Reuses the same cleanup a second tap already triggers (see jumpTo) so
  // a pending scrollend listener / timeout / rAF from an in-flight jump
  // cannot outlive CategoryNav unmounting.
  useEffect(() => {
    return () => {
      cancelPendingResumeRef.current?.();
    };
  }, []);

  const getThreshold = useCallback((): number => {
    for (const section of data.sections) {
      const el = document.getElementById(sectionDomId(section));
      if (!el) continue;
      const parsed = parseFloat(getComputedStyle(el).scrollMarginTop || "0");
      if (!Number.isNaN(parsed) && parsed > 0) return parsed;
    }
    // Fallback only: reads the nav's own rendered height rather than a
    // second hardcoded number, so there is never a JS constant that could
    // drift from --category-nav-height. The ref should exist whenever this
    // runs — CategoryNav's own effects only run once it has rendered.
    const navHeight = navRef.current?.getBoundingClientRect().height ?? 0;
    return navHeight + 12;
  }, [data.sections]);

  const computeActiveId = useCallback((): string | null => {
    if (data.sections.length === 0) return null;

    const atBottom =
      window.scrollY + window.innerHeight >=
      document.documentElement.scrollHeight - BOTTOM_TOLERANCE_PX;
    if (atBottom) {
      return data.sections[data.sections.length - 1].id;
    }

    const threshold = getThreshold();
    let candidateId = data.sections[0].id;
    for (const section of data.sections) {
      const el = document.getElementById(sectionDomId(section));
      if (!el) continue;
      if (el.getBoundingClientRect().top <= threshold) {
        candidateId = section.id;
      } else {
        break;
      }
    }
    return candidateId;
  }, [data.sections, getThreshold]);

  // Natural-scroll spy: one passive listener, rAF-throttled, plus one
  // immediate run after mount so a reloaded/back-restored scroll position
  // is reflected without waiting for the next user scroll event.
  useEffect(() => {
    // Nothing to spy on — and with <= 1 section CategoryNav itself renders
    // null below, so there's no nav bar for a scroll listener to update.
    if (data.sections.length <= 1) return;

    let ticking = false;
    function onScroll() {
      if (suppressedRef.current || ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        const next = computeActiveId();
        setActiveId((prev) => (next !== null && next !== prev ? next : prev));
      });
    }

    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();

    return () => window.removeEventListener("scroll", onScroll);
  }, [computeActiveId, data.sections.length]);

  const jumpTo = useCallback(
    (section: MenuSectionData) => {
      const target = document.getElementById(sectionDomId(section));
      if (!target) return;

      // A second tap before the previous jump settles replaces its pending
      // resume instead of racing it.
      cancelPendingResumeRef.current?.();

      setActiveId(section.id);
      suppressedRef.current = true;

      function resume() {
        suppressedRef.current = false;
        cancelPendingResumeRef.current = null;
        const next = computeActiveId();
        setActiveId((prev) => (next !== null && next !== prev ? next : prev));
      }

      if (prefersReducedMotion) {
        target.scrollIntoView({ behavior: "auto", block: "start" });
        // No long transit to wait out — one recalculation one frame after
        // the immediate jump is enough.
        const rafId = requestAnimationFrame(resume);
        cancelPendingResumeRef.current = () => cancelAnimationFrame(rafId);
        return;
      }

      target.scrollIntoView({ behavior: "smooth", block: "start" });

      let settled = false;
      function onScrollEnd() {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeoutId);
        window.removeEventListener("scrollend", onScrollEnd);
        resume();
      }
      const timeoutId = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        window.removeEventListener("scrollend", onScrollEnd);
        resume();
      }, SUPPRESSION_SAFETY_MS);
      window.addEventListener("scrollend", onScrollEnd);

      cancelPendingResumeRef.current = () => {
        settled = true;
        window.clearTimeout(timeoutId);
        window.removeEventListener("scrollend", onScrollEnd);
      };
    },
    [computeActiveId, prefersReducedMotion],
  );

  // Keeps the active chip visible inside the horizontal scroller — never
  // moves the page vertically, and never recenters a chip that's already
  // fully visible. Also the mechanism for requirement 18: locale changes
  // change label widths, which reruns this effect via the `locale` dep.
  useEffect(() => {
    if (!activeId) return;
    const container = scrollerRef.current;
    const button = buttonRefs.current.get(activeId);
    if (!container || !button) return;

    const containerRect = container.getBoundingClientRect();
    const buttonRect = button.getBoundingClientRect();

    let delta = 0;
    if (buttonRect.left < containerRect.left) {
      delta = buttonRect.left - containerRect.left;
    } else if (buttonRect.right > containerRect.right) {
      delta = buttonRect.right - containerRect.right;
    }

    if (delta !== 0) {
      container.scrollTo({
        left: container.scrollLeft + delta,
        behavior: prefersReducedMotion ? "auto" : "smooth",
      });
    }
  }, [activeId, locale, prefersReducedMotion]);

  if (data.sections.length <= 1) {
    return null;
  }

  return (
    <nav
      ref={navRef}
      aria-label={t(locale, "categoryNavLabel")}
      style={{ height: "var(--category-nav-height)" }}
      className="sticky top-0 z-10 w-full border-b border-[var(--border)] bg-[var(--background)]"
    >
      <div
        ref={scrollerRef}
        className="menu-category-scrollbar mx-auto flex h-full w-full items-center gap-5 overflow-x-auto px-4 md:max-w-[500px]"
      >
        {data.sections.map((section) => {
          const label =
            section.kind === "popular"
              ? t(locale, "popularSectionTitle")
              : section.category.name[locale];
          const active = section.id === activeId;
          return (
            // `h-full` + internal `items-center` (rather than the row's
            // own items-center alone) stretches the tap target to the
            // full 48px nav height instead of just the text's own line
            // height, without moving the label's visible position at all
            // — it was already vertically centered in the row before.
            <button
              key={section.id}
              ref={(el) => {
                if (el) buttonRefs.current.set(section.id, el);
                else buttonRefs.current.delete(section.id);
              }}
              type="button"
              aria-current={active ? "location" : undefined}
              onClick={() => jumpTo(section)}
              className={
                active
                  ? "flex h-full shrink-0 items-center whitespace-nowrap text-sm text-[var(--accent)]"
                  : "flex h-full shrink-0 items-center whitespace-nowrap text-sm text-[var(--muted)]"
              }
            >
              {label}
            </button>
          );
        })}
      </div>
    </nav>
  );
}
