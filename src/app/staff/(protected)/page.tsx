import { getStaffLocale } from "@/lib/i18n/server";
import { t } from "@/lib/i18n/t";
import { getStaffContext } from "@/lib/auth/require-staff";

/**
 * The protected landing page.
 *
 * It resolves its own context through the data access layer rather than
 * trusting the layout above it — the layout is a convenience gate, and a page
 * that fetched data on the strength of it alone would be unprotected.
 *
 * Only restaurants backed by a live membership row reach the client. A
 * restaurant the account has no membership in is absent from the list
 * entirely, so there is nothing to hide with CSS.
 *
 * Never cached: this render is per-user by definition.
 */
export const dynamic = "force-dynamic";

export default async function StaffHomePage() {
  const context = await getStaffContext();

  // The layout already redirected, so reaching here without a context means
  // state changed mid-render. Render nothing rather than guessing.
  if (!context.ok) return null;

  const locale = await getStaffLocale();
  const { identity, restaurants } = context.value;

  return (
    <main className="mx-auto flex min-h-[calc(100dvh-56px)] w-full max-w-md flex-col gap-6 px-4 py-8">
      <header className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h1 className="text-lg font-medium text-neutral-100">Ariia</h1>
          {/* Email only. No session token, session id, user id or account
              internals reach the markup. */}
          <p className="text-sm break-all text-neutral-400">{identity.email}</p>
        </div>
        {/* A form, not a fetch: sign-out must work without hydration, or a
            failed bundle would leave a live session on a shared tablet. */}
        <form method="post" action="/api/staff/logout">
          <button
            type="submit"
            className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-md border border-neutral-700 px-4 text-sm text-neutral-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-400"
          >
            {t(locale, "staffSignOutLabel")}
          </button>
        </form>
      </header>

      {restaurants.length === 0 ? (
        /* Provisioned but unassigned — a distinct state from "something went
           wrong". A lookup failure never lands here: it denies and redirects. */
        <section className="flex flex-col gap-2 rounded-md border border-neutral-800 px-4 py-4">
          <h2 className="text-sm font-medium text-neutral-100">
            {t(locale, "staffNoAccessTitle")}
          </h2>
          <p className="text-sm text-neutral-400">
            {t(locale, "staffNoAccessBody")}
          </p>
        </section>
      ) : (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm text-neutral-400">
            {t(locale, "staffRestaurantsLabel")}
          </h2>
          <ul className="flex flex-col divide-y divide-neutral-800">
            {restaurants.map((restaurant) => (
              <li key={restaurant.slug} className="flex">
                {/* A plain link, so navigation needs no hydration — and the
                    destination re-checks session and membership itself. The
                    link is convenience; it is not what grants access. */}
                <a
                  href={`/staff/${restaurant.slug}/orders`}
                  className="flex min-h-11 w-full items-center text-neutral-100 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-400"
                >
                  {restaurant.name}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
