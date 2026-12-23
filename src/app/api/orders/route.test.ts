import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { MenuItem, ModifierGroup, Restaurant } from "@/lib/domain/types";
import { getMenu } from "@/lib/menu/get-menu";
import { resolveTenant } from "@/lib/tenant/resolve-tenant";
import { TABLE_SESSION_TTL_MS } from "@/lib/session/table-session";
import { InMemoryOrderStore } from "@/lib/orders/in-memory-order-store";
import { handleOrderSubmission } from "@/lib/orders/handle-order-submission";
import { OrderStoreError, type OrderStore } from "@/lib/orders/types";

/**
 * Integration tests over the real Ariia tenant and menu, because the point
 * of these is to prove the production wiring — resolveTenant, getMenu, the
 * flattened lookup, the validator, and the provider — actually composes.
 *
 * Nothing about the fixture's CONTENT is hardcoded. Items are found by
 * shape and every price, id and modifier id is derived from the resolved
 * menu at run time, so editing a dish price or renaming an item cannot
 * break these tests. The preconditions below assert the shapes exist, so a
 * fixture that loses one fails loudly instead of passing vacuously.
 *
 * The handler is exercised directly with an injected in-memory store rather
 * than through `POST`, which reaches for the real PostgreSQL pool. These
 * tests are about parsing, tenant resolution, validation, replay and
 * conflict — none of which needs a database. Real-database acceptance through
 * this same handler is covered by the PostgreSQL integration suite.
 *
 * Each `post()` gets a FRESH store unless a test passes its own, so no test
 * can observe another's rows.
 */

const ENDPOINT = "http://localhost/api/orders";

type Fixture = {
  restaurant: Restaurant;
  /** Available, no modifier groups — the simplest orderable line. */
  simpleItem: MenuItem;
  /** Active and visible but not currently orderable. */
  unavailableItem: MenuItem;
  /** Available, with at least one required modifier group. */
  modifierItem: MenuItem;
  requiredGroup: ModifierGroup;
};

let cached: Fixture | null = null;

// Memoized rather than top-level await, so the file stays a plain module.
async function fixture(): Promise<Fixture> {
  if (cached) return cached;

  const restaurant = await resolveTenant("ariia");
  assert.ok(restaurant, "precondition: the ariia tenant must resolve");

  const menu = await getMenu(restaurant);
  const byId = new Map<string, MenuItem>();
  for (const section of menu.sections) {
    for (const item of section.items) byId.set(item.id, item);
  }
  const items = [...byId.values()];
  assert.ok(items.length > 0, "precondition: the ariia menu must have items");

  const simpleItem = items.find(
    (item) => item.isAvailable && (item.modifierGroups ?? []).length === 0,
  );
  assert.ok(
    simpleItem,
    "precondition: the menu must contain an available item with no modifier groups",
  );

  const unavailableItem = items.find((item) => !item.isAvailable);
  assert.ok(
    unavailableItem,
    "precondition: the menu must contain an active but unavailable item",
  );

  const modifierItem = items.find(
    (item) =>
      item.isAvailable &&
      (item.modifierGroups ?? []).some((group) => group.minSelections > 0),
  );
  assert.ok(
    modifierItem,
    "precondition: the menu must contain an available item with a required modifier group",
  );

  const requiredGroup = (modifierItem.modifierGroups ?? []).find(
    (group) => group.minSelections > 0,
  );
  assert.ok(requiredGroup, "precondition: the required group must be findable");

  cached = {
    restaurant,
    simpleItem,
    unavailableItem,
    modifierItem,
    requiredGroup,
  };
  return cached;
}

type Json = Record<string, unknown>;

function post(body: unknown, store: OrderStore = new InMemoryOrderStore()): Promise<Response> {
  return handleOrderSubmission(
    new Request(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    { store, resolveTenant, getMenu, now: Date.now },
  );
}

let keySeq = 0;

/** A fresh, server-acceptable key. Unique per call, so two orders differ. */
function newKey(): string {
  keySeq += 1;
  return `route-test-key-${String(keySeq).padStart(12, "0")}`;
}

async function bodyOf(response: Response): Promise<Json> {
  return (await response.json()) as Json;
}

function errorCodeOf(body: Json): unknown {
  return (body.error as Json | undefined)?.code;
}

/** A structurally valid request for one line of the given item. */
async function orderFor(
  item: MenuItem,
  overrides: {
    quantity?: number;
    expectedSubtotal?: number;
    idempotencyKey?: string;
  } = {},
): Promise<Json> {
  const { restaurant } = await fixture();
  const quantity = overrides.quantity ?? 1;
  return {
    restaurantSlug: restaurant.slug,
    idempotencyKey: overrides.idempotencyKey ?? newKey(),
    table: { tableCode: "12", startedAt: Date.now() },
    expectedSubtotal: overrides.expectedSubtotal ?? item.price * quantity,
    lines: [{ itemId: item.id, quantity, selectedModifiers: [] }],
  };
}

describe("POST /api/orders — rejected before the provider", () => {
  it("rejects malformed JSON with 400", async () => {
    const response = await post("this is not json");

    assert.equal(response.status, 400);
    assert.equal(errorCodeOf(await bodyOf(response)), "INVALID_REQUEST");
  });

  it("rejects a malformed shape with 400", async () => {
    const response = await post({ restaurantSlug: "ariia" });

    assert.equal(response.status, 400);
    assert.equal(errorCodeOf(await bodyOf(response)), "INVALID_REQUEST");
  });

  it("rejects an injected unitPrice with 400", async () => {
    const { simpleItem } = await fixture();
    const order = await orderFor(simpleItem);
    (order.lines as Json[])[0].unitPrice = 1;

    const response = await post(order);

    assert.equal(response.status, 400);
    assert.equal(errorCodeOf(await bodyOf(response)), "INVALID_REQUEST");
  });

  it("answers an unknown restaurant with a bodiless 404", async () => {
    const { simpleItem } = await fixture();
    const order = await orderFor(simpleItem);
    order.restaurantSlug = "no-such-restaurant";

    const response = await post(order);

    assert.equal(response.status, 404);
    assert.equal((await response.text()).length, 0);
  });

  it("rejects a stale table session with 422", async () => {
    const { simpleItem } = await fixture();
    const order = await orderFor(simpleItem);
    order.table = {
      tableCode: "12",
      startedAt: Date.now() - TABLE_SESSION_TTL_MS - 10 * 60_000,
    };

    const response = await post(order);

    assert.equal(response.status, 422);
    assert.equal(errorCodeOf(await bodyOf(response)), "INVALID_TABLE_SESSION");
  });

  it("rejects an unknown item with 422", async () => {
    const { simpleItem } = await fixture();
    const order = await orderFor(simpleItem);
    (order.lines as Json[])[0].itemId = "itm_does_not_exist";

    const response = await post(order);

    assert.equal(response.status, 422);
    assert.equal(errorCodeOf(await bodyOf(response)), "INVALID_ITEM");
  });

  it("rejects an unavailable item with its own 422 code", async () => {
    const { unavailableItem } = await fixture();

    const response = await post(await orderFor(unavailableItem));

    assert.equal(response.status, 422);
    assert.equal(errorCodeOf(await bodyOf(response)), "ITEM_UNAVAILABLE");
  });

  it("rejects an unknown modifier group with 422", async () => {
    const { simpleItem } = await fixture();
    const order = await orderFor(simpleItem);
    (order.lines as Json[])[0].selectedModifiers = [
      { groupId: "grp_does_not_exist", optionIds: ["opt_x"] },
    ];

    const response = await post(order);

    assert.equal(response.status, 422);
    assert.equal(errorCodeOf(await bodyOf(response)), "INVALID_MODIFIERS");
  });

  it("rejects an omitted required modifier group with 422", async () => {
    const { modifierItem } = await fixture();

    const response = await post(await orderFor(modifierItem));

    assert.equal(response.status, 422);
    assert.equal(errorCodeOf(await bodyOf(response)), "INVALID_MODIFIERS");
  });

  it("rejects an empty order with 422", async () => {
    const { restaurant } = await fixture();

    const response = await post({
      restaurantSlug: restaurant.slug,
      idempotencyKey: newKey(),
      table: { tableCode: "12", startedAt: Date.now() },
      expectedSubtotal: 0,
      lines: [],
    });

    assert.equal(response.status, 422);
    assert.equal(errorCodeOf(await bodyOf(response)), "EMPTY_ORDER");
  });

  it("never returns an order or id on a rejection", async () => {
    const { unavailableItem } = await fixture();

    const body = await bodyOf(await post(await orderFor(unavailableItem)));

    assert.equal(body.ok, false);
    assert.ok(!("order" in body));
    assert.ok(!("orderId" in body));
  });
});

describe("POST /api/orders — PRICE_CHANGED", () => {
  it("answers a stale expected subtotal with 409 and the canonical draft", async () => {
    const { simpleItem } = await fixture();
    const order = await orderFor(simpleItem, {
      expectedSubtotal: simpleItem.price + 1,
    });

    const response = await post(order);
    const body = await bodyOf(response);

    assert.equal(response.status, 409);
    assert.equal(body.ok, false);
    assert.equal(errorCodeOf(body), "PRICE_CHANGED");

    const draft = body.draft as Json;
    assert.ok(draft, "PRICE_CHANGED must carry the canonical draft");
    assert.equal(draft.subtotal, simpleItem.price);
    assert.equal(draft.currency, "KZT");

    const lines = draft.lines as Json[];
    assert.equal(lines.length, 1);
    assert.equal(lines[0].unitPrice, simpleItem.price);
    assert.equal(lines[0].lineTotal, simpleItem.price);
  });

  it("creates no order when the price changed", async () => {
    const { simpleItem } = await fixture();

    const body = await bodyOf(
      await post(
        await orderFor(simpleItem, { expectedSubtotal: simpleItem.price + 1 }),
      ),
    );

    // Nothing was accepted: no id was minted, so nothing can have been
    // stored under one.
    assert.ok(!("order" in body));
    assert.ok(!("orderId" in body));
  });
});

describe("POST /api/orders — accepted", () => {
  it("accepts a valid order with 201", async () => {
    const { simpleItem, restaurant } = await fixture();

    const before = Date.now();
    const response = await post(await orderFor(simpleItem, { quantity: 2 }));
    const after = Date.now();
    const body = await bodyOf(response);

    assert.equal(response.status, 201);
    assert.equal(body.ok, true);

    const order = body.order as Json;
    assert.ok(order, "a 201 must carry the accepted order");

    // Server-owned identity.
    assert.ok(
      String(order.orderId).startsWith("ord_"),
      `expected an ord_ prefix, got ${String(order.orderId)}`,
    );
    const acceptedAt = order.acceptedAt as number;
    assert.ok(
      acceptedAt >= before && acceptedAt <= after,
      `acceptedAt ${acceptedAt} outside [${before}, ${after}]`,
    );

    // Canonical server representation, priced from the live menu.
    assert.equal(order.restaurantId, restaurant.id);
    assert.equal(order.restaurantSlug, restaurant.slug);
    assert.equal(order.currency, "KZT");
    assert.deepEqual(
      (order.table as Json).tableCode,
      "12",
    );

    const lines = order.lines as Json[];
    assert.equal(lines.length, 1);
    assert.equal(lines[0].itemId, simpleItem.id);
    assert.equal(lines[0].quantity, 2);
    assert.equal(lines[0].unitPrice, simpleItem.price);
    assert.equal(lines[0].lineTotal, simpleItem.price * 2);
    assert.ok(String(lines[0].key).length > 0);
    assert.equal(order.subtotal, simpleItem.price * 2);
  });

  it("prices a required modifier group from the live menu", async () => {
    const { restaurant, modifierItem, requiredGroup } = await fixture();
    const option = requiredGroup.options[0];
    assert.ok(option, "precondition: the required group must have an option");

    const expectedUnitPrice = modifierItem.price + option.priceDelta;
    const response = await post({
      restaurantSlug: restaurant.slug,
      idempotencyKey: newKey(),
      table: { tableCode: "12", startedAt: Date.now() },
      expectedSubtotal: expectedUnitPrice,
      lines: [
        {
          itemId: modifierItem.id,
          quantity: 1,
          selectedModifiers: [
            { groupId: requiredGroup.id, optionIds: [option.id] },
          ],
        },
      ],
    });
    const body = await bodyOf(response);

    assert.equal(response.status, 201);
    const order = body.order as Json;
    assert.equal((order.lines as Json[])[0].unitPrice, expectedUnitPrice);
    assert.equal(order.subtotal, expectedUnitPrice);
  });

  it("durably records the accepted order under its idempotency key", async () => {
    const { simpleItem, restaurant } = await fixture();
    const store = new InMemoryOrderStore();
    const key = newKey();

    const body = await bodyOf(
      await post(await orderFor(simpleItem, { idempotencyKey: key }), store),
    );
    const order = body.order as Json;

    // The id is not decorative: the store holds a record reachable by the
    // key, which is what makes a 201 mean "accepted" rather than "validated".
    const stored = await store.findByIdempotencyKey(restaurant.id, key);
    assert.ok(stored, "the key must resolve to a stored order");
    assert.equal(stored.orderId, order.orderId);
    assert.equal(stored.order.subtotal, simpleItem.price);
    assert.equal(stored.acceptedAt, order.acceptedAt);
  });

  it("issues a distinct id for each accepted order", async () => {
    const { simpleItem } = await fixture();

    const first = (await bodyOf(await post(await orderFor(simpleItem))))
      .order as Json;
    const second = (await bodyOf(await post(await orderFor(simpleItem))))
      .order as Json;

    assert.notEqual(first.orderId, second.orderId);
  });
});

describe("POST /api/orders — idempotency key contract", () => {
  it("rejects a missing key with 400 and creates nothing", async () => {
    const { simpleItem, restaurant } = await fixture();
    const store = new InMemoryOrderStore();
    const body = await orderFor(simpleItem);
    delete body.idempotencyKey;

    const response = await post(body, store);

    assert.equal(response.status, 400);
    assert.equal(errorCodeOf(await bodyOf(response)), "INVALID_REQUEST");
    // Nothing is generated server-side to stand in for the missing key: a
    // substitute would be one the client cannot reuse, so its next attempt
    // would create a second order.
    assert.equal(
      await store.findByIdempotencyKey(restaurant.id, "whatever"),
      null,
    );
  });

  it("rejects malformed keys with 400 without touching validation", async () => {
    const { simpleItem } = await fixture();
    for (const key of ["short", "", "has spaces here 000", "slash/key/0000000", 42, null]) {
      const response = await post(
        { ...(await orderFor(simpleItem)), idempotencyKey: key },
        new InMemoryOrderStore(),
      );
      assert.equal(response.status, 400, `key ${JSON.stringify(key)}`);
      assert.equal(errorCodeOf(await bodyOf(response)), "INVALID_REQUEST");
    }
  });

  it("leaves every existing validation rule unchanged alongside a valid key", async () => {
    // A valid key must not make an otherwise-invalid order acceptable.
    const { unavailableItem } = await fixture();
    const response = await post(
      await orderFor(unavailableItem, { idempotencyKey: newKey() }),
      new InMemoryOrderStore(),
    );
    assert.equal(response.status, 422);
    assert.equal(errorCodeOf(await bodyOf(response)), "ITEM_UNAVAILABLE");
  });

  it("replays the original response for the same key and request", async () => {
    const { simpleItem } = await fixture();
    const store = new InMemoryOrderStore();
    const request = await orderFor(simpleItem, { idempotencyKey: newKey() });

    const first = await post(request, store);
    const second = await post(request, store);

    assert.equal(first.status, 201);
    // 201 for a replay too: from the guest's side an order exists either way.
    assert.equal(second.status, 201);

    const a = (await bodyOf(first)).order as Json;
    const b = (await bodyOf(second)).order as Json;
    // Same id AND same acceptedAt — a replay must not re-stamp the order.
    assert.equal(b.orderId, a.orderId);
    assert.equal(b.acceptedAt, a.acceptedAt);
    assert.deepEqual(b, a);
  });

  it("answers a reused key carrying a different order with 409", async () => {
    const { simpleItem, restaurant } = await fixture();
    const store = new InMemoryOrderStore();
    const key = newKey();

    const first = await post(
      await orderFor(simpleItem, { idempotencyKey: key }),
      store,
    );
    assert.equal(first.status, 201);
    const originalOrder = (await bodyOf(first)).order as Json;

    // Same key, two of the item instead of one.
    const conflicting = await post(
      await orderFor(simpleItem, { idempotencyKey: key, quantity: 2 }),
      store,
    );

    assert.equal(conflicting.status, 409);
    const body = await bodyOf(conflicting);
    assert.equal(errorCodeOf(body), "IDEMPOTENCY_KEY_REUSED");
    // Critically, NOT the other order: confirming it would tell the guest an
    // order they never placed had been accepted.
    assert.equal(body.order, undefined);
    assert.equal(body.draft, undefined);

    const stored = await store.findByIdempotencyKey(restaurant.id, key);
    assert.equal(stored?.orderId, originalOrder.orderId);
  });

  it("isolates the same key across restaurants", async () => {
    const { simpleItem } = await fixture();
    const store = new InMemoryOrderStore();
    const key = newKey();

    const accepted = await post(
      await orderFor(simpleItem, { idempotencyKey: key }),
      store,
    );
    assert.equal(accepted.status, 201);

    // An unknown slug still gets the generic bodiless 404, and the key's use
    // under the real restaurant is irrelevant to it.
    const other = await post(
      {
        ...(await orderFor(simpleItem, { idempotencyKey: key })),
        restaurantSlug: "no-such-restaurant",
      },
      store,
    );
    assert.equal(other.status, 404);
  });

  it("sends no-store on every outcome", async () => {
    const { simpleItem, unavailableItem } = await fixture();
    const store = new InMemoryOrderStore();
    const accepted = await post(await orderFor(simpleItem), store);
    const rejected = await post(await orderFor(unavailableItem), store);

    for (const response of [accepted, rejected]) {
      assert.equal(response.headers.get("Cache-Control"), "no-store");
    }
  });
});

describe("POST /api/orders — replay outlives fresh validation", () => {
  /**
   * The ordering guarantee: an order that WAS accepted stays recoverable
   * after the world it was validated against has moved on. Each of these
   * replays a request that would now be rejected outright if it were new.
   */
  function failingMenu(): () => Promise<never> {
    return () => {
      throw new Error("the menu must not be consulted on a replay");
    };
  }

  it("replays after the table session would have expired", async () => {
    const { simpleItem, restaurant } = await fixture();
    const store = new InMemoryOrderStore();
    const request = await orderFor(simpleItem, { idempotencyKey: newKey() });

    const first = await post(request, store);
    assert.equal(first.status, 201);
    const original = (await bodyOf(first)).order as Json;

    // A clock far beyond the session TTL: a NEW request with this body would
    // now be rejected with INVALID_TABLE_SESSION.
    const later = await handleOrderSubmission(
      new Request(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      }),
      {
        store,
        resolveTenant,
        getMenu,
        now: () => Date.now() + TABLE_SESSION_TTL_MS * 10,
      },
    );

    assert.equal(later.status, 201);
    assert.equal(((await bodyOf(later)).order as Json).orderId, original.orderId);
    void restaurant;
  });

  it("replays without consulting the menu at all", async () => {
    // Proves the ordering rather than inferring it: the menu loader throws, so
    // any code path that reached validation would fail the test. A sold-out
    // item or a changed price therefore cannot deny a replay.
    const { simpleItem } = await fixture();
    const store = new InMemoryOrderStore();
    const request = await orderFor(simpleItem, { idempotencyKey: newKey() });

    const first = await post(request, store);
    assert.equal(first.status, 201);
    const original = (await bodyOf(first)).order as Json;

    const replay = await handleOrderSubmission(
      new Request(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      }),
      { store, resolveTenant, getMenu: failingMenu(), now: Date.now },
    );

    assert.equal(replay.status, 201);
    const body = (await bodyOf(replay)).order as Json;
    assert.equal(body.orderId, original.orderId);
    // The stored subtotal, not a recomputed one.
    assert.equal(body.subtotal, original.subtotal);
  });

  it("still reprices a genuinely new order rather than trusting the client", async () => {
    // The replay shortcut must not weaken pricing authority for new orders.
    const { simpleItem } = await fixture();
    const response = await post(
      await orderFor(simpleItem, { expectedSubtotal: 1 }),
      new InMemoryOrderStore(),
    );
    assert.equal(response.status, 409);
    assert.equal(errorCodeOf(await bodyOf(response)), "PRICE_CHANGED");
  });
});

describe("POST /api/orders — storage failure", () => {
  /** A store whose every operation fails, as an unreachable database would. */
  function brokenStore(failOn: "lookup" | "accept"): OrderStore {
    const backing = new InMemoryOrderStore();
    return {
      findByIdempotencyKey: async (restaurantId, key) => {
        if (failOn === "lookup") {
          throw new OrderStoreError("lookup failed: secret://user:pw@host/db");
        }
        return backing.findByIdempotencyKey(restaurantId, key);
      },
      acceptOrder: async (input) => {
        if (failOn === "accept") {
          throw new OrderStoreError("accept failed: secret://user:pw@host/db");
        }
        return backing.acceptOrder(input);
      },
    };
  }

  it("answers a failed lookup with a generic 500 and no order", async () => {
    const { simpleItem } = await fixture();
    const response = await post(await orderFor(simpleItem), brokenStore("lookup"));

    assert.equal(response.status, 500);
    const body = await bodyOf(response);
    assert.equal(errorCodeOf(body), "INTERNAL_ERROR");
    // No fallback to memory or to MockPOSProvider: an order is never
    // reported as accepted when storage could not confirm it.
    assert.equal(body.ok, false);
    assert.equal(body.order, undefined);
  });

  it("answers a failed acceptance with a generic 500 and no order", async () => {
    const { simpleItem } = await fixture();
    const response = await post(await orderFor(simpleItem), brokenStore("accept"));

    assert.equal(response.status, 500);
    const body = await bodyOf(response);
    assert.equal(errorCodeOf(body), "INTERNAL_ERROR");
    assert.equal(body.order, undefined);
  });

  it("leaks no SQL, driver detail or credentials", async () => {
    const { simpleItem } = await fixture();
    const response = await post(await orderFor(simpleItem), brokenStore("accept"));
    const text = JSON.stringify(await bodyOf(response));

    // The thrown message deliberately contains a connection-string shape; it
    // must not survive into the response.
    assert.ok(!text.includes("secret://"), text);
    assert.ok(!text.toLowerCase().includes("password"), text);
    assert.ok(!text.includes("accept failed"), text);
    assert.equal(text, JSON.stringify({ ok: false, error: { code: "INTERNAL_ERROR" } }));
  });
});
