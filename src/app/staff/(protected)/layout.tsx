import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { getStaffLocale } from "@/lib/i18n/server";
import { t } from "@/lib/i18n/t";
import { getStaffContext } from "@/lib/auth/require-staff";

/**
 * Every page in this route group requires a valid session.
 *
 * This is a convenience gate, NOT the authorization boundary: each page still
 * resolves its own context through the data access layer, and the inbox's
 * order query takes a verified, server-resolved restaurant id rather than a
 * URL slug. A layout check cannot protect data a page fetches on its own.
 *
 * **Why the denial is split rather than one redirect.** This previously did
 * `if (!context.ok) redirect("/staff/login")`, which swept up `unavailable` —
 * the denial `getStaffContext` returns when the session or membership lookup
 * FAILS. So during a PostgreSQL outage a perfectly valid, logged-in staff
 * member was bounced to the login page, which reads as an expired session or
 * wrong credentials, and the inbox's own carefully-worded outage panel was
 * unreachable because this layout answered first.
 *
 * Now only a genuinely absent session redirects. A failed lookup renders an
 * explicit unavailable state here, so the outage is never presented as a
 * credentials problem — and ordinary expired-session redirects are unchanged.
 */
export default async function ProtectedStaffLayout({
  children,
}: {
  children: ReactNode;
}) {
  const context = await getStaffContext();

  if (!context.ok) {
    if (context.denial.reason === "unauthenticated") {
      // No valid session: expired, revoked, forged, or never signed in. The
      // ordinary path, unchanged.
      redirect("/staff/login");
    }

    // `unavailable` — we could not tell. Fails closed by rendering nothing of
    // the protected tree, but says what actually happened.
    const locale = await getStaffLocale();
    return (
      <main className="mx-auto flex min-h-[calc(100dvh-56px)] w-full max-w-md flex-col justify-center gap-3 px-4">
        <h1 className="text-sm font-medium text-neutral-100">
          {t(locale, "staffOrdersErrorTitle")}
        </h1>
        <p className="text-sm text-neutral-300">
          {t(locale, "staffUnavailableBody")}
        </p>
      </main>
    );
  }

  return <>{children}</>;
}
