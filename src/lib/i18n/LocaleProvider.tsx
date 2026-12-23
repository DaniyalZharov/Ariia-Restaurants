"use client";

import {
  createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode,
} from "react";
import {
  COOKIE_SECONDS, GUEST_COOKIE, isLocale, type Locale,
} from "./locales";
import { t } from "./t";

const STORAGE_KEY = "ariia:locale";

type LocaleContextValue = {
  locale: Locale;
  setLocale: (locale: Locale) => void;
};

const LocaleContext = createContext<LocaleContextValue | null>(null);

function subscribe(update: () => void) {
  window.addEventListener("storage", update);
  return () => window.removeEventListener("storage", update);
}

function readStored() {
  try {
    const code = window.localStorage.getItem(STORAGE_KEY);
    return isLocale(code) ? code : undefined;
  } catch {
    return undefined;
  }
}

function rememberGuestLocale(locale: Locale) {
  try {
    document.cookie = `${GUEST_COOKIE}=${locale}; Path=/r; Max-Age=${COOKIE_SECONDS}; SameSite=Lax`;
  } catch {
    // Private browsing may disallow cookies.
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, locale);
  } catch {
    // In-memory switching still works if storage is unavailable.
  }
}

export function LocaleProvider({
  children,
  initialLocale,
  defaultLocale,
}: {
  children: ReactNode;
  initialLocale?: Locale;
  defaultLocale: Locale;
}) {
  const [selection, setLocaleState] = useState<Locale>();
  const stored = useSyncExternalStore(subscribe, readStored, () => undefined);
  const locale = selection ?? initialLocale ?? stored ?? defaultLocale;

  useEffect(() => {
    if (!initialLocale && stored && !selection) rememberGuestLocale(stored);
  }, [initialLocale, stored, selection]);

  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = `Ariia · ${t(locale, "menuTitle")}`;
    document.querySelector('meta[name="description"]')
      ?.setAttribute("content", t(locale, "siteDescription"));
  }, [locale]);

  function setLocale(next: Locale) {
    setLocaleState(next);
    rememberGuestLocale(next);
  }

  return (
    <LocaleContext.Provider value={{ locale, setLocale }}>
      {children}
    </LocaleContext.Provider>
  );
}

export function useLocale(): LocaleContextValue {
  const context = useContext(LocaleContext);
  if (!context) throw new Error("useLocale must be used within a LocaleProvider");
  return context;
}
