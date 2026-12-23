import type { ValidatedOrderDraft } from "@/lib/order/types";

/**
 * An order that a POS provider has accepted, as that provider records it.
 * Deliberately an intersection rather than a nested `{ orderId, draft }`:
 * an accepted order IS the canonical draft plus the two facts acceptance
 * adds, so flattening keeps the wire shape readable (`order.subtotal`, not
 * `order.draft.subtotal`) and gives Step 12 everything it needs to render a
 * confirmation from the server's own representation rather than from a
 * client-side copy.
 *
 * `acceptedAt` is milliseconds since epoch from the SERVER clock, unlike
 * `table.startedAt`, which the guest's phone wrote. It is never accepted
 * from a client — there is no field in OrderRequest for one to arrive in.
 */
export type SubmittedOrder = ValidatedOrderDraft & {
  orderId: string;
  acceptedAt: number;
};

/**
 * The one seam a real POS integration (iiko, r_keeper) will implement later.
 * Kept deliberately tiny: one method, one already-trusted input, one result.
 *
 * The input is a ValidatedOrderDraft and never an OrderRequest, because
 * Step 11A already established the trust boundary — a provider must not
 * revalidate the menu, reprice anything, or see raw client input. It is
 * `async` even though the in-memory mock is synchronous, since any real POS
 * is network-bound and a synchronous signature would force every caller to
 * change later.
 *
 * Nothing about HTTP, localization, React, or browser state belongs here.
 */
export interface POSProvider {
  submitOrder(draft: ValidatedOrderDraft): Promise<SubmittedOrder>;
}
