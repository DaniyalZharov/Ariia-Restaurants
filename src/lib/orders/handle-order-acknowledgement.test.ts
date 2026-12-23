import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Restaurant } from "@/lib/domain/types";
import type { AccessDenial, AccessResult, StaffIdentity } from "@/lib/auth/staff-access";
import { isOrderId, shortOrderReference } from "@/lib/order/short-order-reference";
import {
  encodeCursor,
  parseStaffOrderFilter,
  DEFAULT_STAFF_ORDER_FILTER,
} from "./staff-order-list";
import {
  buildInboxPath,
  handleOrderAcknowledgement,
  parseAcknowledgementError,
  type AcknowledgementDeps,
} from "./handle-order-acknowledgement";
import type {
  AcknowledgeOrderInput,
  AcknowledgeOrderResult,
} from "./order-acknowledgement";

/**
 * The acknowledgement sequence, driven through the SHIPPED handler with its
 * dependencies faked — no database and no session.
 *
 * What is being pinned here is the ordering and the write/no-write boundary:
 * which requests reach the store at all, which restaurant id and user id the
 * store is handed, and which inputs can only ever steer the redirect. The
 * real sessions, real membership rows and real SQL are the integration
 * suite's job.
 */

const BASE = "http://localhost:3000";
const TRUSTED = [BASE];
const ORDER_ID = "ord_f36ceec8-1b2d-4e5a-9c3f-0a1b2c3d4e5f";
const OTHER_ORDER_ID = "ord_aaaaaaaa-1b2d-4e5a-9c3f-0a1b2c3d4e5f";

const RESTAURANT = {
  id: "rst_ariia",
  slug: "ariia",
  name: "Ariia",
} as unknown as Restaurant;

const IDENTITY: StaffIdentity = {
  userId: "user_42",
  email: "staff@example.invalid",
};

type Recorder = {
  deps: AcknowledgementDeps;
  /** Every store call, in order. Empty means nothing was written. */
  calls: AcknowledgeOrderInput[];
};

function recorder(options: {
  access?: AccessResult<{ identity: StaffIdentity; restaurant: Restaurant }>;
  result?: AcknowledgeOrderResult;
  throws?: boolean;
  now?: number;
} = {}): Recorder {
  const calls: AcknowledgeOrderInput[] = [];
  const access =
    options.access ?? { ok: true as const, value: { identity: IDENTITY, restaurant: RESTAURANT } };
  return {
    calls,
    deps: {
      access: async () => access,
      acknowledge: async (input) => {
        calls.push(input);
        if (options.throws) throw new Error("store unavailable");
        return (
          options.result ?? {
            outcome: "created",
            acknowledgement: {
              orderId: input.orderId,
              acknowledgedByUserId: input.userId,
              acknowledgedAt: input.acknowledgedAt,
            },
          }
        );
      },
      trustedOrigins: () => TRUSTED,
      now: () => options.now ?? 1_700_000_000_000,
    },
  };
}

function post(
  fields: Record<string, string>,
  init: { origin?: string | null; secFetchSite?: string } = {},
): Request {
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
  };
  if (init.origin !== null) headers.Origin = init.origin ?? BASE;
  if (init.secFetchSite) headers["Sec-Fetch-Site"] = init.secFetchSite;
  return new Request(`${BASE}/api/staff/orders/acknowledge`, {
    method: "POST",
    headers,
    body: new URLSearchParams(fields).toString(),
  });
}

/** The path and query of a 303, without the origin. */
function location(response: Response): string {
  const raw = response.headers.get("Location");
  assert.ok(raw, "a redirect must carry a Location");
  const url = new URL(raw);
  return `${url.pathname}${url.search}`;
}

describe("isOrderId", () => {
  it("accepts exactly the shape the store issues", () => {
    assert.equal(isOrderId(ORDER_ID), true);
    // Same shape the display helper recognises, so the two cannot disagree.
    assert.notEqual(shortOrderReference(ORDER_ID), null);
  });

  it("rejects anything else, including a long string", () => {
    for (const value of [
      "",
      "ord_",
      ORDER_ID.slice(0, -1),
      `${ORDER_ID}x`,
      ORDER_ID.replace("ord_", ""),
      ORDER_ID.replace("f36ceec8", "zzzzzzzz"),
      `ord_${"a".repeat(10_000)}`,
      " ".repeat(40),
    ]) {
      assert.equal(isOrderId(value), false, JSON.stringify(value.slice(0, 48)));
    }
  });
});

describe("buildInboxPath", () => {
  it("returns the newest page with no query when there is nothing to carry", () => {
    // The default filter is omitted, so «Все» keeps the plain URL it has
    // always had — the link the staff landing page already points at.
    assert.equal(buildInboxPath("ariia", null, "all", null), "/staff/ariia/orders");
  });

  it("carries a re-encoded cursor", () => {
    const cursor = { acceptedAt: 1700, orderId: ORDER_ID };
    assert.equal(
      buildInboxPath("ariia", cursor, "all", null),
      `/staff/ariia/orders?after=${encodeURIComponent(encodeCursor(cursor))}`,
    );
  });

  it("carries a non-default filter", () => {
    assert.equal(
      buildInboxPath("ariia", null, "unacknowledged", null),
      "/staff/ariia/orders?filter=unacknowledged",
    );
  });

  it("carries a closed-set error code, and all three together", () => {
    assert.equal(
      buildInboxPath("ariia", null, "all", "failed"),
      "/staff/ariia/orders?ackError=failed",
    );
    const path = buildInboxPath(
      "ariia",
      { acceptedAt: 1, orderId: ORDER_ID },
      "unacknowledged",
      "stale",
    );
    assert.match(
      path,
      /^\/staff\/ariia\/orders\?filter=unacknowledged&after=.+&ackError=stale$/,
    );
  });

  it("encodes the slug rather than letting it shape the path", () => {
    // The slug is server-resolved, so this cannot happen in production — but
    // a path segment must not be forgeable even in principle.
    assert.equal(
      buildInboxPath("a/../../evil", null, "all", null),
      "/staff/a%2F..%2F..%2Fevil/orders",
    );
  });
});

/**
 * The inbox resolves `?ackError=` through this function and then indexes its
 * message table with the RESULT. These cases drive the shipped parser — no
 * copy of its logic lives here — and exist because the previous
 * `raw in ACK_MESSAGES` check passed several things it should not have.
 */
describe("parseAcknowledgementError", () => {
  it("accepts exactly the two codes the handler can emit", () => {
    assert.equal(parseAcknowledgementError("stale"), "stale");
    assert.equal(parseAcknowledgementError("failed"), "failed");
  });

  it("rejects unknown codes and near-misses", () => {
    for (const raw of [
      undefined,
      "",
      "bogus",
      "Failed",
      "FAILED",
      "stale ",
      " stale",
      "staleX",
      "ackError",
    ]) {
      assert.equal(parseAcknowledgementError(raw), null, JSON.stringify(raw));
    }
  });

  it("rejects inherited property names", () => {
    // `in` walks the prototype chain, so every one of these passed before —
    // and the lookup then yielded a function or Object.prototype, which went
    // on to the translator and to React as a child.
    for (const raw of [
      "constructor",
      "__proto__",
      "toString",
      "valueOf",
      "hasOwnProperty",
      "isPrototypeOf",
      "propertyIsEnumerable",
      "toLocaleString",
    ]) {
      assert.equal(parseAcknowledgementError(raw), null, raw);
    }
  });

  it("rejects array-shaped and repeated values", () => {
    // `in` stringifies its left operand, so `["failed"]` became "failed".
    for (const raw of [
      ["failed"],
      ["stale"],
      ["failed", "stale"],
      ["stale", "stale"],
      [],
    ]) {
      assert.equal(parseAcknowledgementError(raw), null, JSON.stringify(raw));
    }
  });
});

describe("parseStaffOrderFilter", () => {
  it("accepts only the two views, defaulting to «Все»", () => {
    assert.equal(parseStaffOrderFilter("unacknowledged"), "unacknowledged");
    assert.equal(parseStaffOrderFilter("all"), "all");
    assert.equal(DEFAULT_STAFF_ORDER_FILTER, "all");
  });

  it("falls back to «Все» for anything else, never reflecting it", () => {
    for (const raw of [
      undefined,
      "",
      "All",
      "UNACKNOWLEDGED",
      "unacknowledged ",
      "acknowledged",
      "'; DROP TABLE orders;--",
      // Inherited property names, for the same reason as the error code: a
      // membership test must not consult a prototype.
      "constructor",
      "__proto__",
      "toString",
      // Array-shaped and repeated values, which a repeated `?filter=` gives.
      ["unacknowledged", "all"],
      ["unacknowledged"],
      ["unacknowledged", "unacknowledged"],
      [],
    ]) {
      assert.equal(parseStaffOrderFilter(raw), "all", JSON.stringify(raw));
    }
  });
});

describe("acknowledgement — requests that must NOT write", () => {
  it("refuses an untrusted origin with 403 and no store call", async () => {
    const { deps, calls } = recorder();
    const response = await handleOrderAcknowledgement(
      post({ restaurant: "ariia", orderId: ORDER_ID }, { origin: "http://evil.example" }),
      deps,
    );
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(await response.text(), "", "a refusal describes nothing");
    assert.deepEqual(calls, []);
  });

  it("refuses every Origin that collapses onto a trusted one, writing nothing", async () => {
    // Each of these has `new URL(value).origin === "http://localhost:3000"`,
    // or an origin inherited from an inner URL. Rejection is asserted through
    // the shipped handler, on the store call count — not merely on the
    // predicate — so the hole could not reappear between the two.
    for (const origin of [
      "http://localhost:3000/path",
      "http://user:pass@localhost:3000",
      "blob:http://localhost:3000/example",
      "filesystem:http://localhost:3000/temporary/x",
      "view-source:http://localhost:3000",
      "http://localhost:3000/?x=1",
      "http://localhost:3000#f",
      "http://localhost:3000/?a=1#f",
      "http://localhost:3000 http://evil.example",
      "http://localhost:3000,http://evil.example",
      "ws://localhost:3000",
      "file:///etc/passwd",
      "null",
    ]) {
      const { deps, calls } = recorder();
      const response = await handleOrderAcknowledgement(
        post({ restaurant: "ariia", orderId: ORDER_ID }, { origin }),
        deps,
      );
      assert.equal(response.status, 403, origin);
      assert.deepEqual(calls, [], `${origin} must reach no write`);
    }
  });

  it("refuses those Origins even alongside Sec-Fetch-Site: same-origin", async () => {
    for (const origin of [
      "http://localhost:3000/path",
      "http://user:pass@localhost:3000",
      "blob:http://localhost:3000/example",
      "http://localhost:3000/?x=1",
    ]) {
      const { deps, calls } = recorder();
      const response = await handleOrderAcknowledgement(
        post(
          { restaurant: "ariia", orderId: ORDER_ID },
          { origin, secFetchSite: "same-origin" },
        ),
        deps,
      );
      assert.equal(response.status, 403, origin);
      assert.deepEqual(calls, [], origin);
    }
  });

  it("refuses a request with neither Origin nor Sec-Fetch-Site", async () => {
    const { deps, calls } = recorder();
    const response = await handleOrderAcknowledgement(
      post({ restaurant: "ariia", orderId: ORDER_ID }, { origin: null }),
      deps,
    );
    assert.equal(response.status, 403);
    assert.deepEqual(calls, []);
  });

  it("accepts a same-origin form POST that omits Origin", async () => {
    const { deps, calls } = recorder();
    const response = await handleOrderAcknowledgement(
      post(
        { restaurant: "ariia", orderId: ORDER_ID },
        { origin: null, secFetchSite: "same-origin" },
      ),
      deps,
    );
    assert.equal(response.status, 303);
    assert.equal(calls.length, 1);
  });

  it("sends an unauthenticated request to login without writing", async () => {
    const { deps, calls } = recorder({
      access: { ok: false, denial: { reason: "unauthenticated" } },
    });
    const response = await handleOrderAcknowledgement(
      post({ restaurant: "ariia", orderId: ORDER_ID }),
      deps,
    );
    assert.equal(response.status, 303);
    assert.equal(location(response), "/staff/login");
    assert.deepEqual(calls, []);
  });

  it("sends every other denial to the landing page without writing", async () => {
    for (const reason of ["forbidden", "unknown_restaurant", "unavailable"] as const) {
      const denial: AccessDenial = { reason };
      const { deps, calls } = recorder({ access: { ok: false, denial } });
      const response = await handleOrderAcknowledgement(
        post({ restaurant: "ariia", orderId: ORDER_ID }),
        deps,
      );
      assert.equal(location(response), "/staff", reason);
      assert.deepEqual(calls, [], reason);
    }
  });

  it("writes nothing for a missing or oversized restaurant slug", async () => {
    for (const restaurant of ["", "x".repeat(65)]) {
      const { deps, calls } = recorder();
      const response = await handleOrderAcknowledgement(
        post({ restaurant, orderId: ORDER_ID }),
        deps,
      );
      assert.equal(location(response), "/staff");
      assert.deepEqual(calls, []);
    }
  });

  it("writes nothing for an order id outside the issued shape", async () => {
    for (const orderId of ["", "nope", `ord_${"a".repeat(5_000)}`]) {
      const { deps, calls } = recorder();
      const response = await handleOrderAcknowledgement(
        post({ restaurant: "ariia", orderId }),
        deps,
      );
      assert.equal(location(response), "/staff/ariia/orders?ackError=stale");
      assert.deepEqual(calls, [], orderId.slice(0, 12));
    }
  });

  it("writes nothing when the body cannot be read", async () => {
    const { deps, calls } = recorder();
    const broken = new Request(`${BASE}/api/staff/orders/acknowledge`, {
      method: "POST",
      headers: { Origin: BASE, "Content-Type": "application/json" },
      body: "{ not json",
    });
    const response = await handleOrderAcknowledgement(broken, deps);
    assert.equal(location(response), "/staff");
    assert.deepEqual(calls, []);
  });
});

describe("acknowledgement — what reaches the store", () => {
  it("passes the RESOLVED restaurant id and the SESSION user id", async () => {
    const { deps, calls } = recorder({ now: 1_765_000_000_123 });
    await handleOrderAcknowledgement(
      // A submitted slug that differs from the resolved record, and a
      // userId field that must be ignored entirely.
      post({ restaurant: "ARIIA", orderId: ORDER_ID, userId: "user_attacker" }),
      deps,
    );
    assert.deepEqual(calls, [
      {
        restaurantId: RESTAURANT.id,
        orderId: ORDER_ID,
        userId: IDENTITY.userId,
        acknowledgedAt: 1_765_000_000_123,
      },
    ]);
  });

  it("uses the injected clock for the recorded timestamp", async () => {
    const { deps, calls } = recorder({ now: 42 });
    await handleOrderAcknowledgement(post({ restaurant: "ariia", orderId: ORDER_ID }), deps);
    assert.equal(calls[0].acknowledgedAt, 42);
  });
});

describe("acknowledgement — outcomes and the redirect", () => {
  it("returns to the inbox with no error for a new acknowledgement", async () => {
    const { deps } = recorder();
    const response = await handleOrderAcknowledgement(
      post({ restaurant: "ariia", orderId: ORDER_ID }),
      deps,
    );
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(location(response), "/staff/ariia/orders");
  });

  it("treats an already-acknowledged order as success, not an error", async () => {
    // Someone else got there first. That is information the inbox shows, and
    // the press was not a mistake.
    const { deps } = recorder({
      result: {
        outcome: "already",
        acknowledgement: {
          orderId: ORDER_ID,
          acknowledgedByUserId: "user_colleague",
          acknowledgedAt: 1,
        },
      },
    });
    const response = await handleOrderAcknowledgement(
      post({ restaurant: "ariia", orderId: ORDER_ID }),
      deps,
    );
    assert.equal(location(response), "/staff/ariia/orders");
  });

  it("reports an absent order generically", async () => {
    const { deps } = recorder({ result: { outcome: "absent" } });
    const response = await handleOrderAcknowledgement(
      post({ restaurant: "ariia", orderId: OTHER_ORDER_ID }),
      deps,
    );
    assert.equal(location(response), "/staff/ariia/orders?ackError=stale");
  });

  it("reports a store failure as failed, never as acknowledged", async () => {
    const { deps, calls } = recorder({ throws: true });
    const response = await handleOrderAcknowledgement(
      post({ restaurant: "ariia", orderId: ORDER_ID }),
      deps,
    );
    assert.equal(location(response), "/staff/ariia/orders?ackError=failed");
    assert.equal(calls.length, 1, "the write was attempted and failed");
  });
});

describe("acknowledgement — the view survives the press", () => {
  it("returns to «Непросмотренные» when that is where the button was", async () => {
    const { deps, calls } = recorder();
    const response = await handleOrderAcknowledgement(
      post({ restaurant: "ariia", orderId: ORDER_ID, filter: "unacknowledged" }),
      deps,
    );
    assert.equal(calls.length, 1);
    assert.equal(location(response), "/staff/ariia/orders?filter=unacknowledged");
  });

  it("keeps the view alongside a cursor and alongside an error", async () => {
    const cursor = { acceptedAt: 1_700_000_000_000, orderId: OTHER_ORDER_ID };
    const { deps } = recorder();
    const paged = await handleOrderAcknowledgement(
      post({
        restaurant: "ariia",
        orderId: ORDER_ID,
        filter: "unacknowledged",
        after: encodeCursor(cursor),
      }),
      deps,
    );
    const url = new URL(paged.headers.get("Location") ?? "");
    assert.equal(url.searchParams.get("filter"), "unacknowledged");
    assert.equal(url.searchParams.get("after"), encodeCursor(cursor));

    const absent = recorder({ result: { outcome: "absent" } });
    const stale = await handleOrderAcknowledgement(
      post({
        restaurant: "ariia",
        orderId: OTHER_ORDER_ID,
        filter: "unacknowledged",
      }),
      absent.deps,
    );
    assert.equal(
      location(stale),
      "/staff/ariia/orders?filter=unacknowledged&ackError=stale",
    );
  });

  it("still writes when the filter is unusable, and returns «Все»", async () => {
    // The filter steers the redirect only. An unusable one must never
    // invalidate an otherwise valid acknowledgement.
    for (const filter of ["", "bogus", "ALL", "'; DROP TABLE orders;--"]) {
      const { deps, calls } = recorder();
      const response = await handleOrderAcknowledgement(
        post({ restaurant: "ariia", orderId: ORDER_ID, filter }),
        deps,
      );
      assert.equal(calls.length, 1, `must still write for ${JSON.stringify(filter)}`);
      assert.equal(location(response), "/staff/ariia/orders");
    }
  });

  it("never echoes the submitted filter text into the redirect", async () => {
    const { deps } = recorder();
    const response = await handleOrderAcknowledgement(
      post({
        restaurant: "ariia",
        orderId: ORDER_ID,
        filter: "unacknowledged&ackError=failed",
      }),
      deps,
    );
    const url = new URL(response.headers.get("Location") ?? "");
    assert.equal(url.searchParams.get("ackError"), null);
    assert.equal(url.searchParams.get("filter"), null, "an invalid filter is dropped");
  });
});

describe("acknowledgement — the cursor steers the redirect only", () => {
  it("returns to the page the button was pressed on", async () => {
    const cursor = { acceptedAt: 1_700_000_000_000, orderId: OTHER_ORDER_ID };
    const { deps, calls } = recorder();
    const response = await handleOrderAcknowledgement(
      post({
        restaurant: "ariia",
        orderId: ORDER_ID,
        after: encodeCursor(cursor),
      }),
      deps,
    );
    assert.equal(calls.length, 1);
    assert.equal(
      location(response),
      `/staff/ariia/orders?after=${encodeURIComponent(encodeCursor(cursor))}`,
    );
  });

  it("still writes when the cursor is unusable, and returns the newest page", async () => {
    // The correction that matters: a hand-edited or stale `after` must not
    // invalidate an otherwise valid acknowledgement.
    for (const after of ["", "garbage", "abc.ord_nope", "9".repeat(200), "1700.ord_x"]) {
      const { deps, calls } = recorder();
      const response = await handleOrderAcknowledgement(
        post({ restaurant: "ariia", orderId: ORDER_ID, after }),
        deps,
      );
      assert.equal(calls.length, 1, `must still write for ${JSON.stringify(after.slice(0, 12))}`);
      assert.equal(location(response), "/staff/ariia/orders");
    }
  });

  it("never echoes the submitted cursor text into the redirect", async () => {
    const { deps } = recorder();
    const response = await handleOrderAcknowledgement(
      post({
        restaurant: "ariia",
        orderId: ORDER_ID,
        after: "1700.ord_f36ceec8-1b2d-4e5a-9c3f-0a1b2c3d4e5f&ackError=failed",
      }),
      deps,
    );
    // The appended parameter must not survive as a parameter of its own.
    const url = new URL(response.headers.get("Location") ?? "");
    assert.equal(url.searchParams.get("ackError"), null);
  });
});
