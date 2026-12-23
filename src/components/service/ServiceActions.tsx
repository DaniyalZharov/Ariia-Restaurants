"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTenant } from "@/lib/tenant/TenantProvider";
import { useTableSession } from "@/lib/session/TableSessionProvider";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { t } from "@/lib/i18n/t";
import type { Locale } from "@/lib/i18n/locales";
import { isTableSessionFresh } from "@/lib/session/table-session";
import { createServiceRequest } from "@/lib/service/create-service-request";
import type { ServiceRequestKind } from "./types";

// Client-only, UX-only cooldown after a successful 202 — not rate limiting,
// not persisted, resets on refresh. See docs/ordering.md.
const COOLDOWN_MS = 30_000;

type ActionPhase = "idle" | "pending" | "cooldown";

/**
 * One action's (Call Waiter / Request Bill) full lifecycle: click-time
 * TableSession revalidation, the POST itself, and this action's own
 * pending/cooldown state. Used twice below, once per kind, so that
 * submitting or cooling down one action never touches the other's state.
 * Success has no separate flag — it's just `phase === "cooldown"`, which the
 * button renders as its own label swap. Failure has no state of its own
 * either: it's reported upward via `onFailureChange` so the two actions can
 * share ONE failure message (see ServiceActions) without merging any of
 * their own independent lifecycle state.
 */
function useServiceAction(
  kind: ServiceRequestKind,
  onFailureChange: (failed: boolean) => void,
) {
  const restaurant = useTenant();
  const { tableSession, clearTableSession } = useTableSession();
  const [phase, setPhase] = useState<ActionPhase>("idle");
  const cooldownTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Guards against a second tap starting a second request before React has
  // committed the "pending" disabled state — synchronous, per-instance (each
  // useServiceAction call gets its own), and never persisted.
  const requestInFlight = useRef(false);

  useEffect(() => {
    return () => {
      if (cooldownTimer.current) {
        clearTimeout(cooldownTimer.current);
      }
    };
  }, []);

  const trigger = useCallback(() => {
    if (requestInFlight.current) return;

    // The render that last showed this button may be hours old — nothing
    // forces a rerender purely from the clock advancing, so freshness is
    // re-checked right now, at the moment of the tap, rather than trusted
    // from whatever was true at that last render.
    if (!tableSession || !isTableSessionFresh(tableSession)) {
      clearTableSession();
      return;
    }

    requestInFlight.current = true;
    setPhase("pending");
    // A new attempt from either action clears the shared failure line —
    // it's stale feedback about a prior attempt, not this one.
    onFailureChange(false);

    void createServiceRequest({
      restaurantId: restaurant.id,
      tableId: tableSession.tableCode,
      kind,
    }).then(
      () => {
        requestInFlight.current = false;
        setPhase("cooldown");
        cooldownTimer.current = setTimeout(() => {
          setPhase("idle");
          cooldownTimer.current = null;
        }, COOLDOWN_MS);
      },
      () => {
        requestInFlight.current = false;
        onFailureChange(true);
        setPhase("idle");
      },
    );
  }, [restaurant.id, tableSession, clearTableSession, kind, onFailureChange]);

  return { phase, trigger };
}

function actionButtonLabel(
  locale: Locale,
  normalLabel: string,
  phase: ActionPhase,
): string {
  if (phase === "pending") return t(locale, "serviceRequestPendingLabel");
  if (phase === "cooldown") return t(locale, "serviceRequestSentShortLabel");
  return normalLabel;
}

function ServiceActionButton({
  label,
  phase,
  onPress,
}: {
  label: string;
  phase: ActionPhase;
  onPress: () => void;
}) {
  return (
    <button
      type="button"
      disabled={phase !== "idle"}
      aria-busy={phase === "pending"}
      aria-live="polite"
      onClick={onPress}
      className="inline-flex min-h-11 min-w-[140px] flex-1 items-center justify-center rounded-md border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--foreground)] outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:opacity-50"
    >
      {label}
    </button>
  );
}

/**
 * Table-aware guest service actions — Call Waiter / Request Bill. Renders
 * nothing at all unless the tenant explicitly allows it AND a fresh,
 * same-restaurant TableSession exists: no disabled placeholder, no "scan QR"
 * hint, no manual table entry. A client-side TableSession is spoofable and
 * is not proof of physical presence — this is a prototype request boundary
 * only (see docs/ordering.md), and Ariia exposes it only because it is
 * our controlled demo tenant.
 *
 * Independent sibling of MenuHeader, not a part of it — this placement
 * (in normal document flow, not sticky/floating) is provisional until
 * Step 10 introduces a persistent cart surface.
 *
 * Success feedback lives inside the button that triggered it (its label
 * swaps for the duration of that action's own cooldown); failure feedback
 * is a single shared line below both buttons, since it reads as feedback
 * for the service controls as a whole rather than belonging to one button.
 * That line is genuinely one shared boolean (`showFailure`, owned here, not
 * derived from each action's own state) so it can't go stale — e.g. Call
 * Waiter failing must not leave the line showing after Request Bill later
 * succeeds. Each action only reports into it via `onFailureChange`; nothing
 * about their own independent pending/cooldown/in-flight state is merged.
 */
export function ServiceActions() {
  const restaurant = useTenant();
  const { tableSession } = useTableSession();
  const { locale } = useLocale();
  const [showFailure, setShowFailure] = useState(false);

  const callWaiter = useServiceAction("call_waiter", setShowFailure);
  const requestBill = useServiceAction("request_bill", setShowFailure);

  const hasFreshSession =
    tableSession !== null &&
    tableSession.restaurantSlug === restaurant.slug &&
    isTableSessionFresh(tableSession);

  if (restaurant.serviceRequestsEnabled !== true || !hasFreshSession) {
    return null;
  }

  return (
    <div className="mx-auto flex w-full flex-col items-center gap-1 px-4 pb-6 md:max-w-[500px]">
      <div className="flex w-full flex-wrap gap-2">
        <ServiceActionButton
          label={actionButtonLabel(
            locale,
            t(locale, "callWaiterLabel"),
            callWaiter.phase,
          )}
          phase={callWaiter.phase}
          onPress={callWaiter.trigger}
        />
        <ServiceActionButton
          label={actionButtonLabel(
            locale,
            t(locale, "requestBillLabel"),
            requestBill.phase,
          )}
          phase={requestBill.phase}
          onPress={requestBill.trigger}
        />
      </div>
      <p aria-live="polite" className="min-h-4 text-center text-xs text-[var(--muted)]">
        {showFailure ? t(locale, "serviceRequestFailedLabel") : ""}
      </p>
    </div>
  );
}
