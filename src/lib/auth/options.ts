import type { BetterAuthOptions } from "better-auth";
import { getPool } from "@/lib/orders/db/pool";

/**
 * The single source of truth for Ariia's staff authentication configuration.
 *
 * Shared by the web instance (`./auth`) and the provisioning CLI, so the two
 * can never drift on session lifetime, cookie attributes, origin checking or
 * rate limiting. The ONE thing the CLI overrides is sign-up, and it says so
 * loudly at the override site — see `scripts/create-staff-account.ts`.
 *
 * Every value here was checked against the installed `better-auth@1.7.12`
 * type definitions in `@better-auth/core/dist/types/init-options.d.mts`,
 * not against documentation that might describe a different version.
 */

/** 12 hours, in seconds. Fixed from login — see `session` below. */
export const STAFF_SESSION_SECONDS = 12 * 60 * 60;

/**
 * Reads a required environment variable at CALL time, never at module load.
 *
 * Lazy on purpose: `next build` imports this module while collecting page
 * data, and `tsc`/`eslint` import it too. A module-level throw would make the
 * build require production secrets. Nothing here runs until a request or the
 * CLI actually asks for an auth instance.
 *
 * It throws rather than defaulting. A missing secret must never fall back to
 * a built-in value — that would make every deployment share a forgeable
 * signing key — and a missing base URL must never be guessed from a request
 * header, which is attacker-controlled.
 */
function required(name: string): string {
  const value = process.env[name];
  if (!value || value.trim() === "") {
    throw new Error(
      `${name} is not set. See .env.example and docs/staff-auth-setup.md.`,
    );
  }
  return value.trim();
}

/**
 * Where this deployment believes it lives. Used for cookie scoping and as the
 * implicitly trusted origin.
 *
 * Deliberately NOT derived from the `Host` or `X-Forwarded-Host` header. Those
 * are client-supplied, and trusting them is how origin checks get bypassed.
 */
export function staffAuthBaseUrl(): string {
  return required("BETTER_AUTH_URL");
}

/**
 * Exact origins allowed to make state-changing auth requests. No wildcards.
 *
 * Better Auth validates the `Origin` header against this list and rejects
 * anything else, which is what protects login, logout and every future
 * authenticated mutation from cross-site submission. The base URL is trusted
 * implicitly; listing it explicitly as well costs nothing and makes the
 * intent readable.
 *
 * Exported so Ariia's own state-changing staff routes can check the SAME
 * list — Better Auth's check is middleware inside its handler and does not
 * cover them. Exporting rather than duplicating keeps one configuration
 * parser, including its refusal of wildcards. Behaviour is unchanged.
 */
export function trustedOrigins(): string[] {
  const base = staffAuthBaseUrl();
  const extra = (process.env.BETTER_AUTH_TRUSTED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  for (const origin of extra) {
    // A wildcard would defeat the purpose, so it is refused rather than
    // silently accepted.
    if (origin.includes("*")) {
      throw new Error(
        "BETTER_AUTH_TRUSTED_ORIGINS must list exact origins; wildcards are not allowed.",
      );
    }
  }

  return [base, ...extra];
}

/**
 * True only for a real production run. Drives the `secure` cookie flag.
 *
 * Local development over plain http cannot set `secure` cookies — the browser
 * would refuse to send them — so this is the one place the two environments
 * legitimately differ. It is keyed on NODE_ENV rather than on whether the base
 * URL happens to start with https, so a misconfigured URL cannot quietly
 * downgrade cookie security in production.
 */
function isProduction(): boolean {
  return process.env.NODE_ENV === "production";
}

/**
 * Builds the shared options.
 *
 * `allowSignUp` exists for one caller only: the provisioning CLI. It is
 * `false` for every web path, and `src/lib/auth/auth.ts` hard-codes it that
 * way so no web route can pass `true` even by accident.
 */
export function staffAuthOptions(params: {
  allowSignUp: boolean;
}): BetterAuthOptions {
  const production = isProduction();

  return {
    appName: "ariia-staff",
    baseURL: staffAuthBaseUrl(),
    secret: required("BETTER_AUTH_SECRET"),

    // The SAME pool the order store uses, so one process holds one connection
    // budget. Created lazily by getPool(), so importing this file never opens
    // a socket.
    database: getPool(),

    emailAndPassword: {
      enabled: true,

      // Public signup is off for every web request. Ariia provisions staff
      // accounts privately; an open signup endpoint on a staff tool would let
      // anyone create an account and then only lack a membership row, which
      // is one mistake away from access.
      disableSignUp: !params.allowSignUp,

      // No email infrastructure exists, so requiring verification would make
      // every provisioned account unusable. Accounts are created by us, from
      // a CLI, which is the trust basis here — not a verification mail.
      requireEmailVerification: false,

      // Password hashing is Better Auth's own scrypt. Deliberately NOT
      // overridden: this project does not implement password hashing.
      minPasswordLength: 12,
      maxPasswordLength: 200,
    },

    session: {
      // A fixed 12-hour lifetime from login. Short because a staff tool lives
      // on a shared tablet in a restaurant.
      expiresIn: STAFF_SESSION_SECONDS,

      // Sessions are NOT silently extended by use. With refresh disabled, 12
      // hours after login the session is gone whatever the staff member was
      // doing — which is the property the expiry test pins. `updateAge` is
      // irrelevant once refresh is off; it is set to the same value so the
      // two can never disagree if refresh were ever re-enabled.
      disableSessionRefresh: true,
      updateAge: STAFF_SESSION_SECONDS,

      // Cookie cache OFF. With it on, a revoked session stays usable until
      // the cached copy expires, and a removed membership would keep working
      // for the same window. One database read per protected request is
      // nothing at this scale and makes revocation immediate.
      cookieCache: { enabled: false },
    },

    rateLimit: {
      // Explicitly enabled in development too. Better Auth disables rate
      // limiting outside production by default, which would leave throttling
      // untested exactly where it is cheapest to test.
      enabled: true,

      // Database-backed, so limits survive a restart and hold across
      // instances. In-memory counters would reset on every deploy.
      storage: "database",

      window: 10,
      max: 100,

      // Login is the brute-force target, so it gets a far tighter rule than
      // the global default.
      //
      // 20 per minute rather than 5 because, with no trusted proxy
      // configured, the bucket below is SHARED by every client rather than
      // per-IP — see `ipAddress` in `advanced`. 20/minute is still far too
      // tight to brute-force a scrypt-hashed password, while tolerating
      // several staff signing in around the same time. Once a real
      // deployment topology makes per-IP keying trustworthy, this should
      // drop back towards 5.
      customRules: {
        "/sign-in/email": { window: 60, max: 20 },
      },
    },

    advanced: {
      ipAddress: {
        // TRUST NO CLIENT-SUPPLIED HEADER. This is not a precaution; it was
        // measured. Better Auth keys rate limits on the client IP and reads
        // it from forwarded headers by default, so with the default config a
        // client that rotates a forged `X-Forwarded-For` gets a fresh bucket
        // on every request and throttling is defeated completely — eight
        // sign-in attempts in a row came back 401 and never 429. With this
        // empty list the same eight attempts are throttled.
        //
        // The cost is honest and documented: with no header trusted and no
        // socket IP available to a Next.js route handler, every client shares
        // one bucket per path. That trades per-IP precision for a limiter
        // that actually works — an attacker can make sign-in briefly
        // unavailable, but cannot brute-force a password. Restoring per-IP
        // keying requires `trustedProxies` plus the real deployment topology,
        // which does not exist yet.
        ipAddressHeaders: [],
      },

      // Forces `secure` in production regardless of how the base URL reads.
      useSecureCookies: production,

      defaultCookieAttributes: {
        // Never readable from JavaScript: the session token must not be
        // reachable by a script, and must never be put in localStorage.
        httpOnly: true,
        // `lax` rather than `strict`: the session cookie must survive a
        // top-level navigation to /staff from outside, while still not being
        // sent on cross-site subrequests. Better Auth's own origin check is
        // the primary CSRF defence; this is defence in depth.
        sameSite: "lax",
        secure: production,
        path: "/",
      },
    },

    trustedOrigins: trustedOrigins(),
  };
}
