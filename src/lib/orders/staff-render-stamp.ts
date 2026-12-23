import type { Locale } from "@/lib/i18n/locales";
import "server-only";
import { randomUUID } from "node:crypto";
import { formatStaffClockTime } from "./staff-order-time";

/**
 * The two per-render values the inbox hands its auto-update component.
 *
 * They live here rather than inline in the page for one practical reason:
 * reading the clock and minting an id are impure, and a server component's
 * render body is held to React's purity rule even though a `force-dynamic`
 * page is impure by design. Keeping them behind one named function states the
 * intent — "stamp this render" — instead of scattering impure calls through
 * the JSX.
 */
export type StaffRenderStamp = {
  /**
   * Changes on every render. An opaque change-detector the client uses to
   * notice that a fresh server render arrived — **never** read as a time, and
   * never compared with a client clock.
   */
  renderToken: string;
  /**
   * The render's wall-clock time, already formatted in the staff timezone.
   * Formatted on the server so the client never formats a server timestamp
   * (which would risk a hydration mismatch) and never needs the raw value.
   * Display only.
   */
  serverTimeLabel: string;
};

export function createRenderStamp(locale: Locale): StaffRenderStamp {
  return {
    renderToken: randomUUID(),
    serverTimeLabel: formatStaffClockTime(Date.now(), locale),
  };
}
