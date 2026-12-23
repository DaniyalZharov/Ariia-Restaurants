import type { Pool } from "pg";
import { OrderStoreError } from "@/lib/orders/types";

/**
 * Restaurant membership — Ariia's authorization data, owned by us rather than
 * by the auth library.
 *
 * One membership row means "this account may see this restaurant's data", and
 * that is the whole role model for now: there is no hierarchy, no permission
 * set, and deliberately no organization plugin, which would bring invitations
 * and role tiers that are out of scope.
 *
 * `restaurant_id` holds our registry ids (`rst_ariia`) and is intentionally
 * NOT a foreign key: restaurants live in a static registry, not the database.
 * A membership is therefore only meaningful once the id has been resolved
 * through `resolveTenantById` — which `requireRestaurantAccess` does.
 */

/**
 * Reads memberships. An interface rather than a concrete function so the
 * authorization helpers can be tested without a database, and so a failure
 * can be simulated — the deny-on-failure rule is the one that most needs a
 * test and is the hardest to trigger against a healthy server.
 */
export interface MembershipReader {
  listRestaurantIds(userId: string): Promise<string[]>;
  hasMembership(userId: string, restaurantId: string): Promise<boolean>;
}

/**
 * PostgreSQL-backed reader.
 *
 * Every method throws `OrderStoreError` on failure rather than returning an
 * empty list. That distinction is the whole point: an empty list means "this
 * account has no memberships", while a throw means "we do not know". Collapsing
 * the two would let a database outage read as a legitimate no-access answer —
 * harmless here, but the same mistake in `hasMembership` would be an outage
 * silently granting or denying based on a guess.
 */
export class PostgresMembershipReader implements MembershipReader {
  constructor(private readonly pool: Pool) {}

  async listRestaurantIds(userId: string): Promise<string[]> {
    try {
      const { rows } = await this.pool.query<{ restaurant_id: string }>(
        `SELECT restaurant_id FROM staff_membership
          WHERE user_id = $1
          ORDER BY created_at, restaurant_id`,
        [userId],
      );
      return rows.map((row) => row.restaurant_id);
    } catch (cause) {
      throw new OrderStoreError("Membership lookup failed", { cause });
    }
  }

  async hasMembership(userId: string, restaurantId: string): Promise<boolean> {
    try {
      // `SELECT 1 ... LIMIT 1` rather than a count: the question is existence,
      // and the primary key makes it an index-only probe.
      const { rows } = await this.pool.query(
        `SELECT 1 FROM staff_membership
          WHERE user_id = $1 AND restaurant_id = $2
          LIMIT 1`,
        [userId, restaurantId],
      );
      return rows.length > 0;
    } catch (cause) {
      throw new OrderStoreError("Membership check failed", { cause });
    }
  }
}
