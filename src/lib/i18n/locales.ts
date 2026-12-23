import type { ru } from "./dictionaries/ru";

export const LOCALES = ["en", "ru", "kk"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";
export type Dictionary = { [K in keyof typeof ru]: string };

export const GUEST_COOKIE = "ariia-guest-language";
export const STAFF_COOKIE = "ariia-staff-language";
export const COOKIE_SECONDS = 365 * 24 * 60 * 60;

export function isLocale(value: unknown): value is Locale {
  return LOCALES.some((code) => code === value);
}

export function resolveLocale(value: unknown, fallback: Locale = DEFAULT_LOCALE): Locale {
  return isLocale(value) ? value : fallback;
}
