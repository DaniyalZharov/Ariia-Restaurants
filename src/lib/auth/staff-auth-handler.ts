import type { betterAuth } from "better-auth";

/**
 * The single HTTP gate in front of Better Auth, shared by the production route
 * and by the tests so there is exactly one implementation to trust.
 *
 * It does two things the library does not, and deliberately nothing else:
 *
 * 1. **Allowlists paths.** The catch-all route would otherwise expose Better
 *    Auth's entire surface for the enabled features. This staff foundation
 *    needs three endpoints; everything else answers 404.
 *
 * 2. **Strips session tokens from response bodies.** This is the real reason
 *    it exists. `/sign-in/email` answers with `token` at the top level, and
 *    `/get-session` answers with `session.token` — both live session tokens in
 *    JavaScript-readable bodies. The cookie is what authenticates, so no
 *    client here needs the token, and handing it to script is exactly what
 *    "never return session tokens to the UI" rules out.
 *
 * Everything else is the library's, untouched: password verification, origin
 * and CSRF checking, the rate limiter, cookie issuing and attributes, and
 * server-side session revocation on sign-out. Requests are FORWARDED into
 * `auth.handler` rather than handled by calling `auth.api.*`, because the
 * limiter and origin check are middleware in that handler — an `api.*` call
 * would bypass throttling entirely and leave login brute-forceable. No
 * session cryptography is implemented here.
 */

type StaffAuth = ReturnType<typeof betterAuth>;

/** Better Auth's mount point. Paths below are relative to it. */
export const STAFF_AUTH_BASE_PATH = "/api/auth";

/**
 * Exactly what this foundation needs:
 *   - sign-in/email — the login form
 *   - sign-out      — revokes the session row server-side
 *   - get-session   — lets a client ask whether it is still signed in
 *
 * Deliberately absent: sign-up (public signup is disabled anyway, but the
 * endpoint should not even be reachable), password reset and email
 * verification (no email infrastructure exists, so they could only fail
 * confusingly), change-email, change-password, delete-user, and every
 * list/revoke-session route — session management is an operator task through
 * the database, not a guest-facing HTTP surface.
 */
export const STAFF_AUTH_ALLOWED_PATHS: Readonly<
  Record<"GET" | "POST", readonly string[]>
> = {
  POST: ["/sign-in/email", "/sign-out"],
  GET: ["/get-session"],
};

/**
 * Removes session tokens wherever Better Auth puts them.
 *
 * Both shapes are pinned by tests against the real library, so an upgrade
 * that moved or renamed the field would be caught rather than silently
 * starting to leak. Everything else in the body is passed through unchanged —
 * this is a targeted redaction, not a reshaping of the API.
 */
function stripTokens(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(stripTokens);

  const source = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(source)) {
    // Recursive rather than two hard-coded paths: `token` is a session token
    // at every level Better Auth currently emits one, and a nested shape in a
    // future version would still be covered.
    if (key === "token") continue;
    result[key] = stripTokens(entry);
  }
  return result;
}

function isAllowed(method: string, subPath: string): boolean {
  if (method !== "GET" && method !== "POST") return false;
  return STAFF_AUTH_ALLOWED_PATHS[method].includes(subPath);
}

/**
 * Builds the handler for one auth instance.
 *
 * The instance is injected so the production route and the integration tests
 * exercise the SAME code with different configuration — rather than the tests
 * re-implementing the response rewriting and proving only that the copy works.
 */
export function createStaffAuthHandler(
  auth: StaffAuth,
): (request: Request) => Promise<Response> {
  return async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const subPath = url.pathname.startsWith(STAFF_AUTH_BASE_PATH)
      ? url.pathname.slice(STAFF_AUTH_BASE_PATH.length)
      : null;

    if (subPath === null || !isAllowed(request.method, subPath)) {
      // Bodiless, so the shape of the hidden surface is not described back to
      // a prober. A disabled endpoint is indistinguishable from one that was
      // never mounted.
      return new Response(null, {
        status: 404,
        headers: { "Cache-Control": "no-store" },
      });
    }

    const response = await auth.handler(request);

    // Every header is preserved, which is what carries Set-Cookie — the
    // cookie, its attributes and its expiry are entirely the library's.
    const headers = new Headers(response.headers);
    // Never cache an auth response: a shared cache serving one staff
    // member's session state to another would be a cross-user leak.
    headers.set("Cache-Control", "no-store");

    const contentType = headers.get("Content-Type") ?? "";
    if (!contentType.includes("application/json")) {
      // Redirects and empty bodies pass through untouched.
      return new Response(response.body, { status: response.status, headers });
    }

    const raw = await response.text();
    if (raw === "") {
      return new Response(null, { status: response.status, headers });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Unparseable: return nothing rather than forwarding a body we could
      // not inspect for tokens.
      return new Response(null, { status: response.status, headers });
    }

    const sanitized = JSON.stringify(stripTokens(parsed));
    // Content-Length would be stale after redaction.
    headers.delete("Content-Length");
    return new Response(sanitized, { status: response.status, headers });
  };
}
