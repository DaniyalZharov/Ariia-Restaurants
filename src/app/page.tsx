import { getRequestLocale } from "@/lib/i18n/server";
import { t } from "@/lib/i18n/t";

export default async function Home() {
  const locale = await getRequestLocale();
  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
      <h1 className="text-xl font-medium">Ariia</h1>
      <p className="text-sm text-neutral-500">{t(locale, "siteDescription")}</p>
    </main>
  );
}
