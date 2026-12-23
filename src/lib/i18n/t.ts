import type { Locale, Dictionary } from "./locales";
import { en } from "./dictionaries/en";
import { ru } from "./dictionaries/ru";
import { kk } from "./dictionaries/kk";

const dictionaries: Record<Locale, Dictionary> = { en, ru, kk };

export function t(locale: Locale, key: keyof Dictionary): string {
  return dictionaries[locale]?.[key] || en[key];
}
