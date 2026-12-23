import { cookies } from "next/headers";
import {
  COOKIE_SECONDS, isLocale, LOCALES, STAFF_COOKIE,
} from "@/lib/i18n/locales";
import { getStaffLocale } from "@/lib/i18n/server";
import { t } from "@/lib/i18n/t";

async function changeLanguage(form: FormData) {
  "use server";
  const locale = form.get("language");
  if (!isLocale(locale)) return;
  (await cookies()).set(STAFF_COOKIE, locale, {
    path: "/staff",
    sameSite: "lax",
    httpOnly: true,
    maxAge: COOKIE_SECONDS,
  });
}

// A Server Action refreshes the current route, retaining its filter and cursor.
// The form is separate from login, sign-out and acknowledgement forms.
export async function StaffLanguage() {
  const locale = await getStaffLocale();
  return (
    <form action={changeLanguage} aria-label={t(locale, "localeToggleLabel")}
      className="mx-auto flex w-full max-w-2xl justify-end gap-2 px-4 pt-3">
      {LOCALES.map((code) => (
        <button key={code} type="submit" name="language" value={code}
          aria-pressed={code === locale}
          className="min-h-11 min-w-11 rounded-md border border-neutral-700 text-xs focus-visible:outline-2 aria-pressed:bg-neutral-100 aria-pressed:text-neutral-950">
          {code.toUpperCase()}
        </button>
      ))}
    </form>
  );
}
