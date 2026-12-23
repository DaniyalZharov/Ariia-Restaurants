import type { CartLine } from "@/lib/cart/types";
import { buildOrderRequest } from "./build-order-request";
import { cartContentSignature } from "./cart-content-signature";
import type { SubmitOrderResult, SubmitOrderValidationCode } from "./submit-order";
import type { OrderRequest, ValidatedOrderDraft } from "./types";
import type { AcceptedOrder } from "./submit-order";
import type { PendingOrderScope, PendingOrderV1 } from "./pending-order";

/**
 * The whole "submit safely once" decision flow, as one function with injected
 * IO so it can be tested without React, a browser, or a network.
 *
 * It exists so CartSheet does not become a persistence and state-machine
 * implementation. CartSheet decides *when* to submit and renders the result;
 * this decides what must be written before the request goes out, which key to
 * use, and — crucially — whether an outcome is definite enough to forget the
 * attempt.
 *
 * The one invariant everything else serves: **a pending record is written
 * before the first fetch and is only cleared on an outcome that proves no
 * order can have been created, or on a success that has been handled.** Every
 * ambiguous outcome keeps it, because the request the client never saw an
 * answer to is exactly the one that may already have created an order.
 */

export type SubmissionIo = {
  submitOrder: (request: OrderRequest) => Promise<SubmitOrderResult>;
  writePendingOrder: (record: PendingOrderV1) => boolean;
  clearPendingOrder: (restaurantId: string) => void;
  /** Returns null when no cryptographically secure source is available. */
  createIdempotencyKey: () => string | null;
  now: () => number;
};

export type NewSubmission = {
  kind: "new";
  restaurantSlug: string;
  scope: PendingOrderScope;
  lines: readonly CartLine[];
  expectedSubtotal: number;
};

/**
 * Re-sending a saved attempt. It carries the record, never a cart: a retry
 * must re-send the EXACT original request, because rebuilding from the
 * current cart would change the fingerprint and turn a safe replay into a
 * conflict.
 */
export type ResumeSubmission = { kind: "resume"; record: PendingOrderV1 };

export type SubmissionInput = NewSubmission | ResumeSubmission;

export type SubmissionOutcome =
  /** Accepted. `submittedCartSignature` is what the caller compares the live
   *  cart against before clearing it, so later edits survive. */
  | {
      kind: "accepted";
      order: AcceptedOrder;
      submittedCartSignature: string;
    }
  /** The server repriced. No order exists and the key was never consumed. */
  | {
      kind: "priceChanged";
      draft: ValidatedOrderDraft;
      previousSubtotal: number;
      request: OrderRequest;
    }
  /** A definite rejection: no order can exist, so the attempt is forgotten. */
  | { kind: "rejected"; code: SubmitOrderValidationCode | "generic" | "not_found" }
  /** The key is bound to a different submission. Blocks blind resubmission. */
  | { kind: "keyConflict" }
  /** Unknown: an order may exist. The pending record is RETAINED. */
  | { kind: "uncertain" }
  /** Could not generate a secure key — nothing was sent. */
  | { kind: "keyUnavailable" }
  /** Could not persist the pending record — nothing was sent. */
  | { kind: "notPersisted" }
  /** The cart folded to a quantity above the per-line cap. Nothing was sent. */
  | { kind: "quantityOverflow"; itemId: string };

/**
 * Builds the request and the pending record for a fresh submission, or
 * returns the reason nothing may be sent.
 */
function prepare(
  input: NewSubmission,
  io: SubmissionIo,
):
  | { ok: true; record: PendingOrderV1 }
  | { ok: false; outcome: SubmissionOutcome } {
  // Minted here, once, for this logical submission. A retry of the same
  // submission goes through the `resume` path and reuses it.
  const idempotencyKey = io.createIdempotencyKey();
  if (idempotencyKey === null) {
    // Refusing to send is the correct failure: the alternative is a guessable
    // key, and possession of a key is what permits replaying an order.
    return { ok: false, outcome: { kind: "keyUnavailable" } };
  }

  const built = buildOrderRequest({
    restaurantSlug: input.restaurantSlug,
    idempotencyKey,
    table: {
      tableCode: input.scope.tableCode,
      startedAt: input.scope.startedAt,
    },
    lines: input.lines,
    expectedSubtotal: input.expectedSubtotal,
  });

  if (!built.ok) {
    return {
      ok: false,
      outcome: { kind: "quantityOverflow", itemId: built.itemId },
    };
  }

  return {
    ok: true,
    record: {
      version: 1,
      idempotencyKey,
      request: built.request,
      scope: input.scope,
      submittedCartSignature: cartContentSignature(input.lines),
      createdAt: io.now(),
    },
  };
}

/**
 * Sends one submission and classifies the outcome.
 *
 * Note what is NOT here: no automatic retry, no backoff, no second request of
 * any kind. An uncertain outcome is handed back for the guest to resolve
 * explicitly, because a client that retries on its own is a client that
 * duplicates orders whenever the server is slow rather than broken.
 */
export async function runOrderSubmission(
  input: SubmissionInput,
  io: SubmissionIo,
): Promise<SubmissionOutcome> {
  let record: PendingOrderV1;

  if (input.kind === "resume") {
    // Already persisted by the attempt that created it; re-sent verbatim.
    record = input.record;
  } else {
    const prepared = prepare(input, io);
    if (!prepared.ok) return prepared.outcome;
    record = prepared.record;

    // BEFORE the first fetch, and the request is not sent if this fails.
    // Sending anyway would choose the duplicate-order failure mode over a
    // visible, retryable error.
    if (!io.writePendingOrder(record)) {
      return { kind: "notPersisted" };
    }
  }

  const result = await io.submitOrder(record.request);
  const restaurantId = record.scope.restaurantId;

  if (result.ok) {
    // Cleared only after the caller has finished handling success — see the
    // return value. Clearing here would risk losing the record if the caller
    // then failed to render the confirmation.
    return {
      kind: "accepted",
      order: result.order,
      submittedCartSignature: record.submittedCartSignature,
    };
  }

  switch (result.kind) {
    case "price_changed":
      // No order was created and the key was never consumed, so the attempt
      // is over. Accepting the new price is a NEW decision with a new key.
      io.clearPendingOrder(restaurantId);
      return {
        kind: "priceChanged",
        draft: result.draft,
        previousSubtotal: record.request.expectedSubtotal,
        request: record.request,
      };

    case "validation":
      // A recognized rejection: the request never reached the store, so no
      // acceptance is possible and this attempt can be forgotten. The guest
      // then submits again explicitly — nothing is resent automatically.
      io.clearPendingOrder(restaurantId);
      return { kind: "rejected", code: result.code };

    case "not_found":
      io.clearPendingOrder(restaurantId);
      return { kind: "rejected", code: "not_found" };

    case "server":
      // A definite non-acceptance we cannot classify further. Note a 5xx is
      // NOT routed here — see submit-order: those are `uncertain`.
      io.clearPendingOrder(restaurantId);
      return { kind: "rejected", code: "generic" };

    case "key_conflict":
      // The key is bound to a different submission. The attempt is over, but
      // the guest must not simply submit again: the copy says to check with
      // staff, and nothing rotates the key automatically.
      io.clearPendingOrder(restaurantId);
      return { kind: "keyConflict" };

    case "uncertain":
      // The ONLY outcome that keeps the record: a thrown request, an
      // unreadable 201, any 5xx, any unexpected status. An order may exist.
      return { kind: "uncertain" };
  }
}

/**
 * Whether the live cart still holds exactly what was submitted.
 *
 * Content comparison, never array identity: a submission recovered from
 * storage after a reload shares no reference with anything, so reference
 * equality would always say "different" and the cart would never clear.
 */
export function cartStillMatches(
  lines: readonly CartLine[],
  submittedCartSignature: string,
): boolean {
  return cartContentSignature(lines) === submittedCartSignature;
}
