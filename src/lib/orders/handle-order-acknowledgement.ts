import type { Restaurant } from "@/lib/domain/types";
import type { AccessResult, StaffIdentity } from "@/lib/auth/staff-access";
import { isTrustedOrigin } from "@/lib/auth/trusted-origin";
import { isOrderId } from "@/lib/order/short-order-reference";
import {
  decodeCursor,
  encodeCursor,
  parseStaffOrderFilter,
  DEFAULT_STAFF_ORDER_FILTER,
} from "./staff-order-list";
import type { StaffOrderCursor, StaffOrderFilter } from "./staff-order-list";
import type {
  AcknowledgeOrderInput,
  AcknowledgeOrderResult,
} from "./order-acknowledgement";

/**
 * The acknowledgement mutation, end to end, in ONE place that the route calls
 * and the tests drive.
 *
 * Same reason as `loadStaffOrderInbox`: the sequence itself is the thing worth
 * testing — check the origin, check the session and live membership, and only
 * then write, scoped to the restaurant id the check resolved. A test that
 * re-implemented that sequence would prove its own copy correct while the
 * shipped route drifted away from it unnoticed.
 *
 * Everything the request carries is untrusted: the slug, the order id and the
 * pagination cursor all come from hidden form fields. None of them is used as
 * anything but an input to a check, and the acting user id comes from the
 * verified session rather than the body.
 */

/** Generic codes only. Nothing here reveals whether an order exists. */
export type AcknowledgementError =
  /** The page is out of date, or the order is not this restaurant's. */
  | "stale"
  /** The write could not be completed. */
  | "failed";

/** The closed set, as a value so membership can be tested without `in`. */
const ACKNOWLEDGEMENT_ERRORS: readonly AcknowledgementError[] = [
  "stale",
  "failed",
];

/**
 * Parses the `ackError` query parameter into a code, or null.
 *
 * Deliberately NOT `raw in SOME_OBJECT`, which the inbox used to do and which
 * is wrong in two ways that were both measured rather than assumed:
 *
 *   - `in` converts its left operand to a property key, so `["failed"]`
 *     stringifies to `"failed"` and PASSES. A repeated `?ackError=` arrives
 *     as an array and must not render a banner.
 *   - `in` walks the prototype chain, so `"constructor"`, `"__proto__"`,
 *     `"toString"`, `"valueOf"` and `"hasOwnProperty"` all pass. The lookup
 *     then yields a function or `Object.prototype`, which reached the
 *     translator and then React as a child — an error on a staff page, from a
 *     query string.
 *
 * `includes` on a literal array consults no prototype and coerces nothing, so
 * only one of exactly two strings can get through. A non-string — array,
 * absent, anything else — is null, and null renders nothing.
 */
export function parseAcknowledgementError(
  raw: string | string[] | undefined,
): AcknowledgementError | null {
  if (typeof raw !== "string") return null;
  return ACKNOWLEDGEMENT_ERRORS.includes(raw as AcknowledgementError)
    ? (raw as AcknowledgementError)
    : null;
}

export type AcknowledgementDeps = {
  /** The real `getRestaurantAccess` in production. */
  access: (
    restaurantSlug: string,
  ) => Promise<
    AccessResult<{ identity: StaffIdentity; restaurant: Restaurant }>
  >;
  /** Receives the RESOLVED restaurant id and the session's user id. */
  acknowledge: (input: AcknowledgeOrderInput) => Promise<AcknowledgeOrderResult>;
  /** The configured trusted origins. Injected so a test can pin them. */
  trustedOrigins: () => readonly string[];
  /** Server clock. Injected so a test can pin the recorded timestamp. */
  now?: () => number;
};

/** A slug is a short registry key; anything longer cannot resolve. */
const MAX_RESTAURANT_SLUG_LENGTH = 64;

/**
 * The inbox URL to return to, built entirely from server-side values.
 *
 * The slug is the one the access check RESOLVED from the registry, never the
 * submitted string; the cursor is re-encoded from a decoded cursor rather than
 * echoed; and the filter is a member of a closed set, not the submitted
 * string — so no client-supplied text can reach the `Location` header. The
 * error code is likewise closed, and the inbox renders only codes it knows.
 *
 * The default filter is omitted rather than written out, so «Все» keeps the
 * plain `/staff/<slug>/orders` URL it has always had.
 */
export function buildInboxPath(
  restaurantSlug: string,
  cursor: StaffOrderCursor | null,
  filter: StaffOrderFilter,
  error: AcknowledgementError | null,
): string {
  const params = new URLSearchParams();
  if (filter !== DEFAULT_STAFF_ORDER_FILTER) params.set("filter", filter);
  if (cursor) params.set("after", encodeCursor(cursor));
  if (error) params.set("ackError", error);
  const query = params.toString();
  return `/staff/${encodeURIComponent(restaurantSlug)}/orders${query ? `?${query}` : ""}`;
}

/** 303 so the browser follows with GET and a refresh cannot re-post. */
function seeOther(path: string, requestUrl: string): Response {
  return new Response(null, {
    status: 303,
    headers: {
      Location: new URL(path, new URL(requestUrl).origin).toString(),
      // A shared cache serving one staff member's redirect to another would
      // be a cross-user leak, and this response is per-session by definition.
      "Cache-Control": "no-store",
    },
  });
}

/** Accepts the native form encoding, and JSON for any later enhancement. */
async function readFields(
  request: Request,
): Promise<Record<string, string> | null> {
  try {
    const contentType = request.headers.get("Content-Type") ?? "";
    if (contentType.includes("application/json")) {
      const body = (await request.json()) as Record<string, unknown>;
      const fields: Record<string, string> = {};
      for (const [key, value] of Object.entries(body)) {
        if (typeof value === "string") fields[key] = value;
      }
      return fields;
    }
    const form = await request.formData();
    const fields: Record<string, string> = {};
    for (const [key, value] of form.entries()) {
      if (typeof value === "string") fields[key] = value;
    }
    return fields;
  } catch {
    return null;
  }
}

/**
 * Records an acknowledgement, then redirects back to the inbox.
 *
 * Nothing is reported as acknowledged from this handler's own knowledge. It
 * redirects, the inbox re-renders, and what a staff member sees is read back
 * from the database — so a write that failed cannot be displayed as success,
 * because there is no client state for it to be displayed from.
 *
 * Ordering is deliberate:
 *   1. origin — refused before the body is even read, so a cross-site
 *      submission performs no work and no write;
 *   2. the body, and the slug it names;
 *   3. session and live membership, via `access`, on every single request —
 *      which is what makes a revoked membership take effect on the very next
 *      press rather than at some cache expiry;
 *   4. the order id's SHAPE, after authorization, so an unauthorized caller
 *      learns nothing about which ids are well-formed;
 *   5. the write, scoped to the resolved restaurant id.
 *
 * The pagination cursor and the view filter are decoded for the REDIRECT only
 * and deliberately cannot affect step 5. An unusable cursor returns the newest
 * page and an unusable filter returns «Все» — the same thing the inbox does
 * with a bad `?after=` or `?filter=` — and neither ever invalidates an
 * otherwise valid acknowledgement. A valid filter is preserved, so pressing
 * the button in «Непросмотренные» returns to «Непросмотренные». An unusable
 * order id, and any failed check, write nothing at all.
 */
export async function handleOrderAcknowledgement(
  request: Request,
  deps: AcknowledgementDeps,
): Promise<Response> {
  if (!isTrustedOrigin(request, deps.trustedOrigins())) {
    // Bodiless: a rejected cross-site attempt is told nothing about the
    // surface it reached. No header, cookie or token is logged anywhere.
    return new Response(null, {
      status: 403,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const fields = await readFields(request);
  const slug = fields?.restaurant ?? "";
  // Without a usable slug there is no inbox to return to, so the landing page
  // is the only honest destination. It lists exactly the restaurants this
  // account may see, and re-checks the session itself.
  if (slug === "" || slug.length > MAX_RESTAURANT_SLUG_LENGTH) {
    return seeOther("/staff", request.url);
  }

  const access = await deps.access(slug);
  if (!access.ok) {
    // Only a genuinely absent session goes to the login page. `forbidden`,
    // `unknown_restaurant` and `unavailable` go to the landing page, which
    // renders each of those states honestly instead of presenting an outage
    // or a missing membership as a credentials problem.
    return seeOther(
      access.denial.reason === "unauthenticated" ? "/staff/login" : "/staff",
      request.url,
    );
  }

  const { identity, restaurant } = access.value;
  // Both decoded for the redirect only. Neither is ever a condition of the
  // write: an unusable cursor or filter returns the reader to a sane view, it
  // does not invalidate an otherwise valid acknowledgement.
  const cursor = decodeCursor(fields?.after);
  const filter = parseStaffOrderFilter(fields?.filter);
  const orderId = fields?.orderId ?? "";

  // Bounded and shape-checked before it can reach SQL. A value outside the
  // shape the store issues cannot match any row, so rejecting it here keeps a
  // pointless query off the database — and writes nothing.
  if (!isOrderId(orderId)) {
    return seeOther(
      buildInboxPath(restaurant.slug, cursor, filter, "stale"),
      request.url,
    );
  }

  let result: AcknowledgeOrderResult;
  try {
    result = await deps.acknowledge({
      restaurantId: restaurant.id,
      orderId,
      userId: identity.userId,
      acknowledgedAt: (deps.now ?? Date.now)(),
    });
  } catch {
    // Fails closed and visibly. The inbox shows a generic failure; it must
    // never render the order as acknowledged on the strength of a write we
    // could not complete.
    return seeOther(
      buildInboxPath(restaurant.slug, cursor, filter, "failed"),
      request.url,
    );
  }

  // `created` and `already` are both successes with nothing to apologise for:
  // the order is acknowledged, and the inbox will show the first winner's
  // actor and time either way. `absent` means the page was out of date, or
  // the order belongs to another restaurant — one indistinguishable answer.
  return seeOther(
    buildInboxPath(
      restaurant.slug,
      cursor,
      filter,
      result.outcome === "absent" ? "stale" : null,
    ),
    request.url,
  );
}
