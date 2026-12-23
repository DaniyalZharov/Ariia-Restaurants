import type { betterAuth } from "better-auth";
import { createStaffAuthHandler } from "./staff-auth-handler";

/**
 * The login and logout form handlers, as plain functions over an injected
 * auth instance — so the production routes and the tests run the SAME code.
 *
 * They exist because the staff forms must work with no client JavaScript. The
 * previous client-side `onSubmit` + `fetch` approach meant an HTML form with
 * no `method`, and HTML's default is GET: whenever hydration had not run, the
 * browser submitted natively and put `?email=…&password=…` into the URL,
 * history and request logs.
 *
 * Nothing security-relevant is reimplemented here. Both forward into
 * `createStaffAuthHandler`, so the endpoint allowlist, Better Auth's
 * origin/CSRF check, its rate limiter, its password verification, its cookie
 * issuing and its server-side session revocation all apply unchanged.
 */

type StaffAuth = ReturnType<typeof betterAuth>;

/** Generic codes only — never a reason that reveals whether an account exists. */
export type StaffLoginError = "invalid" | "throttled" | "failed";

function redirect(
  path: string,
  setCookies: readonly string[],
  origin: string,
): Response {
  const headers = new Headers({
    Location: new URL(path, origin).toString(),
    // A shared cache serving one staff member's redirect — and its
    // Set-Cookie — to another would be a session handover.
    "Cache-Control": "no-store",
  });
  for (const cookie of setCookies) headers.append("Set-Cookie", cookie);
  // 303 so the browser follows with GET and a refresh cannot re-post.
  return new Response(null, { status: 303, headers });
}

/** Forwards the request body into the gate as JSON, preserving headers. */
async function forward(
  auth: StaffAuth,
  request: Request,
  path: string,
  body: string,
): Promise<Response> {
  const origin = new URL(request.url).origin;
  const headers = new Headers(request.headers);
  headers.set("Content-Type", "application/json");
  // Stale after re-encoding, and a wrong length breaks the forwarded request.
  headers.delete("Content-Length");
  return createStaffAuthHandler(auth)(
    new Request(new URL(path, origin), { method: "POST", headers, body }),
  );
}

export async function handleStaffLogin(
  request: Request,
  auth: StaffAuth,
): Promise<Response> {
  const origin = new URL(request.url).origin;

  // Accepts the native form encoding and JSON, so one endpoint serves a
  // no-JavaScript submission and any later client enhancement.
  let email = "";
  let password = "";
  try {
    const contentType = request.headers.get("Content-Type") ?? "";
    if (contentType.includes("application/json")) {
      const body = (await request.json()) as Record<string, unknown>;
      email = typeof body.email === "string" ? body.email : "";
      password = typeof body.password === "string" ? body.password : "";
    } else {
      const form = await request.formData();
      email = String(form.get("email") ?? "");
      password = String(form.get("password") ?? "");
    }
  } catch {
    return redirect("/staff/login?error=failed", [], origin);
  }

  const response = await forward(
    auth,
    request,
    "/api/auth/sign-in/email",
    JSON.stringify({ email, password }),
  );

  if (response.ok) {
    return redirect("/staff", response.headers.getSetCookie(), origin);
  }

  // Throttling is distinguished because "wrong password" would be a lie to a
  // staff member who is locked out. Everything else collapses to one code, so
  // responses cannot reveal which addresses have accounts. The credential
  // itself never travels back in any form.
  const error: StaffLoginError =
    response.status === 429
      ? "throttled"
      : response.status === 401 || response.status === 403
        ? "invalid"
        : "failed";

  return redirect(`/staff/login?error=${error}`, [], origin);
}

export async function handleStaffLogout(
  request: Request,
  auth: StaffAuth,
): Promise<Response> {
  const origin = new URL(request.url).origin;
  const response = await forward(auth, request, "/api/auth/sign-out", "{}");

  // Redirect regardless of outcome: the server decides what the session is
  // and the next render re-checks it. A failed revocation must not leave the
  // staff member on a page that still looks signed in.
  return redirect(
    "/staff/login",
    response.headers.getSetCookie(),
    origin,
  );
}
