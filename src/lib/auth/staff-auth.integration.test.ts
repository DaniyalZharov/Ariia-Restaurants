import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { migrate } from "@/lib/orders/db/migrate";
import { createStaffAuthHandler } from "./staff-auth-handler";
import { handleStaffLogin, handleStaffLogout } from "./staff-login-form";
import {
  countUnacknowledgedOrders,
  encodeCursor,
  fetchStaffOrderPage,
  STAFF_ORDER_PAGE_SIZE,
  type StaffOrderCursor,
  type StaffOrderFilter,
} from "@/lib/orders/staff-order-list";
import { loadStaffOrderInbox } from "@/lib/orders/staff-order-inbox";
import { acknowledgeOrder } from "@/lib/orders/order-acknowledgement";
import { handleOrderAcknowledgement } from "@/lib/orders/handle-order-acknowledgement";
import {
  indexMenuItems,
  resolveStaffLineLabels,
} from "@/lib/orders/staff-order-labels";
import { PostgresOrderStore } from "@/lib/orders/postgres-order-store";
import { handleOrderSubmission } from "@/lib/orders/handle-order-submission";
import type { MenuData } from "@/lib/menu/get-menu";
import type { MenuItem } from "@/lib/domain/types";
import type { Restaurant } from "@/lib/domain/types";
import { shortOrderReference } from "@/lib/order/short-order-reference";
import { OrderStoreError } from "@/lib/orders/types";
import {
  PostgresMembershipReader,
  type MembershipReader,
} from "./membership";
import {
  requireRestaurantAccess,
  resolveStaffContext,
  type StaffAccessDeps,
  type StaffIdentity,
} from "./staff-access";
import { resolveTenant, resolveTenantById } from "@/lib/tenant/resolve-tenant";
import { STAFF_SESSION_SECONDS } from "./options";

/**
 * Staff authentication against REAL PostgreSQL, through the REAL Better Auth
 * HTTP handler the browser uses.
 *
 * Why the HTTP handler and not `auth.api.*`: Better Auth's rate limiter is
 * middleware on the HTTP routes, so a direct API call bypasses it. Throttling
 * can only be tested the way a browser actually logs in.
 *
 * Safety: `DATABASE_URL_TEST` only, never `DATABASE_URL`; refuses to run if
 * the two are equal. Every account this suite creates carries a run-unique
 * email domain and restaurant prefix, and cleanup deletes exactly those rows —
 * never a TRUNCATE, never an unqualified DELETE, and never anyone else's
 * accounts, sessions, rate-limit records or orders.
 *
 * Nothing prints a cookie, token, password or connection string.
 */

const TEST_URL = process.env.DATABASE_URL_TEST ?? "";
const SAME_AS_APP =
  TEST_URL !== "" && TEST_URL === (process.env.DATABASE_URL ?? "");

const RUN = randomUUID().slice(0, 8);
const EMAIL_DOMAIN = `staff-it-${RUN}.invalid`;
const PASSWORD = `Test-${RUN}-passphrase`;
const BASE_URL = "http://localhost:3000";

function skipReason(): string | null {
  if (TEST_URL === "") {
    return "DATABASE_URL_TEST is not set — see docs/staff-auth-setup.md. NOT a pass.";
  }
  if (SAME_AS_APP) {
    return "DATABASE_URL_TEST equals DATABASE_URL — refusing to run against the application database.";
  }
  return null;
}

const skip = skipReason();

if (skip) {
  describe("staff auth — integration", () => {
    it("requires a separate test database", { skip }, () => {});
  });
} else {
  let pool: Pool;
  let auth: ReturnType<typeof betterAuth>;
  /** Sign-up enabled, mirroring the provisioning CLI, so accounts can exist. */
  let provisioning: ReturnType<typeof betterAuth>;
  /** Production sign-in rule, so throttling is proven rather than assumed. */
  let throttleAuth: ReturnType<typeof betterAuth>;
  let memberships: MembershipReader;

  /** The production sign-in rule, exercised by `throttleAuth` below. */
  const PRODUCTION_SIGN_IN_RULE = { window: 60, max: 5 };

  /**
   * Shared options, identical to production except for two deliberate
   * differences, both annotated at their use site: sign-up, and the sign-in
   * rate rule.
   *
   * The return type is annotated `BetterAuthOptions` on purpose. Without it
   * `betterAuth` infers a literal options type and the resulting `Auth<...>`
   * is not assignable to a shared variable.
   */
  function options(
    allowSignUp: boolean,
    signInRule: { window: number; max: number },
  ): BetterAuthOptions {
    return {
      appName: "ariia-staff-test",
      baseURL: BASE_URL,
      secret: `test-secret-${RUN}-not-a-real-key`,
      database: pool,
      emailAndPassword: {
        enabled: true,
        disableSignUp: !allowSignUp,
        requireEmailVerification: false,
        minPasswordLength: 12,
        maxPasswordLength: 200,
      },
      session: {
        expiresIn: STAFF_SESSION_SECONDS,
        disableSessionRefresh: true,
        updateAge: STAFF_SESSION_SECONDS,
        cookieCache: { enabled: false },
      },
      rateLimit: {
        enabled: true,
        storage: "database" as const,
        window: 10,
        max: 100,
        customRules: { "/sign-in/email": signInRule },
      },
      advanced: {
        useSecureCookies: false,
        defaultCookieAttributes: {
          httpOnly: true,
          sameSite: "lax" as const,
          secure: false,
          path: "/",
        },
      },
      trustedOrigins: [BASE_URL],
    };
  }

  /**
   * The production handler itself — the same function
   * `src/app/api/auth/[...all]/route.ts` calls. Tests drive this rather than
   * `auth.handler`, so the allowlist and the token stripping are exercised
   * as shipped instead of being re-implemented here.
   */
  let handler: (request: Request) => Promise<Response>;

  /** Posts through the production handler, exactly as the browser does. */
  function post(
    path: string,
    body: unknown,
    init: { cookie?: string; origin?: string | null } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (init.origin !== null) headers.Origin = init.origin ?? BASE_URL;
    if (init.cookie) headers.Cookie = init.cookie;
    return handler(
      new Request(`${BASE_URL}/api/auth${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      }),
    );
  }

  function get(path: string, cookie?: string): Promise<Response> {
    const headers: Record<string, string> = { Origin: BASE_URL };
    if (cookie) headers.Cookie = cookie;
    return handler(
      new Request(`${BASE_URL}/api/auth${path}`, { method: "GET", headers }),
    );
  }

  /** The Cookie header value from a Set-Cookie response. Never logged. */
  function cookieFrom(response: Response): string {
    const raw = response.headers.getSetCookie();
    assert.ok(raw.length > 0, "expected a session cookie to be set");
    return raw.map((entry) => entry.split(";")[0]).join("; ");
  }

  function email(label: string): string {
    return `${label}@${EMAIL_DOMAIN}`;
  }

  async function createAccount(label: string): Promise<string> {
    const created = await provisioning.api.signUpEmail({
      body: { email: email(label), password: PASSWORD, name: "Test Staff" },
      asResponse: false,
    });
    assert.ok(created?.user?.id, "provisioning must create an account");
    return created.user.id;
  }

  async function grant(userId: string, restaurantId: string): Promise<void> {
    await pool.query(
      `INSERT INTO staff_membership (user_id, restaurant_id) VALUES ($1, $2)
         ON CONFLICT DO NOTHING`,
      [userId, restaurantId],
    );
  }

  /** Signs in through HTTP and returns the Cookie header. */
  async function signIn(label: string): Promise<string> {
    const response = await post("/sign-in/email", {
      email: email(label),
      password: PASSWORD,
    });
    assert.equal(response.status, 200, "sign-in should succeed");
    return cookieFrom(response);
  }

  /** The production-shaped deps, with the session read through the library. */
  function depsFor(cookie: string | undefined): StaffAccessDeps {
    return {
      readSession: async (): Promise<StaffIdentity | null> => {
        const session = await auth.api.getSession({
          headers: new Headers(cookie ? { Cookie: cookie } : {}),
        });
        if (!session?.user?.id) return null;
        return { userId: session.user.id, email: session.user.email };
      },
      memberships,
      resolveRestaurantById: resolveTenantById,
      resolveRestaurantBySlug: resolveTenant,
    };
  }

  before(async () => {
    pool = new Pool({ connectionString: TEST_URL });
    pool.on("error", () => {});
    await migrate(pool);
    // Rate limits are keyed by client IP, and every request in this file
    // shares one. With the production rule of 5 sign-ins per minute the suite
    // would throttle ITSELF after the fifth test — which is real evidence the
    // limiter works, and useless as a test harness. So the general instance
    // gets a high sign-in allowance, and the production rule is exercised by
    // `throttleAuth` in its own suite below.
    auth = betterAuth(options(false, { window: 60, max: 10_000 }));
    provisioning = betterAuth(options(true, { window: 60, max: 10_000 }));
    throttleAuth = betterAuth(options(false, PRODUCTION_SIGN_IN_RULE));
    handler = createStaffAuthHandler(auth);
    memberships = new PostgresMembershipReader(pool);
  });

  after(async () => {
    // Exactly this run's rows. Sessions and accounts are matched by the
    // run-unique email domain; rate-limit rows are left alone because they
    // are keyed by IP and shared with nothing we can safely identify.
    await pool.query(
      `DELETE FROM "session" WHERE "userId" IN
         (SELECT "id" FROM "user" WHERE "email" LIKE $1)`,
      [`%@${EMAIL_DOMAIN}`],
    );
    await pool.query('DELETE FROM "user" WHERE "email" LIKE $1', [
      `%@${EMAIL_DOMAIN}`,
    ]);
    await pool.end();
  });

  describe("staff auth — sign-in and sign-out", () => {
    it("signs in with correct credentials and sets an httpOnly cookie", async () => {
      await createAccount("good");
      const response = await post("/sign-in/email", {
        email: email("good"),
        password: PASSWORD,
      });

      assert.equal(response.status, 200);
      const setCookie = response.headers.getSetCookie().join("; ");
      // Asserted on attributes only — the value itself is never printed.
      assert.match(setCookie, /HttpOnly/i);
      assert.match(setCookie, /SameSite=Lax/i);
      assert.match(setCookie, /Path=\//i);
      // Local development is http, so `secure` must be absent here; the
      // production config sets it from NODE_ENV.
      assert.ok(!/;\s*Secure/i.test(setCookie), "no Secure flag over http");
    });

    it("never returns a session token from sign-in", async () => {
      // Through the PRODUCTION handler. Better Auth's own endpoint answers
      // with `token` at the top level; the shipped gate strips it, so no
      // live session token reaches JavaScript.
      await createAccount("notoken");
      const response = await post("/sign-in/email", {
        email: email("notoken"),
        password: PASSWORD,
      });

      assert.equal(response.status, 200);
      // The cookie — which is what actually authenticates — survives.
      assert.ok(response.headers.getSetCookie().length > 0);

      const body = (await response.json()) as Record<string, unknown>;
      assert.equal(body.token, undefined);
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      // The rest of the body is untouched: this is a targeted redaction.
      assert.ok(body.user, "the user object should still be present");
    });

    it("never returns a session token from get-session", async () => {
      // The case the first review missed entirely: `/get-session` answers
      // with `session.token`, nested rather than top level.
      await createAccount("nosessiontoken");
      const cookie = await signIn("nosessiontoken");

      const response = await get("/get-session", cookie);
      assert.equal(response.status, 200);

      const body = (await response.json()) as {
        session?: Record<string, unknown>;
        user?: Record<string, unknown>;
      };
      assert.ok(body.session, "the session object should still be present");
      assert.equal(body.session.token, undefined);
      assert.ok(body.user, "the user object should still be present");

      // Belt and braces: the serialized body must not contain the cookie's
      // token value anywhere, however nested.
      const tokenValue = cookie.split("=")[1]?.split(".")[0] ?? "";
      assert.ok(tokenValue.length > 10, "precondition: a token was captured");
      assert.ok(
        !JSON.stringify(body).includes(tokenValue),
        "no token value may appear in the body",
      );
    });

    it("pins the library behaviour the gate exists to neutralise", async () => {
      // Driven against the raw library instance ON PURPOSE: if an upgrade ever
      // stopped emitting tokens in these bodies, this fails and the gate can
      // be simplified. Without it, the stripping could become dead code that
      // nobody notices is no longer needed — or, worse, the field could move
      // and the gate would silently stop covering it.
      await createAccount("rawlib");
      const raw = await auth.handler(
        new Request(`${BASE_URL}/api/auth/sign-in/email`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: BASE_URL },
          body: JSON.stringify({
            email: email("rawlib"),
            password: PASSWORD,
          }),
        }),
      );
      const rawBody = (await raw.json()) as Record<string, unknown>;
      assert.equal(
        typeof rawBody.token,
        "string",
        "library still returns a token at sign-in",
      );
    });

    it("exposes only the three endpoints this foundation needs", async () => {
      // A bypass would be a route that returned the unsanitized library
      // response. There is none, and everything outside the allowlist is a
      // bodiless 404 so the hidden surface is not described back to a prober.
      const blocked: Array<[string, string]> = [
        ["POST", "/sign-up/email"],
        ["POST", "/forget-password"],
        ["POST", "/reset-password"],
        ["POST", "/change-password"],
        ["POST", "/change-email"],
        ["POST", "/delete-user"],
        ["POST", "/update-user"],
        ["GET", "/list-sessions"],
        ["POST", "/revoke-sessions"],
        ["POST", "/revoke-other-sessions"],
        ["GET", "/ok"],
        ["GET", "/error"],
      ];

      for (const [method, path] of blocked) {
        const response = await handler(
          new Request(`${BASE_URL}/api/auth${path}`, {
            method,
            headers: { "Content-Type": "application/json", Origin: BASE_URL },
            ...(method === "POST" ? { body: "{}" } : {}),
          }),
        );
        assert.equal(response.status, 404, `${method} ${path} must be 404`);
        assert.equal(await response.text(), "", `${method} ${path} body empty`);
      }
    });

    it("refuses methods outside the allowlist on an allowed path", async () => {
      for (const method of ["DELETE", "PUT", "PATCH"]) {
        const response = await handler(
          new Request(`${BASE_URL}/api/auth/sign-in/email`, {
            method,
            headers: { Origin: BASE_URL },
          }),
        );
        assert.equal(response.status, 404, `${method} must be 404`);
      }
      // And GET on a POST-only path, so the allowlist is per method.
      const wrongMethod = await handler(
        new Request(`${BASE_URL}/api/auth/sign-in/email`, {
          method: "GET",
          headers: { Origin: BASE_URL },
        }),
      );
      assert.equal(wrongMethod.status, 404);
    });

    it("validates the session and resolves identity", async () => {
      const userId = await createAccount("validate");
      const cookie = await signIn("validate");

      const session = await auth.api.getSession({
        headers: new Headers({ Cookie: cookie }),
      });
      assert.equal(session?.user?.id, userId);
    });

    it("revokes the session on sign-out, server-side", async () => {
      await createAccount("signout");
      const cookie = await signIn("signout");

      const out = await post("/sign-out", {}, { cookie });
      assert.equal(out.status, 200);

      // The same cookie must now be worthless — the row is gone, so a copied
      // cookie cannot keep working.
      const after = await auth.api.getSession({
        headers: new Headers({ Cookie: cookie }),
      });
      assert.equal(after, null);
    });

    it("rejects a forged session cookie", async () => {
      const forged = "better-auth.session_token=not-a-real-token.signature";
      const session = await auth.api.getSession({
        headers: new Headers({ Cookie: forged }),
      });
      assert.equal(session, null);
    });

    it("rejects a session whose row was deleted (revoked elsewhere)", async () => {
      const userId = await createAccount("revoked");
      const cookie = await signIn("revoked");

      await pool.query('DELETE FROM "session" WHERE "userId" = $1', [userId]);

      const session = await auth.api.getSession({
        headers: new Headers({ Cookie: cookie }),
      });
      assert.equal(session, null);
    });

    it("rejects an expired session", async () => {
      const userId = await createAccount("expired");
      const cookie = await signIn("expired");

      await pool.query(
        'UPDATE "session" SET "expiresAt" = now() - interval \'1 minute\' WHERE "userId" = $1',
        [userId],
      );

      const session = await auth.api.getSession({
        headers: new Headers({ Cookie: cookie }),
      });
      assert.equal(session, null);
    });
  });

  describe("staff auth — generic failures", () => {
    it("answers a wrong password and an unknown email identically", async () => {
      await createAccount("generic");

      const wrongPassword = await post("/sign-in/email", {
        email: email("generic"),
        password: "definitely-not-the-password",
      });
      const unknownEmail = await post("/sign-in/email", {
        email: email("does-not-exist-at-all"),
        password: PASSWORD,
      });

      // Same status for both, so the response cannot be used to discover
      // which addresses have accounts.
      assert.equal(wrongPassword.status, unknownEmail.status);
      assert.equal(wrongPassword.status, 401);

      for (const response of [wrongPassword, unknownEmail]) {
        assert.equal(response.headers.getSetCookie().length, 0);
      }
    });
  });

  describe("staff auth — public signup is disabled", () => {
    it("rejects a direct HTTP signup attempt", async () => {
      // Not merely "there is no signup form": the endpoint itself refuses.
      const response = await post("/sign-up/email", {
        email: email("intruder"),
        password: PASSWORD,
        name: "Intruder",
      });

      assert.ok(
        response.status >= 400,
        `signup must be refused, got ${response.status}`,
      );

      const { rows } = await pool.query(
        'SELECT count(*)::int AS n FROM "user" WHERE "email" = $1',
        [email("intruder")],
      );
      assert.equal(rows[0].n, 0, "no account may be created");
    });
  });

  describe("staff auth — origin checking", () => {
    it("rejects sign-in from an untrusted origin", async () => {
      await createAccount("origin");
      const response = await post(
        "/sign-in/email",
        { email: email("origin"), password: PASSWORD },
        { origin: "https://evil.example.com" },
      );

      assert.ok(
        response.status >= 400,
        `untrusted origin must be refused, got ${response.status}`,
      );
      assert.equal(response.headers.getSetCookie().length, 0);
    });

    it("rejects sign-out from an untrusted origin", async () => {
      await createAccount("origin-out");
      const cookie = await signIn("origin-out");

      const response = await post(
        "/sign-out",
        {},
        { cookie, origin: "https://evil.example.com" },
      );
      assert.ok(response.status >= 400, "untrusted origin must be refused");

      // The session must survive a rejected cross-site sign-out.
      const session = await auth.api.getSession({
        headers: new Headers({ Cookie: cookie }),
      });
      assert.ok(session, "a rejected request must not revoke the session");
    });
  });

  describe("staff auth — HTTP throttling", () => {
    it("throttles repeated sign-in attempts through the real handler", async () => {
      await createAccount("throttle");

      // Through the REAL handler of an instance carrying the production rule
      // (5 per 60s). Attempts beyond it must be refused with 429 rather than
      // merely failing authentication.
      const statuses: number[] = [];
      for (let attempt = 0; attempt < 9; attempt += 1) {
        const response = await createStaffAuthHandler(throttleAuth)(
          new Request(`${BASE_URL}/api/auth/sign-in/email`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: BASE_URL },
            body: JSON.stringify({
              email: email("throttle"),
              password: "wrong-password-on-purpose",
            }),
          }),
        );
        statuses.push(response.status);
      }

      assert.ok(
        statuses.includes(429),
        `expected a 429 among ${statuses.join(",")}`,
      );
      // And it is throttling, not a credential answer: the last attempts are
      // refused without reaching password verification.
      assert.equal(statuses[statuses.length - 1], 429);
    });

    it("stores rate-limit state in the database", async () => {
      const { rows } = await pool.query(
        'SELECT count(*)::int AS n FROM "rateLimit"',
      );
      // The throttling test above must have produced at least one row, which
      // is what makes limits survive a restart rather than resetting.
      assert.ok(rows[0].n > 0, "rate limiting must be database-backed");
    });
  });

  describe("staff auth — fixed 12-hour expiry", () => {
    it("does not extend expiry when the session is read repeatedly", async () => {
      const userId = await createAccount("expiry");
      const cookie = await signIn("expiry");

      const initial = await pool.query<{ expiresAt: Date }>(
        'SELECT "expiresAt" FROM "session" WHERE "userId" = $1',
        [userId],
      );
      const before = initial.rows[0].expiresAt.getTime();

      // Roughly 12 hours from login, within a generous tolerance.
      const expected = Date.now() + STAFF_SESSION_SECONDS * 1000;
      assert.ok(
        Math.abs(before - expected) < 5 * 60 * 1000,
        "expiry should be ~12 hours from login",
      );

      // Read it several times. With `disableSessionRefresh` the expiry must
      // not move — otherwise a tab left open would renew indefinitely.
      for (let read = 0; read < 3; read += 1) {
        const session = await auth.api.getSession({
          headers: new Headers({ Cookie: cookie }),
        });
        assert.ok(session, "the session should still be valid");
      }
      await get("/get-session", cookie);

      const after = await pool.query<{ expiresAt: Date }>(
        'SELECT "expiresAt" FROM "session" WHERE "userId" = $1',
        [userId],
      );
      assert.equal(
        after.rows[0].expiresAt.getTime(),
        before,
        "repeated reads must not extend the session",
      );
    });
  });

  describe("staff auth — authorization through the real helpers", () => {
    it("denies an authenticated account with no membership", async () => {
      await createAccount("nomember");
      const cookie = await signIn("nomember");

      const access = await requireRestaurantAccess("ariia", depsFor(cookie));
      assert.equal(access.ok, false);
      if (access.ok) return;
      assert.equal(access.denial.reason, "forbidden");

      const context = await resolveStaffContext(depsFor(cookie));
      assert.equal(context.ok, true);
      if (!context.ok) return;
      assert.deepEqual(context.value.restaurants, []);
    });

    it("allows a member and lists only their restaurant", async () => {
      const userId = await createAccount("member");
      await grant(userId, "rst_ariia");
      const cookie = await signIn("member");

      const access = await requireRestaurantAccess("ariia", depsFor(cookie));
      assert.equal(access.ok, true);

      const context = await resolveStaffContext(depsFor(cookie));
      assert.equal(context.ok, true);
      if (!context.ok) return;
      assert.deepEqual(
        context.value.restaurants.map((r) => r.slug),
        ["ariia"],
      );
    });

    it("denies a membership in a different restaurant", async () => {
      const userId = await createAccount("crossrest");
      // A membership row naming a restaurant that is not Ariia.
      await grant(userId, `rst_it_${RUN}_other`);
      const cookie = await signIn("crossrest");

      const access = await requireRestaurantAccess("ariia", depsFor(cookie));
      assert.equal(access.ok, false);
      if (access.ok) return;
      assert.equal(access.denial.reason, "forbidden");

      await pool.query(
        "DELETE FROM staff_membership WHERE restaurant_id = $1",
        [`rst_it_${RUN}_other`],
      );
    });

    it("denies without a session even though the slug is valid", async () => {
      const access = await requireRestaurantAccess("ariia", depsFor(undefined));
      assert.equal(access.ok, false);
      if (access.ok) return;
      assert.equal(access.denial.reason, "unauthenticated");
    });

    it("takes membership removal into account on the next request", async () => {
      const userId = await createAccount("removal");
      await grant(userId, "rst_ariia");
      const cookie = await signIn("removal");

      assert.equal(
        (await requireRestaurantAccess("ariia", depsFor(cookie))).ok,
        true,
      );

      await pool.query(
        "DELETE FROM staff_membership WHERE user_id = $1 AND restaurant_id = $2",
        [userId, "rst_ariia"],
      );

      // The SAME session, immediately after removal. With no cookie cache and
      // no cross-request permission caching, the very next request is denied.
      const after = await requireRestaurantAccess("ariia", depsFor(cookie));
      assert.equal(after.ok, false);
      if (after.ok) return;
      assert.equal(after.denial.reason, "forbidden");
    });
  });


  describe("staff auth — forged forwarded-IP headers cannot defeat throttling", () => {
    /**
     * This is the regression guard for a measured bypass, not a hypothetical.
     *
     * Better Auth keys rate limits on the client IP and reads it from
     * forwarded headers by DEFAULT. Under that default, a client rotating a
     * forged `X-Forwarded-For` got a fresh bucket on every request and all
     * eight sign-in attempts came back 401 — throttling never fired. The
     * production config therefore sets `ipAddress.ipAddressHeaders: []`.
     *
     * Both instances below carry a deliberately tiny sign-in allowance so the
     * limit is reached quickly and the two configurations can be compared
     * directly.
     */
    const TIGHT = { window: 60, max: 3 };

    /**
     * Forged source addresses, made RUN-UNIQUE on purpose.
     *
     * Rate-limit state is database-backed and keyed by (path, ip), and rows
     * are not cleaned up — they simply age out of their window. Reusing fixed
     * addresses meant a second run inside 60 seconds found those buckets
     * already spent and saw a 429 from its own previous run, which looked
     * like the bypass had been closed. Deriving the octets from RUN gives
     * each run fresh buckets.
     */
    const OCTET_A = parseInt(RUN.slice(0, 2), 16) % 254;
    const OCTET_B = parseInt(RUN.slice(2, 4), 16) % 254;
    const forgedIp = (index: number) =>
      `198.51.${OCTET_A}.${(OCTET_B + index) % 254}`;

    function strictOptions(trustHeaders: boolean): BetterAuthOptions {
      const base = options(false, TIGHT);
      return {
        ...base,
        rateLimit: {
          ...(base.rateLimit ?? {}),
          // The GLOBAL rule is relaxed so only the sign-in rule above is
          // under test. Without this, the rest of the suite's traffic
          // eventually trips the default 100-per-10s limit and these tests
          // would measure that instead of per-IP keying.
          window: 60,
          max: 100_000,
          customRules: { "/sign-in/email": TIGHT },
        },
        advanced: {
          ...base.advanced,
          // The production setting is the empty list; `true` here reproduces
          // the library default that was measured to be bypassable.
          ipAddress: trustHeaders ? {} : { ipAddressHeaders: [] },
        },
      };
    }

    async function attempt(
      handle: (request: Request) => Promise<Response>,
      forwardedFor: string | null,
    ): Promise<number> {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        Origin: BASE_URL,
      };
      if (forwardedFor) headers["X-Forwarded-For"] = forwardedFor;
      const response = await handle(
        new Request(`${BASE_URL}/api/auth/sign-in/email`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            email: email(`ipguard-${randomUUID().slice(0, 6)}`),
            password: "wrong-password-on-purpose",
          }),
        }),
      );
      return response.status;
    }

    it("throttles even when every request forges a different X-Forwarded-For", async () => {
      const handle = createStaffAuthHandler(betterAuth(strictOptions(false)));
      const statuses: number[] = [];
      for (let i = 0; i < 8; i += 1) {
        statuses.push(await attempt(handle, forgedIp(i)));
      }
      assert.ok(
        statuses.includes(429),
        `a rotating forged header must not grant a fresh bucket; got ${statuses.join(",")}`,
      );
    });

    it("throttles when no forwarded header is present at all", async () => {
      const handle = createStaffAuthHandler(betterAuth(strictOptions(false)));
      const statuses: number[] = [];
      for (let i = 0; i < 8; i += 1) {
        statuses.push(await attempt(handle, null));
      }
      assert.ok(
        statuses.includes(429),
        `a missing header must still be throttled; got ${statuses.join(",")}`,
      );
    });

    it("documents that trusting the header IS bypassable, which is why we do not", async () => {
      // Pins the measured library default. If a future version stopped
      // honouring an untrusted forwarded header, this fails and the
      // trade-off in `options.ts` can be revisited.
      const handle = createStaffAuthHandler(betterAuth(strictOptions(true)));
      const statuses: number[] = [];
      for (let i = 0; i < 8; i += 1) {
        statuses.push(await attempt(handle, forgedIp(i)));
      }
      assert.ok(
        !statuses.includes(429),
        `expected the default to be bypassable by rotation; got ${statuses.join(",")}`,
      );
    });
  });

  describe("staff auth — schema matches the pinned library", () => {
    it("requires no further tables or columns for better-auth 1.7.12", async () => {
      // The schema in migration 002 was generated by @better-auth/cli 1.4.21,
      // which bundles its OWN better-auth 1.4.21 rather than using the
      // project's 1.7.12 — so "the CLI generated it" is not evidence that it
      // fits the pinned library. This asks the PINNED library itself, through
      // its own migration planner, and is the actual evidence.
      //
      // It is a permanent test rather than a one-off check so that upgrading
      // better-auth fails here instead of drifting silently.
      const { getMigrations } = await import("better-auth/db/migration");
      const plan = await getMigrations({
        ...options(false, { window: 60, max: 100 }),
        database: pool,
      });

      assert.deepEqual(
        plan.toBeCreated?.map((entry) => entry.table) ?? [],
        [],
        "no table may be missing",
      );
      assert.deepEqual(
        plan.toBeAdded?.map((entry) => entry.table) ?? [],
        [],
        "no column may be missing",
      );
    });
  });


  describe("staff login form — credentials can never reach a URL", () => {
    /**
     * The regression guard for a real leak: the login form had no `method`,
     * so HTML's GET default applied whenever hydration had not run, and the
     * browser put `?email=…&password=…` in the URL, history and logs.
     *
     * These assert the properties that make that impossible, against the
     * rendered page source and the real route — not against a mock.
     */

    it("the rendered form is method=post with a server action", async () => {
      const { readFile } = await import("node:fs/promises");
      const source = await readFile(
        "src/app/staff/(public)/login/page.tsx",
        "utf8",
      );

      assert.match(source, /method="post"/, "the form must be POST");
      assert.match(
        source,
        /action="\/api\/staff\/login"/,
        "the form must post to a real server endpoint",
      );
      // No client handler to depend on: a GET submission is structurally
      // impossible rather than prevented by JavaScript that may not run.
      // Scoped to a real JSX attribute: the file's comments discuss the old
      // onSubmit on purpose, and matching prose would be a false failure.
      assert.ok(
        !/onSubmit=\{/.test(source),
        "no onSubmit handler — the fix removes the hydration dependency",
      );
      assert.ok(
        !source.includes('"use client"'),
        "the login page must render on the server",
      );
    });

    it("accepts form-encoded POST and redirects without credentials", async () => {
      const body = new URLSearchParams({
        email: email("formpost"),
        password: "deliberately-wrong-password",
      });
      // The exact function `src/app/api/staff/login/route.ts` calls.
      const response = await handleStaffLogin(
        new Request(`${BASE_URL}/api/staff/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Origin: BASE_URL,
          },
          body,
        }),
        auth,
      );

      // A redirect the browser follows with GET, so refreshing cannot re-post.
      assert.equal(response.status, 303);
      const location = response.headers.get("Location") ?? "";

      // The whole point: no credential of any kind in the redirect target.
      assert.ok(!location.includes("password"), location);
      assert.ok(!location.includes("@"), `no email in ${location}`);
      assert.ok(!location.includes("deliberately-wrong"), location);
      // Only a generic code.
      assert.match(location, /\/staff\/login\?error=(invalid|throttled|failed)$/);
      assert.equal(response.headers.get("Cache-Control"), "no-store");
    });

    it("no staff route exports a GET handler", async () => {
      // If a GET existed, a native GET submission would have somewhere to
      // land — and for the acknowledge route, a link or a prefetch could
      // perform a staff write. Asserted on source because importing the
      // routes pulls `server-only`, which does not resolve outside Next's
      // bundler.
      const { readFile } = await import("node:fs/promises");
      for (const file of [
        "src/app/api/staff/login/route.ts",
        "src/app/api/staff/logout/route.ts",
        "src/app/api/staff/orders/acknowledge/route.ts",
      ]) {
        const source = await readFile(file, "utf8");
        assert.ok(
          !/export async function GET|export const GET|export function GET/.test(
            source,
          ),
          `${file} must not export GET`,
        );
        assert.match(source, /export async function POST/, file);
      }
    });

    it("the login page itself ignores an unknown error code rather than reflecting it", async () => {
      const { readFile } = await import("node:fs/promises");
      const source = await readFile(
        "src/app/staff/(public)/login/page.tsx",
        "utf8",
      );
      // The query string must not become arbitrary rendered text.
      assert.match(source, /error in MESSAGES/);
    });

    it("signs in through the form handler and revokes on form sign-out", async () => {
      // End to end through the shared handlers the routes call: a real
      // credential-free redirect in, a real server-side revocation out.
      await createAccount("formflow");

      const signedIn = await handleStaffLogin(
        new Request(`${BASE_URL}/api/staff/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Origin: BASE_URL,
          },
          body: new URLSearchParams({
            email: email("formflow"),
            password: PASSWORD,
          }),
        }),
        auth,
      );

      assert.equal(signedIn.status, 303);
      assert.match(signedIn.headers.get("Location") ?? "", /\/staff$/);
      const cookies = signedIn.headers.getSetCookie();
      assert.ok(cookies.length > 0, "the session cookie must be set");
      const cookie = cookies.map((entry) => entry.split(";")[0]).join("; ");

      // The cookie works.
      const session = await auth.api.getSession({
        headers: new Headers({ Cookie: cookie }),
      });
      assert.ok(session, "the issued cookie should authenticate");

      const signedOut = await handleStaffLogout(
        new Request(`${BASE_URL}/api/staff/logout`, {
          method: "POST",
          headers: { Origin: BASE_URL, Cookie: cookie },
        }),
        auth,
      );
      assert.equal(signedOut.status, 303);
      assert.match(signedOut.headers.get("Location") ?? "", /\/staff\/login$/);

      // Revoked server-side, so the same cookie is now worthless.
      const after = await auth.api.getSession({
        headers: new Headers({ Cookie: cookie }),
      });
      assert.equal(after, null);
    });
  });


  describe("staff order inbox — authorization to query, end to end", () => {
    /**
     * The whole path the page takes, not isolated helpers: a real session,
     * the real `requireRestaurantAccess`, and only then a real SQL read
     * scoped to the resolved restaurant id.
     *
     * Fixtures live in the test database under a run-unique restaurant id and
     * a run-unique email domain, and cleanup removes exactly those. No
     * development order is touched.
     */
    const INBOX_RESTAURANT = `rst_inbox_${RUN}`;
    const OTHER_RESTAURANT = `rst_other_${RUN}`;
    /** Its own tenant, so other tests' fixtures cannot perturb page order. */
    const PAGING_RESTAURANT = `rst_paging_${RUN}`;
    /** Its own tenant too, so corrupted fixtures cannot affect other tests. */
    const MALFORMED_RESTAURANT = `rst_bad_${RUN}`;

    /**
     * Removes exactly this run's rows. Every tenant id this suite writes to is
     * listed — a missing one silently accumulates rows across runs, which is
     * how this hook came to be rewritten after a careless edit dropped it.
     */
    after(async () => {
      const owned = [
        INBOX_RESTAURANT,
        OTHER_RESTAURANT,
        PAGING_RESTAURANT,
        MALFORMED_RESTAURANT,
      ];
      await pool.query("DELETE FROM orders WHERE restaurant_id = ANY($1)", [owned]);
      await pool.query(
        "DELETE FROM staff_membership WHERE restaurant_id = ANY($1)",
        [owned],
      );
      // The real tenant is shared with other suites, so rows seeded there are
      // matched by this suite's own key prefix instead of by restaurant.
      await pool.query("DELETE FROM orders WHERE idempotency_key LIKE $1", [
        `inbox-${RUN}-%`,
      ]);
    });

    /** Inserts one stored order directly, so timestamps can be controlled.
     *  Fixtures stay representative of a real accepted order: a non-empty
     *  table code, an integer subtotal, and at least one complete line. */
    async function seedOrder(options: {
      restaurantId: string;
      acceptedAt: number;
      orderId?: string;
      tableCode?: string;
      subtotal?: number;
      lines?: unknown[];
    }): Promise<string> {
      const orderId = options.orderId ?? `ord_${randomUUID()}`;
      const snapshot = {
        restaurantId: options.restaurantId,
        restaurantSlug: "seed",
        currency: "KZT",
        table: { tableCode: options.tableCode ?? "7", startedAt: 1 },
        lines: options.lines ?? [
          {
            key: "internal-identity-string",
            itemId: "tea",
            quantity: 1,
            selectedModifiers: [],
            unitPrice: 1000,
            lineTotal: 1000,
          },
        ],
        subtotal: options.subtotal ?? 1000,
        orderId,
        acceptedAt: options.acceptedAt,
      };
      await pool.query(
        `INSERT INTO orders (
           restaurant_id, idempotency_key, fingerprint, fingerprint_version,
           order_id, accepted_at, order_snapshot, response_payload
         ) VALUES ($1, $2, 'ofp1:seed', 1, $3, $4, $5::jsonb, $6::jsonb)`,
        [
          options.restaurantId,
          `inbox-${RUN}-${orderId}`,
          orderId,
          options.acceptedAt,
          JSON.stringify(snapshot),
          JSON.stringify({ ok: true, order: snapshot }),
        ],
      );
      return orderId;
    }

    /**
     * Drives the SHIPPED orchestration — the same `loadStaffOrderInbox` the
     * page calls — rather than a copy of the sequence. `fetchPage` is wrapped
     * in a counter so a denial can be proven to perform ZERO order reads,
     * which a test that merely discarded the result could not show.
     *
     * The access dependency is the real `requireRestaurantAccess` over real
     * sessions and real membership rows. A test-tenant resolver is injected
     * so two restaurants can be isolated without touching the production
     * registry.
     */
    let orderReads = 0;
    /** Counted apart from page reads, so each can be proven zero on denial. */
    let countReads = 0;
    let lastRestaurantIdQueried: string | null = null;

    /** Registry containing Ariia plus this run's two test tenants. */
    const TEST_TENANTS: Restaurant[] = [
      { id: INBOX_RESTAURANT, slug: `inbox-${RUN}`, name: "Inbox Test" } as unknown as Restaurant,
      { id: OTHER_RESTAURANT, slug: `other-${RUN}`, name: "Other Test" } as unknown as Restaurant,
    ];

    async function resolveTestTenantBySlug(slug: string): Promise<Restaurant | null> {
      return TEST_TENANTS.find((t) => t.slug === slug) ?? (await resolveTenant(slug));
    }
    async function resolveTestTenantById(id: string): Promise<Restaurant | null> {
      return TEST_TENANTS.find((t) => t.id === id) ?? (await resolveTenantById(id));
    }

    function inboxDeps(
      cookie: string | undefined,
      failRead = false,
      options: { failCount?: boolean; pageSize?: number } = {},
    ) {
      const { failCount = false, pageSize = STAFF_ORDER_PAGE_SIZE } = options;
      return {
        access: (slug: string) =>
          requireRestaurantAccess(slug, {
            ...depsFor(cookie),
            resolveRestaurantBySlug: resolveTestTenantBySlug,
            resolveRestaurantById: resolveTestTenantById,
          }),
        fetchPage: async (
          restaurantId: string,
          cursor: StaffOrderCursor | null,
          filter: StaffOrderFilter,
        ) => {
          orderReads += 1;
          lastRestaurantIdQueried = restaurantId;
          if (failRead) throw new OrderStoreError("simulated outage");
          return fetchStaffOrderPage(
            pool,
            restaurantId,
            cursor,
            pageSize,
            filter,
          );
        },
        // Counted separately, so a denial can be proven to perform zero of
        // these too — not just zero page reads.
        countUnacknowledged: async (restaurantId: string) => {
          countReads += 1;
          if (failCount) throw new OrderStoreError("simulated count outage");
          return countUnacknowledgedOrders(pool, restaurantId);
        },
      };
    }

    it("performs ZERO order reads for an unauthenticated request", async () => {
      orderReads = 0;
      countReads = 0;
      const result = await loadStaffOrderInbox("ariia", {}, inboxDeps(undefined));

      assert.equal(result.kind, "denied");
      if (result.kind !== "denied") return;
      assert.equal(result.denial.reason, "unauthenticated");
      assert.equal(orderReads, 0, "no order read may happen before access passes");
      assert.equal(countReads, 0, "and no unviewed count either");
    });

    it("performs ZERO order reads for a forbidden request", async () => {
      const userId = await createAccount("inbox-forbidden");
      await grant(userId, INBOX_RESTAURANT);
      const cookie = await signIn("inbox-forbidden");

      orderReads = 0;
      countReads = 0;
      // Valid session and a resolvable slug, but no membership in Ariia.
      const result = await loadStaffOrderInbox("ariia", {}, inboxDeps(cookie));

      assert.equal(result.kind, "denied");
      if (result.kind !== "denied") return;
      assert.equal(result.denial.reason, "forbidden");
      assert.equal(orderReads, 0, "a forbidden request must read nothing");
      assert.equal(countReads, 0, "including the unviewed count");
    });

    it("performs ZERO order reads when the access check itself fails", async () => {
      const cookie = await (async () => {
        const userId = await createAccount("inbox-accessfail");
        await grant(userId, INBOX_RESTAURANT);
        return signIn("inbox-accessfail");
      })();

      orderReads = 0;
      const result = await loadStaffOrderInbox(`inbox-${RUN}`, {}, {
        access: (slug) =>
          requireRestaurantAccess(slug, {
            ...depsFor(cookie),
            resolveRestaurantBySlug: resolveTestTenantBySlug,
            resolveRestaurantById: resolveTestTenantById,
            // The membership lookup throws, as an unreachable database would.
            memberships: {
              listRestaurantIds: async () => {
                throw new OrderStoreError("membership lookup failed");
              },
              hasMembership: async () => {
                throw new OrderStoreError("membership lookup failed");
              },
            },
          }),
        fetchPage: async (restaurantId, cursor) => {
          orderReads += 1;
          return fetchStaffOrderPage(pool, restaurantId, cursor);
        },
        countUnacknowledged: async (restaurantId) => {
          countReads += 1;
          return countUnacknowledgedOrders(pool, restaurantId);
        },
      });

      assert.equal(result.kind, "denied");
      if (result.kind !== "denied") return;
      // Fails closed and distinctly — never an empty inbox, and never
      // confused with a genuinely absent membership.
      assert.equal(result.denial.reason, "unavailable");
      assert.equal(orderReads, 0, "a failed check must read nothing");
    });

    it("passes the authorized, server-resolved restaurant id to the query", async () => {
      const userId = await createAccount("inbox-resolved");
      await grant(userId, INBOX_RESTAURANT);
      const cookie = await signIn("inbox-resolved");

      orderReads = 0;
      lastRestaurantIdQueried = null;
      // The SLUG goes in; the resolved ID must be what reaches the query.
      const result = await loadStaffOrderInbox(
        `inbox-${RUN}`,
        {},
        inboxDeps(cookie),
      );

      assert.equal(result.kind, "page");
      assert.equal(orderReads, 1);
      assert.equal(lastRestaurantIdQueried, INBOX_RESTAURANT);
      assert.notEqual(lastRestaurantIdQueried, `inbox-${RUN}`, "never the slug");
    });

    it("isolates two restaurants through this same production path", async () => {
      const userA = await createAccount("inbox-tenant-a");
      await grant(userA, INBOX_RESTAURANT);
      const cookieA = await signIn("inbox-tenant-a");

      const userB = await createAccount("inbox-tenant-b");
      await grant(userB, OTHER_RESTAURANT);
      const cookieB = await signIn("inbox-tenant-b");

      const mine = await seedOrder({
        restaurantId: INBOX_RESTAURANT,
        acceptedAt: 1_793_500_000_000,
        tableCode: "11",
      });
      const theirs = await seedOrder({
        restaurantId: OTHER_RESTAURANT,
        acceptedAt: 1_793_500_000_001,
        tableCode: "99",
      });

      const a = await loadStaffOrderInbox(`inbox-${RUN}`, {}, inboxDeps(cookieA));
      const b = await loadStaffOrderInbox(`other-${RUN}`, {}, inboxDeps(cookieB));

      assert.equal(a.kind, "page");
      assert.equal(b.kind, "page");
      if (a.kind !== "page" || b.kind !== "page") return;

      const aIds = a.orders.map((o) => o.orderId);
      const bIds = b.orders.map((o) => o.orderId);
      assert.ok(aIds.includes(mine), "A sees its own order");
      assert.ok(!aIds.includes(theirs), "A must not see B's order");
      assert.ok(bIds.includes(theirs), "B sees its own order");
      assert.ok(!bIds.includes(mine), "B must not see A's order");

      // And crossing over is refused outright, with no read.
      orderReads = 0;
      const crossed = await loadStaffOrderInbox(
        `other-${RUN}`,
        {},
        inboxDeps(cookieA),
      );
      assert.equal(crossed.kind, "denied");
      assert.equal(orderReads, 0);
    });

    it("denies the next read with the same session after membership removal", async () => {
      const userId = await createAccount("inbox-revoke");
      await grant(userId, INBOX_RESTAURANT);
      const cookie = await signIn("inbox-revoke");

      const allowed = await loadStaffOrderInbox(
        `inbox-${RUN}`,
        {},
        inboxDeps(cookie),
      );
      assert.equal(allowed.kind, "page");

      await pool.query(
        "DELETE FROM staff_membership WHERE user_id = $1 AND restaurant_id = $2",
        [userId, INBOX_RESTAURANT],
      );

      orderReads = 0;
      // Same session, next request.
      const denied = await loadStaffOrderInbox(
        `inbox-${RUN}`,
        {},
        inboxDeps(cookie),
      );
      assert.equal(denied.kind, "denied");
      if (denied.kind !== "denied") return;
      assert.equal(denied.denial.reason, "forbidden");
      assert.equal(orderReads, 0, "a revoked member must read nothing");
    });

    it("returns `unavailable` — never an empty page — when the read fails", async () => {
      const userId = await createAccount("inbox-readfail");
      await grant(userId, INBOX_RESTAURANT);
      const cookie = await signIn("inbox-readfail");

      const result = await loadStaffOrderInbox(
        `inbox-${RUN}`,
        {},
        inboxDeps(cookie, true),
      );

      // The distinction that matters: an outage is its own outcome, so the
      // page can say "unavailable" rather than rendering zero cards.
      assert.equal(result.kind, "unavailable");
      assert.ok(!("orders" in result), "no order list may be returned");
    });

    it("renders the newest page for a malformed cursor through the real path", async () => {
      const userId = await createAccount("inbox-badcursor");
      await grant(userId, INBOX_RESTAURANT);
      const cookie = await signIn("inbox-badcursor");

      for (const bad of ["garbage", "1.2.3", "abc.ord_x", "'; DROP TABLE orders;--"]) {
        const result = await loadStaffOrderInbox(
          `inbox-${RUN}`,
          { after: bad },
          inboxDeps(cookie),
        );
        assert.equal(result.kind, "page", `cursor ${bad} must not fail`);
        if (result.kind !== "page") continue;
        assert.equal(result.paged, false, "a rejected cursor is the newest page");
      }
      const still = await pool.query("SELECT count(*)::int n FROM orders");
      assert.ok(still.rows[0].n >= 0);
    });

    it("returns snapshot values verbatim, not recomputed ones", async () => {
      const orderId = await seedOrder({
        restaurantId: INBOX_RESTAURANT,
        acceptedAt: 1_793_000_100_000,
        tableCode: "A-3",
        subtotal: 7777,
        lines: [
          {
            key: "internal-identity-string",
            itemId: "tea",
            quantity: 3,
            selectedModifiers: [{ groupId: "size", optionIds: ["large"] }],
            comment: "line one\nline two",
            // Deliberately NOT the current menu price.
            unitPrice: 999,
            lineTotal: 2997,
          },
        ],
      });

      const page = await fetchStaffOrderPage(pool, INBOX_RESTAURANT, null);
      const order = page.orders.find((candidate) => candidate.orderId === orderId);
      assert.ok(order);
      assert.equal(order.tableCode, "A-3");
      assert.equal(order.subtotal, 7777);
      assert.equal(order.acceptedAt, 1_793_000_100_000);
      assert.equal(order.reference, shortOrderReference(orderId));

      const line = order.lines[0];
      assert.equal(line.quantity, 3);
      assert.equal(line.unitPrice, 999, "the stored price, never a menu price");
      assert.equal(line.lineTotal, 2997);
      // Newlines survive the round trip, so the UI can preserve them.
      assert.equal(line.comment, "line one\nline two");
      assert.deepEqual(line.selectedModifiers, [
        { groupId: "size", optionIds: ["large"] },
      ]);
    });

    it("excludes idempotency keys, fingerprints and internal metadata", async () => {
      await seedOrder({
        restaurantId: INBOX_RESTAURANT,
        acceptedAt: 1_793_000_200_000,
        lines: [
          {
            key: "internal-identity-string",
            itemId: "tea",
            quantity: 1,
            selectedModifiers: [],
            unitPrice: 1,
            lineTotal: 1,
          },
        ],
      });

      const page = await fetchStaffOrderPage(pool, INBOX_RESTAURANT, null);
      const serialized = JSON.stringify(page.orders);

      for (const leak of [
        `inbox-${RUN}`, // the idempotency key
        "ofp1:seed", // the fingerprint
        "fingerprint",
        "idempotency",
        "internal-identity-string", // the stored line key
        "response_payload",
        "restaurantId",
        "token",
      ]) {
        assert.ok(!serialized.includes(leak), `${leak} must not appear`);
      }
    });

    it("orders deterministically when timestamps tie", async () => {
      const tie = 1_793_000_300_000;
      // Same millisecond: without order_id as a tiebreaker the order would be
      // undefined and pagination could skip or repeat a row.
      const a = await seedOrder({ restaurantId: INBOX_RESTAURANT, acceptedAt: tie });
      const b = await seedOrder({ restaurantId: INBOX_RESTAURANT, acceptedAt: tie });
      const expected = [a, b].sort().reverse(); // order_id DESC

      for (let run = 0; run < 3; run += 1) {
        const page = await fetchStaffOrderPage(pool, INBOX_RESTAURANT, null, 50);
        const tied = page.orders
          .filter((order) => order.acceptedAt === tie)
          .map((order) => order.orderId);
        assert.deepEqual(tied, expected, "tie order must be stable across reads");
      }
    });

    it("pages without skipping or repeating, even when a newer order arrives", async () => {
      const base = 1_793_100_000_000;
      const seeded: string[] = [];
      for (let i = 0; i < 5; i += 1) {
        seeded.push(
          await seedOrder({
            restaurantId: PAGING_RESTAURANT,
            acceptedAt: base + i,
          }),
        );
      }
      const newestFirst = [...seeded].reverse();

      const first = await fetchStaffOrderPage(pool, PAGING_RESTAURANT, null, 2);
      assert.deepEqual(
        first.orders.map((o) => o.orderId),
        newestFirst.slice(0, 2),
      );
      assert.ok(first.nextCursor, "a next page must be reported");

      // A NEW order arrives between pages — the keyset cursor is anchored to
      // a row, so it cannot shift the next page the way OFFSET would.
      await seedOrder({
        restaurantId: PAGING_RESTAURANT,
        acceptedAt: base + 100,
      });

      const second = await fetchStaffOrderPage(
        pool,
        PAGING_RESTAURANT,
        first.nextCursor,
        2,
      );
      assert.deepEqual(
        second.orders.map((o) => o.orderId),
        newestFirst.slice(2, 4),
        "no row skipped and none repeated",
      );
      const seen = new Set([
        ...first.orders.map((o) => o.orderId),
        ...second.orders.map((o) => o.orderId),
      ]);
      assert.equal(seen.size, 4);
    });

    it("reports no next page on the last one", async () => {
      const page = await fetchStaffOrderPage(pool, INBOX_RESTAURANT, null, 1000);
      assert.equal(page.nextCursor, null);
    });

    it("throws on a database failure rather than returning an empty page", async () => {
      // The distinction that matters most: an outage must never look like a
      // quiet service.
      const broken = new Pool({
        connectionString: "postgresql://nobody:nothing@127.0.0.1:1/none",
        connectionTimeoutMillis: 2000,
      });
      broken.on("error", () => {});
      try {
        await assert.rejects(
          () => fetchStaffOrderPage(broken, INBOX_RESTAURANT, null),
          OrderStoreError,
        );
      } finally {
        await broken.end();
      }
    });


    describe("malformed stored orders become the unavailable state", () => {
      /**
       * The behaviour the documentation claimed and the code did not do:
       * `toStaffOrder` used to substitute `[]` for unusable lines and `""`
       * for a missing table code, which would hand a kitchen a blank ticket
       * carrying a plausible-looking total. Every case below must now throw
       * so the inbox renders its unavailable state instead.
       *
       * Fixtures are object-shaped and otherwise valid — a snapshot that is
       * merely not an object was already covered. These are the realistic
       * corruptions: one field wrong in an otherwise plausible row.
       */
      async function seedRawSnapshot(snapshot: unknown): Promise<string> {
        const orderId = `ord_${randomUUID()}`;
        await pool.query(
          `INSERT INTO orders (
             restaurant_id, idempotency_key, fingerprint, fingerprint_version,
             order_id, accepted_at, order_snapshot, response_payload
           ) VALUES ($1, $2, 'ofp1:seed', 1, $3, $4, $5::jsonb, '{}'::jsonb)`,
          [
            MALFORMED_RESTAURANT,
            `inbox-${RUN}-raw-${orderId}`,
            orderId,
            1_794_000_000_000,
            JSON.stringify(snapshot),
          ],
        );
        return orderId;
      }

      const validLine = {
        key: "internal-identity-string",
        itemId: "tea",
        quantity: 2,
        selectedModifiers: [{ groupId: "size", optionIds: ["large"] }],
        unitPrice: 1000,
        lineTotal: 2000,
      };

      function base(overrides: Record<string, unknown> = {}) {
        return {
          restaurantId: MALFORMED_RESTAURANT,
          restaurantSlug: "seed",
          currency: "KZT",
          table: { tableCode: "7", startedAt: 1 },
          lines: [validLine],
          subtotal: 2000,
          ...overrides,
        };
      }

      const cases: Array<[string, Record<string, unknown>]> = [
        ["lines missing entirely", base({ lines: undefined })],
        ["lines not an array", base({ lines: "two teas" })],
        ["lines empty — a real accepted order always has one", base({ lines: [] })],
        ["subtotal missing", base({ subtotal: undefined })],
        ["subtotal not a number", base({ subtotal: "2000" })],
        ["subtotal fractional", base({ subtotal: 20.5 })],
        ["subtotal negative", base({ subtotal: -1 })],
        ["table missing", base({ table: undefined })],
        ["table not an object", base({ table: "7" })],
        ["tableCode empty", base({ table: { tableCode: "", startedAt: 1 } })],
        ["tableCode whitespace only", base({ table: { tableCode: "   ", startedAt: 1 } })],
        ["tableCode not a string", base({ table: { tableCode: 7, startedAt: 1 } })],
        ["line itemId missing", base({ lines: [{ ...validLine, itemId: undefined }] })],
        ["line itemId empty", base({ lines: [{ ...validLine, itemId: "" }] })],
        ["line quantity zero", base({ lines: [{ ...validLine, quantity: 0 }] })],
        ["line quantity fractional", base({ lines: [{ ...validLine, quantity: 1.5 }] })],
        ["line unitPrice missing", base({ lines: [{ ...validLine, unitPrice: undefined }] })],
        ["line lineTotal negative", base({ lines: [{ ...validLine, lineTotal: -1 }] })],
        ["line comment not a string", base({ lines: [{ ...validLine, comment: 5 }] })],
        [
          "selectedModifiers missing",
          base({ lines: [{ ...validLine, selectedModifiers: undefined }] }),
        ],
        [
          "selectedModifiers not an array",
          base({ lines: [{ ...validLine, selectedModifiers: "large" }] }),
        ],
        [
          "a selection without a groupId",
          base({
            lines: [{ ...validLine, selectedModifiers: [{ optionIds: ["large"] }] }],
          }),
        ],
        [
          "optionIds not an array",
          base({
            lines: [
              { ...validLine, selectedModifiers: [{ groupId: "size", optionIds: "large" }] },
            ],
          }),
        ],
        ["one bad line among good ones", base({ lines: [validLine, { ...validLine, quantity: -1 }] })],
      ];

      for (const [label, snapshot] of cases) {
        it(`throws for ${label}`, async () => {
          const orderId = await seedRawSnapshot(snapshot);
          try {
            await assert.rejects(
              () => fetchStaffOrderPage(pool, MALFORMED_RESTAURANT, null),
              OrderStoreError,
              `${label} must not render a partial ticket`,
            );
          } finally {
            await pool.query("DELETE FROM orders WHERE order_id = $1", [orderId]);
          }
        });
      }

      it("accepts a valid order, including legitimate optional fields", async () => {
        // The counterweight: the checks must not reject real orders. A
        // comment is optional and present here; unknown label ids are
        // legitimate history and must pass.
        const orderId = await seedRawSnapshot(
          base({
            lines: [
              { ...validLine, comment: "no onions\nextra hot" },
              {
                key: "k2",
                itemId: "item-that-left-the-menu",
                quantity: 1,
                selectedModifiers: [{ groupId: "gone", optionIds: ["also-gone"] }],
                unitPrice: 500,
                lineTotal: 500,
              },
            ],
            subtotal: 2500,
          }),
        );
        try {
          const page = await fetchStaffOrderPage(pool, MALFORMED_RESTAURANT, null);
          const order = page.orders.find((o) => o.orderId === orderId);
          assert.ok(order, "a valid order must load");
          assert.equal(order.lines.length, 2);
          assert.equal(order.lines[0].comment, "no onions\nextra hot");
          // Unknown ids are NOT revalidated against today's menu.
          assert.equal(order.lines[1].itemId, "item-that-left-the-menu");
          assert.deepEqual(order.lines[1].selectedModifiers, [
            { groupId: "gone", optionIds: ["also-gone"] },
          ]);
          // A line without a comment keeps the field absent, not empty.
          assert.equal("comment" in order.lines[1], false);
        } finally {
          await pool.query("DELETE FROM orders WHERE order_id = $1", [orderId]);
        }
      });

      it("surfaces one bad row as unavailable for the whole page", async () => {
        // Deliberate: a page that silently dropped the corrupted order would
        // hide a real problem, and staff would be short one ticket with no
        // indication why.
        const good = await seedOrder({
          restaurantId: MALFORMED_RESTAURANT,
          acceptedAt: 1_794_000_000_001,
        });
        const bad = await seedRawSnapshot(base({ subtotal: undefined }));
        try {
          await assert.rejects(
            () => fetchStaffOrderPage(pool, MALFORMED_RESTAURANT, null),
            OrderStoreError,
          );
        } finally {
          await pool.query("DELETE FROM orders WHERE order_id = ANY($1)", [
            [good, bad],
          ]);
        }
      });
    });
  });


  describe("snapshot labels — persistence, replay and legacy reads", () => {
    /**
     * Proves the end-to-end property: an order accepted through the real
     * handler keeps the dish and modifier names it was accepted with, even
     * after the menu that produced them changes or loses the dish entirely.
     *
     * The menu is injected per request, so a rename is simulated without
     * touching real tenant data. Prices still come from the stored snapshot
     * in every case.
     */
    const LABEL_RESTAURANT = "rst_ariia";
    const LABEL_KEY_PREFIX = `labels-${RUN}-`;
    /** Own tenant for the malformed-label fixtures, so nothing else is hit. */
    const BAD_LABEL_RESTAURANT = `rst_badlabel_${RUN}`;
    let labelKeySeq = 0;

    function labelKey(): string {
      labelKeySeq += 1;
      return `${LABEL_KEY_PREFIX}${String(labelKeySeq).padStart(6, "0")}`;
    }

    /** A menu with one orderable dish carrying one modifier group. */
    function labelMenu(names: {
      item: string;
      group: string;
      option: string;
    }): MenuData {
      const item = {
        id: "itm_label_probe",
        restaurantId: LABEL_RESTAURANT,
        name: { en: names.item + "-en", ru: names.item, kk: names.item + "-kk" },
        price: 1500,
        isActive: true,
        isAvailable: true,
        modifierGroups: [
          {
            id: "grp",
            name: { en: names.group + "-en", ru: names.group, kk: names.group + "-kk" },
            minSelections: 1,
            maxSelections: 1,
            options: [
              {
                id: "opt",
                name: { en: names.option + "-en", ru: names.option, kk: names.option + "-kk" },
                priceDelta: 0,
              },
            ],
          },
        ],
      } as unknown as MenuItem;
      return {
        sections: [
          { kind: "category", id: "c", category: {} as never, items: [item] },
        ],
      } as MenuData;
    }

    const ORIGINAL = { item: "Чай оригинал", group: "Размер", option: "Большой" };
    const RENAMED = { item: "ПЕРЕИМЕНОВАНО", group: "ИЗМЕНЕНО", option: "ДРУГОЕ" };

    function body(key: string) {
      return {
        restaurantSlug: "ariia",
        idempotencyKey: key,
        table: { tableCode: "7", startedAt: Date.now() },
        expectedSubtotal: 1500,
        lines: [
          {
            itemId: "itm_label_probe",
            quantity: 1,
            selectedModifiers: [{ groupId: "grp", optionIds: ["opt"] }],
          },
        ],
      };
    }

    /**
     * `payload` is passed in rather than rebuilt, because `body()` stamps
     * `startedAt` with the current clock: rebuilding it for a replay would
     * change the request content, change the fingerprint, and correctly earn
     * a 409 — which would look like a replay bug and is not one.
     */
    function submit(
      key: string,
      menu: MenuData,
      payload: unknown = body(key),
    ): Promise<Response> {
      return handleOrderSubmission(
        new Request(`${BASE_URL}/api/orders`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }),
        {
          store: new PostgresOrderStore(pool),
          resolveTenant,
          getMenu: async () => menu,
          now: Date.now,
        },
      );
    }

    after(async () => {
      // Only this suite's rows, matched on its own key prefix.
      await pool.query("DELETE FROM orders WHERE idempotency_key LIKE $1", [
        `${LABEL_KEY_PREFIX}%`,
      ]);
      await pool.query("DELETE FROM orders WHERE restaurant_id = $1", [
        BAD_LABEL_RESTAURANT,
      ]);
    });

    it("persists dish and modifier labels from the validating menu", async () => {
      const key = labelKey();
      const response = await submit(key, labelMenu(ORIGINAL));
      assert.equal(response.status, 201);

      const stored = await new PostgresOrderStore(pool).findByIdempotencyKey(
        LABEL_RESTAURANT,
        key,
      );
      assert.ok(stored);
      const line = stored.order.lines[0];
      assert.ok(line.labels, "labels must be stored");
      assert.equal(line.labels.itemName.ru, "Чай оригинал");
      // Both locales, per the project's LocalizedText rule.
      assert.equal(line.labels.itemName.kk, "Чай оригинал-kk");
      assert.equal(line.labels.itemName.en, "Чай оригинал-en");
      const english = resolveStaffLineLabels(line, new Map(), "en");
      assert.equal(english.itemName, "Чай оригинал-en");
      assert.equal(english.modifiers[0].groupName, "Размер-en");
      assert.equal(english.modifiers[0].options[0].name, "Большой-en");
      assert.equal(english.usedRussianFallback, false);
      assert.equal(line.labels.modifiers[0].groupName.ru, "Размер");
      assert.equal(line.labels.modifiers[0].options[0].optionName.ru, "Большой");
    });

    it("keeps the saved labels after the menu is renamed", async () => {
      const key = labelKey();
      const created = await submit(key, labelMenu(ORIGINAL));
      const createdId = ((await created.json()) as { order: { orderId: string } })
        .order.orderId;

      // The menu changes. The stored order must not. Looked up by THIS test's
      // own order id — a search for "the first order with labels" would pass
      // on another test's row.
      const page = await fetchStaffOrderPage(pool, LABEL_RESTAURANT, null, 100);
      const order = page.orders.find((o) => o.orderId === createdId);
      assert.ok(order, "this test's own order must be found");

      const resolved = resolveStaffLineLabels(
        order.lines[0],
        indexMenuItems(labelMenu(RENAMED)),
        "ru",
      );
      assert.equal(resolved.source, "snapshot");
      assert.equal(resolved.itemName, "Чай оригинал", "the rename must not leak in");
      assert.equal(resolved.modifiers[0].groupName, "Размер");
      assert.equal(resolved.modifiers[0].options[0].name, "Большой");
    });

    it("keeps the saved labels after the dish is removed from the menu", async () => {
      const key = labelKey();
      await submit(key, labelMenu(ORIGINAL));

      const stored = await new PostgresOrderStore(pool).findByIdempotencyKey(
        LABEL_RESTAURANT,
        key,
      );
      assert.ok(stored);

      // An empty menu — the case the previous current-menu-only approach
      // could not read at all.
      const resolved = resolveStaffLineLabels(
        {
          itemId: stored.order.lines[0].itemId,
          selectedModifiers: stored.order.lines[0].selectedModifiers,
          labels: stored.order.lines[0].labels,
        },
        new Map(),
        "ru",
      );
      assert.equal(resolved.itemName, "Чай оригинал");
      assert.equal(resolved.hasUnresolved, false);
    });

    it("replays the ORIGINAL response text and snapshot after a menu rename", async () => {
      const key = labelKey();
      // ONE payload, sent twice — a genuine retry of the same submission.
      const payload = body(key);
      const first = await submit(key, labelMenu(ORIGINAL), payload);
      assert.equal(first.status, 201);
      // Raw text, not parsed JSON: comparing parsed objects would only prove
      // equal VALUES. The stored payload is returned verbatim, so the bodies
      // should match character for character, and that is what is asserted.
      const firstText = await first.text();

      // Same key and same request, but the menu has been renamed since.
      const replay = await submit(key, labelMenu(RENAMED), payload);
      assert.equal(replay.status, 201);
      const replayText = await replay.text();

      assert.equal(
        replayText,
        firstText,
        "a replay must return the stored response text unchanged",
      );

      const firstBody = JSON.parse(firstText) as {
        order: { orderId: string; acceptedAt: number };
      };
      const replayBody = JSON.parse(replayText) as typeof firstBody;
      assert.equal(replayBody.order.orderId, firstBody.order.orderId);
      assert.equal(replayBody.order.acceptedAt, firstBody.order.acceptedAt);
      // The renamed labels must not have leaked into the replay, and no label
      // belongs in the response at all.
      assert.ok(!replayText.includes("ПЕРЕИМЕНОВАНО"));
      assert.ok(!replayText.includes("itemName"));

      // The STORED snapshot still holds the ORIGINAL labels — the rename did
      // not rewrite an accepted order.
      const stored = await new PostgresOrderStore(pool).findByIdempotencyKey(
        LABEL_RESTAURANT,
        key,
      );
      assert.ok(stored);
      assert.equal(stored.order.lines[0].labels?.itemName.ru, "Чай оригинал");
      assert.equal(stored.order.orderId, firstBody.order.orderId);

      // And exactly one row exists for the key.
      const rows = await pool.query(
        "SELECT count(*)::int AS n FROM orders WHERE idempotency_key = $1",
        [key],
      );
      assert.equal(rows.rows[0].n, 1);
    });

    it("captures renamed labels for a NEW order while the old one keeps its own", async () => {
      // The actual demonstration across a menu change, which computing one
      // pure function twice on the same input could never give.
      const oldKey = labelKey();
      const oldResponse = await submit(oldKey, labelMenu(ORIGINAL));
      const oldId = ((await oldResponse.json()) as { order: { orderId: string } })
        .order.orderId;

      // The menu is renamed, then a genuinely NEW submission is accepted.
      const newKey = labelKey();
      const newResponse = await submit(newKey, labelMenu(RENAMED));
      assert.equal(newResponse.status, 201);
      const newId = ((await newResponse.json()) as { order: { orderId: string } })
        .order.orderId;
      assert.notEqual(newId, oldId, "a fresh key must create a second order");

      const store = new PostgresOrderStore(pool);
      const oldStored = await store.findByIdempotencyKey(LABEL_RESTAURANT, oldKey);
      const newStored = await store.findByIdempotencyKey(LABEL_RESTAURANT, newKey);
      assert.ok(oldStored);
      assert.ok(newStored);

      // The pre-rename order keeps the names it was accepted with...
      assert.equal(oldStored.order.lines[0].labels?.itemName.ru, "Чай оригинал");
      // ...and the post-rename order captures the new ones.
      assert.equal(newStored.order.lines[0].labels?.itemName.ru, "ПЕРЕИМЕНОВАНО");
      assert.equal(
        newStored.order.lines[0].labels?.modifiers[0].groupName.ru,
        "ИЗМЕНЕНО",
      );

      // Prices are unaffected by either rename.
      assert.equal(oldStored.order.lines[0].unitPrice, 1500);
      assert.equal(newStored.order.lines[0].unitPrice, 1500);
    });

    it("keeps labels out of the public response while storing them", async () => {
      const key = labelKey();
      const response = await submit(key, labelMenu(ORIGINAL));
      assert.equal(response.status, 201);

      const body = (await response.json()) as {
        ok: boolean;
        order: Record<string, unknown> & { lines: Array<Record<string, unknown>> };
      };

      // The response keeps every pre-existing field...
      assert.equal(body.ok, true);
      for (const field of [
        "orderId",
        "acceptedAt",
        "restaurantId",
        "restaurantSlug",
        "currency",
        "table",
        "lines",
        "subtotal",
      ]) {
        assert.ok(field in body.order, `response must still carry ${field}`);
      }
      assert.deepEqual(Object.keys(body.order.lines[0]).sort(), [
        "key",
        "itemId",
        "lineTotal",
        "quantity",
        "selectedModifiers",
        "unitPrice",
      ].sort());

      // ...and carries no labels anywhere.
      assert.equal(body.order.lines[0].labels, undefined);
      assert.ok(
        !JSON.stringify(body).includes("itemName"),
        "no label field may appear in the response",
      );

      // While the STORED snapshot does have them.
      const stored = await new PostgresOrderStore(pool).findByIdempotencyKey(
        LABEL_RESTAURANT,
        key,
      );
      assert.ok(stored?.order.lines[0].labels, "the snapshot must keep labels");
      assert.equal(stored.order.lines[0].labels.itemName.ru, "Чай оригинал");
      // And the stored response payload is label-free too, so a replay cannot
      // reintroduce them.
      assert.equal(
        JSON.stringify(stored.response).includes("itemName"),
        false,
      );
    });

    it("preserves prices, quantities, comments and totals exactly", async () => {
      const key = labelKey();
      const response = await handleOrderSubmission(
        new Request(`${BASE_URL}/api/orders`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...body(key),
            lines: [
              {
                itemId: "itm_label_probe",
                quantity: 2,
                selectedModifiers: [{ groupId: "grp", optionIds: ["opt"] }],
                comment: "no sugar\nextra hot",
              },
            ],
            expectedSubtotal: 3000,
          }),
        }),
        {
          store: new PostgresOrderStore(pool),
          resolveTenant,
          getMenu: async () => labelMenu(ORIGINAL),
          now: Date.now,
        },
      );
      assert.equal(response.status, 201);
      const orderId = ((await response.json()) as { order: { orderId: string } })
        .order.orderId;

      const page = await fetchStaffOrderPage(pool, LABEL_RESTAURANT, null, 100);
      const order = page.orders.find((o) => o.orderId === orderId);
      assert.ok(order, "this test's own order must be found");
      assert.equal(order.subtotal, 3000);
      assert.equal(order.lines[0].quantity, 2);
      assert.equal(order.lines[0].unitPrice, 1500);
      assert.equal(order.lines[0].lineTotal, 3000);
      assert.equal(order.lines[0].comment, "no sugar\nextra hot");
      assert.equal(order.tableCode, "7");
    });

    it("reads a LEGACY order (no labels) without error", async () => {
      // Seeded with the pre-change snapshot shape: no `labels` anywhere.
      const legacyOrderId = `ord_${randomUUID()}`;
      const legacySnapshot = {
        restaurantId: LABEL_RESTAURANT,
        restaurantSlug: "ariia",
        currency: "KZT",
        table: { tableCode: "3", startedAt: 1 },
        lines: [
          {
            key: "legacy-identity",
            itemId: "itm_label_probe",
            quantity: 1,
            selectedModifiers: [{ groupId: "grp", optionIds: ["opt"] }],
            unitPrice: 1500,
            lineTotal: 1500,
          },
        ],
        subtotal: 1500,
        orderId: legacyOrderId,
        acceptedAt: 1_700_000_000_000,
      };
      await pool.query(
        `INSERT INTO orders (
           restaurant_id, idempotency_key, fingerprint, fingerprint_version,
           order_id, accepted_at, order_snapshot, response_payload
         ) VALUES ($1, $2, 'ofp1:legacy', 1, $3, $4, $5::jsonb, $6::jsonb)`,
        [
          LABEL_RESTAURANT,
          labelKey(),
          legacyOrderId,
          1_700_000_000_000,
          JSON.stringify(legacySnapshot),
          JSON.stringify({ ok: true, order: legacySnapshot }),
        ],
      );

      const page = await fetchStaffOrderPage(pool, LABEL_RESTAURANT, null, 100);
      const legacy = page.orders.find((o) => o.orderId === legacyOrderId);
      assert.ok(legacy, "a legacy order must remain readable");
      assert.equal(legacy.lines[0].labels, undefined, "absence is preserved");
      assert.equal(legacy.subtotal, 1500);

      // It resolves through the current menu and is marked legacy.
      const viaMenu = resolveStaffLineLabels(
        legacy.lines[0],
        indexMenuItems(labelMenu(ORIGINAL)),
        "ru",
      );
      assert.equal(viaMenu.source, "legacy");
      assert.equal(viaMenu.itemName, "Чай оригинал");

      // And with no menu at all it degrades to identifiers, never an error.
      const viaIds = resolveStaffLineLabels(legacy.lines[0], new Map(), "ru");
      assert.equal(viaIds.source, "legacy");
      assert.equal(viaIds.itemName, null);
      assert.equal(viaIds.itemId, "itm_label_probe");
      assert.equal(viaIds.modifiers[0].options[0].optionId, "opt");
    });

    it("rejects malformed label data rather than rendering a partial ticket", async () => {
      const badCases: Array<[string, unknown]> = [
        ["labels not an object", "Чай"],
        ["itemName missing", { modifiers: [] }],
        ["itemName not LocalizedText", { itemName: "Чай", modifiers: [] }],
        ["itemName empty en", { itemName: { ru: "Чай", kk: "Шай", en: "" }, modifiers: [] }],
        ["itemName missing kk", { itemName: { ru: "Чай" }, modifiers: [] }],
        ["itemName empty ru", { itemName: { ru: "", kk: "Шай" }, modifiers: [] }],
        ["modifiers missing", { itemName: { ru: "Чай", kk: "Шай" } }],
        [
          "modifiers not an array",
          { itemName: { ru: "Чай", kk: "Шай" }, modifiers: "none" },
        ],
        [
          "groupName not LocalizedText",
          {
            itemName: { ru: "Чай", kk: "Шай" },
            modifiers: [{ groupId: "grp", groupName: "Размер", options: [] }],
          },
        ],
        [
          "option missing optionName",
          {
            itemName: { ru: "Чай", kk: "Шай" },
            modifiers: [
              {
                groupId: "grp",
                groupName: { ru: "Размер", kk: "Өлшемі" },
                options: [{ optionId: "opt" }],
              },
            ],
          },
        ],
        [
          "groupId empty",
          {
            itemName: { ru: "Чай", kk: "Шай" },
            modifiers: [
              { groupId: "", groupName: { ru: "Р", kk: "Ө" }, options: [] },
            ],
          },
        ],
      ];

      for (const [label, badLabels] of badCases) {
        const orderId = `ord_${randomUUID()}`;
        const snapshot = {
          restaurantId: BAD_LABEL_RESTAURANT,
          restaurantSlug: "seed",
          currency: "KZT",
          table: { tableCode: "7", startedAt: 1 },
          lines: [
            {
              key: "k",
              itemId: "tea",
              quantity: 1,
              selectedModifiers: [],
              unitPrice: 1000,
              lineTotal: 1000,
              labels: badLabels,
            },
          ],
          subtotal: 1000,
          orderId,
          acceptedAt: 1_795_000_000_000,
        };
        await pool.query(
          `INSERT INTO orders (
             restaurant_id, idempotency_key, fingerprint, fingerprint_version,
             order_id, accepted_at, order_snapshot, response_payload
           ) VALUES ($1, $2, 'ofp1:bad', 1, $3, $4, $5::jsonb, '{}'::jsonb)`,
          [
            BAD_LABEL_RESTAURANT,
            `${LABEL_KEY_PREFIX}bad-${orderId}`,
            orderId,
            1_795_000_000_000,
            JSON.stringify(snapshot),
          ],
        );
        try {
          await assert.rejects(
            () => fetchStaffOrderPage(pool, BAD_LABEL_RESTAURANT, null),
            OrderStoreError,
            `${label} must not render a partial ticket`,
          );
        } finally {
          await pool.query("DELETE FROM orders WHERE order_id = $1", [orderId]);
        }
      }
    });
  });

  describe("staff auth — migrations and existing data", () => {
    it("reruns migrations without touching existing rows", async () => {
      const userId = await createAccount("migrate");
      await grant(userId, "rst_ariia");
      const ordersBefore = await pool.query(
        "SELECT count(*)::int AS n FROM orders",
      );

      // Already applied, so this must be a no-op rather than a reset.
      assert.deepEqual(await migrate(pool), []);

      const stillThere = await pool.query(
        "SELECT count(*)::int AS n FROM staff_membership WHERE user_id = $1",
        [userId],
      );
      assert.equal(stillThere.rows[0].n, 1);
      const ordersAfter = await pool.query(
        "SELECT count(*)::int AS n FROM orders",
      );
      assert.equal(ordersAfter.rows[0].n, ordersBefore.rows[0].n);
    });
  });

  describe("staff order acknowledgement — through the shipped handler", () => {
    /**
     * The whole mutation path, not isolated helpers: a real session, the real
     * `requireRestaurantAccess`, the real origin policy, and the real
     * single-statement write against real PostgreSQL.
     *
     * Fixtures live under run-unique restaurant ids and the run-unique email
     * domain, and cleanup removes exactly those. No development order is
     * touched and no database is reset.
     *
     * One deliberate harness difference, as in the inbox suite: the session
     * is read from a cookie closed over by `depsFor`, because `next/headers`
     * is not available outside a Next request. The request objects still
     * carry the cookie, and everything else — origin check, access check,
     * write, redirect — is the shipped code.
     */
    const ACK_RESTAURANT = `rst_ack_${RUN}`;
    const ACK_OTHER = `rst_ackother_${RUN}`;
    /** Orders seeded into the real tenant for the guest-replay check. */
    const ACK_KEY_PREFIX = `ack-${RUN}-`;
    let ackKeySeq = 0;

    function ackKey(): string {
      ackKeySeq += 1;
      return `${ACK_KEY_PREFIX}${String(ackKeySeq).padStart(6, "0")}`;
    }

    after(async () => {
      const owned = [ACK_RESTAURANT, ACK_OTHER];
      // Acknowledgements are removed explicitly as well as by the cascade,
      // so cleanup does not depend on the foreign key to be complete.
      await pool.query(
        `DELETE FROM order_acknowledgement WHERE order_id IN
           (SELECT order_id FROM orders WHERE restaurant_id = ANY($1))`,
        [owned],
      );
      await pool.query("DELETE FROM orders WHERE restaurant_id = ANY($1)", [owned]);
      await pool.query(
        "DELETE FROM staff_membership WHERE restaurant_id = ANY($1)",
        [owned],
      );
      // The real tenant is shared, so rows seeded there are matched by this
      // suite's own key prefix rather than by restaurant.
      await pool.query(
        `DELETE FROM order_acknowledgement WHERE order_id IN
           (SELECT order_id FROM orders WHERE idempotency_key LIKE $1)`,
        [`${ACK_KEY_PREFIX}%`],
      );
      await pool.query("DELETE FROM orders WHERE idempotency_key LIKE $1", [
        `${ACK_KEY_PREFIX}%`,
      ]);
    });

    /** Registry containing Ariia plus this suite's two test tenants. */
    const ACK_TENANTS: Restaurant[] = [
      { id: ACK_RESTAURANT, slug: `ack-${RUN}`, name: "Ack Test" } as unknown as Restaurant,
      { id: ACK_OTHER, slug: `ackother-${RUN}`, name: "Ack Other" } as unknown as Restaurant,
    ];

    async function resolveAckTenantBySlug(slug: string): Promise<Restaurant | null> {
      return ACK_TENANTS.find((t) => t.slug === slug) ?? (await resolveTenant(slug));
    }
    async function resolveAckTenantById(id: string): Promise<Restaurant | null> {
      return ACK_TENANTS.find((t) => t.id === id) ?? (await resolveTenantById(id));
    }

    /** Writes attempted, so a refusal can be proven to attempt none. */
    let ackWrites = 0;

    function ackDeps(cookie: string | undefined, now?: number) {
      return {
        access: (slug: string) =>
          requireRestaurantAccess(slug, {
            ...depsFor(cookie),
            resolveRestaurantBySlug: resolveAckTenantBySlug,
            resolveRestaurantById: resolveAckTenantById,
          }),
        acknowledge: async (input: Parameters<typeof acknowledgeOrder>[1]) => {
          ackWrites += 1;
          return acknowledgeOrder(pool, input);
        },
        trustedOrigins: () => [BASE_URL],
        ...(now === undefined ? {} : { now: () => now }),
      };
    }

    function ackPost(
      fields: Record<string, string>,
      init: { cookie?: string; origin?: string | null } = {},
    ): Request {
      const headers: Record<string, string> = {
        "Content-Type": "application/x-www-form-urlencoded",
      };
      if (init.origin !== null) headers.Origin = init.origin ?? BASE_URL;
      if (init.cookie) headers.Cookie = init.cookie;
      return new Request(`${BASE_URL}/api/staff/orders/acknowledge`, {
        method: "POST",
        headers,
        body: new URLSearchParams(fields).toString(),
      });
    }

    /** Inserts one accepted order directly, so ids can be controlled. */
    async function seedAckOrder(restaurantId: string): Promise<string> {
      const orderId = `ord_${randomUUID()}`;
      const snapshot = {
        restaurantId,
        restaurantSlug: "seed",
        currency: "KZT",
        table: { tableCode: "7", startedAt: 1 },
        lines: [
          {
            key: "internal-identity-string",
            itemId: "tea",
            quantity: 1,
            selectedModifiers: [],
            unitPrice: 1000,
            lineTotal: 1000,
          },
        ],
        subtotal: 1000,
        orderId,
        acceptedAt: 1_794_000_000_000,
      };
      await pool.query(
        `INSERT INTO orders (
           restaurant_id, idempotency_key, fingerprint, fingerprint_version,
           order_id, accepted_at, order_snapshot, response_payload
         ) VALUES ($1, $2, 'ofp1:seed', 1, $3, $4, $5::jsonb, $6::jsonb)`,
        [
          restaurantId,
          `ackseed-${RUN}-${orderId}`,
          orderId,
          snapshot.acceptedAt,
          JSON.stringify(snapshot),
          JSON.stringify({ ok: true, order: snapshot }),
        ],
      );
      return orderId;
    }

    async function ackRows(orderId: string) {
      const { rows } = await pool.query<{
        acknowledged_by_user_id: string | null;
        acknowledged_at: string;
      }>(
        `SELECT acknowledged_by_user_id, acknowledged_at
           FROM order_acknowledgement WHERE order_id = $1`,
        [orderId],
      );
      return rows;
    }

    function locationOf(response: Response): string {
      const raw = response.headers.get("Location");
      assert.ok(raw, "a redirect must carry a Location");
      const url = new URL(raw);
      return `${url.pathname}${url.search}`;
    }

    /** A member of ACK_RESTAURANT, signed in. */
    async function member(label: string): Promise<{ userId: string; cookie: string }> {
      const userId = await createAccount(label);
      await grant(userId, ACK_RESTAURANT);
      return { userId, cookie: await signIn(label) };
    }

    it("records an acknowledgement, and the inbox reads it back", async () => {
      const { userId, cookie } = await member("ack-ok");
      const orderId = await seedAckOrder(ACK_RESTAURANT);

      const response = await handleOrderAcknowledgement(
        ackPost({ restaurant: `ack-${RUN}`, orderId }, { cookie }),
        ackDeps(cookie, 1_794_000_500_000),
      );

      assert.equal(response.status, 303);
      assert.equal(locationOf(response), `/staff/ack-${RUN}/orders`);

      const rows = await ackRows(orderId);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].acknowledged_by_user_id, userId);
      assert.equal(Number(rows[0].acknowledged_at), 1_794_000_500_000);

      // The DTO the page renders — a read, never the handler's own claim.
      const page = await fetchStaffOrderPage(pool, ACK_RESTAURANT, null, 100);
      const order = page.orders.find((candidate) => candidate.orderId === orderId);
      assert.ok(order);
      assert.ok(order.acknowledgement);
      assert.equal(order.acknowledgement.at, 1_794_000_500_000);
      assert.equal(order.acknowledgement.actorLabel, email("ack-ok"));
    });

    it("leaves an un-acknowledged order null, with no backfill", async () => {
      const { cookie } = await member("ack-none");
      const orderId = await seedAckOrder(ACK_RESTAURANT);

      const page = await fetchStaffOrderPage(pool, ACK_RESTAURANT, null, 100);
      const order = page.orders.find((candidate) => candidate.orderId === orderId);
      assert.ok(order);
      assert.equal(
        order.acknowledgement,
        null,
        "absence of a row is the only meaning of not acknowledged",
      );

      // Reading the inbox is read-only: rendering and paging must write
      // nothing, which is what makes acknowledgement an explicit action.
      const before = await pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM order_acknowledgement WHERE order_id IN
           (SELECT order_id FROM orders WHERE restaurant_id = $1)`,
        [ACK_RESTAURANT],
      );
      await loadStaffOrderInbox(`ack-${RUN}`, {}, {
        access: (slug: string) =>
          requireRestaurantAccess(slug, {
            ...depsFor(cookie),
            resolveRestaurantBySlug: resolveAckTenantBySlug,
            resolveRestaurantById: resolveAckTenantById,
          }),
        fetchPage: (restaurantId, cursor) =>
          fetchStaffOrderPage(pool, restaurantId, cursor),
        countUnacknowledged: (restaurantId) =>
          countUnacknowledgedOrders(pool, restaurantId),
      });
      const afterRead = await pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM order_acknowledgement WHERE order_id IN
           (SELECT order_id FROM orders WHERE restaurant_id = $1)`,
        [ACK_RESTAURANT],
      );
      assert.equal(afterRead.rows[0].n, before.rows[0].n);
    });

    it("refuses an untrusted origin with 403 and attempts no write", async () => {
      const { cookie } = await member("ack-origin");
      const orderId = await seedAckOrder(ACK_RESTAURANT);
      ackWrites = 0;

      const response = await handleOrderAcknowledgement(
        ackPost(
          { restaurant: `ack-${RUN}`, orderId },
          { cookie, origin: "http://evil.example" },
        ),
        ackDeps(cookie),
      );

      assert.equal(response.status, 403);
      assert.equal(ackWrites, 0, "a cross-site attempt must reach no write");
      assert.equal((await ackRows(orderId)).length, 0);
    });

    it("refuses every Origin that collapses onto a trusted one, writing nothing", async () => {
      const { cookie } = await member("ack-origin-collapse");
      const orderId = await seedAckOrder(ACK_RESTAURANT);

      // `new URL(value).origin` is "http://localhost:3000" for each of these,
      // or inherited from an inner URL — which is why the check validates the
      // header's SHAPE and not just its `.origin`. Proven here against real
      // PostgreSQL: no write is attempted and no row appears.
      for (const origin of [
        "http://localhost:3000/path",
        "http://user:pass@localhost:3000",
        "blob:http://localhost:3000/example",
        "filesystem:http://localhost:3000/temporary/x",
        "http://localhost:3000/?x=1",
        "http://localhost:3000#f",
        "http://localhost:3000 http://evil.example",
        "ws://localhost:3000",
        "null",
      ]) {
        ackWrites = 0;
        const response = await handleOrderAcknowledgement(
          ackPost({ restaurant: `ack-${RUN}`, orderId }, { cookie, origin }),
          ackDeps(cookie),
        );
        assert.equal(response.status, 403, origin);
        assert.equal(ackWrites, 0, `${origin} must reach no write`);
        assert.equal((await ackRows(orderId)).length, 0, origin);
      }

      // And the legitimate origin still works on the very same order, so the
      // tightening is proven not to have broken the real path.
      const allowed = await handleOrderAcknowledgement(
        ackPost({ restaurant: `ack-${RUN}`, orderId }, { cookie }),
        ackDeps(cookie),
      );
      assert.equal(locationOf(allowed), `/staff/ack-${RUN}/orders`);
      assert.equal((await ackRows(orderId)).length, 1);
    });

    it("refuses a request with neither Origin nor Sec-Fetch-Site", async () => {
      const { cookie } = await member("ack-noorigin");
      const orderId = await seedAckOrder(ACK_RESTAURANT);
      ackWrites = 0;

      const response = await handleOrderAcknowledgement(
        ackPost({ restaurant: `ack-${RUN}`, orderId }, { cookie, origin: null }),
        ackDeps(cookie),
      );

      assert.equal(response.status, 403);
      assert.equal(ackWrites, 0);
      assert.equal((await ackRows(orderId)).length, 0);
    });

    it("writes nothing without a session", async () => {
      const orderId = await seedAckOrder(ACK_RESTAURANT);
      ackWrites = 0;

      const response = await handleOrderAcknowledgement(
        ackPost({ restaurant: `ack-${RUN}`, orderId }),
        ackDeps(undefined),
      );

      assert.equal(locationOf(response), "/staff/login");
      assert.equal(ackWrites, 0, "an unauthenticated request must write nothing");
      assert.equal((await ackRows(orderId)).length, 0);
    });

    it("writes nothing for another restaurant's order", async () => {
      const { cookie } = await member("ack-cross");
      // A real order, really belonging to a restaurant this account cannot see.
      const foreignOrderId = await seedAckOrder(ACK_OTHER);

      const response = await handleOrderAcknowledgement(
        ackPost({ restaurant: `ack-${RUN}`, orderId: foreignOrderId }, { cookie }),
        ackDeps(cookie),
      );

      // Indistinguishable from an order that does not exist at all.
      assert.equal(locationOf(response), `/staff/ack-${RUN}/orders?ackError=stale`);
      assert.equal((await ackRows(foreignOrderId)).length, 0);
    });

    it("answers an unknown order id exactly as a foreign one", async () => {
      const { cookie } = await member("ack-unknown");
      const response = await handleOrderAcknowledgement(
        ackPost(
          { restaurant: `ack-${RUN}`, orderId: `ord_${randomUUID()}` },
          { cookie },
        ),
        ackDeps(cookie),
      );
      assert.equal(locationOf(response), `/staff/ack-${RUN}/orders?ackError=stale`);
    });

    it("writes nothing once membership is revoked", async () => {
      const { userId, cookie } = await member("ack-revoked");
      const before = await seedAckOrder(ACK_RESTAURANT);
      const after2 = await seedAckOrder(ACK_RESTAURANT);

      const allowed = await handleOrderAcknowledgement(
        ackPost({ restaurant: `ack-${RUN}`, orderId: before }, { cookie }),
        ackDeps(cookie),
      );
      assert.equal(locationOf(allowed), `/staff/ack-${RUN}/orders`);
      assert.equal((await ackRows(before)).length, 1);

      await pool.query(
        "DELETE FROM staff_membership WHERE user_id = $1 AND restaurant_id = $2",
        [userId, ACK_RESTAURANT],
      );
      ackWrites = 0;

      // The session is still perfectly valid; the membership is not. The
      // check is read live, so this takes effect on the very next press.
      const denied = await handleOrderAcknowledgement(
        ackPost({ restaurant: `ack-${RUN}`, orderId: after2 }, { cookie }),
        ackDeps(cookie),
      );
      assert.equal(locationOf(denied), "/staff");
      assert.equal(ackWrites, 0, "a revoked member must reach no write");
      assert.equal((await ackRows(after2)).length, 0);
    });

    it("keeps the first winner when two different staff act at once", async () => {
      const first = await member("ack-race-a");
      const second = await member("ack-race-b");
      const orderId = await seedAckOrder(ACK_RESTAURANT);

      const [a, b] = await Promise.all([
        handleOrderAcknowledgement(
          ackPost({ restaurant: `ack-${RUN}`, orderId }, { cookie: first.cookie }),
          ackDeps(first.cookie, 1_794_001_000_000),
        ),
        handleOrderAcknowledgement(
          ackPost({ restaurant: `ack-${RUN}`, orderId }, { cookie: second.cookie }),
          ackDeps(second.cookie, 1_794_002_000_000),
        ),
      ]);

      // Both succeed from the staff member's point of view: the order is
      // acknowledged either way, and neither press was a mistake.
      assert.equal(locationOf(a), `/staff/ack-${RUN}/orders`);
      assert.equal(locationOf(b), `/staff/ack-${RUN}/orders`);

      const rows = await ackRows(orderId);
      assert.equal(rows.length, 1, "exactly one acknowledgement may exist");
      // Whichever won, the stored actor and time are consistently that one
      // winner's — never a mix of the two.
      const winner = rows[0].acknowledged_by_user_id;
      assert.ok(
        winner === first.userId || winner === second.userId,
        "the actor must be one of the two",
      );
      const expectedAt =
        winner === first.userId ? 1_794_001_000_000 : 1_794_002_000_000;
      assert.equal(Number(rows[0].acknowledged_at), expectedAt);
    });

    it("preserves the first acknowledgement across repeated presses", async () => {
      const { userId, cookie } = await member("ack-retry");
      const orderId = await seedAckOrder(ACK_RESTAURANT);

      // Three presses, each with a LATER clock. The stored time must stay the
      // first one — a duplicate click must not move the record.
      for (const at of [1_794_003_000_000, 1_794_004_000_000, 1_794_005_000_000]) {
        const response = await handleOrderAcknowledgement(
          ackPost({ restaurant: `ack-${RUN}`, orderId }, { cookie }),
          ackDeps(cookie, at),
        );
        assert.equal(locationOf(response), `/staff/ack-${RUN}/orders`);
        const rows = await ackRows(orderId);
        assert.equal(rows.length, 1);
        assert.equal(Number(rows[0].acknowledged_at), 1_794_003_000_000);
        assert.equal(rows[0].acknowledged_by_user_id, userId);
      }
    });

    it("still records the acknowledgement when the cursor is unusable", async () => {
      const { cookie } = await member("ack-badcursor");
      const orderId = await seedAckOrder(ACK_RESTAURANT);

      const response = await handleOrderAcknowledgement(
        ackPost(
          { restaurant: `ack-${RUN}`, orderId, after: "'; DROP TABLE orders;--" },
          { cookie },
        ),
        ackDeps(cookie),
      );

      // A bad cursor falls back to the newest page and must not invalidate an
      // otherwise valid acknowledgement.
      assert.equal(locationOf(response), `/staff/ack-${RUN}/orders`);
      assert.equal((await ackRows(orderId)).length, 1);
      // And the table is, of course, still there.
      const orders = await pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM orders WHERE restaurant_id = $1",
        [ACK_RESTAURANT],
      );
      assert.ok(orders.rows[0].n > 0);
    });

    it("returns to the paged view the button was pressed on", async () => {
      const { cookie } = await member("ack-cursor");
      const orderId = await seedAckOrder(ACK_RESTAURANT);
      const cursor: StaffOrderCursor = {
        acceptedAt: 1_794_000_000_001,
        orderId: `ord_${randomUUID()}`,
      };

      const response = await handleOrderAcknowledgement(
        ackPost(
          {
            restaurant: `ack-${RUN}`,
            orderId,
            after: `${cursor.acceptedAt}.${cursor.orderId}`,
          },
          { cookie },
        ),
        ackDeps(cookie),
      );

      const url = new URL(response.headers.get("Location") ?? "");
      assert.equal(
        url.searchParams.get("after"),
        `${cursor.acceptedAt}.${cursor.orderId}`,
      );
      assert.equal((await ackRows(orderId)).length, 1);
    });

    it("keeps the acknowledgement after the staff account is deleted", async () => {
      const { userId, cookie } = await member("ack-deleted");
      const orderId = await seedAckOrder(ACK_RESTAURANT);

      await handleOrderAcknowledgement(
        ackPost({ restaurant: `ack-${RUN}`, orderId }, { cookie }),
        ackDeps(cookie, 1_794_006_000_000),
      );
      assert.equal((await ackRows(orderId)).length, 1);

      await pool.query('DELETE FROM "user" WHERE "id" = $1', [userId]);

      // The FACT and its TIME survive. Only the label is lost — silently
      // un-acknowledging the order would be a false statement about history.
      const rows = await ackRows(orderId);
      assert.equal(rows.length, 1, "the acknowledgement must survive");
      assert.equal(rows[0].acknowledged_by_user_id, null);
      assert.equal(Number(rows[0].acknowledged_at), 1_794_006_000_000);

      const page = await fetchStaffOrderPage(pool, ACK_RESTAURANT, null, 100);
      const order = page.orders.find((candidate) => candidate.orderId === orderId);
      assert.ok(order);
      assert.ok(order.acknowledgement, "still acknowledged, not reset to null");
      assert.equal(order.acknowledgement.at, 1_794_006_000_000);
      assert.equal(
        order.acknowledgement.actorLabel,
        null,
        "a deleted account renders as an explicit fallback",
      );
    });

    it("survives a reconnect", async () => {
      const { cookie } = await member("ack-persist");
      const orderId = await seedAckOrder(ACK_RESTAURANT);
      await handleOrderAcknowledgement(
        ackPost({ restaurant: `ack-${RUN}`, orderId }, { cookie }),
        ackDeps(cookie, 1_794_007_000_000),
      );

      // A brand-new pool, so the row is proven to be in PostgreSQL rather
      // than in any process-local state.
      const fresh = new Pool({ connectionString: TEST_URL });
      fresh.on("error", () => {});
      try {
        const page = await fetchStaffOrderPage(fresh, ACK_RESTAURANT, null, 100);
        const order = page.orders.find((candidate) => candidate.orderId === orderId);
        assert.ok(order?.acknowledgement);
        assert.equal(order.acknowledgement.at, 1_794_007_000_000);
      } finally {
        await fresh.end();
      }
    });

    it("is removed with its order, never orphaned", async () => {
      const { cookie } = await member("ack-cascade");
      const orderId = await seedAckOrder(ACK_RESTAURANT);
      await handleOrderAcknowledgement(
        ackPost({ restaurant: `ack-${RUN}`, orderId }, { cookie }),
        ackDeps(cookie),
      );
      assert.equal((await ackRows(orderId)).length, 1);

      await pool.query("DELETE FROM orders WHERE order_id = $1", [orderId]);
      assert.equal((await ackRows(orderId)).length, 0);
    });

    it("leaves the guest order snapshot, replay body and API behaviour untouched", async () => {
      const key = ackKey();
      const payload = {
        restaurantSlug: "ariia",
        idempotencyKey: key,
        table: { tableCode: "7", startedAt: Date.now() },
        // Must match the menu below exactly: the server reprices and a
        // mismatch is a 409 price-change, not an acceptance.
        expectedSubtotal: 1000,
        lines: [{ itemId: "tea", quantity: 1, selectedModifiers: [] }],
      };

      function submitOrder(): Promise<Response> {
        return handleOrderSubmission(
          new Request(`${BASE_URL}/api/orders`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          }),
          {
            store: new PostgresOrderStore(pool),
            resolveTenant,
            getMenu: async () => menuWithTea(),
            now: Date.now,
          },
        );
      }

      const created = await submitOrder();
      assert.equal(created.status, 201);
      const firstBody = await created.text();
      const orderId = (JSON.parse(firstBody) as { order: { orderId: string } })
        .order.orderId;

      const columnsBefore = await pool.query<{ snapshot: string; response: string }>(
        `SELECT order_snapshot::text AS snapshot, response_payload::text AS response
           FROM orders WHERE order_id = $1`,
        [orderId],
      );

      // A staff member acknowledges it. Membership in the REAL tenant, so the
      // production registry resolvers are the ones in play.
      const userId = await createAccount("ack-guest");
      await grant(userId, "rst_ariia");
      const cookie = await signIn("ack-guest");
      const acknowledged = await handleOrderAcknowledgement(
        ackPost({ restaurant: "ariia", orderId }, { cookie }),
        {
          access: (slug: string) => requireRestaurantAccess(slug, depsFor(cookie)),
          acknowledge: (input: Parameters<typeof acknowledgeOrder>[1]) =>
            acknowledgeOrder(pool, input),
          trustedOrigins: () => [BASE_URL],
        },
      );
      assert.equal(locationOf(acknowledged), "/staff/ariia/orders");
      assert.equal((await ackRows(orderId)).length, 1);

      // The guest's replay must be the ORIGINAL bytes, compared as raw text
      // rather than as parsed values.
      const replayed = await submitOrder();
      assert.equal(replayed.status, 201);
      assert.equal(
        await replayed.text(),
        firstBody,
        "the replay body must be unchanged by an acknowledgement",
      );

      // And the stored snapshot and stored replay payload are byte-identical
      // to what they were before the staff write.
      const columnsAfter = await pool.query<{ snapshot: string; response: string }>(
        `SELECT order_snapshot::text AS snapshot, response_payload::text AS response
           FROM orders WHERE order_id = $1`,
        [orderId],
      );
      assert.equal(columnsAfter.rows[0].snapshot, columnsBefore.rows[0].snapshot);
      assert.equal(columnsAfter.rows[0].response, columnsBefore.rows[0].response);

      // Nothing about acknowledgement leaked into the public response.
      for (const token of ["acknowledg", "ackError", userId]) {
        assert.ok(
          !firstBody.includes(token),
          `the public order response must not mention ${token}`,
        );
      }
    });

    /** The smallest menu that prices the line above. */
    function menuWithTea(): MenuData {
      const item = {
        id: "tea",
        // The validator checks the item belongs to the resolved restaurant.
        restaurantId: "rst_ariia",
        name: { en: "Tea", ru: "Чай", kk: "Шай" },
        description: { en: "Tea", ru: "Чай", kk: "Шай" },
        price: 1000,
        isActive: true,
        isAvailable: true,
      } as unknown as MenuItem;
      return {
        sections: [
          { kind: "category", id: "c", category: {} as never, items: [item] },
        ],
      } as MenuData;
    }
  });

  describe("staff inbox filtering and unviewed count", () => {
    /**
     * The «Все» / «Непросмотренные» views and the restaurant-wide count,
     * driven through the SHIPPED `loadStaffOrderInbox` with real sessions,
     * real membership rows and real SQL.
     *
     * Its own tenants and its own key prefix, so no other suite's fixtures
     * can perturb page order or the count. No development data is read,
     * written or benchmarked.
     */
    /**
     * **Every test here gets its OWN tenant.** Ordering and counts are the
     * whole subject, and a shared tenant lets one test's fixtures become
     * another's older page — which is exactly how the first run of this suite
     * failed. Each tenant is registered as it is created, and cleanup removes
     * precisely the ids that were registered.
     */
    const FILTER_TENANTS: Restaurant[] = [];

    function tenant(name: string): Restaurant {
      const slug = `filter-${RUN}-${name}`;
      const existing = FILTER_TENANTS.find((candidate) => candidate.slug === slug);
      if (existing) return existing;
      const created = {
        id: `rst_filter_${RUN}_${name}`,
        slug,
        name: `Filter ${name}`,
      } as unknown as Restaurant;
      FILTER_TENANTS.push(created);
      return created;
    }

    after(async () => {
      // Exact ids, never a LIKE pattern: `_` is a LIKE wildcard and these ids
      // are full of them.
      const owned = FILTER_TENANTS.map((candidate) => candidate.id);
      await pool.query(
        `DELETE FROM order_acknowledgement WHERE order_id IN
           (SELECT order_id FROM orders WHERE restaurant_id = ANY($1))`,
        [owned],
      );
      await pool.query("DELETE FROM orders WHERE restaurant_id = ANY($1)", [owned]);
      await pool.query(
        "DELETE FROM staff_membership WHERE restaurant_id = ANY($1)",
        [owned],
      );
    });

    async function resolveFilterTenantBySlug(slug: string): Promise<Restaurant | null> {
      return (
        FILTER_TENANTS.find((candidate) => candidate.slug === slug) ??
        (await resolveTenant(slug))
      );
    }
    async function resolveFilterTenantById(id: string): Promise<Restaurant | null> {
      return (
        FILTER_TENANTS.find((candidate) => candidate.id === id) ??
        (await resolveTenantById(id))
      );
    }

    let pageReads = 0;
    let unviewedCountReads = 0;

    function filterDeps(
      cookie: string | undefined,
      options: {
        failPage?: boolean;
        failCount?: boolean;
        pageSize?: number;
      } = {},
    ) {
      const {
        failPage = false,
        failCount = false,
        pageSize = STAFF_ORDER_PAGE_SIZE,
      } = options;
      return {
        access: (slug: string) =>
          requireRestaurantAccess(slug, {
            ...depsFor(cookie),
            resolveRestaurantBySlug: resolveFilterTenantBySlug,
            resolveRestaurantById: resolveFilterTenantById,
          }),
        fetchPage: async (
          restaurantId: string,
          cursor: StaffOrderCursor | null,
          filter: StaffOrderFilter,
        ) => {
          pageReads += 1;
          if (failPage) throw new OrderStoreError("simulated page outage");
          return fetchStaffOrderPage(pool, restaurantId, cursor, pageSize, filter);
        },
        countUnacknowledged: async (restaurantId: string) => {
          unviewedCountReads += 1;
          if (failCount) throw new OrderStoreError("simulated count outage");
          return countUnacknowledgedOrders(pool, restaurantId);
        },
      };
    }

    /** One accepted order at an exact timestamp, for deterministic ordering. */
    async function seedFilterOrder(
      restaurantId: string,
      acceptedAt: number,
    ): Promise<string> {
      const orderId = `ord_${randomUUID()}`;
      const snapshot = {
        restaurantId,
        restaurantSlug: "seed",
        currency: "KZT",
        table: { tableCode: "7", startedAt: 1 },
        lines: [
          {
            key: "internal-identity-string",
            itemId: "tea",
            quantity: 1,
            selectedModifiers: [],
            unitPrice: 1000,
            lineTotal: 1000,
          },
        ],
        subtotal: 1000,
        orderId,
        acceptedAt,
      };
      await pool.query(
        `INSERT INTO orders (
           restaurant_id, idempotency_key, fingerprint, fingerprint_version,
           order_id, accepted_at, order_snapshot, response_payload
         ) VALUES ($1, $2, 'ofp1:seed', 1, $3, $4, $5::jsonb, $6::jsonb)`,
        [
          restaurantId,
          `filter-${RUN}-${orderId}`,
          orderId,
          acceptedAt,
          JSON.stringify(snapshot),
          JSON.stringify({ ok: true, order: snapshot }),
        ],
      );
      return orderId;
    }

    /** Fixture setup only. The shipped write path has its own suite. */
    async function markSeen(orderId: string, userId: string): Promise<void> {
      await pool.query(
        `INSERT INTO order_acknowledgement
           (order_id, acknowledged_by_user_id, acknowledged_at)
         VALUES ($1, $2, $3)`,
        [orderId, userId, 1_795_000_000_000],
      );
    }

    async function member(label: string, restaurantId: string) {
      const userId = await createAccount(label);
      await grant(userId, restaurantId);
      return { userId, cookie: await signIn(label) };
    }

    /** `count` orders in one tenant, oldest first, at controlled timestamps. */
    async function seedRun(
      restaurantId: string,
      count: number,
      base = 1_795_000_000_000,
    ): Promise<string[]> {
      const ids: string[] = [];
      for (let i = 0; i < count; i += 1) {
        ids.push(await seedFilterOrder(restaurantId, base + i * 1000));
      }
      return ids;
    }

    function pageOf(result: Awaited<ReturnType<typeof loadStaffOrderInbox>>) {
      assert.equal(result.kind, "page");
      if (result.kind !== "page") throw new Error("expected a page");
      return result;
    }

    it("«Все» shows every order and «Непросмотренные» only the unseen ones", async () => {
      const own = tenant("basic");
      const { userId, cookie } = await member("filter-basic", own.id);
      const seen = await seedFilterOrder(own.id, 1_795_000_100_000);
      const unseen = await seedFilterOrder(own.id, 1_795_000_200_000);
      await markSeen(seen, userId);

      const all = pageOf(
        await loadStaffOrderInbox(own.slug, {}, filterDeps(cookie)),
      );
      assert.equal(all.filter, "all");
      assert.deepEqual(
        all.orders.map((o) => o.orderId).sort(),
        [seen, unseen].sort(),
      );
      // The acknowledged one carries its acknowledgement; the other does not.
      assert.ok(all.orders.find((o) => o.orderId === seen)?.acknowledgement);
      assert.equal(
        all.orders.find((o) => o.orderId === unseen)?.acknowledgement,
        null,
      );

      const unviewed = pageOf(
        await loadStaffOrderInbox(
          own.slug,
          { filter: "unacknowledged" },
          filterDeps(cookie),
        ),
      );
      assert.equal(unviewed.filter, "unacknowledged");
      assert.deepEqual(unviewed.orders.map((o) => o.orderId), [unseen]);
      // In this view the acknowledgement columns are always null by
      // construction, which is consistent rather than a special case.
      assert.equal(unviewed.orders[0].acknowledgement, null);
    });

    it("falls back to «Все» for an unusable filter, never reflecting it", async () => {
      const own = tenant("bogus");
      const { cookie } = await member("filter-bogus", own.id);
      await seedRun(own.id, 2, 1_795_000_300_000);

      for (const filter of ["", "bogus", "ALL", "'; DROP TABLE orders;--"]) {
        const result = pageOf(
          await loadStaffOrderInbox(own.slug, { filter }, filterDeps(cookie)),
        );
        assert.equal(result.filter, "all", JSON.stringify(filter));
        assert.equal(result.orders.length, 2, "and it really is the «Все» view");
      }
      // And the table is still there.
      const still = await pool.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM orders WHERE restaurant_id = $1",
        [own.id],
      );
      assert.equal(still.rows[0].n, 2);
    });

    it("filters in SQL BEFORE the limit, not after it", async () => {
      /**
       * This test exists to fail an implementation that filters the fetched
       * rows in JavaScript. The three NEWEST orders are acknowledged, so a
       * post-LIMIT filter would fetch `pageSize + 1` = 6 rows (three of them
       * acknowledged), discard those three and return 3 — a short page — while
       * four more unviewed orders sat waiting. Seven older unviewed orders
       * are seeded so a full page plus another page genuinely exist.
       */
      const own = tenant("limit");
      const { userId, cookie } = await member("filter-before-limit", own.id);
      const unseen = await seedRun(own.id, 7, 1_795_001_000_000);
      const seen: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        // Newer than every unviewed order, so they occupy the top of the sort.
        const id = await seedFilterOrder(own.id, 1_795_002_000_000 + i * 1000);
        await markSeen(id, userId);
        seen.push(id);
      }

      const first = pageOf(
        await loadStaffOrderInbox(
          own.slug,
          { filter: "unacknowledged" },
          filterDeps(cookie, { pageSize: 5 }),
        ),
      );

      assert.equal(first.orders.length, 5, "a filtered page must be FULL");
      assert.ok(first.nextCursor, "and must report the further page that exists");
      for (const id of seen) {
        assert.ok(
          !first.orders.some((o) => o.orderId === id),
          "no acknowledged order may appear in this view",
        );
      }
      // Newest-first within the filtered set: the five newest unviewed ones.
      assert.deepEqual(
        first.orders.map((o) => o.orderId),
        [...unseen].reverse().slice(0, 5),
      );
    });

    it("keeps a cursor usable after its boundary order is acknowledged", async () => {
      const own = tenant("boundary");
      const { userId, cookie } = await member("filter-boundary", own.id);
      const ids = await seedRun(own.id, 7, 1_795_003_000_000);
      const newestFirst = [...ids].reverse();

      const first = pageOf(
        await loadStaffOrderInbox(
          own.slug,
          { filter: "unacknowledged" },
          filterDeps(cookie, { pageSize: 5 }),
        ),
      );
      assert.deepEqual(first.orders.map((o) => o.orderId), newestFirst.slice(0, 5));
      assert.ok(first.nextCursor);

      const boundary = first.orders[4].orderId;
      assert.equal(first.nextCursor.orderId, boundary, "the cursor is the last row");

      // Acknowledge the very order the cursor points at. The cursor is a
      // positional BOUND, not a row reference, so it must still work.
      await markSeen(boundary, userId);

      const second = pageOf(
        await loadStaffOrderInbox(
          own.slug,
          {
            filter: "unacknowledged",
            after: encodeCursor(first.nextCursor),
          },
          filterDeps(cookie, { pageSize: 5 }),
        ),
      );
      // The two remaining older orders: nothing skipped, nothing repeated.
      assert.deepEqual(second.orders.map((o) => o.orderId), newestFirst.slice(5, 7));
      assert.equal(second.nextCursor, null);
      assert.equal(second.paged, true);
      assert.equal(second.cursor?.orderId, boundary);
    });

    it("counts restaurant-wide, independent of the view and the cursor", async () => {
      const own = tenant("scope");
      const { cookie } = await member("filter-count-scope", own.id);
      await seedRun(own.id, 7, 1_795_004_000_000);

      // Exact, because this tenant holds nothing but this test's fixtures.
      const total = 7;

      const onAll = pageOf(
        await loadStaffOrderInbox(own.slug, {}, filterDeps(cookie, { pageSize: 2 })),
      );
      const onUnviewed = pageOf(
        await loadStaffOrderInbox(
          own.slug,
          { filter: "unacknowledged" },
          filterDeps(cookie, { pageSize: 2 }),
        ),
      );
      // A deliberately tiny page, so the count cannot be the page length.
      assert.equal(onAll.orders.length, 2);
      assert.equal(onAll.unacknowledgedCount, total, "the same on «Все»");
      assert.equal(onUnviewed.unacknowledgedCount, total, "and on «Непросмотренные»");

      // And on an OLDER page, where the cursor must not narrow the count.
      assert.ok(onUnviewed.nextCursor);
      const older = pageOf(
        await loadStaffOrderInbox(
          own.slug,
          {
            filter: "unacknowledged",
            after: encodeCursor(onUnviewed.nextCursor),
          },
          filterDeps(cookie, { pageSize: 2 }),
        ),
      );
      assert.equal(older.unacknowledgedCount, total, "unchanged by the cursor");
    });

    it("counts only this restaurant's orders", async () => {
      const own = tenant("iso");
      const other = tenant("isoother");
      const { cookie } = await member("filter-isolation", own.id);
      await seedRun(own.id, 2, 1_795_005_000_000);

      const before = pageOf(
        await loadStaffOrderInbox(own.slug, {}, filterDeps(cookie)),
      ).unacknowledgedCount;
      assert.equal(before, 2);

      // Three unviewed orders in a restaurant this account cannot see.
      await seedRun(other.id, 3, 1_795_005_500_000);

      const afterOther = pageOf(
        await loadStaffOrderInbox(own.slug, {}, filterDeps(cookie)),
      ).unacknowledgedCount;
      assert.equal(afterOther, 2, "another tenant's orders must not be counted");
    });

    it("drops the count by exactly one per acknowledgement, reaching a real zero", async () => {
      const own = tenant("zero");
      const { userId, cookie } = await member("filter-count-zero", own.id);
      const ids = await seedRun(own.id, 3, 1_795_006_000_000);

      const start = pageOf(
        await loadStaffOrderInbox(own.slug, {}, filterDeps(cookie)),
      ).unacknowledgedCount;
      assert.equal(start, 3);

      for (let i = 0; i < ids.length; i += 1) {
        await markSeen(ids[i], userId);
        const result = pageOf(
          await loadStaffOrderInbox(own.slug, {}, filterDeps(cookie)),
        );
        assert.equal(result.unacknowledgedCount, 3 - (i + 1));
      }

      const done = pageOf(
        await loadStaffOrderInbox(own.slug, {}, filterDeps(cookie)),
      );
      // A real, readable zero — NOT null. The two must stay distinguishable.
      assert.equal(done.unacknowledgedCount, 0);
      assert.notEqual(done.unacknowledgedCount, null);
      // And «Непросмотренные» is genuinely empty rather than unavailable.
      const empty = pageOf(
        await loadStaffOrderInbox(
          own.slug,
          { filter: "unacknowledged" },
          filterDeps(cookie),
        ),
      );
      assert.deepEqual(empty.orders, []);
      assert.equal(empty.unacknowledgedCount, 0);
      // «Все» still shows all three, now acknowledged.
      const all = pageOf(
        await loadStaffOrderInbox(own.slug, {}, filterDeps(cookie)),
      );
      assert.equal(all.orders.length, 3);
      assert.ok(all.orders.every((order) => order.acknowledgement !== null));
    });

    it("renders the list with an UNKNOWN count when only the count fails", async () => {
      const own = tenant("countfail");
      const { cookie } = await member("filter-count-fails", own.id);
      await seedFilterOrder(own.id, 1_795_007_000_000);

      const result = pageOf(
        await loadStaffOrderInbox(
          own.slug,
          {},
          filterDeps(cookie, { failCount: true }),
        ),
      );

      // The successfully-read list must survive a failed badge.
      assert.ok(result.orders.length > 0, "the list must still render");
      assert.equal(
        result.unacknowledgedCount,
        null,
        "a failed count is null — never 0, which would mean caught up",
      );
    });

    it("reports `unavailable` when the page fails, carrying a count that succeeded", async () => {
      const own = tenant("pagefail");
      const { cookie } = await member("filter-page-fails", own.id);
      await seedFilterOrder(own.id, 1_795_008_000_000);

      const result = await loadStaffOrderInbox(
        own.slug,
        { filter: "unacknowledged" },
        filterDeps(cookie, { failPage: true }),
      );

      assert.equal(result.kind, "unavailable");
      if (result.kind !== "unavailable") return;
      assert.ok(!("orders" in result), "no order list may be returned");
      assert.equal(result.filter, "unacknowledged", "the view is still known");
      assert.equal(
        typeof result.unacknowledgedCount,
        "number",
        "the count read independently and succeeded",
      );
    });

    it("reports both as failed without conflating them", async () => {
      const own = tenant("bothfail");
      const { cookie } = await member("filter-both-fail", own.id);
      const result = await loadStaffOrderInbox(
        own.slug,
        {},
        filterDeps(cookie, { failPage: true, failCount: true }),
      );
      assert.equal(result.kind, "unavailable");
      if (result.kind !== "unavailable") return;
      assert.equal(result.unacknowledgedCount, null);
    });

    it("writes NOTHING when rendering either view, refreshing or paging", async () => {
      const own = tenant("readonly");
      const { cookie } = await member("filter-readonly", own.id);
      await seedRun(own.id, 4, 1_795_009_000_000);

      const countRows = async () => {
        const { rows } = await pool.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM order_acknowledgement WHERE order_id IN
             (SELECT order_id FROM orders WHERE restaurant_id = $1)`,
          [own.id],
        );
        return rows[0].n;
      };

      assert.equal(await countRows(), 0);

      // Both views, a refresh of each, and an older page of each.
      const deps = filterDeps(cookie, { pageSize: 2 });
      const first = pageOf(await loadStaffOrderInbox(own.slug, {}, deps));
      await loadStaffOrderInbox(own.slug, {}, deps);
      const unviewed = pageOf(
        await loadStaffOrderInbox(own.slug, { filter: "unacknowledged" }, deps),
      );
      await loadStaffOrderInbox(own.slug, { filter: "unacknowledged" }, deps);

      assert.ok(first.nextCursor, "the fixture must produce a second page");
      assert.ok(unviewed.nextCursor);
      await loadStaffOrderInbox(
        own.slug,
        { after: encodeCursor(first.nextCursor) },
        deps,
      );
      await loadStaffOrderInbox(
        own.slug,
        {
          filter: "unacknowledged",
          after: encodeCursor(unviewed.nextCursor),
        },
        deps,
      );

      assert.equal(
        await countRows(),
        0,
        "viewing, refreshing and paging must never acknowledge anything",
      );
    });

    it("acknowledging from «Непросмотренные» returns there, and the order leaves it", async () => {
      const own = tenant("roundtrip");
      const { cookie } = await member("filter-ack-roundtrip", own.id);
      const orderId = await seedFilterOrder(own.id, 1_795_010_000_000);

      // Through the SHIPPED handler, so the redirect and the write are the
      // real ones rather than a copy.
      const response = await handleOrderAcknowledgement(
        new Request(`${BASE_URL}/api/staff/orders/acknowledge`, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            Origin: BASE_URL,
          },
          body: new URLSearchParams({
            restaurant: own.slug,
            orderId,
            filter: "unacknowledged",
          }).toString(),
        }),
        {
          access: (slug: string) =>
            requireRestaurantAccess(slug, {
              ...depsFor(cookie),
              resolveRestaurantBySlug: resolveFilterTenantBySlug,
              resolveRestaurantById: resolveFilterTenantById,
            }),
          acknowledge: (input: Parameters<typeof acknowledgeOrder>[1]) =>
            acknowledgeOrder(pool, input),
          trustedOrigins: () => [BASE_URL],
        },
      );

      assert.equal(response.status, 303);
      const location = new URL(response.headers.get("Location") ?? "");
      assert.equal(
        location.searchParams.get("filter"),
        "unacknowledged",
        "the view must survive the press",
      );
      assert.equal(location.searchParams.get("ackError"), null);

      // And it is gone from that view, while still present in «Все».
      const unviewed = pageOf(
        await loadStaffOrderInbox(
          own.slug,
          { filter: "unacknowledged" },
          filterDeps(cookie, { pageSize: 100 }),
        ),
      );
      assert.deepEqual(unviewed.orders, [], "it has left «Непросмотренные»");
      assert.equal(unviewed.unacknowledgedCount, 0);

      const all = pageOf(
        await loadStaffOrderInbox(
          own.slug,
          {},
          filterDeps(cookie, { pageSize: 100 }),
        ),
      );
      assert.ok(all.orders.find((o) => o.orderId === orderId)?.acknowledgement);
    });

    it("performs zero page reads and zero counts when access is denied", async () => {
      const own = tenant("denied");
      pageReads = 0;
      unviewedCountReads = 0;
      const denied = await loadStaffOrderInbox(
        own.slug,
        { filter: "unacknowledged" },
        filterDeps(undefined),
      );
      assert.equal(denied.kind, "denied");
      assert.equal(pageReads, 0);
      assert.equal(unviewedCountReads, 0, "the count is inside the same gate");
    });
  });
}
