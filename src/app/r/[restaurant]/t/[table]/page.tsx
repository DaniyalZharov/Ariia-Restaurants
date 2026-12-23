"use client";

import { use, useEffect } from "react";
import { useRouter } from "next/navigation";
import { useTenant } from "@/lib/tenant/TenantProvider";
import { useTableSession } from "@/lib/session/TableSessionProvider";
import { useLocale } from "@/lib/i18n/LocaleProvider";
import { t } from "@/lib/i18n/t";

// The parent [restaurant] layout has already resolved and validated the
// tenant (an unknown restaurant 404s there, before this page ever renders),
// so `useTenant()` is the canonical restaurant here — not the raw route
// param, which we don't even need to read.
export default function TableEntryPage({
  params,
}: {
  params: Promise<{ restaurant: string; table: string }>;
}) {
  const { table } = use(params);
  const restaurant = useTenant();
  const { bindTable } = useTableSession();
  const { locale } = useLocale();
  const router = useRouter();

  useEffect(() => {
    // Write the session before navigating, so the menu page never renders
    // with a stale "no table" state after the replace.
    bindTable(table);
    router.replace(`/r/${restaurant.slug}`);
  }, [bindTable, router, restaurant.slug, table]);

  return (
    <main className="flex flex-1 items-center justify-center p-8 text-center">
      <p className="text-sm text-neutral-500">{t(locale, "loading")}</p>
    </main>
  );
}
