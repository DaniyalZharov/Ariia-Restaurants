import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { categories } from "@/data/restaurants/ariia/categories";
import { menuItems } from "@/data/restaurants/ariia/menu-items";
import { restaurant } from "@/data/restaurants/ariia/restaurant";
import { formatPrice } from "@/lib/domain/money";
import type { LocalizedText } from "@/lib/domain/types";
import { formatStaffOrderTime } from "@/lib/orders/staff-order-time";
import { en } from "./dictionaries/en";
import { kk } from "./dictionaries/kk";
import { ru } from "./dictionaries/ru";
import { LOCALES, DEFAULT_LOCALE, resolveLocale, type Dictionary } from "./locales";
import { t } from "./t";

describe("Ariia language support", () => {
  it("defaults to English and ignores unsupported stored preferences", () => {
    assert.equal(DEFAULT_LOCALE, "en");
    assert.equal(restaurant.defaultLocale, "en");
    assert.deepEqual(restaurant.supportedLocales, LOCALES);
    for (const input of [null, undefined, "", "fr", "constructor", ["ru"], true]) {
      assert.equal(resolveLocale(input), "en");
    }
    for (const language of LOCALES) assert.equal(resolveLocale(language), language);
  });

  it("ships matching nonempty dictionaries without depending on fallback", () => {
    const translations = { en, ru, kk };
    for (const language of LOCALES) {
      const copy = translations[language];
      assert.deepEqual(Object.keys(copy).sort(), Object.keys(en).sort());
      for (const key of Object.keys(en) as (keyof Dictionary)[]) {
        assert.ok(copy[key].trim(), language + "." + key);
        assert.equal(t(language, key), copy[key]);
      }
    }
  });

  it("covers every category, dish, modifier and option including hidden items", () => {
    function check(text: LocalizedText) {
      for (const language of LOCALES) assert.ok(text[language].trim());
      assert.doesNotMatch(text.en, /[\p{Script=Cyrillic}]/u);
    }
    check(restaurant.subtitle);
    for (const category of categories) check(category.name);
    for (const item of menuItems) {
      check(item.name);
      check(item.description);
      for (const group of item.modifierGroups ?? []) {
        check(group.name);
        for (const option of group.options) check(option.name);
      }
    }
  });

  it("keeps whole tenge and stable grouping across runtimes", () => {
    assert.equal(formatPrice(5490, "en"), "5,490\u00a0₸");
    for (const language of ["ru", "kk"] as const) {
      assert.equal(formatPrice(5490, language), "5\u00a0490\u00a0₸");
      assert.equal(formatPrice(1000000, language), "1\u00a0000\u00a0000\u00a0₸");
    }
  });

  it("keeps the Almaty clock across locale switches", () => {
    const at = Date.parse("2026-12-02T19:05:00Z");
    for (const language of LOCALES) {
      assert.match(formatStaffOrderTime(at, language), /00:05/);
    }
    assert.match(formatStaffOrderTime(at, "en"), /12\/03/);
    assert.match(formatStaffOrderTime(at, "ru"), /03\.12/);
  });
});
