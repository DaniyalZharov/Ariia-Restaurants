import { getStaffLocale } from "@/lib/i18n/server";
import { t } from "@/lib/i18n/t";

/**
 * Staff login, deliberately server-rendered with NO client JavaScript.
 *
 * The previous version was a client component whose `onSubmit` called
 * `preventDefault()` and then `fetch`. Because an HTML `<form>` with no
 * `method` defaults to **GET**, any failure to hydrate made the browser
 * submit natively and put `?email=…&password=…` into the URL, the address
 * bar, browser history and request logs. That is what happened over a LAN
 * address where `/_next/hmr` and a font were blocked.
 *
 * So the dependency on hydration is gone rather than patched:
 *   - `method="post"` — a GET submission is impossible, not merely prevented;
 *   - `action="/api/staff/login"` — a real server endpoint, so the form works
 *     with scripting disabled, mid-hydration, or with a broken bundle;
 *   - `autoComplete="off"` on the form and no `name` on anything that is not
 *     needed, so nothing extra is retained.
 *
 * The cost is the loss of an inline "signing in…" state, which is a fair
 * trade for credentials that can never reach a URL. The error is read from a
 * generic `?error=` code — never a credential, never a reason that reveals
 * whether an account exists.
 *
 * `force-dynamic` keeps this out of any shared cache.
 */
export const dynamic = "force-dynamic";

const MESSAGES = {
  invalid: "staffInvalidCredentialsLabel",
  throttled: "staffThrottledLabel",
  failed: "staffGenericErrorLabel",
} as const;

export default async function StaffLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  // Only a known code maps to a message; anything else is ignored rather than
  // reflected, so the query string cannot be used to render arbitrary text.
  const key = error && error in MESSAGES ? MESSAGES[error as keyof typeof MESSAGES] : null;

  const locale = await getStaffLocale();

  return (
    <main className="mx-auto flex min-h-[calc(100dvh-56px)] w-full max-w-sm flex-col justify-center gap-6 px-4">
      <h1 className="text-lg font-medium text-neutral-100">Ariia · {t(locale, "staffLoginTitle")}</h1>

      <form
        method="post"
        action="/api/staff/login"
        autoComplete="off"
        className="flex w-full flex-col gap-4"
      >
        <label className="flex flex-col gap-1">
          <span className="text-sm text-neutral-400">
            {t(locale, "staffEmailLabel")}
          </span>
          <input
            name="email"
            type="email"
            required
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            className="min-h-11 rounded-md border border-neutral-700 bg-neutral-900 px-3 text-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-400"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-sm text-neutral-400">
            {t(locale, "staffPasswordLabel")}
          </span>
          <input
            name="password"
            type="password"
            required
            autoComplete="current-password"
            className="min-h-11 rounded-md border border-neutral-700 bg-neutral-900 px-3 text-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-400"
          />
        </label>

        <p aria-live="polite" className="min-h-5 text-sm text-neutral-400">
          {key ? t(locale, key) : ""}
        </p>

        <button
          type="submit"
          className="inline-flex min-h-11 w-full items-center justify-center rounded-md bg-neutral-100 px-4 text-sm font-medium text-neutral-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-400"
        >
          {t(locale, "staffSignInLabel")}
        </button>
      </form>
    </main>
  );
}
