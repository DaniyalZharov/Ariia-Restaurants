/**
 * The origin check for Ariia's OWN state-changing staff routes.
 *
 * Better Auth's origin check does not cover these. It is middleware inside
 * `auth.handler`, so it protects `/api/auth/*` and nothing else — a route of
 * ours that writes needs its own check, against the same configured list so
 * there is one place to configure and no second parser to drift.
 *
 * `sameSite: "lax"` on the session cookie is defence in depth here, not the
 * primary check. It is genuinely load-bearing — a cross-site POST arrives
 * with no session cookie and therefore no identity — but a cookie attribute
 * is not an authorization decision, and this check is made explicitly rather
 * than left implicit in a browser default.
 *
 * Nothing here derives trust from `Host`, `X-Forwarded-Host` or any other
 * client-supplied routing header. The trusted list comes from
 * `BETTER_AUTH_URL` plus `BETTER_AUTH_TRUSTED_ORIGINS`, both server
 * configuration, and `trustedOrigins()` already refuses wildcards.
 */

/**
 * Normalizes a value that must already BE a serialized origin.
 *
 * `new URL(value).origin` alone is not enough, and relying on it was a real
 * hole. `.origin` reports the origin a URL *belongs to*, not the origin it
 * *is*, so several things that are not origins at all collapse onto a trusted
 * one — measured, not assumed:
 *
 *   "http://localhost:3000/path"         → "http://localhost:3000"
 *   "http://user:pass@localhost:3000"    → "http://localhost:3000"
 *   "blob:http://localhost:3000/example" → "http://localhost:3000"
 *   "http://localhost:3000/?x=1"         → "http://localhost:3000"
 *   "http://localhost:3000/#f"           → "http://localhost:3000"
 *
 * So the SHAPE is validated first and the normalization is applied only to
 * what survives. A genuine `Origin` header is scheme, host and optional port
 * and nothing else — never a path, credentials, query or fragment — so
 * rejecting those costs nothing legitimate.
 *
 * What is deliberately kept: the normalization that makes two spellings of the
 * SAME origin compare equal — a capitalized host, a default port written out,
 * and the optional trailing slash. None of those broadens what matches; a
 * different scheme, host or non-default port still produces a different
 * string.
 */
function normalizeOrigin(value: string): string | null {
  if (value === "" || value === "null") return null;

  // A serialized origin contains neither whitespace nor a comma, so a value
  // carrying several origins is refused here rather than depending on `URL`
  // happening to throw on it. Both forms do throw today; this makes the
  // rejection deliberate instead of incidental.
  if (/[\s,]/.test(value)) return null;

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }

  // Only the two schemes a browser sends for a real page. This is also what
  // excludes `blob:`, `filesystem:` and `view-source:`, whose `.origin` is
  // either inherited from an inner URL or opaque.
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  // An opaque origin must never match anything.
  if (parsed.origin === "null") return null;
  // Credentials in an Origin are not a thing a browser produces.
  if (parsed.username !== "" || parsed.password !== "") return null;
  // For http/https the WHATWG parser normalizes a bare origin's path to "/",
  // so this accepts both "http://host:3000" and "http://host:3000/" while
  // rejecting any deeper path.
  if (parsed.pathname !== "/") return null;
  if (parsed.search !== "" || parsed.hash !== "") return null;

  return parsed.origin;
}

/**
 * Strict policy, in the order the headers are consulted:
 *
 *   1. `Origin` present — it must be a well-formed http/https origin AND
 *      exactly match a trusted one. Malformed, `"null"`, non-HTTP, credential
 *      -bearing, path/query/fragment-bearing, multi-valued and untrusted
 *      values are all rejected, and a rejected `Origin` never falls through
 *      to rule 2 — the branch always returns.
 *   2. `Origin` absent — `Sec-Fetch-Site` must be exactly `same-origin`.
 *   3. Anything else, including both headers absent, is rejected.
 *
 * Rule 2 exists because a browser is not required to send `Origin` on a
 * same-origin form POST, and this project's staff forms are plain HTML
 * submissions with no client JavaScript to add a header. `Sec-Fetch-Site` is
 * set by the browser and is not settable from page script, so it is a safe
 * second signal — but it is only accepted in the absence of `Origin`, never
 * as a way to override an untrusted one.
 *
 * Rule 3 is the part worth stating plainly: a request with neither header is
 * refused rather than waved through. A non-browser client can of course send
 * either header, which is exactly why the session cookie — not this check —
 * is what establishes identity.
 */
export function isTrustedOrigin(
  request: Request,
  trusted: readonly string[],
): boolean {
  const origin = request.headers.get("Origin");

  if (origin !== null) {
    const normalized = normalizeOrigin(origin);
    if (normalized === null) return false;
    // The configured entries go through the SAME validation, so a
    // misconfigured one (a path, credentials, a non-HTTP scheme) normalizes
    // to null and simply never matches — `normalized` is non-null by here, so
    // it cannot be matched by a null. That fails closed; it never widens the
    // list.
    return trusted.some((candidate) => normalizeOrigin(candidate) === normalized);
  }

  return request.headers.get("Sec-Fetch-Site") === "same-origin";
}
