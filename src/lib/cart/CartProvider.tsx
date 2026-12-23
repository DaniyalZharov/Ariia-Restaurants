"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { ConfiguredDish } from "@/components/dish/types";
import { useTableSession } from "@/lib/session/TableSessionProvider";
import {
  addToCart,
  clearCart,
  decrementLine,
  getSubtotal,
  getTotalQuantity,
  incrementLine,
  removeLine,
} from "./cart-state";
import {
  clearPersistedCart,
  readPersistedCart,
  writePersistedCart,
  type CartPersistenceScope,
} from "./cart-persistence";
import type { AddCartResult, CartLine } from "./types";

type CartContextValue = {
  lines: CartLine[];
  add: (configuredDish: ConfiguredDish) => AddCartResult;
  increment: (key: string) => void;
  decrement: (key: string) => void;
  remove: (key: string) => void;
  clear: () => void;
  totalQuantity: number;
  subtotal: number;
};

const CartContext = createContext<CartContextValue | null>(null);

/**
 * Step 10F added localStorage persistence scoped to a table VISIT —
 * restaurant + tableCode + TableSession.startedAt — which is why this
 * provider now consumes the table-session context that Step 10B
 * deliberately kept it away from. It reads that one validated context
 * rather than parsing the session's storage a second time.
 *
 * Persistence is a convenience cache, never trusted business data: a
 * stored unitPrice proves nothing, and order submission must still
 * revalidate table, availability, modifiers and price server-side.
 *
 * `lines` (useState) is a render mirror only. `linesRef` is the sole
 * authoritative value every operation reads and writes, synchronously, in
 * the same call — never through an effect. This is what keeps rapid
 * consecutive calls (e.g. two add() calls before React commits a rerender)
 * correct: the second call always sees the first call's result, never a
 * stale render-closure snapshot. All business logic (merge rules, caps,
 * validation) lives in cart-state.ts's pure functions; this component is
 * only the ref/state commit plumbing around them.
 */
export function CartProvider({
  restaurantId,
  children,
}: {
  restaurantId: string;
  children: ReactNode;
}) {
  const [lines, setLines] = useState<CartLine[]>([]);
  const linesRef = useRef<CartLine[]>([]);
  const { tableSession, hasHydrated } = useTableSession();

  // A persistable scope exists only once the session's restore decision is
  // settled AND it produced a valid session. Before hydration this stays
  // null, but that null is NOT "unbound" — see the restore effect, which
  // refuses to act at all until hasHydrated is true.
  const scope = useMemo<CartPersistenceScope | null>(
    () =>
      hasHydrated && tableSession
        ? {
            restaurantId,
            tableCode: tableSession.tableCode,
            startedAt: tableSession.startedAt,
          }
        : null,
    [hasHydrated, tableSession, restaurantId],
  );

  const scopeKey = scope
    ? `${scope.restaurantId}|${scope.tableCode}|${scope.startedAt}`
    : null;

  // Which scope's cart currently lives in linesRef/lines. The write effect
  // refuses to persist until this matches the active scope, which is what
  // guarantees no write can precede that scope's restore or adoption.
  const hydratedScopeRef = useRef<string | null>(null);

  useEffect(() => {
    // Pre-hydration: do nothing at all — no read, no write, no clear, no
    // reset. Treating this moment as "unbound" would destroy a valid
    // persisted cart one render before the session arrives.
    if (!hasHydrated) return;

    if (scope === null || scopeKey === null) {
      // Hydration has now proven there is genuinely no valid session, so
      // any stored envelope belongs to a visit that can never validly
      // restore again (its startedAt is expired or superseded).
      clearPersistedCart(restaurantId);

      // Clearing storage must NOT imply clearing memory. Only a cart that
      // came from a bound visit is dropped here; a direct-browsing cart
      // built with no session is legitimate and stays.
      if (hydratedScopeRef.current !== null) {
        linesRef.current = [];
        setLines([]);
        hydratedScopeRef.current = null;
      }
      return;
    }

    if (hydratedScopeRef.current !== scopeKey) {
      const previousScopeKey = hydratedScopeRef.current;
      const restored = readPersistedCart(scope);

      // null here means "leave the in-memory cart exactly as it is" — the
      // adoption case: previously unbound, with nothing stored for this
      // visit, so the cart built while browsing without a table becomes
      // this visit's cart rather than being silently discarded.
      //
      // A restored envelope wins wholesale and is never merged with
      // whatever was in memory. An empty replacement covers bound -> bound
      // with nothing stored: a different table, or the same table
      // rescanned into a fresh startedAt, neither of which may inherit the
      // previous visit's cart.
      const nextLines: CartLine[] | null =
        restored ?? (previousScopeKey !== null ? [] : null);

      hydratedScopeRef.current = scopeKey;

      if (nextLines !== null) {
        linesRef.current = nextLines;
        setLines(nextLines);
      }
    }
  }, [hasHydrated, scope, scopeKey, restaurantId]);

  useEffect(() => {
    if (scope === null || hydratedScopeRef.current !== scopeKey) return;

    // `lines` is this effect's trigger, not its data source. On the commit
    // where the restore effect above just ran, this closure still holds
    // the pre-restore value (usually []) while linesRef.current already
    // holds the restored cart — writing the closure would erase the cart
    // that was just read back. The ref is the authoritative value.
    void lines;
    const currentLines = linesRef.current;

    if (currentLines.length === 0) {
      clearPersistedCart(scope.restaurantId);
      return;
    }

    writePersistedCart(scope, currentLines);
  }, [lines, scope, scopeKey]);

  const add = useCallback(
    (configuredDish: ConfiguredDish): AddCartResult => {
      const { lines: nextLines, result } = addToCart(
        linesRef.current,
        configuredDish,
        restaurantId,
      );
      if (nextLines !== linesRef.current) {
        linesRef.current = nextLines;
        setLines(nextLines);
      }
      return result;
    },
    [restaurantId],
  );

  const increment = useCallback((key: string) => {
    const nextLines = incrementLine(linesRef.current, key);
    if (nextLines !== linesRef.current) {
      linesRef.current = nextLines;
      setLines(nextLines);
    }
  }, []);

  const decrement = useCallback((key: string) => {
    const nextLines = decrementLine(linesRef.current, key);
    if (nextLines !== linesRef.current) {
      linesRef.current = nextLines;
      setLines(nextLines);
    }
  }, []);

  const remove = useCallback((key: string) => {
    const nextLines = removeLine(linesRef.current, key);
    if (nextLines !== linesRef.current) {
      linesRef.current = nextLines;
      setLines(nextLines);
    }
  }, []);

  const clear = useCallback(() => {
    const nextLines = clearCart(linesRef.current);
    if (nextLines !== linesRef.current) {
      linesRef.current = nextLines;
      setLines(nextLines);
    }
  }, []);

  const totalQuantity = useMemo(() => getTotalQuantity(lines), [lines]);
  const subtotal = useMemo(() => getSubtotal(lines), [lines]);

  const value = useMemo(
    () => ({
      lines,
      add,
      increment,
      decrement,
      remove,
      clear,
      totalQuantity,
      subtotal,
    }),
    [lines, add, increment, decrement, remove, clear, totalQuantity, subtotal],
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartContextValue {
  const context = useContext(CartContext);
  if (!context) {
    throw new Error("useCart must be used within a CartProvider");
  }
  return context;
}
