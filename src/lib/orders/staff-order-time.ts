import type { Locale } from "@/lib/i18n/locales";
/**
 * Order timestamps for staff, in ONE explicitly named zone.
 *
 * `Asia/Almaty` is named rather than inferred. Neither the server's zone nor
 * the browser's is acceptable: the server may run anywhere, and a tablet in a
 * restaurant can have a wrong or travelling clock — a ticket showing the
 * wrong hour is worse than one showing a zone the reader must learn once.
 * Kazakhstan has been UTC+5 nationwide since 2024, so one constant serves
 * every current tenant; a `Restaurant.timezone` field is the right fix once
 * there is a tenant outside it.
 *
 * The zone is always displayed alongside the time (see
 * `staffOrdersTimezoneLabel`), so the value is never ambiguous.
 */
export const STAFF_DISPLAY_TIME_ZONE = "Asia/Almaty";

/**
 * Date and time, both shown — a time alone is ambiguous in an inbox that
 * pages back through older orders.
 *
 * `Intl` with an explicit `timeZone` rather than any manual offset
 * arithmetic: a hand-rolled "+5 hours" would be a second source of truth and
 * would silently rot if the zone ever changed its rules.
 */
/**
 * Time only, same zone, for the inbox's "updated at" label.
 *
 * Separate from `formatStaffOrderTime` because that one includes the date,
 * which is right for an order read on an older page and noise for a
 * timestamp that is at most a couple of minutes old. Formatted on the SERVER
 * and passed to the client as a finished string: the client never formats a
 * server timestamp itself, which would risk a hydration mismatch, and it
 * never compares the server's clock with its own.
 */
export function formatStaffClockTime(at: number, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone: STAFF_DISPLAY_TIME_ZONE,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(at));
}

export function formatStaffOrderTime(acceptedAt: number, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone: STAFF_DISPLAY_TIME_ZONE,
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(acceptedAt));
}
