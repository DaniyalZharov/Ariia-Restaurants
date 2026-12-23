import type { Locale } from "../i18n/locales";

// Chromium and Node can disagree on the grouping character for kk-KZ.
// Pin grouping for whole tenge so the browser hydrates the exact server text.
const formatter = new Intl.NumberFormat("en-US", { useGrouping: true });

export function formatPrice(amount: number, locale: Locale): string {
  const digits = formatter.format(amount);
  const formatted = locale === "en" ? digits : digits.replaceAll(",", "\u00A0");
  return `${formatted}\u00A0₸`;
}
