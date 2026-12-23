import type { TableSession } from "@/lib/domain/types";

const STORAGE_KEY = "ariia.table-session";

// How long a table binding stays usable after the QR scan that created it.
// UX-only: not auth expiry, not a server session, not a security proof — see
// docs/ordering.md. Four hours comfortably covers one dine-in visit
// without ever needing a background timer to enforce it (checked only at
// restore time and again immediately before a service-request POST).
export const TABLE_SESSION_TTL_MS = 4 * 60 * 60 * 1000;

function isTableSession(value: unknown): value is TableSession {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.restaurantSlug === "string" &&
    candidate.restaurantSlug.trim().length > 0 &&
    typeof candidate.tableCode === "string" &&
    candidate.tableCode.trim().length > 0 &&
    typeof candidate.startedAt === "number" &&
    Number.isFinite(candidate.startedAt)
  );
}

/**
 * Whether a session is still within its TTL. A negative age (a `startedAt`
 * in the future — clock skew or corrupted data) is treated as not fresh
 * rather than as an unusually young session, so pathological timestamps
 * cannot be used to extend or fake a valid session.
 */
export function isTableSessionFresh(session: TableSession): boolean {
  const age = Date.now() - session.startedAt;
  return age >= 0 && age <= TABLE_SESSION_TTL_MS;
}

/**
 * Reads the stored table session, if any. Safe when `window`/localStorage
 * is unavailable (SSR, privacy mode, disabled storage) or the stored value
 * is missing or malformed — all of those return `null` rather than
 * throwing. No validation beyond shape: any non-empty table string is
 * accepted, by design (no table registry in Phase 1).
 */
export function readTableSession(): TableSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isTableSession(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Only use a stored session when it belongs to the current tenant and is
 * still fresh. A legacy session predating `startedAt`/TTL enforcement, or
 * one that has simply aged out, is indistinguishable from "no session" here
 * — the correct recovery in both cases is the same: rescan the table QR.
 */
export function readTableSessionForTenant(
  restaurantSlug: string,
): TableSession | null {
  const session = readTableSession();
  if (!session || session.restaurantSlug !== restaurantSlug) return null;
  if (!isTableSessionFresh(session)) return null;
  return session;
}

/** Persists a table session. Safe no-op when localStorage is unavailable. */
export function writeTableSession(session: TableSession): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Storage unavailable, blocked, or full — binding still works
    // in-memory for this tab via TableSessionProvider's React state.
  }
}

/** Removes the persisted table session. Safe no-op when unavailable. */
export function clearTableSession(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage unavailable or blocked — nothing to clear.
  }
}
