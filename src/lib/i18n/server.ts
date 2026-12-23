import { cookies } from "next/headers";
import { GUEST_COOKIE, STAFF_COOKIE, resolveLocale } from "./locales";

// The paths /r and /staff are disjoint. Only the relevant preference
// travels with a normal request. No account or order data is stored here.
export async function getRequestLocale() {
  const jar = await cookies();
  return resolveLocale(jar.get(STAFF_COOKIE)?.value ?? jar.get(GUEST_COOKIE)?.value);
}

export async function getStaffLocale() {
  return resolveLocale((await cookies()).get(STAFF_COOKIE)?.value);
}
