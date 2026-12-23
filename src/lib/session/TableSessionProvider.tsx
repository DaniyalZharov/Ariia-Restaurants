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
import type { TableSession } from "@/lib/domain/types";
import {
  clearTableSession as clearStoredTableSession,
  readTableSessionForTenant,
  writeTableSession,
} from "./table-session";

type TableSessionContextValue = {
  tableSession: TableSession | null;
  /**
   * Whether the mount-time restore decision has been made. Without this,
   * `tableSession === null` is ambiguous — it means either "no valid
   * session" or "localStorage not read yet", and they are indistinguishable
   * on the first client render. Cart persistence must not act on the
   * second case: treating it as "unbound" would clear or overwrite a
   * perfectly good persisted cart one render before the session arrives.
   */
  hasHydrated: boolean;
  bindTable: (tableCode: string) => void;
  clearTableSession: () => void;
};

const TableSessionContext = createContext<TableSessionContextValue | null>(
  null,
);

export function TableSessionProvider({
  restaurantSlug,
  children,
}: {
  restaurantSlug: string;
  children: ReactNode;
}) {
  // Starts null on every render, including the first client render, so
  // server and client markup match. The real value (if any) only exists in
  // localStorage, which is read after mount.
  const [tableSession, setTableSession] = useState<TableSession | null>(null);
  const [hasHydrated, setHasHydrated] = useState(false);

  // Guards the localStorage seed (below) against clobbering a session that
  // `bindTable` already set for this mount. The QR route's page and this
  // provider both run a mount effect in the same commit, and React does not
  // promise which of two effects in different components fires first — so
  // correctness here cannot depend on that order, only on the final value
  // once both effects have run. A plain ref (synchronous, not batched like
  // state) makes both possible orders converge on the same correct result:
  //   - seed runs first: it applies (nothing bound yet), then bindTable
  //     runs and its setTableSession call is simply the later write, so it
  //     wins regardless.
  //   - bindTable runs first: it flips the ref before the seed effect's
  //     body executes, so the seed sees the flag and skips entirely,
  //     leaving bindTable's value untouched.
  // Reset on cleanup so a genuine restaurantSlug change (or unmount) starts
  // the guard fresh rather than permanently suppressing the seed.
  const boundRef = useRef(false);

  useEffect(() => {
    if (!boundRef.current) {
      setTableSession(readTableSessionForTenant(restaurantSlug));
      setHasHydrated(true);
    }
    return () => {
      boundRef.current = false;
    };
  }, [restaurantSlug]);

  const bindTable = useCallback(
    (tableCode: string) => {
      boundRef.current = true;
      // An explicit bind is itself an authoritative restore decision — if
      // it wins the race against the seed effect above, that effect skips
      // its own work, so hydration has to be marked here too or consumers
      // would wait forever for a signal that never comes.
      setHasHydrated(true);
      const session: TableSession = {
        restaurantSlug,
        tableCode,
        startedAt: Date.now(),
      };
      // Write first, then update state unconditionally — writeTableSession
      // never throws (it swallows storage errors internally), so this line
      // always runs even when the underlying write silently failed. The
      // guest is never stranded on the loading screen waiting on storage.
      writeTableSession(session);
      setTableSession(session);
    },
    [restaurantSlug],
  );

  // Clears both the in-memory and persisted session — used when a caller
  // (e.g. ServiceActions, at click-time) discovers the held session has
  // gone stale. boundRef is set for the same reason bindTable sets it: so a
  // seed effect from this same mount can't clobber this with a stale read.
  const clearTableSession = useCallback(() => {
    boundRef.current = true;
    setHasHydrated(true);
    clearStoredTableSession();
    setTableSession(null);
  }, []);

  const value = useMemo(
    () => ({ tableSession, hasHydrated, bindTable, clearTableSession }),
    [tableSession, hasHydrated, bindTable, clearTableSession],
  );

  return (
    <TableSessionContext.Provider value={value}>
      {children}
    </TableSessionContext.Provider>
  );
}

export function useTableSession(): TableSessionContextValue {
  const context = useContext(TableSessionContext);
  if (!context) {
    throw new Error(
      "useTableSession must be used within a TableSessionProvider",
    );
  }
  return context;
}
