import { randomUUID } from "node:crypto";
import type { ValidatedOrderDraft } from "@/lib/order/types";
import type { AcceptedOrderRecord, AcceptedOrderResponse } from "./types";

/**
 * The order-id format, unchanged from what `MockPOSProvider` has always
 * issued: `ord_` plus a standard UUID. The guest-facing confirmation derives
 * its short display reference by matching exactly that shape, so changing
 * this would silently break the compact reference and fall back to showing
 * the full id. Not a format to "tidy up".
 */
export function newOrderId(): string {
  return `ord_${randomUUID()}`;
}

/** Clock and id generator, injectable so tests can assert exact values. */
export type AcceptanceFactories = {
  now?: () => number;
  newOrderId?: () => string;
};

/**
 * Assembles the stored snapshot and the response body from a validated draft.
 *
 * The draft is cloned, so the stored record cannot be rewritten later through
 * the caller's own reference — the same ownership rule `MockPOSProvider`
 * already applies. The response embeds that same cloned record, so the
 * snapshot and the replayed body can never disagree.
 */
export function buildAcceptance(
  draft: ValidatedOrderDraft,
  factories: AcceptanceFactories = {},
): { order: AcceptedOrderRecord; response: AcceptedOrderResponse } {
  const order: AcceptedOrderRecord = {
    ...structuredClone(draft),
    orderId: (factories.newOrderId ?? newOrderId)(),
    acceptedAt: (factories.now ?? Date.now)(),
  };

  // The PUBLIC response is the record minus each line's display `labels`.
  //
  // Labels are persisted for the staff inbox, but they are not part of the
  // order-submission API, and adding them would change a contract this step
  // is required to preserve. Stripped here at acceptance rather than filtered
  // on the way out, so the payload written to `response_payload` is already
  // exactly what a replay returns — there is no second shape to keep in step,
  // and no historical response is ever regenerated.
  //
  // Field-by-field rather than `delete`, so a future line field reaches the
  // response only by being named here.
  const response: AcceptedOrderResponse = {
    ok: true,
    order: {
      ...order,
      lines: order.lines.map((line) => ({
        key: line.key,
        itemId: line.itemId,
        quantity: line.quantity,
        selectedModifiers: line.selectedModifiers,
        ...(line.comment !== undefined ? { comment: line.comment } : {}),
        unitPrice: line.unitPrice,
        lineTotal: line.lineTotal,
      })),
    },
  };

  return { order, response };
}
