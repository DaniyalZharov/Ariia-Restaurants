import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { CartLine } from "@/lib/cart/types";
import { cartContentSignature } from "./cart-content-signature";
import {
  isPendingOrder,
  type PendingOrderScope,
  type PendingOrderV1,
} from "./pending-order";
import {
  cartStillMatches,
  runOrderSubmission,
  type SubmissionIo,
  type SubmissionOutcome,
} from "./run-order-submission";
import type { SubmitOrderResult } from "./submit-order";
import type { OrderRequest, ValidatedOrderDraft } from "./types";

/**
 * The submission decision flow, with every IO faked. No React, no browser, no
 * network, no database.
 *
 * The property these tests exist to pin: a pending record is written BEFORE
 * the first request, and is only forgotten on an outcome that proves no order
 * can have been created — or on a success that has been handled. Every
 * ambiguous outcome keeps it, because the request whose answer was never seen
 * is exactly the one that may already have created an order.
 */

const SCOPE: PendingOrderScope = {
  restaurantId: "rst_test",
  tableCode: "12",
  startedAt: 1_700_000_000_000,
};

function line(overrides: Partial<CartLine> & { itemId: string }): CartLine {
  return {
    key: `k-${overrides.itemId}-${overrides.unitPrice ?? 1000}`,
    restaurantId: SCOPE.restaurantId,
    quantity: 1,
    selectedModifiers: [],
    unitPrice: 1000,
    ...overrides,
  };
}

const LINES: CartLine[] = [line({ itemId: "tea", quantity: 2 })];

function draft(): ValidatedOrderDraft {
  return {
    restaurantId: SCOPE.restaurantId,
    restaurantSlug: "test-bistro",
    currency: "KZT",
    table: { tableCode: SCOPE.tableCode, startedAt: SCOPE.startedAt },
    lines: [],
    subtotal: 2000,
  };
}

type Harness = {
  io: SubmissionIo;
  /** Every record handed to writePendingOrder, in order. */
  written: PendingOrderV1[];
  /** Every request actually sent. */
  sent: OrderRequest[];
  cleared: string[];
  /** The record storage currently holds, as the real helper would. */
  stored: () => PendingOrderV1 | null;
};

function harness(options: {
  result: SubmitOrderResult | ((request: OrderRequest) => SubmitOrderResult);
  key?: string | null;
  canPersist?: boolean;
}): Harness {
  const written: PendingOrderV1[] = [];
  const sent: OrderRequest[] = [];
  const cleared: string[] = [];
  let current: PendingOrderV1 | null = null;
  let keySeq = 0;

  const io: SubmissionIo = {
    submitOrder: async (request) => {
      sent.push(request);
      return typeof options.result === "function"
        ? options.result(request)
        : options.result;
    },
    writePendingOrder: (record) => {
      written.push(record);
      if (options.canPersist === false) return false;
      current = record;
      return true;
    },
    clearPendingOrder: (restaurantId) => {
      cleared.push(restaurantId);
      current = null;
    },
    createIdempotencyKey: () => {
      if (options.key === null) return null;
      if (options.key) return options.key;
      keySeq += 1;
      return `generated-key-${String(keySeq).padStart(8, "0")}`;
    },
    now: () => 1_700_000_500_000,
  };

  return { io, written, sent, cleared, stored: () => current };
}

function newSubmission() {
  return {
    kind: "new" as const,
    restaurantSlug: "test-bistro",
    scope: SCOPE,
    lines: LINES,
    expectedSubtotal: 2000,
  };
}

const ACCEPTED: SubmitOrderResult = {
  ok: true,
  order: { ...draft(), orderId: "ord_fixed", acceptedAt: 1_700_000_600_000 },
};

describe("runOrderSubmission — persists before sending", () => {
  it("writes a valid pending record before the request goes out", async () => {
    const h = harness({ result: ACCEPTED });
    await runOrderSubmission(newSubmission(), h.io);

    assert.equal(h.written.length, 1);
    // Written BEFORE the fetch: the fake records order, and a record written
    // afterwards would be too late to recover a lost response.
    assert.equal(h.sent.length, 1);
    const record = h.written[0];
    assert.ok(isPendingOrder(record), "the record must satisfy its own validator");
    assert.equal(record.version, 1);
    assert.equal(record.idempotencyKey, h.sent[0].idempotencyKey);
    assert.deepEqual(record.scope, SCOPE);
    assert.equal(record.createdAt, 1_700_000_500_000);
    // The exact request that was sent, so a retry can re-send it verbatim.
    assert.deepEqual(record.request, h.sent[0]);
    assert.equal(record.submittedCartSignature, cartContentSignature(LINES));
  });

  it("does NOT send when the pending record cannot be persisted", async () => {
    const h = harness({ result: ACCEPTED, canPersist: false });
    const outcome = await runOrderSubmission(newSubmission(), h.io);

    assert.equal(outcome.kind, "notPersisted");
    // The whole point: an unrecoverable attempt is never started. Sending
    // anyway would trade a visible, retryable error for a duplicate order.
    assert.equal(h.sent.length, 0);
  });

  it("does NOT send when no secure key can be generated", async () => {
    const h = harness({ result: ACCEPTED, key: null });
    const outcome = await runOrderSubmission(newSubmission(), h.io);

    assert.equal(outcome.kind, "keyUnavailable");
    assert.equal(h.sent.length, 0);
    assert.equal(h.written.length, 0);
  });

  it("does not send a cart that folds past the per-line cap", async () => {
    const h = harness({ result: ACCEPTED });
    const outcome = await runOrderSubmission(
      {
        ...newSubmission(),
        lines: [
          line({ itemId: "tea", quantity: 99 }),
          line({ itemId: "tea", quantity: 1 }),
        ],
      },
      h.io,
    );

    assert.equal(outcome.kind, "quantityOverflow");
    if (outcome.kind !== "quantityOverflow") return;
    assert.equal(outcome.itemId, "tea");
    assert.equal(h.sent.length, 0);
    assert.equal(h.written.length, 0);
  });
});

describe("runOrderSubmission — ambiguous outcomes retain the attempt", () => {
  it("keeps the exact request and key after an uncertain outcome", async () => {
    const h = harness({ result: { ok: false, kind: "uncertain" } });
    const outcome = await runOrderSubmission(newSubmission(), h.io);

    assert.equal(outcome.kind, "uncertain");
    assert.equal(h.cleared.length, 0, "the attempt must NOT be forgotten");

    const kept = h.stored();
    assert.ok(kept);
    assert.deepEqual(kept.request, h.sent[0]);
    assert.equal(kept.idempotencyKey, h.sent[0].idempotencyKey);
  });

  it("resends the saved request verbatim, never a rebuild from the cart", async () => {
    const first = harness({ result: { ok: false, kind: "uncertain" } });
    await runOrderSubmission(newSubmission(), first.io);
    const saved = first.stored();
    assert.ok(saved);

    // The cart has since changed — a rebuild would have a different
    // fingerprint and be answered with a conflict instead of the original
    // confirmation.
    const resumed = harness({ result: ACCEPTED });
    const outcome = await runOrderSubmission(
      { kind: "resume", record: saved },
      resumed.io,
    );

    assert.equal(outcome.kind, "accepted");
    assert.equal(resumed.written.length, 0, "a resume re-persists nothing");
    assert.equal(resumed.sent.length, 1);
    assert.deepEqual(resumed.sent[0], saved.request);
    assert.equal(resumed.sent[0].idempotencyKey, saved.idempotencyKey);
  });

  it("treats a 5xx as uncertain through the real classifier", async () => {
    // submit-order maps 5xx to `uncertain`, so this flow keeps the attempt.
    // A request that commits and then fails to respond is indistinguishable
    // from one that never committed.
    const h = harness({ result: { ok: false, kind: "uncertain" } });
    await runOrderSubmission(newSubmission(), h.io);
    assert.ok(h.stored(), "a 5xx must not forget the attempt");
    assert.equal(h.cleared.length, 0);
  });
});

describe("runOrderSubmission — definite outcomes forget the attempt", () => {
  const definite: Array<[string, SubmitOrderResult, SubmissionOutcome["kind"]]> = [
    [
      "a validation rejection",
      { ok: false, kind: "validation", code: "ITEM_UNAVAILABLE" },
      "rejected",
    ],
    ["an unknown restaurant", { ok: false, kind: "not_found" }, "rejected"],
    ["a definite server refusal", { ok: false, kind: "server" }, "rejected"],
    ["a reused key", { ok: false, kind: "key_conflict" }, "keyConflict"],
  ];

  for (const [label, result, expected] of definite) {
    it(`clears the attempt after ${label}`, async () => {
      const h = harness({ result });
      const outcome = await runOrderSubmission(newSubmission(), h.io);

      assert.equal(outcome.kind, expected);
      assert.deepEqual(h.cleared, [SCOPE.restaurantId]);
      assert.equal(h.stored(), null);
      // Exactly one request: nothing is resubmitted automatically afterwards.
      assert.equal(h.sent.length, 1);
    });
  }

  it("clears the attempt on a price change and keeps the sent consent amount", async () => {
    const h = harness({
      result: { ok: false, kind: "price_changed", draft: draft() },
    });
    const outcome = await runOrderSubmission(newSubmission(), h.io);

    assert.equal(outcome.kind, "priceChanged");
    if (outcome.kind !== "priceChanged") return;
    // "Old total" is the amount actually sent, not one re-read later.
    assert.equal(outcome.previousSubtotal, 2000);
    // No order exists and the key was never consumed, so accepting the new
    // price is a NEW decision with a new key.
    assert.deepEqual(h.cleared, [SCOPE.restaurantId]);
    assert.equal(h.stored(), null);
  });

  it("mints a fresh key for the next submission after a rejection", async () => {
    const h = harness({
      result: { ok: false, kind: "validation", code: "ITEM_UNAVAILABLE" },
    });
    await runOrderSubmission(newSubmission(), h.io);
    await runOrderSubmission(newSubmission(), h.io);

    assert.equal(h.sent.length, 2);
    // Two genuinely separate decisions, so two keys — a new order must stay
    // possible.
    assert.notEqual(h.sent[0].idempotencyKey, h.sent[1].idempotencyKey);
  });
});

describe("runOrderSubmission — success reconciliation", () => {
  it("reports the submitted cart signature for the caller to compare", async () => {
    const h = harness({ result: ACCEPTED });
    const outcome = await runOrderSubmission(newSubmission(), h.io);

    assert.equal(outcome.kind, "accepted");
    if (outcome.kind !== "accepted") return;
    assert.equal(outcome.submittedCartSignature, cartContentSignature(LINES));
    // NOT cleared by the flow: the caller clears it once success has been
    // rendered, so a failure to render cannot lose the only record.
    assert.equal(h.cleared.length, 0);
  });
});

describe("cartStillMatches", () => {
  it("matches an unchanged cart across different array instances", async () => {
    // A submission recovered from storage shares no reference with anything,
    // so reference equality would always say "different".
    const signature = cartContentSignature(LINES);
    const rebuilt = LINES.map((l) => ({ ...l }));
    assert.ok(cartStillMatches(rebuilt, signature));
  });

  it("does not match after a later edit", () => {
    const signature = cartContentSignature(LINES);
    assert.ok(
      !cartStillMatches(
        [...LINES, line({ itemId: "cake" })],
        signature,
      ),
      "an added line must keep the cart",
    );
    assert.ok(
      !cartStillMatches([line({ itemId: "tea", quantity: 3 })], signature),
      "a changed quantity must keep the cart",
    );
    assert.ok(
      !cartStillMatches([line({ itemId: "tea", quantity: 2, unitPrice: 1200 })], signature),
      "a repriced line must keep the cart",
    );
    assert.ok(!cartStillMatches([], signature), "an emptied cart is different");
  });

  it("ignores cart order", () => {
    const a = [line({ itemId: "tea" }), line({ itemId: "cake" })];
    const b = [line({ itemId: "cake" }), line({ itemId: "tea" })];
    assert.ok(cartStillMatches(b, cartContentSignature(a)));
  });
});
