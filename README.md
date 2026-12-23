# Ariia

I built Ariia so guests at a restaurant in Kazakhstan can order from their phones in English, Russian, or Kazakh. A guest can read the menu in Kazakh while the server reviews the same order in Russian. Both see the same dishes, quantities, and total. The guest's own notes stay exactly as written.

## Demo

<a href="docs/demo/Ariia-Product-Demo.mp4"><img src="docs/demo/preview.jpg" width="360" alt="Ariia mobile menu showing veal beshbarmak. Open the product demo."></a>

[Watch the 62-second demo](docs/demo/Ariia-Product-Demo.mp4) · [Run it locally](#running-locally)

Follow Table 7's order from the phone to the staff dashboard. At 0:35, both screens show **#9543E5B8** and **24,070 ₸**. At 0:53, a staff member marks the order as viewed.

## What works today

**Guests** open a table-specific QR link, browse dishes by category, and customize their order. For the ribeye, that means picking the doneness, sauce, and sides. Guests can change quantities, add a note, and review the total in tenge before submitting. The cart survives a reload during the same visit.

**Staff** sign in, choose an assigned restaurant, and review incoming and past orders. They can filter for unviewed orders and see who marked an order as viewed. The newest page checks for updates about every 20 seconds while active.

### Where the project stands

The guest ordering flow works end to end. **I'm still building the administrative side.** Staff can review orders, but I still edit the menu in the source files and create staff accounts from the command line. This repository includes one demo restaurant.

Marking an order as viewed records that someone saw it. Kitchen dispatch, payment processing, and point-of-sale integration are outside the current workflow. The waiter and bill buttons demonstrate the guest interaction. The server validates those requests and discards them without notifying staff.

## How an order works

1. A [table link](docs/ordering.md) opens the menu with the restaurant and table selected. The browser keeps that context for up to four hours.
2. The cart sends item IDs, options, quantities, comments, and the expected subtotal to `POST /api/orders`. The [validator](src/lib/order/validate-order.ts) checks availability and recalculates the price from the current menu. If the total changes, the guest can review it before submitting again.
3. The [order store](src/lib/orders/postgres-order-store.ts) saves the order and its confirmation in PostgreSQL. Staff can then read it through the [restaurant inbox](docs/staff-inbox.md).

## Technical decisions

**What if the phone loses its connection after checkout?** The browser gives each submission an idempotency key. If the guest retries the same request, the server returns the original confirmation. A unique constraint on the restaurant and key also covers two requests arriving at once.

**What if I rename a dish tomorrow?** Each new order saves the dish and option names in all three languages. Staff can switch languages without losing the wording that applied when the guest ordered. [Language support](docs/languages.md) explains how older orders are displayed.

**Who can open an inbox?** The server checks the staff session and restaurant membership before reading orders or recording an acknowledgment. A table link only identifies the intended table. I still need a way to verify that link before using Ariia in a live restaurant.

## Stack

| Technology | Where I use it |
| --- | --- |
| Next.js App Router and React | Guest menu, staff pages, and API routes |
| TypeScript and Tailwind CSS | Shared types and responsive layouts |
| PostgreSQL and `pg` | Orders, staff memberships, sessions, and acknowledgments |
| Better Auth | Staff sign-in and session management |
| Node.js | Database migrations, staff tools, and tests |

## Running locally

Use Node.js 24 with npm. To explore the menu and cart, run the following commands and open [Table 7](http://localhost:3000/r/ariia/t/7).

```sh
git clone https://github.com/DaniyalZharov/Ariia-Restaurants.git
cd Ariia-Restaurants
npm ci
npm run dev
```

For checkout and staff access, stop the server and follow the [PostgreSQL 17 setup](docs/postgres-setup.md) to create the database. Copy `.env.example` to `.env.local`. Set `DATABASE_URL`, generate a private `BETTER_AUTH_SECRET` using the command in the template, and keep `BETTER_AUTH_URL=http://localhost:3000`.

```sh
npm run db:migrate
npm run staff:create -- --email staff@example.com --restaurant rst_ariia
npm run dev
```

The staff command asks for a password twice. Use at least 12 characters. Place an order at Table 7, then [sign in as staff](http://localhost:3000/staff/login) and select Ariia. Compare the short reference on both screens. See [staff setup](docs/staff-auth-setup.md) for phone testing and password resets.

## Testing

```sh
npm test
npm run lint
npx tsc --noEmit
npm run build
```

For integration tests, set `DATABASE_URL_TEST` to a separate disposable database. Without it, the database suites skip.

```sh
npm run db:migrate:test
npm run test:db
```

## Next steps

I want staff to be able to update prices and mark dishes as sold out during a shift. After that, I plan to work on table verification and getting service requests into the staff inbox.

## Author

[Daniyal Zharov](https://github.com/DaniyalZharov)
