# Guest orders

## A visit at a table

Opening `/r/ariia/t/7` binds a visit to the demo restaurant and Table 7. The page then redirects to `/r/ariia`. A fresh visit can restore its cart after a reload. The [cart store](../src/lib/cart/cart-persistence.ts) checks the restaurant ID, table code, and visit start time before restoring it.

The browser keeps this context in local storage. The visit lasts four hours. For order submission, the server also allows five minutes of clock skew. Those checks catch stale sessions but cannot establish that a guest is physically at the table.

## Checkout

A new request to `POST /api/orders` includes the restaurant slug, a visit, an idempotency key, an expected subtotal, and the order lines. Each line contains the item ID, quantity, selected option IDs, and an optional comment. The [request types](../src/lib/order/types.ts) describe the exact shape.

The server resolves the restaurant, checks the request against any prior submission using this key, and validates new orders against the menu. Prices are integers in tenge. The expected subtotal lets the guest review a price change before committing. Current limits include 50 distinct lines, 250 characters per comment, and 64 characters per table code.

| Response | Meaning |
| --- | --- |
| 201 | Ariia saved the order or returned the confirmation for an identical retry. |
| 400 | The request body is malformed or has an invalid shape. |
| 404 | The restaurant could not be resolved. |
| 409 `PRICE_CHANGED` | Review the new total. No order was created by this request. |
| 409 `IDEMPOTENCY_KEY_REUSED` | The same key was used with different order details. |
| 422 | A business rule failed, for example a dish became unavailable. |
| 500 | The server could not confirm the result. Check the pending order before starting a new one. |

## When the response is lost

The browser keeps the pending request so the guest can check it again. The [submission handler](../src/lib/orders/handle-order-submission.ts) looks up the saved result before applying current menu rules. A dish selling out after checkout therefore cannot invalidate a retry of an accepted order.

PostgreSQL enforces uniqueness on `(restaurant_id, idempotency_key)`. Two tabs starting independent submissions can still create two orders. The stored order contains the validated prices and the labels used at checkout. The [staff inbox](staff-inbox.md) reads that record.

## Waiter and bill requests

The [service endpoint](../src/app/api/service-requests/route.ts) accepts `call_waiter` and `request_bill` for the demo restaurant. It validates the request and returns HTTP 202. There is no queue, stored request, staff alert, or bill generation. The guest interface briefly limits repeated requests. Reloading resets that local state.
