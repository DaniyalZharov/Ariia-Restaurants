import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  clearPendingOrder,
  isPendingOrder,
  isSameVisit,
  pendingOrderStorageKey,
  readPendingOrder,
  writePendingOrder,
  type PendingOrderV1,
} from "./pending-order";

/**
 * Storage behaviour of the pending record, against a fake localStorage.
 *
 * A real browser is not needed: the module's only platform dependency is
 * `window.localStorage`, and faking it is what lets the reload-recovery path
 * be tested at all.
 */

type Store = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

function fakeStorage(options: { failWrites?: boolean; swallowWrites?: boolean } = {}): Store & {
  dump: Map<string, string>;
} {
  const dump = new Map<string, string>();
  return {
    dump,
    getItem: (key) => dump.get(key) ?? null,
    setItem: (key, value) => {
      if (options.failWrites) throw new Error("QuotaExceededError");
      // A storage that accepts the call and discards the value is a real
      // failure mode, and distinct from one that throws.
      if (options.swallowWrites) return;
      dump.set(key, value);
    },
    removeItem: (key) => {
      dump.delete(key);
    },
  };
}

function installWindow(storage: Store | null): void {
  Object.defineProperty(globalThis, "window", {
    value: storage ? { localStorage: storage } : undefined,
    configurable: true,
    writable: true,
  });
}

const RESTAURANT_ID = "rst_test";

function record(overrides: Partial<PendingOrderV1> = {}): PendingOrderV1 {
  return {
    version: 1,
    idempotencyKey: "pending-test-key-000001",
    request: {
      restaurantSlug: "test-bistro",
      idempotencyKey: "pending-test-key-000001",
      table: { tableCode: "12", startedAt: 1_700_000_000_000 },
      expectedSubtotal: 2000,
      lines: [{ itemId: "tea", quantity: 2, selectedModifiers: [] }],
    },
    scope: {
      restaurantId: RESTAURANT_ID,
      tableCode: "12",
      startedAt: 1_700_000_000_000,
    },
    submittedCartSignature: "sig-1",
    createdAt: 1_700_000_500_000,
    ...overrides,
  };
}

beforeEach(() => {
  installWindow(fakeStorage());
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "window");
});

describe("pending order — its own storage key", () => {
  it("does not collide with the cart's key", () => {
    // Deliberately separate: the cart is cleared on success, and this record
    // must outlive that clear.
    assert.equal(
      pendingOrderStorageKey(RESTAURANT_ID),
      "ariia.pending-order.rst_test",
    );
    assert.notEqual(
      pendingOrderStorageKey(RESTAURANT_ID),
      `ariia.cart.${RESTAURANT_ID}`,
    );
  });

  it("scopes per restaurant", () => {
    assert.notEqual(pendingOrderStorageKey("a"), pendingOrderStorageKey("b"));
  });
});

describe("pending order — write and read back", () => {
  it("round-trips a record", () => {
    assert.equal(writePendingOrder(record()), true);
    const read = readPendingOrder(RESTAURANT_ID);
    assert.deepEqual(read, record());
  });

  it("reports failure when the write throws, so the caller can refuse to send", () => {
    installWindow(fakeStorage({ failWrites: true }));
    assert.equal(writePendingOrder(record()), false);
  });

  it("reports failure when storage silently discards the value", () => {
    // Reading back rather than trusting setItem is what catches this.
    installWindow(fakeStorage({ swallowWrites: true }));
    assert.equal(writePendingOrder(record()), false);
  });

  it("reports failure with no window at all", () => {
    installWindow(null);
    assert.equal(writePendingOrder(record()), false);
    assert.equal(readPendingOrder(RESTAURANT_ID), null);
  });

  it("clears only its own entry", () => {
    const storage = fakeStorage();
    installWindow(storage);
    storage.dump.set(`ariia.cart.${RESTAURANT_ID}`, "{}");
    writePendingOrder(record());

    clearPendingOrder(RESTAURANT_ID);

    assert.equal(readPendingOrder(RESTAURANT_ID), null);
    // The cart is a separate concern and must survive.
    assert.ok(storage.dump.has(`ariia.cart.${RESTAURANT_ID}`));
  });
});

describe("pending order — restored records are validated", () => {
  function storeRaw(value: unknown): void {
    const storage = fakeStorage();
    installWindow(storage);
    storage.dump.set(
      pendingOrderStorageKey(RESTAURANT_ID),
      typeof value === "string" ? value : JSON.stringify(value),
    );
  }

  it("rejects malformed JSON", () => {
    storeRaw("{not json");
    assert.equal(readPendingOrder(RESTAURANT_ID), null);
  });

  it("fails closed on an unknown version", () => {
    storeRaw(record({ version: 2 as unknown as 1 }));
    assert.equal(readPendingOrder(RESTAURANT_ID), null);
  });

  it("rejects a key the server would refuse", () => {
    // Re-checked against the same bounds the server enforces, so a corrupted
    // record cannot produce a retry answered with INVALID_REQUEST.
    for (const key of ["short", "has spaces in it 00", "a".repeat(200)]) {
      storeRaw(
        record({
          idempotencyKey: key,
          request: { ...record().request, idempotencyKey: key },
        }),
      );
      assert.equal(readPendingOrder(RESTAURANT_ID), null, key);
    }
  });

  it("rejects a record whose own key disagrees with its request", () => {
    // Ambiguous which key the order would have been created under.
    storeRaw(record({ idempotencyKey: "different-key-000001" }));
    assert.equal(readPendingOrder(RESTAURANT_ID), null);
  });

  it("rejects a record stored under another restaurant", () => {
    storeRaw(
      record({ scope: { ...record().scope, restaurantId: "rst_other" } }),
    );
    assert.equal(readPendingOrder(RESTAURANT_ID), null);
  });

  it("rejects a structurally broken request", () => {
    for (const request of [
      undefined,
      null,
      {},
      { ...record().request, lines: "not-an-array" },
      { ...record().request, expectedSubtotal: -1 },
      { ...record().request, expectedSubtotal: 1.5 },
      { ...record().request, table: { tableCode: "", startedAt: 1 } },
      { ...record().request, restaurantSlug: "" },
    ]) {
      assert.equal(
        isPendingOrder(record({ request: request as never })),
        false,
        JSON.stringify(request),
      );
    }
  });

  it("rejects a missing or non-integer createdAt", () => {
    assert.equal(isPendingOrder(record({ createdAt: 1.5 })), false);
    assert.equal(
      isPendingOrder(record({ createdAt: undefined as unknown as number })),
      false,
    );
  });

  it("rejects non-objects outright", () => {
    for (const value of [null, undefined, 1, "x", [], [record()]]) {
      assert.equal(isPendingOrder(value), false);
    }
  });
});

describe("isSameVisit", () => {
  const scope = record().scope;

  it("matches the visit it was created in", () => {
    assert.ok(isSameVisit(record(), scope));
  });

  it("distinguishes a different table and a different session start", () => {
    // A guest who rescanned at another table must be told which order the
    // unresolved attempt belongs to.
    assert.ok(!isSameVisit(record(), { ...scope, tableCode: "13" }));
    assert.ok(!isSameVisit(record(), { ...scope, startedAt: scope.startedAt + 1 }));
    assert.ok(!isSameVisit(record(), { ...scope, restaurantId: "rst_other" }));
  });
});
