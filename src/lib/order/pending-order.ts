import {
  MAX_ORDER_IDEMPOTENCY_KEY_LENGTH,
  MIN_ORDER_IDEMPOTENCY_KEY_LENGTH,
  ORDER_IDEMPOTENCY_KEY_PATTERN,
} from "./constants";
import type { OrderRequest } from "./types";

/**
 * The record of a submission that has been SENT but whose outcome is not
 * known. It exists so that a lost response — dropped signal, a reload, a 5xx —
 * cannot turn into a second real order.
 *
 * Written **before** the first fetch, never after: a record written on failure
 * would be too late, because the request the client never saw an answer to is
 * exactly the one that may already have created an order.
 *
 * Its own storage key, deliberately NOT folded into the persisted cart. The
 * cart is live guest-editable state that is cleared on success; this is an
 * in-flight transaction record that must outlive that clear and must not be
 * rewritten by ordinary cart edits. Keeping them apart also avoids migrating
 * `PersistedCartV1`.
 *
 * It holds the **exact original request**, because a retry must re-send that
 * and never a request rebuilt from a cart that has since changed — rebuilding
 * would change the fingerprint and turn a safe replay into a conflict.
 */

const STORAGE_KEY_PREFIX = "ariia.pending-order.";

/** One pending submission per restaurant, mirroring the cart's own scoping. */
export function pendingOrderStorageKey(restaurantId: string): string {
  return `${STORAGE_KEY_PREFIX}${restaurantId}`;
}

/** The visit a pending submission belongs to. */
export type PendingOrderScope = {
  restaurantId: string;
  tableCode: string;
  startedAt: number;
};

export type PendingOrderV1 = {
  version: 1;
  idempotencyKey: string;
  /** Verbatim. Re-sent unchanged on every retry of this submission. */
  request: OrderRequest;
  scope: PendingOrderScope;
  /**
   * Content signature of the cart as submitted — enough to reconcile success
   * without storing a second copy of the cart. On success the live cart is
   * cleared only if its signature still matches this, so later edits survive.
   */
  submittedCartSignature: string;
  /** For display and diagnostics only; nothing expires on this value. */
  createdAt: number;
};

function isOrderRequestShape(value: unknown): value is OrderRequest {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.restaurantSlug !== "string" ||
    candidate.restaurantSlug.length === 0
  ) {
    return false;
  }
  if (typeof candidate.idempotencyKey !== "string") return false;
  if (
    typeof candidate.expectedSubtotal !== "number" ||
    !Number.isInteger(candidate.expectedSubtotal) ||
    candidate.expectedSubtotal < 0
  ) {
    return false;
  }
  const table = candidate.table;
  if (typeof table !== "object" || table === null) return false;
  const tableCandidate = table as Record<string, unknown>;
  if (
    typeof tableCandidate.tableCode !== "string" ||
    tableCandidate.tableCode.length === 0
  ) {
    return false;
  }
  if (
    typeof tableCandidate.startedAt !== "number" ||
    !Number.isInteger(tableCandidate.startedAt)
  ) {
    return false;
  }
  // Lines are checked for shape only, not re-validated against the menu. The
  // server is the authority on content, and this request is replayed verbatim
  // rather than reinterpreted — but it must at least be an array, or the
  // retry would send something the parser rejects.
  return Array.isArray(candidate.lines);
}

function isValidKey(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= MIN_ORDER_IDEMPOTENCY_KEY_LENGTH &&
    value.length <= MAX_ORDER_IDEMPOTENCY_KEY_LENGTH &&
    ORDER_IDEMPOTENCY_KEY_PATTERN.test(value)
  );
}

/**
 * Validates a restored record before anything is allowed to act on it.
 *
 * Fails closed on an unknown version — there is deliberately no migration
 * path at version 1. The key is re-checked against the same bounds the server
 * enforces, so a hand-edited or corrupted record cannot produce a retry the
 * server would reject as INVALID_REQUEST.
 *
 * The record's own key and its request's key must agree: if they diverged, it
 * would be ambiguous which one the order was created under.
 */
export function isPendingOrder(value: unknown): value is PendingOrderV1 {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  if (candidate.version !== 1) return false;
  if (!isValidKey(candidate.idempotencyKey)) return false;
  if (!isOrderRequestShape(candidate.request)) return false;
  if (candidate.request.idempotencyKey !== candidate.idempotencyKey) {
    return false;
  }
  if (typeof candidate.submittedCartSignature !== "string") return false;
  if (
    typeof candidate.createdAt !== "number" ||
    !Number.isInteger(candidate.createdAt)
  ) {
    return false;
  }

  const scope = candidate.scope;
  if (typeof scope !== "object" || scope === null) return false;
  const scopeCandidate = scope as Record<string, unknown>;
  if (
    typeof scopeCandidate.restaurantId !== "string" ||
    scopeCandidate.restaurantId.length === 0
  ) {
    return false;
  }
  if (
    typeof scopeCandidate.tableCode !== "string" ||
    scopeCandidate.tableCode.length === 0
  ) {
    return false;
  }
  return (
    typeof scopeCandidate.startedAt === "number" &&
    Number.isInteger(scopeCandidate.startedAt)
  );
}

/** Reads the pending record for a restaurant, or null when there is none. */
export function readPendingOrder(restaurantId: string): PendingOrderV1 | null {
  if (typeof window === "undefined") return null;

  let raw: string | null;
  try {
    raw = window.localStorage.getItem(pendingOrderStorageKey(restaurantId));
  } catch {
    return null;
  }
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isPendingOrder(parsed)) return null;
  // The record must belong to the restaurant whose key it was stored under.
  if (parsed.scope.restaurantId !== restaurantId) return null;
  return parsed;
}

/**
 * Persists a pending record, returning whether it is safely stored.
 *
 * The boolean is the whole point and must not be ignored: the caller refuses
 * to send the request when this returns false. An unstorable record means a
 * lost response could not be recovered, and sending anyway would be choosing
 * the duplicate-order failure mode over a visible, retryable error.
 *
 * It reads the value back rather than trusting `setItem` to have worked.
 * Private-mode quota failures can throw, but a storage implementation that
 * silently discards is also possible, and the distinction matters here.
 */
export function writePendingOrder(record: PendingOrderV1): boolean {
  if (typeof window === "undefined") return false;

  const key = pendingOrderStorageKey(record.scope.restaurantId);
  try {
    window.localStorage.setItem(key, JSON.stringify(record));
    const readBack = window.localStorage.getItem(key);
    if (!readBack) return false;
    const parsed: unknown = JSON.parse(readBack);
    return isPendingOrder(parsed) && parsed.idempotencyKey === record.idempotencyKey;
  } catch {
    return false;
  }
}

/** Removes the pending record. Safe no-op when storage is unavailable. */
export function clearPendingOrder(restaurantId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(pendingOrderStorageKey(restaurantId));
  } catch {
    // Nothing to clear if storage is unavailable.
  }
}

/** Whether a pending record belongs to the visit currently on screen. */
export function isSameVisit(
  record: PendingOrderV1,
  scope: PendingOrderScope,
): boolean {
  return (
    record.scope.restaurantId === scope.restaurantId &&
    record.scope.tableCode === scope.tableCode &&
    record.scope.startedAt === scope.startedAt
  );
}
