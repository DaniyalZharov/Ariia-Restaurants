import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { getPool } from "@/lib/orders/db/pool";
import { resolveTenant, resolveTenantById } from "@/lib/tenant/resolve-tenant";
import { getStaffAuth } from "./auth";
import { PostgresMembershipReader } from "./membership";
import {
  requireRestaurantAccess,
  resolveStaffContext,
  type AccessResult,
  type StaffAccessDeps,
  type StaffContext,
  type StaffIdentity,
} from "./staff-access";
import type { Restaurant } from "@/lib/domain/types";

/**
 * The production binding of the authorization rules — the Data Access Layer
 * the Next.js docs recommend, which is where authorization is actually
 * enforced.
 *
 * There is no Proxy/middleware in this step, by design. The installed Next.js
 * guidance says Proxy "should not be your only line of defense" and that
 * checks belong "as close as possible to your data source"; and Better Auth's
 * own `getSessionCookie` only tests that a cookie EXISTS without validating
 * it. A layout check or hidden UI is not authorization either — every
 * protected page and handler calls into here, and 13C.2's order queries will
 * take a verified context rather than a slug.
 */

/**
 * Reads and VALIDATES the session through the library on every call.
 *
 * `cache` memoizes this for the duration of one render pass, so a layout and
 * the page beneath it share a single database read. That is request-scoped
 * only — React clears it between requests — so it never becomes a permission
 * cache across requests.
 */
const readSession = cache(async (): Promise<StaffIdentity | null> => {
  const session = await getStaffAuth().api.getSession({
    headers: await headers(),
  });
  if (!session?.user?.id) return null;
  return { userId: session.user.id, email: session.user.email };
});

function deps(): StaffAccessDeps {
  return {
    readSession,
    memberships: new PostgresMembershipReader(getPool()),
    resolveRestaurantById: resolveTenantById,
    resolveRestaurantBySlug: resolveTenant,
  };
}

/** Signed-in identity plus the restaurants this account may actually see. */
export function getStaffContext(): Promise<AccessResult<StaffContext>> {
  return resolveStaffContext(deps());
}

/** The gate for a restaurant-scoped surface. Used by 13C.2's inbox. */
export function getRestaurantAccess(
  restaurantSlug: string,
): Promise<AccessResult<{ identity: StaffIdentity; restaurant: Restaurant }>> {
  return requireRestaurantAccess(restaurantSlug, deps());
}
