import type { ConfiguredDish } from "@/components/dish/types";
import { addToCart } from "./cart-state";
import { MAX_CART_LINE_QUANTITY, type CartLine } from "./types";

const STORAGE_KEY_PREFIX = "ariia.cart.";

/**
 * One active cart entry per restaurant, replaced or removed as visits
 * change — deliberately not one key per table/session, which would leave an
 * orphan key behind for every QR scan ever made on this device.
 */
export function cartStorageKey(restaurantId: string): string {
  return `${STORAGE_KEY_PREFIX}${restaurantId}`;
}

/**
 * Only the configuration needed to reconstruct a CartLine. `key` is
 * deliberately absent: it is derived data, and the canonical identity is
 * recomputed on restore through the same helpers a live add uses, so a
 * hand-edited or stale key can never enter the cart.
 */
export type PersistedCartLineV1 = {
  restaurantId: string;
  itemId: string;
  quantity: number;
  selectedModifiers: Array<{ groupId: string; optionIds: string[] }>;
  comment?: string;
  unitPrice: number;
};

export type PersistedCartV1 = {
  version: 1;
  restaurantId: string;
  tableCode: string;
  startedAt: number;
  lines: PersistedCartLineV1[];
};

/** The visit a persisted cart belongs to — restaurant + table + startedAt. */
export type CartPersistenceScope = {
  restaurantId: string;
  tableCode: string;
  startedAt: number;
};

function isModifierSelection(
  value: unknown,
): value is { groupId: string; optionIds: string[] } {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.groupId !== "string" ||
    candidate.groupId.trim().length === 0
  ) {
    return false;
  }
  if (!Array.isArray(candidate.optionIds)) return false;
  return candidate.optionIds.every(
    (optionId) => typeof optionId === "string" && optionId.trim().length > 0,
  );
}

/**
 * Validates one persisted line against the current restaurant. Quantity is
 * required to be individually in range rather than left for addToCart to
 * clamp — a stored 999 is corrupt data, not a legitimate addition, and
 * should be dropped rather than silently repaired into 99. Duplicate but
 * individually valid lines are a different matter: those are folded through
 * addToCart below so the existing merge/cap rules apply.
 *
 * unitPrice must be a non-negative integer because money is integer minor
 * units project-wide; a fractional or negative price is corrupt, and a
 * negative one would produce a nonsense subtotal.
 */
function isPersistedLine(
  value: unknown,
  restaurantId: string,
): value is PersistedCartLineV1 {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;

  if (candidate.restaurantId !== restaurantId) return false;

  if (
    typeof candidate.itemId !== "string" ||
    candidate.itemId.trim().length === 0
  ) {
    return false;
  }

  const { quantity, unitPrice } = candidate;
  if (
    typeof quantity !== "number" ||
    !Number.isFinite(quantity) ||
    !Number.isInteger(quantity) ||
    quantity < 1 ||
    quantity > MAX_CART_LINE_QUANTITY
  ) {
    return false;
  }

  if (
    typeof unitPrice !== "number" ||
    !Number.isFinite(unitPrice) ||
    !Number.isInteger(unitPrice) ||
    unitPrice < 0
  ) {
    return false;
  }

  if (!Array.isArray(candidate.selectedModifiers)) return false;
  if (!candidate.selectedModifiers.every(isModifierSelection)) return false;

  if (candidate.comment !== undefined && typeof candidate.comment !== "string") {
    return false;
  }

  return true;
}

function isPersistedCart(
  value: unknown,
  scope: CartPersistenceScope,
): value is PersistedCartV1 {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;

  // Unknown versions fail closed rather than being guessed at — there is
  // deliberately no migration path at version 1.
  if (candidate.version !== 1) return false;
  if (candidate.restaurantId !== scope.restaurantId) return false;
  if (candidate.tableCode !== scope.tableCode) return false;
  if (candidate.startedAt !== scope.startedAt) return false;
  return Array.isArray(candidate.lines);
}

function toConfiguredDish(line: PersistedCartLineV1): ConfiguredDish {
  return {
    restaurantId: line.restaurantId,
    itemId: line.itemId,
    quantity: line.quantity,
    selectedModifiers: line.selectedModifiers,
    unitPrice: line.unitPrice,
    ...(line.comment !== undefined ? { comment: line.comment } : {}),
  };
}

/**
 * Reads and canonicalizes the persisted cart for exactly this visit, or
 * null when nothing valid is stored for it.
 *
 * Restored lines are folded through the live `addToCart` rather than cast
 * into CartLine[], so keys are recomputed, comments and modifier order are
 * normalized, duplicate configurations merge, and the quantity cap applies
 * — all through the one authoritative identity algorithm, with no second
 * implementation to drift.
 *
 * Note this validates nothing against the current MenuData: a line whose
 * item has since left the menu restores intact and is shown through the
 * existing unknown-item fallback, which the guest can then remove. Only
 * restaurant identity is a hard rejection.
 */
export function readPersistedCart(
  scope: CartPersistenceScope,
): CartLine[] | null {
  if (typeof window === "undefined") return null;

  let raw: string | null;
  try {
    raw = window.localStorage.getItem(cartStorageKey(scope.restaurantId));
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

  if (!isPersistedCart(parsed, scope)) return null;

  let restored: CartLine[] = [];
  for (const candidate of parsed.lines) {
    if (!isPersistedLine(candidate, scope.restaurantId)) continue;
    restored = addToCart(
      restored,
      toConfiguredDish(candidate),
      scope.restaurantId,
    ).lines;
  }

  return restored;
}

/** Persists the cart for this visit. Safe no-op when storage is unavailable. */
export function writePersistedCart(
  scope: CartPersistenceScope,
  lines: CartLine[],
): void {
  if (typeof window === "undefined") return;

  const envelope: PersistedCartV1 = {
    version: 1,
    restaurantId: scope.restaurantId,
    tableCode: scope.tableCode,
    startedAt: scope.startedAt,
    lines: lines.map((line) => ({
      restaurantId: line.restaurantId,
      itemId: line.itemId,
      quantity: line.quantity,
      selectedModifiers: line.selectedModifiers,
      unitPrice: line.unitPrice,
      ...(line.comment !== undefined ? { comment: line.comment } : {}),
    })),
  };

  try {
    window.localStorage.setItem(
      cartStorageKey(scope.restaurantId),
      JSON.stringify(envelope),
    );
  } catch {
    // Quota, private mode, or blocked storage — the cart keeps working in
    // memory for this page session.
  }
}

/** Removes this restaurant's cart entry. Safe no-op when unavailable. */
export function clearPersistedCart(restaurantId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(cartStorageKey(restaurantId));
  } catch {
    // Nothing to clear if storage is unavailable.
  }
}
