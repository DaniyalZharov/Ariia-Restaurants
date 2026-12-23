import type { Restaurant } from "@/lib/domain/types";
import type { AccessDenial, AccessResult, StaffIdentity } from "@/lib/auth/staff-access";
import {
  decodeCursor,
  parseStaffOrderFilter,
  type StaffOrder,
  type StaffOrderCursor,
  type StaffOrderFilter,
  type StaffOrderPage,
} from "./staff-order-list";

/**
 * The inbox's authorization-to-query orchestration, in ONE place that the
 * page calls and the tests drive.
 *
 * It exists because the sequence itself is the thing worth testing — check
 * access, and only then read, scoped to the id the check resolved. A test
 * that re-implemented that sequence would prove its own copy correct while
 * the shipped page could drift away from it unnoticed. Both reads below —
 * the page and the unviewed count — are inside that same post-authorization
 * branch, so both inherit the guarantee that a denial performs none of them.
 *
 * Every dependency is injected, so the real-database tests can authorize
 * against a test tenant without touching the production registry, and can
 * count reads to prove a denial performs zero of them.
 */

export type StaffInboxDeps = {
  /** The real `getRestaurantAccess` in production. */
  access: (
    restaurantSlug: string,
  ) => Promise<AccessResult<{ identity: StaffIdentity; restaurant: Restaurant }>>;
  /**
   * Reads one page. Receives the restaurant id the access check RESOLVED —
   * never a slug from the URL — and the validated filter. It is only ever
   * called after a successful check, which the read-count assertions pin.
   */
  fetchPage: (
    restaurantId: string,
    cursor: StaffOrderCursor | null,
    filter: StaffOrderFilter,
  ) => Promise<StaffOrderPage>;
  /**
   * Counts the restaurant's unacknowledged orders. Deliberately takes no
   * cursor: the count describes the whole restaurant, not the page.
   */
  countUnacknowledged: (restaurantId: string) => Promise<number>;
};

/**
 * What the URL asked for. Both fields are untrusted, and both admit
 * `string[]` because that is what a REPEATED query parameter delivers.
 * `decodeCursor` and `parseStaffOrderFilter` each guard on `typeof` and fall
 * back to their defaults, so an array-shaped value yields the newest page of
 * «Все» rather than an error — the types say so rather than leaving it to a
 * caller's narrower declaration.
 */
export type StaffInboxRequest = {
  after?: string | string[];
  filter?: string | string[];
};

export type StaffInboxResult =
  /** The check refused. No order read and no count happened. */
  | { kind: "denied"; denial: AccessDenial }
  /**
   * The check passed but the PAGE read failed — a database outage, or a
   * corrupted snapshot. Deliberately its own outcome: it must render as
   * "unavailable", never as an empty inbox and never as a credentials or
   * membership problem. The count is carried anyway when it happened to
   * succeed, because the two reads fail independently.
   */
  | {
      kind: "unavailable";
      restaurant: Restaurant;
      filter: StaffOrderFilter;
      unacknowledgedCount: number | null;
    }
  | {
      kind: "page";
      restaurant: Restaurant;
      orders: StaffOrder[];
      nextCursor: StaffOrderCursor | null;
      /** True when a cursor was in play, so the UI can offer "back to latest". */
      paged: boolean;
      /**
       * The cursor this page was actually read at, already validated — null
       * for the newest page and for a cursor that would not decode. Returned
       * so the acknowledge form can carry the reader back to the page they
       * pressed the button on, without ever echoing the raw query value.
       */
      cursor: StaffOrderCursor | null;
      /** The validated view. Every link and form on the page carries it. */
      filter: StaffOrderFilter;
      /**
       * Restaurant-wide count of unacknowledged orders, or **null when it
       * could not be read**. Null and 0 are different answers and must stay
       * different all the way to the markup: 0 means caught up, null means we
       * do not know.
       */
      unacknowledgedCount: number | null;
    };

/**
 * Authorize, then read. The order is the invariant: a denial returns before
 * either read is reachable at all, so an unauthenticated or forbidden request
 * performs zero order reads and zero counts rather than reading and then
 * discarding.
 *
 * A malformed `?after=` decodes to null and yields the newest page — never an
 * error. A malformed `?filter=` falls back to «Все» the same way.
 *
 * **The two reads are separate statements and therefore use INDEPENDENT
 * SNAPSHOTS.** They are issued concurrently, and nothing here makes them
 * mutually consistent: orders arriving and acknowledgements landing between
 * them can leave the count disagreeing with the list, and the disagreement is
 * not bounded to a single order — a busy minute can move several. That is
 * accepted for this manually-refreshed milestone, where the whole render is
 * already stale the moment it paints and the count's job is to prompt a
 * refresh. It is NOT a transactional guarantee and NOT a live count, and must
 * not be described as either.
 *
 * They are also caught independently, so a failed count cannot take down a
 * list that was read successfully, and a failed list is still reported as
 * `unavailable` rather than as an empty one.
 */
export async function loadStaffOrderInbox(
  restaurantSlug: string,
  request: StaffInboxRequest,
  deps: StaffInboxDeps,
): Promise<StaffInboxResult> {
  const access = await deps.access(restaurantSlug);
  if (!access.ok) {
    return { kind: "denied", denial: access.denial };
  }

  const { restaurant } = access.value;
  const cursor = decodeCursor(request.after);
  const filter = parseStaffOrderFilter(request.filter);

  const [page, count] = await Promise.all([
    deps.fetchPage(restaurant.id, cursor, filter).then(
      (value) => ({ ok: true as const, value }),
      // Fails closed, and distinctly. The caller renders the unavailable
      // state; it must not fall back to an empty list, which would let staff
      // believe a quiet service was a working one.
      () => ({ ok: false as const }),
    ),
    deps.countUnacknowledged(restaurant.id).then(
      (value) => ({ ok: true as const, value }),
      () => ({ ok: false as const }),
    ),
  ]);

  const unacknowledgedCount = count.ok ? count.value : null;

  if (!page.ok) {
    return { kind: "unavailable", restaurant, filter, unacknowledgedCount };
  }

  return {
    kind: "page",
    restaurant,
    orders: page.value.orders,
    nextCursor: page.value.nextCursor,
    paged: cursor !== null,
    cursor,
    filter,
    unacknowledgedCount,
  };
}
