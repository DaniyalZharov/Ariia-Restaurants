import { notFound, redirect } from "next/navigation";
import type { Locale } from "@/lib/i18n/locales";
import { getStaffLocale } from "@/lib/i18n/server";
import { t } from "@/lib/i18n/t";
import { formatPrice } from "@/lib/domain/money";
import { getMenu } from "@/lib/menu/get-menu";
import { getPool } from "@/lib/orders/db/pool";
import { getRestaurantAccess } from "@/lib/auth/require-staff";
import {
  countUnacknowledgedOrders,
  decodeCursor,
  encodeCursor,
  fetchStaffOrderPage,
  STAFF_ORDER_PAGE_SIZE,
  type StaffOrder,
  type StaffOrderCursor,
  type StaffOrderFilter,
} from "@/lib/orders/staff-order-list";
import { InboxAutoRefresh } from "@/components/staff/InboxAutoRefresh";
import { loadStaffOrderInbox } from "@/lib/orders/staff-order-inbox";
// The same builder the acknowledgement redirect uses, so a link on this page
// and the place the form sends you back to cannot drift apart — plus the
// parser for the code that redirect may carry back.
import {
  buildInboxPath,
  parseAcknowledgementError,
  type AcknowledgementError,
} from "@/lib/orders/handle-order-acknowledgement";
import {
  indexMenuItems,
  resolveStaffLineLabels,
} from "@/lib/orders/staff-order-labels";
import { formatStaffOrderTime } from "@/lib/orders/staff-order-time";
import { createRenderStamp } from "@/lib/orders/staff-render-stamp";

/**
 * The staff order inbox.
 *
 * Reading it is still read-only in the strongest sense: rendering, refreshing
 * and paging this page execute no write, which is precisely what lets
 * "acknowledged" mean an explicit press of a button rather than "somebody
 * had the page open". The one mutation staff can perform is recorded by a
 * form POST to its own route, and it records only that an order was SEEN —
 * there is no preparation, delivery, payment or completion state here or in
 * the schema. "Accepted" means **Ariia recorded the order**; no kitchen,
 * printer, POS, iiko or r_keeper has received anything, and an
 * acknowledgement does not change that. The page says so to staff rather
 * than only in documentation.
 *
 * Server-rendered with no client JavaScript, matching the login and landing
 * pages. Refresh and paging are plain links and the acknowledge control is a
 * real form, so authorization re-runs on every one of them: there is no
 * client-side fetch that could read or write without passing the check again,
 * and nothing shown here is optimistic — the acknowledgement rendered on a
 * card has been read back out of the database.
 *
 * `force-dynamic` because this render is per-user and per-restaurant by
 * definition. A shared cache serving one restaurant's orders to another
 * would be the worst possible leak here.
 */
export const dynamic = "force-dynamic";

/**
 * The message for each code. `satisfies` makes this exhaustive, so adding a
 * third `AcknowledgementError` without copy here is a compile error.
 *
 * The lookup is only ever performed with a code `parseAcknowledgementError`
 * returned, never with a raw query value — see that function for the two ways
 * the previous `raw in ACK_MESSAGES` check was wrong.
 */
const ACK_MESSAGES = {
  stale: "staffOrdersAcknowledgeStaleLabel",
  failed: "staffOrdersAcknowledgeFailedLabel",
} as const satisfies Record<AcknowledgementError, string>;

/**
 * Search parameters as Next actually delivers them: a repeated parameter
 * arrives as an array, so every one of these is `string | string[] |
 * undefined`. Declaring them as plain strings was optimistic — the shipped
 * parsers all guard on `typeof`, but the types now match reality instead of
 * depending on that.
 */
type PageProps = {
  params: Promise<{ restaurant: string }>;
  searchParams: Promise<{
    after?: string | string[];
    ackError?: string | string[];
    filter?: string | string[];
  }>;
};

export default async function StaffOrdersPage({
  params,
  searchParams,
}: PageProps) {
  const { restaurant: slug } = await params;
  const locale = await getStaffLocale();
  const { after, ackError, filter: rawFilter } = await searchParams;

  // Authorization BEFORE any order read, on every request — including a
  // refresh and every "older orders" navigation. The slug came from the URL
  // and buys nothing: it is resolved against server-known registry data and
  // then checked against a live membership row.
  //
  // The sequence lives in `loadStaffOrderInbox`, which the integration tests
  // drive directly — so the orchestration they verify is the one that ships
  // rather than a copy of it.
  const result = await loadStaffOrderInbox(
    slug,
    { after, filter: rawFilter },
    {
      access: getRestaurantAccess,
      // Both reads are scoped to the id the access check RESOLVED, never the
      // URL slug, and the filter reaching the query is the validated one.
      fetchPage: (restaurantId, cursor, filter) =>
        fetchStaffOrderPage(
          getPool(),
          restaurantId,
          cursor,
          STAFF_ORDER_PAGE_SIZE,
          filter,
        ),
      // Restaurant-wide, and deliberately independent of the cursor.
      countUnacknowledged: (restaurantId) =>
        countUnacknowledgedOrders(getPool(), restaurantId),
    },
  );

  if (result.kind === "denied") {
    switch (result.denial.reason) {
      case "unauthenticated":
        redirect("/staff/login");
      case "unknown_restaurant":
        // Not a membership probe: an unknown slug is simply not a page.
        notFound();
      case "forbidden":
      case "unavailable":
        // Both fail closed, and both are DISTINCT from an empty inbox. A
        // membership that is genuinely absent and a check that could not run
        // are told apart, because "you have no access" and "we could not
        // tell" are different things to say to a staff member.
        return <AccessDenied locale={locale} reason={result.denial.reason} />;
    }
  }

  const { restaurant, filter, unacknowledgedCount } = result;
  const page = result.kind === "page" ? result : null;
  const cursor = page?.paged ?? false;
  // Re-encoded from the validated cursor the page was actually read at, so
  // the acknowledge form returns here without echoing the raw query value.
  const cursorValue = page?.cursor ?? null;
  // Narrowed to the closed set first, so the lookup below cannot be made to
  // reach a prototype property or to accept an array-shaped value.
  const ackCode = parseAcknowledgementError(ackError);
  const ackMessage = ackCode ? ACK_MESSAGES[ackCode] : null;

  // What the auto-refresh component is told about THIS render. The three
  // facts are deliberately separate: a render was received, the list read
  // succeeded, the count read succeeded.
  //
  // `renderToken` is an opaque change-detector, never used as a time. The
  // "older page" test reads the raw search param rather than `page.paged`,
  // because the `unavailable` result carries no cursor — without this an
  // older page would start polling the moment its read failed.
  const { renderToken, serverTimeLabel } = createRenderStamp(locale);
  const listOk = result.kind === "page";
  const countOk = unacknowledgedCount !== null;
  const olderPage = decodeCursor(after) !== null;

  const itemsById = page ? indexMenuItems(await getMenu(restaurant)) : null;

  return (
    <main className="mx-auto flex min-h-[calc(100dvh-56px)] w-full max-w-2xl flex-col gap-5 px-4 py-6">
      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h1 className="text-lg font-medium text-neutral-100">
            {t(locale, "staffOrdersTitle")}
          </h1>
          <p className="text-sm text-neutral-400">{restaurant.name}</p>
        </div>

        {/* Honesty, in the UI and not only the docs: recorded is not
            delivered. */}
        <p className="text-sm text-neutral-400">
          {t(locale, "staffOrdersRecordedNotice")}
        </p>

        {/* Accurate per order, rather than a blanket claim. Names are now
            saved with the order, so the only orders showing current-menu
            names are those accepted before that change — and those carry a
            visible tag on the card itself. */}
        <p className="rounded-md border border-neutral-800 px-3 py-2 text-xs text-neutral-400">
          {t(locale, "staffOrdersLabelNoticeV2")}
        </p>

        {/* What an acknowledgement does and does not mean, stated where it is
            used. It is the one staff write in Ariia, and it must never be
            read as the kitchen having the order. */}
        <p className="rounded-md border border-neutral-800 px-3 py-2 text-xs text-neutral-400">
          {t(locale, "staffOrdersAcknowledgeNotice")}
        </p>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-neutral-500">
          <span>{t(locale, "staffOrdersTimezoneLabel")}</span>
          {/* Refresh stays in the current view and returns to its newest
              page — the filter is preserved, the cursor is dropped. */}
          <a
            href={buildInboxPath(restaurant.slug, null, filter, null)}
            className="min-h-11 py-3 text-neutral-200 underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-400"
          >
            {t(locale, "staffOrdersRefreshLabel")}
          </a>
          {cursor && (
            // A clear way back to the latest page, since paging replaces the
            // view rather than appending to it.
            <a
              href={buildInboxPath(restaurant.slug, null, filter, null)}
              className="min-h-11 py-3 text-neutral-200 underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-400"
            >
              {t(locale, "staffOrdersLatestLabel")}
            </a>
          )}
        </div>

        {/* The two views, as plain links carrying NO cursor — so switching
            views resets pagination by construction rather than by a rule
            someone has to remember. `aria-current` rather than colour alone
            says which one is active. */}
        <nav
          aria-label={t(locale, "staffOrdersTitle")}
          className="flex flex-wrap items-center gap-2"
        >
          <FilterTab locale={locale}
            href={buildInboxPath(restaurant.slug, null, "all", null)}
            active={filter === "all"}
            label={t(locale, "staffOrdersFilterAllLabel")}
          />
          <FilterTab locale={locale}
            href={buildInboxPath(restaurant.slug, null, "unacknowledged", null)}
            active={filter === "unacknowledged"}
            label={t(locale, "staffOrdersFilterUnacknowledgedLabel")}
            count={unacknowledgedCount}
          />
        </nav>

        {/* In the HEADER on purpose: the header renders for a successful page
            AND for the page-level unavailable state, so the component keeps
            one identity across both and a transient outage neither unmounts
            it nor resets its failure counters. It is NOT reachable from the
            layout-level unavailable panel or from an access denial — those
            return before this tree, and recovery there is manual. */}
        <InboxAutoRefresh
          locale={locale}
          renderToken={renderToken}
          listOk={listOk}
          countOk={countOk}
          serverTimeLabel={serverTimeLabel}
          olderPage={olderPage}
        />
      </header>

      {ackMessage && (
        /* A failed acknowledgement is reported here, never swallowed and
           never shown as success. The code comes from a closed set; an
           unknown one renders nothing at all. */
        <p
          role="status"
          className="rounded-md border border-amber-700/60 px-3 py-2 text-sm text-amber-200"
        >
          {t(locale, ackMessage)}
        </p>
      )}

      {!page || !itemsById ? (
        <section className="flex flex-col gap-2 rounded-md border border-neutral-700 px-4 py-4">
          <h2 className="text-sm font-medium text-neutral-100">
            {t(locale, "staffOrdersErrorTitle")}
          </h2>
          <p className="text-sm text-neutral-300">
            {t(locale, "staffOrdersErrorBody")}
          </p>
        </section>
      ) : page.orders.length === 0 ? (
        <EmptyState locale={locale}
          filter={filter}
          paged={page.paged}
          restaurantSlug={restaurant.slug}
        />
      ) : (
        <>
          {/* The auto-refresh component pauses while a pointer is down or
              focus is inside this container, so an update cannot arrive
              under someone's finger. It observes focus; it never moves it. */}
          <ul data-inbox-list className="flex flex-col gap-4">
            {page.orders.map((order) => (
              <li key={order.orderId}>
                <OrderCard locale={locale}
                  order={order}
                  itemsById={itemsById}
                  restaurantSlug={restaurant.slug}
                  cursor={cursorValue}
                  filter={filter}
                />
              </li>
            ))}
          </ul>

          {page.nextCursor && (
            <nav className="flex flex-col gap-1">
              {/* Paging stays in the current view: the filter travels with
                  the cursor, so the next page is the next page OF THIS
                  VIEW. */}
              <a
                href={buildInboxPath(
                  restaurant.slug,
                  page.nextCursor,
                  filter,
                  null,
                )}
                className="inline-flex min-h-11 w-full items-center justify-center rounded-md border border-neutral-700 px-4 text-sm text-neutral-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-400"
              >
                {t(locale, "staffOrdersOlderLabel")}
              </a>
            </nav>
          )}
        </>
      )}
    </main>
  );
}

/**
 * One view tab. A plain link, so switching views needs no hydration — and the
 * destination re-checks session and membership itself.
 *
 * `count` is tri-state and the three states must stay visually distinct:
 * `undefined` means this tab shows no count at all, a number is a real count
 * including a meaningful `0` ("caught up"), and `null` means the count could
 * not be READ. Null renders as a dash that is hidden from assistive tech,
 * plus a sentence that says in words that it is not zero — because telling a
 * busy restaurant it has nothing waiting is the one wrong answer here.
 */
function FilterTab({
  locale,
  href,
  active,
  label,
  count,
}: {
  locale: Locale;
  href: string;
  active: boolean;
  label: string;
  count?: number | null;
}) {
  return (
    <a
      href={href}
      aria-current={active ? "page" : undefined}
      className={`inline-flex min-h-11 items-center rounded-md border px-4 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-400 ${
        active
          ? "border-neutral-300 bg-neutral-100 font-medium text-neutral-900"
          : "border-neutral-700 text-neutral-200"
      }`}
    >
      {label}
      {count !== undefined && (
        <span className="ml-2">
          {count === null ? (
            <>
              <span
                aria-hidden="true"
                title={t(locale, "staffOrdersCountUnknownExplanation")}
              >
                ({t(locale, "staffOrdersCountUnknownMark")})
              </span>
              <span className="sr-only">
                {t(locale, "staffOrdersCountUnknownExplanation")}
              </span>
            </>
          ) : (
            `(${count})`
          )}
        </span>
      )}
    </a>
  );
}

/**
 * The three distinct reasons a list can be empty. Collapsing them was the
 * thing worth fixing: a cursor page emptied by acknowledgements would
 * otherwise claim there are no orders while earlier pages are full.
 */
function EmptyState({
  locale,
  filter,
  paged,
  restaurantSlug,
}: {
  locale: Locale;
  filter: StaffOrderFilter;
  paged: boolean;
  restaurantSlug: string;
}) {

  // An older page with nothing left on it. Says so, and offers the way back
  // to the newest page OF THE SAME VIEW.
  if (paged) {
    return (
      <section className="flex flex-col items-start gap-2 rounded-md border border-neutral-800 px-4 py-4">
        <h2 className="text-sm font-medium text-neutral-100">
          {t(locale, "staffOrdersPageEmptyTitle")}
        </h2>
        <p className="text-sm text-neutral-400">
          {t(locale, "staffOrdersPageEmptyBody")}
        </p>
        <a
          href={buildInboxPath(restaurantSlug, null, filter, null)}
          className="inline-flex min-h-11 items-center justify-center rounded-md border border-neutral-700 px-4 text-sm text-neutral-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-400"
        >
          {t(locale, "staffOrdersLatestLabel")}
        </a>
      </section>
    );
  }

  // Everything acknowledged. Good news, and a different statement from
  // having no orders at all.
  const caughtUp = filter === "unacknowledged";
  return (
    <section className="flex flex-col gap-2 rounded-md border border-neutral-800 px-4 py-4">
      <h2 className="text-sm font-medium text-neutral-100">
        {t(locale, caughtUp ? "staffOrdersCaughtUpTitle" : "staffOrdersEmptyTitle")}
      </h2>
      <p className="text-sm text-neutral-400">
        {t(locale, caughtUp ? "staffOrdersCaughtUpBody" : "staffOrdersEmptyBody")}
      </p>
    </section>
  );
}

function AccessDenied({
  locale,
  reason,
}: {
  locale: Locale;
  reason: "forbidden" | "unavailable";
}) {
  return (
    <main className="mx-auto flex min-h-[calc(100dvh-56px)] w-full max-w-md flex-col justify-center gap-3 px-4">
      <h1 className="text-sm font-medium text-neutral-100">
        {reason === "forbidden"
          ? t(locale, "staffNoAccessTitle")
          : t(locale, "staffOrdersErrorTitle")}
      </h1>
      <p className="text-sm text-neutral-300">
        {reason === "forbidden"
          ? t(locale, "staffNoAccessBody")
          : t(locale, "staffOrdersErrorBody")}
      </p>
      <a
        href="/staff"
        className="inline-flex min-h-11 w-full items-center justify-center rounded-md border border-neutral-700 px-4 text-sm text-neutral-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-400"
      >
        Ariia
      </a>
    </main>
  );
}

/**
 * One order ticket. Single column on every width — the same editorial-list
 * convention the guest menu uses — widening to `max-w-2xl` on a tablet rather
 * than becoming a grid, so a row is always scanned top to bottom.
 *
 * Quantity leads and is bold because that is what staff read at arm's length.
 * Notes are full-contrast body text, not muted decoration: they are the thing
 * someone has to act on.
 */
function OrderCard({
  locale,
  order,
  itemsById,
  restaurantSlug,
  cursor,
  filter,
}: {
  locale: Locale;
  order: StaffOrder;
  itemsById: ReturnType<typeof indexMenuItems>;
  restaurantSlug: string;
  cursor: StaffOrderCursor | null;
  filter: StaffOrderFilter;
}) {

  return (
    <article className="flex flex-col gap-3 rounded-md border border-neutral-800 px-4 py-4">
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="text-base font-medium text-neutral-100">
          {t(locale, "staffOrdersTableLabel")} {order.tableCode}
        </h3>
        <div className="flex items-baseline gap-3 text-sm text-neutral-400">
          <span>{formatStaffOrderTime(order.acceptedAt, locale)}</span>
          {/* Compact reference when the id has the expected shape, else the
              full id — never a truncation that could mislead. */}
          <span className="font-mono break-all">
            {order.reference ? `№ ${order.reference}` : order.orderId}
          </span>
        </div>
      </header>

      <ul className="flex flex-col gap-3">
        {order.lines.map((line, index) => {
          const labels = resolveStaffLineLabels(line, itemsById, locale);
          // Legacy lines are tagged where they are read, so a staff member
          // never has to guess which names are historical.
          const legacy = labels.source === "legacy";
          return (
            <li
              // The stored line `key` is deliberately not in the DTO, and
              // itemId alone is not unique within an order (two
              // configurations of one dish), so position completes it.
              key={`${line.itemId}:${index}`}
              className="flex flex-col gap-1"
            >
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-neutral-100">
                  <span className="font-semibold">{line.quantity} ×</span>{" "}
                  {labels.itemName ?? (
                    // An item that has left the menu is named explicitly and
                    // keeps its id, so staff can still identify it.
                    <span className="text-amber-300">
                      {t(locale, "staffOrdersUnknownItemLabel")}{" "}
                      <span className="font-mono text-xs break-all">
                        {labels.itemId}
                      </span>
                    </span>
                  )}
                </span>
                {/* From the snapshot. Never recomputed. */}
                <span className="shrink-0 text-neutral-300">
                  {formatPrice(line.lineTotal, locale)}
                </span>
              </div>

              {labels.usedRussianFallback && (
                <p className="pl-6 text-xs text-neutral-400">
                  {t(locale, "staffOrdersRussianSnapshot")}
                </p>
              )}

              {legacy && (
                <p className="pl-6 text-xs text-neutral-500">
                  {t(locale, "staffOrdersLegacyLabelsTag")}
                </p>
              )}

              {labels.modifiers.length > 0 && (
                <ul className="flex flex-col gap-0.5 pl-6">
                  {labels.modifiers.map((modifier) => (
                    <li
                      key={modifier.groupId}
                      className="text-sm text-neutral-400"
                    >
                      {modifier.groupName ? (
                        <span>{modifier.groupName}: </span>
                      ) : (
                        // The group is gone from the menu. Flagged and kept —
                        // a silently dropped modifier would mean wrong food.
                        <span className="text-amber-300">
                          {t(locale, "staffOrdersUnknownModifierLabel")}{" "}
                          <span className="font-mono text-xs break-all">
                            {modifier.groupId}
                          </span>
                          :{" "}
                        </span>
                      )}
                      {modifier.options.map((option, optionIndex) => (
                        <span key={option.optionId}>
                          {optionIndex > 0 && ", "}
                          {option.name ?? (
                            <span className="font-mono text-xs break-all text-amber-300">
                              {option.optionId}
                            </span>
                          )}
                        </span>
                      ))}
                    </li>
                  ))}
                </ul>
              )}

              {line.comment !== undefined && (
                <p className="pl-6 text-sm text-neutral-100">
                  <span className="text-neutral-400">
                    {t(locale, "staffOrdersNoteLabel")}:{" "}
                  </span>
                  {/* Rendered as TEXT by React — never dangerouslySetInnerHTML
                      — with line breaks preserved and long unbroken strings
                      wrapped rather than overflowing the card.
                      `whitespace-pre-wrap` keeps a guest's newlines, which can
                      carry meaning in an instruction. */}
                  <span className="whitespace-pre-wrap break-words">
                    {line.comment}
                  </span>
                </p>
              )}
            </li>
          );
        })}
      </ul>

      <footer className="flex flex-col gap-3 border-t border-neutral-800 pt-3">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-sm text-neutral-400">
            {t(locale, "totalLabel")}
          </span>
          {/* From the snapshot. */}
          <span className="font-medium text-neutral-100">
            {formatPrice(order.subtotal, locale)}
          </span>
        </div>

        {order.acknowledgement ? (
          /* Read back from the database on this render — never optimistic,
             and never this viewer's own guess at what they just did. The
             first staff member to press the button is the one recorded, and
             there is deliberately no way to undo or reassign it. */
          <p className="text-sm text-neutral-300">
            <span className="font-medium">
              {t(locale, "staffOrdersAcknowledgedLabel")}
            </span>
            {" — "}
            {/* The CURRENT email of that account, or an explicit fallback
                once the account is gone. The acknowledgement itself survives
                the account; only the label is lost. */}
            <span className="break-all">
              {order.acknowledgement.actorLabel ?? (
                <span className="text-neutral-500">
                  {t(locale, "staffOrdersAcknowledgedActorRemovedLabel")}
                </span>
              )}
            </span>
            {" · "}
            <span>{formatStaffOrderTime(order.acknowledgement.at, locale)}</span>
          </p>
        ) : (
          <form
            method="post"
            action="/api/staff/orders/acknowledge"
            className="flex flex-wrap items-center justify-between gap-3"
          >
            {/* Every field is untrusted input on the server: the slug is
                re-resolved, the order id is shape-checked and scoped to the
                resolved restaurant, and the cursor and filter only steer the
                redirect — so pressing this returns to the same view and the
                same page. */}
            <input type="hidden" name="restaurant" value={restaurantSlug} />
            <input type="hidden" name="orderId" value={order.orderId} />
            {cursor && (
              <input type="hidden" name="after" value={encodeCursor(cursor)} />
            )}
            <input type="hidden" name="filter" value={filter} />
            <span className="text-sm text-neutral-500">
              {t(locale, "staffOrdersNotAcknowledgedLabel")}
            </span>
            {/* A real submit button, so it works with scripting disabled,
                mid-hydration, or with a broken bundle — the same reasoning as
                staff sign-out. */}
            <button
              type="submit"
              className="inline-flex min-h-11 items-center justify-center rounded-md border border-neutral-600 px-4 text-sm text-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-400"
            >
              {t(locale, "staffOrdersAcknowledgeLabel")}
            </button>
          </form>
        )}
      </footer>
    </article>
  );
}
