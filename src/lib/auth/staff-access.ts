import type { Restaurant } from "@/lib/domain/types";
import type { MembershipReader } from "./membership";

/**
 * The authorization decisions, as pure functions over injected dependencies.
 *
 * Separated from `require-staff.ts` (which binds them to `next/headers` and
 * `redirect`) for one reason: these are the rules worth testing, and they must
 * be testable without a request, a database, or a running Next.js server.
 *
 * The rule every function here exists to enforce: **a restaurant id supplied
 * by a URL, a cookie, or browser storage grants nothing.** Such an id is only
 * ever an *input* to a check — it is resolved against server-known registry
 * data, then checked against a membership row read live from the database.
 */

export type StaffIdentity = {
  userId: string;
  email: string;
};

/**
 * What a protected surface is allowed to know. Deliberately narrow: no
 * session token, no password hash, no account rows, no provider identifiers,
 * no session id. A DTO that carried a token would make it leakable into HTML.
 */
export type StaffContext = {
  identity: StaffIdentity;
  /** Only restaurants this account actually has a membership in. */
  restaurants: Restaurant[];
};

export type AccessDenial =
  /** No valid session: not signed in, expired, revoked, or forged. */
  | { reason: "unauthenticated" }
  /** Signed in, but no membership in the requested restaurant. */
  | { reason: "forbidden" }
  /** The requested slug is not a restaurant we know. */
  | { reason: "unknown_restaurant" }
  /** Session or membership lookup failed. Access is denied, never assumed. */
  | { reason: "unavailable" };

export type AccessResult<T> =
  | { ok: true; value: T }
  | { ok: false; denial: AccessDenial };

export type StaffAccessDeps = {
  /** Returns the verified identity, or null when there is no valid session. */
  readSession: () => Promise<StaffIdentity | null>;
  memberships: MembershipReader;
  /** Server-known registry lookup. Never a client-supplied mapping. */
  resolveRestaurantById: (id: string) => Promise<Restaurant | null>;
  resolveRestaurantBySlug: (slug: string) => Promise<Restaurant | null>;
};

/**
 * Resolves the signed-in staff member and the restaurants they may see.
 *
 * A lookup failure denies with `unavailable` rather than returning an empty
 * restaurant list. An empty list is a legitimate answer meaning "provisioned
 * but not yet assigned", and a staff member seeing that page would reasonably
 * conclude their account is fine. A database outage must not look like that.
 */
export async function resolveStaffContext(
  deps: StaffAccessDeps,
): Promise<AccessResult<StaffContext>> {
  let identity: StaffIdentity | null;
  try {
    identity = await deps.readSession();
  } catch {
    // Session validation itself failed — the auth database is unreachable, or
    // the library threw. Deny; never treat an error as a valid session.
    return { ok: false, denial: { reason: "unavailable" } };
  }

  if (!identity) return { ok: false, denial: { reason: "unauthenticated" } };

  let restaurantIds: string[];
  try {
    restaurantIds = await deps.memberships.listRestaurantIds(identity.userId);
  } catch {
    return { ok: false, denial: { reason: "unavailable" } };
  }

  const restaurants: Restaurant[] = [];
  for (const id of restaurantIds) {
    // Membership rows are checked against the registry, so a row naming a
    // restaurant we no longer serve contributes nothing instead of producing
    // a broken entry.
    let restaurant: Restaurant | null;
    try {
      restaurant = await deps.resolveRestaurantById(id);
    } catch {
      return { ok: false, denial: { reason: "unavailable" } };
    }
    if (restaurant) restaurants.push(restaurant);
  }

  return { ok: true, value: { identity, restaurants } };
}

/**
 * The single gate for "may this account act on this restaurant?".
 *
 * Order matters and is deliberate:
 *   1. a valid session, else `unauthenticated`;
 *   2. the slug resolves through SERVER-KNOWN registry data, else
 *      `unknown_restaurant` — an unresolvable slug never reaches a
 *      membership query;
 *   3. a membership row read LIVE from the database, else `forbidden`.
 *
 * Step 3 is read on every call, never cached across requests. That is what
 * makes membership removal take effect on the staff member's very next
 * request rather than whenever a cache happened to expire.
 */
export async function requireRestaurantAccess(
  restaurantSlug: string,
  deps: StaffAccessDeps,
): Promise<AccessResult<{ identity: StaffIdentity; restaurant: Restaurant }>> {
  let identity: StaffIdentity | null;
  try {
    identity = await deps.readSession();
  } catch {
    return { ok: false, denial: { reason: "unavailable" } };
  }
  if (!identity) return { ok: false, denial: { reason: "unauthenticated" } };

  let restaurant: Restaurant | null;
  try {
    restaurant = await deps.resolveRestaurantBySlug(restaurantSlug);
  } catch {
    return { ok: false, denial: { reason: "unavailable" } };
  }
  // The slug came from a URL, so it is untrusted input. It buys nothing until
  // it resolves to a restaurant the server itself knows about.
  if (!restaurant) {
    return { ok: false, denial: { reason: "unknown_restaurant" } };
  }

  let allowed: boolean;
  try {
    allowed = await deps.memberships.hasMembership(
      identity.userId,
      restaurant.id,
    );
  } catch {
    return { ok: false, denial: { reason: "unavailable" } };
  }

  if (!allowed) return { ok: false, denial: { reason: "forbidden" } };

  return { ok: true, value: { identity, restaurant } };
}
