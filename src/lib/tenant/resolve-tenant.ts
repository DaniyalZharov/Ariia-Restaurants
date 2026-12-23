import type { Restaurant } from "@/lib/domain/types";
import { restaurant as ariia } from "@/data/restaurants/ariia/restaurant";

// Static registry today; swap the body for a database/API lookup later
// without touching any caller — resolveTenant's signature is the seam.
const RESTAURANTS: readonly Restaurant[] = [ariia];

/**
 * Resolves a restaurant slug to its data, or `null` if unknown. Never calls
 * `notFound()` — that decision belongs to the route/layout layer, which is
 * the only place that knows whether a 404 or some other handling is right.
 */
export async function resolveTenant(slug: string): Promise<Restaurant | null> {
  return RESTAURANTS.find((restaurant) => restaurant.slug === slug) ?? null;
}

/**
 * Resolves a restaurant by its canonical id rather than its slug — needed by
 * the service-requests API, whose request body carries `restaurantId` (the
 * stable id), not the route slug. Reuses the same static registry as
 * `resolveTenant`; not a second tenant list.
 */
export async function resolveTenantById(
  id: string,
): Promise<Restaurant | null> {
  return RESTAURANTS.find((restaurant) => restaurant.id === id) ?? null;
}
