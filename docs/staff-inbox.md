# Staff inbox

After signing in, select the restaurant to open `/staff/ariia/orders`. The server resolves the restaurant and verifies membership before querying orders. The [inbox loader](../src/lib/orders/staff-order-inbox.ts) uses the authorized restaurant ID for both the page and the unviewed count.

## Reading an order

The card shows the table, Almaty time, a short reference, items, selected options, quantities, notes, and total. The eight-character reference helps compare the guest and staff screens. The application uses the full order ID for writes. See [stored translations](languages.md) for historical orders.

**All** includes viewed and unviewed orders. **Unviewed** filters in SQL before the 25-order page limit. The cursor uses acceptance time and order ID to avoid ambiguous ordering. The badge counts all unviewed orders at that restaurant. The list and count use separate reads, so a simultaneous update can briefly leave them out of sync.

## Marking an order as viewed

Opening the inbox leaves orders untouched. Clicking **Mark as viewed** submits a form to `POST /api/staff/orders/acknowledge`. The handler checks the origin, session, restaurant membership, and order ownership.

The first acknowledgment records the staff account and server time in `order_acknowledgement`. Its primary key allows one entry per order. Another staff member clicking the same button cannot replace the first entry. The original order stays intact. Staff see the account's current email or a fallback if the account has since been deleted.

There is no undo. This action records that a staff member saw the order. It has no effect on preparation, dispatch, or payment.

## Refresh behavior

The newest page targets a refresh every 20 seconds. The [refresh policy](../src/lib/ui/inbox-refresh-policy.ts) can pause while the tab is hidden, the browser is offline, or the user is interacting with the page. It also handles delayed responses and repeated failures. Each refresh repeats the server-side access checks.

Older pages keep their position and use manual refresh. The refresh link, pagination, filters, and acknowledgment form work without automatic updates. A failed count is displayed as unavailable so staff can distinguish it from zero.
