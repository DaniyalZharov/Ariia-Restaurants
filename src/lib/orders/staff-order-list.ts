import type { Pool } from "pg";
import {
  MAX_ORDER_IDEMPOTENCY_KEY_LENGTH,
} from "@/lib/order/constants";
import { shortOrderReference } from "@/lib/order/short-order-reference";
import { OrderStoreError } from "./types";
import type { AcceptedOrderRecord } from "./types";
import type { OrderLineLabels, StoredText } from "@/lib/order/types";

/**
 * The staff inbox's read path: a bounded, deterministic, newest-first page of
 * one restaurant's persisted orders.
 *
 * Read-only by construction — there is no update or delete here. Opening,
 * refreshing and paging the inbox write nothing, which is exactly what makes
 * "acknowledged" mean an explicit press of a button and not merely that
 * someone looked at the page. "Accepted" throughout means **Ariia recorded
 * it**. No kitchen, printer, POS, iiko or r_keeper has received anything,
 * and an acknowledgement does not change that.
 */

/** One page. 25 shown; see `fetchStaffOrderPage` for why 26 are fetched. */
export const STAFF_ORDER_PAGE_SIZE = 25;

/**
 * Which orders a view shows. A closed set — never a string from a URL.
 *
 * `unacknowledged` is a VIEW over the same orders, not a status: there is no
 * state stored on an order saying "unviewed", only the presence or absence of
 * an acknowledgement row. Authorized under a narrow scope exception covering
 * these two staff-inbox views and their count, and nothing else.
 */
export type StaffOrderFilter = "all" | "unacknowledged";

/** «Все». What a bare URL, an unknown value and a missing value all mean. */
export const DEFAULT_STAFF_ORDER_FILTER: StaffOrderFilter = "all";

/**
 * Parses the `filter` query parameter, or falls back to the default.
 *
 * Falling back rather than erroring is the same rule the cursor follows: a
 * hand-edited, duplicated or hostile value must render a real page, not a
 * 500. And like the inbox's `ackError`, only a member of the closed set is
 * ever acted on, so the query string cannot become rendered text or reach
 * SQL.
 */
export function parseStaffOrderFilter(
  raw: string | string[] | undefined,
): StaffOrderFilter {
  return raw === "unacknowledged" ? "unacknowledged" : DEFAULT_STAFF_ORDER_FILTER;
}

/**
 * What the UI is allowed to see. Deliberately narrow: no `idempotency_key`
 * (a replay capability), no `fingerprint` or `fingerprint_version`, no
 * `response_payload`, no `created_at`, no `restaurant_id`, and not the stored
 * line `key` (an internal identity string). The acknowledging account's
 * `user_id` is excluded for the same reason — only a display label reaches
 * the page. Nothing here can leak an idempotency or session internal into
 * HTML.
 */
export type StaffOrderLine = {
  itemId: string;
  quantity: number;
  /** From the SNAPSHOT. Never recomputed from the current menu. */
  unitPrice: number;
  /** From the SNAPSHOT. */
  lineTotal: number;
  comment?: string;
  selectedModifiers: Array<{ groupId: string; optionIds: string[] }>;
  /**
   * Labels captured from the menu at acceptance. **Absent on legacy orders**
   * accepted before snapshot labels existed — never "no name". The staff
   * label resolver treats absence as the signal to fall back.
   */
  labels?: OrderLineLabels;
};

/**
 * Who acknowledged this order, and when.
 *
 * `actorLabel` is the acknowledging account's **current** email, resolved by a
 * join at read time — not a historical identity snapshot. If that account's
 * address changes, this label changes with it; the acknowledgement is still
 * the same event at the same time. It is deliberately unlike the dish and
 * modifier labels, which ARE snapshotted, because an email identifies a
 * person rather than restaurant content.
 *
 * `null` means that account has since been deleted. It never means
 * "acknowledged by nobody" — the acknowledgement and its time survive the
 * actor on purpose.
 */
export type StaffOrderAcknowledgement = {
  /** Milliseconds since epoch, server clock at acknowledgement. */
  at: number;
  actorLabel: string | null;
};

export type StaffOrder = {
  /** Full id — the only value safe to treat as a reference. */
  orderId: string;
  /** Compact display form, or null when the id is not the expected shape. */
  reference: string | null;
  tableCode: string;
  /** Milliseconds since epoch, server clock at acceptance. */
  acceptedAt: number;
  /** From the SNAPSHOT. */
  subtotal: number;
  lines: StaffOrderLine[];
  /** `null` when no staff acknowledgement has been recorded. */
  acknowledgement: StaffOrderAcknowledgement | null;
};

/** Opaque to the UI; encoded into the URL by `encodeCursor`. */
export type StaffOrderCursor = {
  acceptedAt: number;
  orderId: string;
};

export type StaffOrderPage = {
  orders: StaffOrder[];
  /** Cursor for the next (older) page, or null when this is the last one. */
  nextCursor: StaffOrderCursor | null;
};

/**
 * `(accepted_at, order_id) <` is a row-value comparison, which PostgreSQL
 * evaluates lexicographically — exactly the keyset semantics this needs, and
 * matched by the composite index from migration 004.
 *
 * Keyset rather than OFFSET on purpose: with OFFSET, an order arriving
 * between two page views shifts every later row, so staff would see a
 * duplicate at one boundary and miss a row at another. A cursor is anchored
 * to a row, so inserts cannot disturb a page already being paged past.
 *
 * Every value is a bound parameter. No fragment of the cursor or the
 * restaurant id is ever interpolated into SQL.
 */
/**
 * Shared so the two paged queries cannot drift apart in their columns or
 * their joins — only the `WHERE` differs between them.
 *
 * Both joins are LEFT joins and both are optional by design: an order with no
 * acknowledgement row yields nulls, and an acknowledgement whose account was
 * deleted yields a null email. Neither can remove an order from the page.
 */
const PAGE_SELECT = `
  SELECT o.order_id, o.accepted_at, o.order_snapshot,
         a.acknowledged_at, a.acknowledged_by_user_id,
         u."email" AS acknowledged_by_email
    FROM orders o
    LEFT JOIN order_acknowledgement a ON a.order_id = o.order_id
    LEFT JOIN "user" u ON u."id" = a.acknowledged_by_user_id
`;

/**
 * The filter is a predicate in the `WHERE`, so it is applied BEFORE `ORDER BY`
 * and `LIMIT`. That ordering is the whole correctness argument: filtering the
 * 26 fetched rows in JavaScript afterwards would return fewer than a full page
 * and compute "is there another page" from the wrong set, so a view with
 * acknowledged orders among its newest rows would silently show short pages.
 *
 * `a.order_id IS NULL` on the existing LEFT JOIN is the standard anti-join
 * idiom — it keeps only the rows that found no acknowledgement, rather than
 * degenerating the outer join into an inner one. The join is already present
 * for the DTO, so this needs no second query shape. In this view the
 * acknowledgement columns are therefore always NULL, which is consistent
 * rather than a special case.
 */
const UNACKNOWLEDGED_PREDICATE = "AND a.order_id IS NULL";

/**
 * Built once per (filter, paged) combination at module load, never
 * concatenated per request. The only thing varying is which fixed clause is
 * included; no value, and nothing derived from one, is ever interpolated.
 */
function buildPageSql(filter: StaffOrderFilter, paged: boolean): string {
  return `
  ${PAGE_SELECT}
   WHERE o.restaurant_id = $1
     ${filter === "unacknowledged" ? UNACKNOWLEDGED_PREDICATE : ""}
     ${paged ? "AND (o.accepted_at, o.order_id) < ($3, $4)" : ""}
   ORDER BY o.accepted_at DESC, o.order_id DESC
   LIMIT $2
`;
}

const PAGE_SQL: Record<
  StaffOrderFilter,
  { readonly newest: string; readonly after: string }
> = {
  all: { newest: buildPageSql("all", false), after: buildPageSql("all", true) },
  unacknowledged: {
    newest: buildPageSql("unacknowledged", false),
    after: buildPageSql("unacknowledged", true),
  },
};

/**
 * The restaurant-wide count of orders with no acknowledgement.
 *
 * Restaurant-wide and deliberately independent of the page cursor: it answers
 * "how much is waiting" for the whole restaurant, not "on this page". It is
 * the same anti-join as the filtered page, without the keyset bound.
 */
const COUNT_UNACKNOWLEDGED_SQL = `
  SELECT count(*)::int AS unacknowledged
    FROM orders o
    LEFT JOIN order_acknowledgement a ON a.order_id = o.order_id
   WHERE o.restaurant_id = $1
     ${UNACKNOWLEDGED_PREDICATE}
`;

type OrderRow = {
  order_id: string;
  accepted_at: string | number;
  order_snapshot: unknown;
  /** Null when the order has no acknowledgement. `bigint`, so a string. */
  acknowledged_at: string | number | null;
  acknowledged_by_user_id: string | null;
  /** Null when there is no acknowledgement, or its account was deleted. */
  acknowledged_by_email: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Money and quantities are integers project-wide; no floats, ever. */
function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** Historical labels require RU and KK. Reject malformed EN when present. */
function isLocalizedText(value: unknown): value is StoredText {
  if (!isRecord(value)) return false;
  return isNonEmptyString(value.ru) && isNonEmptyString(value.kk)
    && (!("en" in value) || isNonEmptyString(value.en));
}

/**
 * Validates the optional snapshot labels.
 *
 * Absent is VALID — that is a legacy order, and rejecting it would make
 * existing orders unreadable. Present but malformed is NOT valid: a label
 * block with a missing name would render a blank dish name beside a real
 * price, which is exactly the incomplete ticket this file exists to prevent.
 *
 * Deliberately does not require the labels to agree with `selectedModifiers`
 * or with today's menu. A group id present in one and not the other is
 * handled by the resolver's fallback chain, and an id that has since left the
 * menu is legitimate history.
 */
function isValidStoredLabels(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  if (!isLocalizedText(value.itemName)) return false;
  if (!Array.isArray(value.modifiers)) return false;
  return value.modifiers.every((modifier) => {
    if (!isRecord(modifier)) return false;
    if (!isNonEmptyString(modifier.groupId)) return false;
    if (!isLocalizedText(modifier.groupName)) return false;
    if (!Array.isArray(modifier.options)) return false;
    return modifier.options.every((option) => {
      if (!isRecord(option)) return false;
      if (!isNonEmptyString(option.optionId)) return false;
      return isLocalizedText(option.optionName);
    });
  });
}

/**
 * Structural validation of one stored line — only the fields the inbox needs
 * to render a ticket, and nothing about today's menu.
 *
 * Deliberately NOT a menu check: an `itemId` or modifier id that no longer
 * exists is legitimate history, and the label resolver flags it visibly. What
 * is rejected is data the inbox cannot render honestly — a missing quantity, a
 * non-integer price, a selection that is not a selection.
 */
function isValidStoredLine(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (!isNonEmptyString(value.itemId)) return false;
  // A line with quantity 0 is not a line anyone should be cooking.
  if (!isNonNegativeInteger(value.quantity) || value.quantity < 1) return false;
  if (!isNonNegativeInteger(value.unitPrice)) return false;
  if (!isNonNegativeInteger(value.lineTotal)) return false;
  // Optional, and legitimately absent — preserved when present.
  if (value.comment !== undefined && typeof value.comment !== "string") {
    return false;
  }
  // Absent on legacy orders, and valid so. Malformed when present is not.
  if (!isValidStoredLabels(value.labels)) return false;
  if (!Array.isArray(value.selectedModifiers)) return false;
  return value.selectedModifiers.every((selection) => {
    if (!isRecord(selection)) return false;
    if (!isNonEmptyString(selection.groupId)) return false;
    if (!Array.isArray(selection.optionIds)) return false;
    return selection.optionIds.every(isNonEmptyString);
  });
}

/**
 * Maps the acknowledgement columns to the DTO, or throws.
 *
 * Same rule as the snapshot below: a corrupted row becomes the inbox's
 * unavailable state, never an invented default. Showing "not yet
 * acknowledged" for an order that someone HAS acknowledged would send a
 * second staff member to a table that has already been served, and showing a
 * blank actor would be an unanswerable question about who had seen it.
 */
function toAcknowledgementView(
  row: OrderRow,
): StaffOrderAcknowledgement | null {
  if (row.acknowledged_at === null) {
    // `acknowledged_at` is NOT NULL in the table, so a user id without a
    // timestamp cannot occur — if it does, the row was hand-edited.
    if (row.acknowledged_by_user_id !== null) {
      throw new OrderStoreError(
        `Stored order ${row.order_id} has an acknowledgement with no time`,
      );
    }
    return null;
  }

  const at = Number(row.acknowledged_at);
  if (!Number.isSafeInteger(at)) {
    throw new OrderStoreError(
      `Stored order ${row.order_id} has an unusable acknowledged_at`,
    );
  }

  // A null actor id means the account was DELETED, which is a legitimate,
  // expected state and renders as an explicit fallback. A non-null actor id
  // with no email is not: the foreign key guarantees the user row exists and
  // `email` is NOT NULL there, so its absence means the join saw something
  // impossible.
  if (row.acknowledged_by_user_id === null) {
    return { at, actorLabel: null };
  }
  if (!isNonEmptyString(row.acknowledged_by_email)) {
    throw new OrderStoreError(
      `Stored order ${row.order_id} has an acknowledgement with no actor`,
    );
  }
  return { at, actorLabel: row.acknowledged_by_email };
}

/**
 * Maps a stored snapshot to the DTO, or throws.
 *
 * The snapshot is our own write, so it is not revalidated against the menu
 * and prices are never recomputed — that would rewrite history. But every
 * field the ticket depends on IS checked, because the alternative is worse
 * than an error: substituting `[]` for unusable lines or `""` for a missing
 * table would hand a kitchen a blank ticket with a plausible-looking total,
 * and an absent `subtotal` would reach `formatPrice` as `undefined`. A
 * corrupted row must become the inbox's unavailable state, never an
 * incomplete ticket or an invented default.
 */
function toStaffOrder(row: OrderRow): StaffOrder {
  const acceptedAt = Number(row.accepted_at);
  if (!Number.isSafeInteger(acceptedAt)) {
    throw new OrderStoreError(
      `Stored order ${row.order_id} has an unusable accepted_at`,
    );
  }
  if (!isRecord(row.order_snapshot)) {
    throw new OrderStoreError(
      `Stored order ${row.order_id} has an unusable snapshot`,
    );
  }

  const snapshot = row.order_snapshot;

  if (!isRecord(snapshot.table) || !isNonEmptyString(snapshot.table.tableCode)) {
    throw new OrderStoreError(
      `Stored order ${row.order_id} has unusable table data`,
    );
  }
  if (!isNonNegativeInteger(snapshot.subtotal)) {
    throw new OrderStoreError(
      `Stored order ${row.order_id} has an unusable subtotal`,
    );
  }
  // Missing or non-array lines are a corrupted row, not an empty order: a
  // real accepted order always has at least one line (EMPTY_ORDER is a
  // validation failure the server rejects before storing anything).
  if (!Array.isArray(snapshot.lines) || snapshot.lines.length === 0) {
    throw new OrderStoreError(
      `Stored order ${row.order_id} has unusable lines`,
    );
  }
  if (!snapshot.lines.every(isValidStoredLine)) {
    throw new OrderStoreError(
      `Stored order ${row.order_id} has an unusable line`,
    );
  }

  const tableCode = snapshot.table.tableCode;
  const subtotal = snapshot.subtotal;
  const lines = snapshot.lines as unknown as AcceptedOrderRecord["lines"];

  return {
    orderId: row.order_id,
    reference: shortOrderReference(row.order_id),
    tableCode,
    acceptedAt,
    subtotal,
    acknowledgement: toAcknowledgementView(row),
    // Rebuilt field by field rather than spread, so a future snapshot field
    // cannot reach the UI by accident.
    lines: lines.map((line) => ({
      itemId: line.itemId,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      lineTotal: line.lineTotal,
      ...(line.comment !== undefined ? { comment: line.comment } : {}),
      selectedModifiers: line.selectedModifiers.map((selection) => ({
        groupId: selection.groupId,
        optionIds: [...selection.optionIds],
      })),
      // Passed through unchanged when stored. Absence is meaningful and is
      // preserved as absence rather than normalized to an empty block.
      ...(line.labels !== undefined ? { labels: line.labels } : {}),
    })),
  };
}

/**
 * Reads one page for ONE restaurant.
 *
 * `restaurantId` must be the id a caller resolved through server-known
 * registry data after checking membership — never a slug from a URL. The
 * authorization decision is not made here; this function trusts its caller
 * and exists only to be scoped by it, which is why it takes an id and not a
 * slug.
 *
 * Fetches `pageSize + 1` rows: if the extra row comes back there is another
 * page, and it is discarded rather than shown. That avoids a second COUNT
 * query, and avoids claiming a next page that a concurrent delete would make
 * empty.
 */
export async function fetchStaffOrderPage(
  pool: Pool,
  restaurantId: string,
  cursor: StaffOrderCursor | null,
  pageSize: number = STAFF_ORDER_PAGE_SIZE,
  filter: StaffOrderFilter = DEFAULT_STAFF_ORDER_FILTER,
): Promise<StaffOrderPage> {
  const limit = pageSize + 1;
  const sql = PAGE_SQL[filter];

  try {
    const { rows } = cursor
      ? await pool.query<OrderRow>(sql.after, [
          restaurantId,
          limit,
          cursor.acceptedAt,
          cursor.orderId,
        ])
      : await pool.query<OrderRow>(sql.newest, [restaurantId, limit]);

    const hasMore = rows.length > pageSize;
    const page = (hasMore ? rows.slice(0, pageSize) : rows).map(toStaffOrder);
    const last = page[page.length - 1];

    return {
      orders: page,
      nextCursor:
        hasMore && last
          ? { acceptedAt: last.acceptedAt, orderId: last.orderId }
          : null,
    };
  } catch (cause) {
    if (cause instanceof OrderStoreError) throw cause;
    // Thrown, never an empty page: a database failure that rendered as "no
    // orders" would let staff believe a quiet service was a working one.
    throw new OrderStoreError("Order inbox read failed", { cause });
  }
}

/**
 * Counts one restaurant's orders that nobody has acknowledged.
 *
 * `restaurantId` must be the id a caller resolved through server-known
 * registry data after checking membership — never a slug from a URL. Like
 * `fetchStaffOrderPage`, this makes no authorization decision and exists only
 * to be scoped by its caller, which is why it takes an id and not a slug.
 *
 * Throws on failure, and that distinction is the point: this must never be
 * able to return `0`, because a zero is a real and reassuring answer ("all
 * caught up") while a failed read means we do not know. Collapsing the two
 * would tell staff a busy restaurant was quiet.
 *
 * This read uses its OWN statement and therefore its own snapshot, separate
 * from the page read. See `loadStaffOrderInbox` for what that does and does
 * not guarantee.
 */
export async function countUnacknowledgedOrders(
  pool: Pool,
  restaurantId: string,
): Promise<number> {
  try {
    const { rows } = await pool.query<{ unacknowledged: number }>(
      COUNT_UNACKNOWLEDGED_SQL,
      [restaurantId],
    );
    const count = rows[0]?.unacknowledged;
    // `count(*)` always returns exactly one row, so an absent or unusable
    // value means something is wrong with the read rather than that there are
    // no orders — raised, never defaulted to zero.
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new OrderStoreError("Unviewed order count is unusable");
    }
    return count;
  } catch (cause) {
    if (cause instanceof OrderStoreError) throw cause;
    throw new OrderStoreError("Unviewed order count failed", { cause });
  }
}

/** URL-safe, and deliberately not encrypted — it reveals nothing private. */
export function encodeCursor(cursor: StaffOrderCursor): string {
  return `${cursor.acceptedAt}.${cursor.orderId}`;
}

/**
 * Parses a cursor from the query string, or null for anything unusable.
 *
 * Returning null rather than throwing is the point: a hand-edited, truncated
 * or hostile `?after=` must render the newest page, not a 500. Bounds are
 * checked before the value reaches SQL — it is a bound parameter either way,
 * but an unbounded string has no business being sent at all.
 *
 * The parameter type admits `string[]` because that is what a REPEATED query
 * parameter actually delivers; the `typeof` guard below already handled it,
 * and the signature now says so rather than relying on a caller's narrower
 * declaration being true.
 */
export function decodeCursor(
  raw: string | string[] | undefined,
): StaffOrderCursor | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  // Generous but finite: an order id is ~40 characters and a timestamp ~13.
  if (raw.length > MAX_ORDER_IDEMPOTENCY_KEY_LENGTH) return null;

  const separator = raw.indexOf(".");
  if (separator <= 0) return null;

  const acceptedAt = Number(raw.slice(0, separator));
  const orderId = raw.slice(separator + 1);

  if (!Number.isSafeInteger(acceptedAt) || acceptedAt < 0) return null;
  // The id shape the store issues. A value outside it cannot match a row, so
  // rejecting it here keeps a pointless query off the database.
  if (!/^ord_[0-9a-f-]{36}$/i.test(orderId)) return null;

  return { acceptedAt, orderId };
}
