import { getPool } from "@/lib/orders/db/pool";
import { getRestaurantAccess } from "@/lib/auth/require-staff";
import { trustedOrigins } from "@/lib/auth/options";
import { acknowledgeOrder } from "@/lib/orders/order-acknowledgement";
import { handleOrderAcknowledgement } from "@/lib/orders/handle-order-acknowledgement";

/**
 * The acknowledge button's POST target. A thin adapter: the sequence — and
 * its tests — live in `handle-order-acknowledgement`.
 *
 * There is deliberately NO GET handler. A staff write must not be reachable
 * by navigation, by a prefetch, or by anything following a link.
 */
export async function POST(request: Request): Promise<Response> {
  return handleOrderAcknowledgement(request, {
    access: getRestaurantAccess,
    acknowledge: (input) => acknowledgeOrder(getPool(), input),
    trustedOrigins,
  });
}
