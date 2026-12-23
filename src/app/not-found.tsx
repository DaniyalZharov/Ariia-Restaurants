import { getRequestLocale } from "@/lib/i18n/server";
import { t } from "@/lib/i18n/t";

export default async function NotFound() {
  return (
    <main className="flex flex-1 items-center justify-center p-8 text-center">
      {t(await getRequestLocale(), "pageNotFound")}
    </main>
  );
}
