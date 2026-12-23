import type {
  ValidatedOrderDraft,
  ValidatedOrderLine,
} from "@/lib/order/types";

/**
 * Order STORAGE, which is deliberately not order DELIVERY.
 *
 * This module owns Ariia's own durable record that an order was accepted:
 * the canonical server-validated snapshot, the id it was accepted under, and
 * the exact response the guest received. `POSProvider` (`@/lib/pos/`) remains
 * the separate, still-unimplemented seam to a restaurant's own system. A row
 * here means Ariia recorded the order and nothing else — no staff, kitchen,
 * printer, iiko or r_keeper has seen it, and there is no preparation,
 * delivery or payment status anywhere in this module.
 *
 * An external POS call must NEVER be made inside a store transaction: a
 * network call to someone else's system cannot be made atomic with a database
 * write. Duplicate POS delivery is a separate problem needing an outbox and
 * POS-side deduplication; it is not what this interface solves.
 */

/**
 * The accepted order as Ariia records it — the canonical draft plus the two
 * facts acceptance adds.
 *
 * Structurally identical to `SubmittedOrder` in `@/lib/pos/types` and
 * deliberately declared here instead of imported, for the same reason
 * `AcceptedOrder` is restated in `@/lib/order/submit-order`: storage must not
 * depend on the POS module merely to name a shape. Only the two added fields
 * are restated; no line or draft shape is duplicated.
 */
export type AcceptedOrderRecord = ValidatedOrderDraft & {
  orderId: string;
  /** Milliseconds since epoch, from the SERVER clock. Never client-supplied. */
  acceptedAt: number;
};

/**
 * One line as the PUBLIC response carries it — the stored line minus its
 * display `labels`.
 *
 * Labels exist for the staff inbox and are persisted in the snapshot, but they
 * are not part of the order-submission API. Keeping them out of the response
 * preserves that contract exactly: no pre-existing field is removed or
 * changed, and no new one is added for a client that has no use for it.
 */
export type PublicOrderLine = Omit<ValidatedOrderLine, "labels">;

/** The accepted order as the API returns it: the record, without labels. */
export type PublicAcceptedOrder = Omit<AcceptedOrderRecord, "lines"> & {
  lines: PublicOrderLine[];
};

/**
 * The exact successful response body the guest received, stored verbatim so a
 * replay returns the original rather than a re-derived one. Kept alongside the
 * snapshot on purpose: if the response shape ever changes, an order accepted
 * under the old shape must still replay as it was originally answered — and
 * that is also why labels are stripped here at acceptance rather than filtered
 * on the way out, so the stored payload is already exactly what gets replayed.
 */
export type AcceptedOrderResponse = {
  ok: true;
  order: PublicAcceptedOrder;
};

/** One stored acceptance. Exactly one row per (restaurantId, idempotencyKey). */
export type StoredOrder = {
  restaurantId: string;
  idempotencyKey: string;
  /** Version-prefixed; see `@/lib/orders/order-fingerprint`. */
  fingerprint: string;
  orderId: string;
  acceptedAt: number;
  order: AcceptedOrderRecord;
  response: AcceptedOrderResponse;
};

export type AcceptOrderInput = {
  restaurantId: string;
  idempotencyKey: string;
  /** Computed from request intent only — never from menu prices or the clock. */
  fingerprint: string;
  /** The server-validated, server-priced draft. The store never reprices. */
  draft: ValidatedOrderDraft;
};

/**
 * Three outcomes, and no fourth:
 *   created  — this call stored the order.
 *   replayed — the key already held an order with the SAME fingerprint; the
 *              original acceptance is returned untouched.
 *   conflict — the key already holds an order with a DIFFERENT fingerprint.
 *              Nothing is written and the stored order is not returned: a
 *              caller must never be handed someone else's order, or a
 *              different order of their own, as if it matched.
 */
export type AcceptOrderResult =
  | { outcome: "created"; stored: StoredOrder }
  | { outcome: "replayed"; stored: StoredOrder }
  | { outcome: "conflict" };

/**
 * Raised when the store itself cannot answer — unreachable database, missing
 * configuration, a failed write. Deliberately distinct from every business
 * outcome above so a caller can never mistake "the database is down" for "no
 * such order", and so nothing can silently fall back to an in-memory or mock
 * store: losing an accepted order is worse than failing the request.
 */
export class OrderStoreError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "OrderStoreError";
  }
}

export interface OrderStore {
  /**
   * Reads an acceptance by its idempotency key, scoped to one restaurant.
   * Returns null when the key has never been used for that restaurant.
   *
   * Scoped by `restaurantId` on every lookup, so a key issued for one
   * restaurant can never resolve in another. Note this is capability-style
   * protection resting on the key being unguessable — it is NOT
   * authentication, and the table-session binding it accompanies is still
   * forgeable (see docs/ordering.md).
   */
  findByIdempotencyKey(
    restaurantId: string,
    idempotencyKey: string,
  ): Promise<StoredOrder | null>;

  /**
   * Atomically accepts an order under a key, or resolves against whatever
   * already holds that key.
   *
   * Uniqueness MUST be enforced by the storage engine, never by a JavaScript
   * pre-check or a process-local lock: two concurrent calls with the same
   * restaurant and key must produce exactly one stored order, with the loser
   * receiving the winner's result.
   */
  acceptOrder(input: AcceptOrderInput): Promise<AcceptOrderResult>;
}
