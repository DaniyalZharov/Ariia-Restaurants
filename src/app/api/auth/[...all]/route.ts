import { getStaffAuth } from "@/lib/auth/auth";
import { createStaffAuthHandler } from "@/lib/auth/staff-auth-handler";

/**
 * The ONLY HTTP surface for staff authentication.
 *
 * Both methods go through `createStaffAuthHandler`, which allowlists the three
 * endpoints this foundation needs and strips session tokens from response
 * bodies. There is deliberately no second, unsanitized route: an endpoint that
 * returned the raw library response would be a bypass, and the whole point of
 * stripping the token is that no path hands it to JavaScript.
 *
 * Everything security-relevant stays the library's — password verification,
 * origin/CSRF checking, the rate limiter, cookie issuing, and server-side
 * session revocation on sign-out — because requests are forwarded into
 * `auth.handler` rather than reimplemented.
 *
 * Built per request so the lazy auth instance is constructed only when a
 * request actually arrives, keeping `next build` free of secrets and database
 * connections.
 */

export async function POST(request: Request): Promise<Response> {
  return createStaffAuthHandler(getStaffAuth())(request);
}

export async function GET(request: Request): Promise<Response> {
  return createStaffAuthHandler(getStaffAuth())(request);
}
