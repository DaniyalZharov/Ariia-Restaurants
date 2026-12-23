"use client";

import { useTenant } from "@/lib/tenant/TenantProvider";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { useTableSession } from "@/lib/session/TableSessionProvider";
import { t } from "@/lib/i18n/t";
import type { Locale } from "@/lib/i18n/locales";

function LocaleButton({
  targetLocale,
  currentLocale,
  label,
  onSelect,
}: {
  targetLocale: Locale;
  currentLocale: Locale;
  label: string;
  onSelect: (locale: Locale) => void;
}) {
  const selected = currentLocale === targetLocale;
  return (
    // min-h-11/min-w-11 (44px) guarantee a real touch target for a
    // two-letter label — px-2/py-1/text-xs and the selected/unselected
    // colors are unchanged; only the tap area, not the typography, grows.
    <button
      type="button"
      aria-pressed={selected}
      onClick={() => onSelect(targetLocale)}
      className={
        selected
          ? "inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-[var(--accent)] bg-[var(--accent)] px-2 py-1 text-xs text-[var(--accent-foreground)]"
          : "inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-[var(--border)] px-2 py-1 text-xs text-[var(--foreground)]"
      }
    >
      {label}
    </button>
  );
}

/**
 * Generic guest header: restaurant identity, localized subtitle, an
 * optional current-table indicator, and the EN/RU/KK locale toggle. Not
 * sticky — scrolls away with the rest of the page. No CategoryNav, no
 * cart/order/waiter controls: those belong to later steps.
 *
 * Reads Restaurant via useTenant() (already resolved by the tenant layout)
 * rather than a prop from page.tsx, so there is exactly one source of
 * restaurant data for the whole guest tree, matching how MenuFeed already
 * gets its own data independently.
 *
 * The utility row (table indicator + locale toggle) is always rendered
 * with a fixed minimum height, whether or not a table is bound, so the
 * table label appearing after client-mount hydration never shifts the
 * page — it only ever fills space that was already reserved.
 */
export function MenuHeader() {
  const restaurant = useTenant();
  const { locale, setLocale } = useLocale();
  const { tableSession } = useTableSession();

  return (
    <header className="mx-auto flex w-full flex-col gap-6 px-4 pt-10 pb-6 md:max-w-[500px]">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-medium text-[var(--foreground)]">
          {restaurant.name}
        </h1>
        <p className="text-sm text-[var(--muted)]">
          {restaurant.subtitle[locale]}
        </p>
      </div>

      <div className="flex min-h-11 flex-wrap items-center gap-2">
        {tableSession && (
          <p className="break-all text-sm text-[var(--muted)]">
            {t(locale, "tableLabel")} {tableSession.tableCode}
          </p>
        )}
        <div
          role="group"
          aria-label={t(locale, "localeToggleLabel")}
          className="ml-auto flex gap-2"
        >
          {restaurant.supportedLocales.map((code) => (
            <LocaleButton
              key={code}
              targetLocale={code}
              currentLocale={locale}
              label={code.toUpperCase()}
              onSelect={setLocale}
            />
          ))}
        </div>
      </div>
    </header>
  );
}
