import type { MenuItem, Restaurant } from "@/lib/domain/types";
import type { MenuData } from "@/lib/menu/get-menu";
import type { OrderValidationErrorCode } from "@/lib/order/types";
import { parseOrderRequest, validateOrder } from "@/lib/order/validate-order";
import { computeOrderFingerprint } from "./order-fingerprint";
import type { OrderStore } from "./types";

/**
 * Ariia's order-creation boundary, as pure logic with injected dependencies.
 *
 * It lives here rather than inside `route.ts` for one practical reason: the
 * route module reaches for the real PostgreSQL pool, and ordinary tests must
 * not need a database to exercise parsing, validation, replay and conflict.
 * The route is a thin adapter that supplies production dependencies.
 *
 * A 201 from here means the request parsed, the restaurant resolved from
 * server-known data, every line validated against the CURRENT menu, the order
 * was repriced entirely server-side, the canonical subtotal matched what the
 * guest consented to, and the order is **durably recorded in Ariia's own
 * database** under the returned id.
 *
 * It does NOT mean restaurant staff, a kitchen, a printer, iiko, or r_keeper
 * received anything. Ariia records the order; nobody has been handed it.
 */

/** HTTP-layer only, so the domain's union stays transport-independent. */
type OrderApiErrorCode =
  | OrderValidationErrorCode
  | "PRICE_CHANGED"
  | "IDEMPOTENCY_KEY_REUSED"
  | "INTERNAL_ERROR";

export type OrderSubmissionDeps = {
  store: OrderStore;
  resolveTenant: (slug: string) => Promise<Restaurant | null>;
  getMenu: (restaurant: Restaurant) => Promise<MenuData>;
  /** Injected so the clock-skew rules stay testable rather than flaky. */
  now: () => number;
};

/**
 * Submission responses must never be cached or revalidated from a cache.
 * `no-store` on every path, including errors: a replayed 201 is correct to
 * re-fetch from the server, and a cached 409 or 422 would be actively
 * misleading once the guest has fixed the problem.
 */
function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function errorResponse(code: OrderApiErrorCode, status: number): Response {
  return jsonResponse({ ok: false, error: { code } }, status);
}

/**
 * Business validation failures are 422 — the request was well-formed, the
 * order simply is not acceptable. INVALID_REQUEST keeps the 400 its
 * structural namesake gets; reaching it here would mean the slug the tenant
 * was resolved by no longer matches the resolved tenant, which is a wiring
 * fault rather than a business rule.
 */
function businessErrorStatus(code: OrderValidationErrorCode): number {
  return code === "INVALID_REQUEST" ? 400 : 422;
}

export async function handleOrderSubmission(
  request: Request,
  deps: OrderSubmissionDeps,
): Promise<Response> {
  // Malformed JSON is the client's mistake, so it must not surface as a 500.
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return errorResponse("INVALID_REQUEST", 400);
  }

  // 1. Structural parsing, including the idempotency key's type, length and
  //    alphabet. A missing or malformed key is rejected outright — the server
  //    never substitutes one it generated.
  const parsed = parseOrderRequest(raw);
  if (!parsed.ok) {
    return errorResponse(parsed.code, 400);
  }

  // 2. Tenant resolution, which must precede the store lookup: a key is only
  //    ever meaningful scoped to one restaurant.
  const restaurant = await deps.resolveTenant(parsed.request.restaurantSlug);
  if (!restaurant) {
    // Generic and bodiless, matching the service-request route: the response
    // discloses no tenant detail and no reason. It does not make enumeration
    // impossible — a known slug still behaves differently — and that
    // difference is observable.
    return new Response(null, { status: 404 });
  }

  try {
    // 3. Canonical fingerprint of the request INTENT, computable without menu
    //    data. That is what lets step 4 run before revalidation.
    const fingerprint = computeOrderFingerprint({
      restaurantId: restaurant.id,
      request: parsed.request,
    });

    // 4. Replay lookup, deliberately BEFORE fresh menu/session/price checks.
    //    An order that was accepted must stay recoverable afterwards: the
    //    session may since have expired, an item may have sold out, prices may
    //    have changed. Re-judging an existing order against a later world
    //    would deny a guest the confirmation for an order that really exists.
    const existing = await deps.store.findByIdempotencyKey(
      restaurant.id,
      parsed.request.idempotencyKey,
    );

    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        // 6. Same key, different intent — including a fingerprint VERSION
        //    change, since the version is part of the stored value. Never the
        //    stored order, which belongs to a different submission.
        return errorResponse("IDEMPOTENCY_KEY_REUSED", 409);
      }
      // 5. Byte-identical replay of the original success, not a re-derived
      //    one: same orderId, same acceptedAt, same body.
      return jsonResponse(existing.response, 201);
    }

    // 7. No record, so this is a genuinely new submission and gets the full
    //    existing server-authoritative treatment — unchanged from Step 11B.
    const menu = await deps.getMenu(restaurant);

    // The guest-visible menu is exactly the orderable set, so getMenu's own
    // filtering is the authority and nothing is re-derived here: an inactive
    // item is already absent and becomes INVALID_ITEM, while an
    // active-but-unavailable item is retained and can reach ITEM_UNAVAILABLE.
    // A popular item appears in two sections as the SAME object reference, so
    // the plain Map overwrite collapses that duplication unambiguously.
    const itemsById = new Map<string, MenuItem>();
    for (const section of menu.sections) {
      for (const item of section.items) {
        itemsById.set(item.id, item);
      }
    }

    const result = validateOrder(parsed.request, {
      restaurant,
      findItem: (itemId: string) => itemsById.get(itemId),
      now: deps.now(),
    });

    if (!result.ok) {
      if (result.code === "PRICE_CHANGED") {
        // The one failure carrying data back, because it is the one the guest
        // can resolve. No order exists: the store is not touched, no id is
        // generated, and the key stays unused and reusable.
        return jsonResponse(
          { ok: false, error: { code: result.code }, draft: result.draft },
          409,
        );
      }
      return errorResponse(result.code, businessErrorStatus(result.code));
    }

    // 8. Atomic acceptance. The store resolves the race itself through a
    //    database constraint, so a concurrent retry that arrived between the
    //    lookup above and this call still yields one order.
    const accepted = await deps.store.acceptOrder({
      restaurantId: restaurant.id,
      idempotencyKey: parsed.request.idempotencyKey,
      fingerprint,
      draft: result.draft,
    });

    if (accepted.outcome === "conflict") {
      // Only reachable when a different submission claimed this key in that
      // window. The order just validated was never stored.
      return errorResponse("IDEMPOTENCY_KEY_REUSED", 409);
    }

    // `created` and `replayed` are both 201 with the stored response: from the
    // guest's side an order exists either way, and the distinction is ours.
    return jsonResponse(accepted.stored.response, 201);
  } catch {
    // Covers a pricing-integrity throw from the validator (our menu data is
    // malformed, never the guest's fault) and any storage failure. There is
    // deliberately NO fallback to an in-memory or mock store: quietly losing
    // an accepted order is worse than failing the request that would have
    // created it.
    //
    // The response carries a generic code and nothing else — no SQL, no
    // driver message, no connection detail, no credentials. The thrown value
    // is not forwarded and not logged with the request body attached.
    return errorResponse("INTERNAL_ERROR", 500);
  }
}
