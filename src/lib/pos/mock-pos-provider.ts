import type { ValidatedOrderDraft } from "@/lib/order/types";
import type { POSProvider, SubmittedOrder } from "./types";

/**
 * The prototype order sink. It genuinely accepts and holds orders, which is
 * what lets POST /api/orders mean "accepted" rather than merely "validated"
 * — an order id returned by this provider is backed by a real record for as
 * long as the record exists.
 *
 * What it is NOT, and what no caller or document may imply it is:
 * per-process and non-durable, lost on server restart, possibly lost on a
 * dev hot reload, not shared between serverless instances, and delivered to
 * nobody — no staff, no kitchen, no printer, no iiko, no r_keeper.
 *
 * The class is exported alongside the singleton so tests can hold isolated
 * instances; the route uses the singleton so one process has one store.
 */
export class MockPOSProvider implements POSProvider {
  private readonly orders = new Map<string, SubmittedOrder>();

  async submitOrder(draft: ValidatedOrderDraft): Promise<SubmittedOrder> {
    // The store must own its record outright, on both the write and the read
    // side. A shallow `{ ...draft }` would leave `table`, `lines`, and each
    // line's `selectedModifiers`/`optionIds` shared with the caller, so
    // anything that later mutated the draft would silently rewrite an order
    // that had already been accepted. A draft is plain
    // structured-clone-safe data (strings, numbers, arrays, plain objects),
    // so structuredClone is the whole solution — no bespoke clone helper, no
    // deep-freeze, no immutable collection.
    const snapshot = structuredClone(draft);

    const stored: SubmittedOrder = {
      ...snapshot,
      orderId: `ord_${crypto.randomUUID()}`,
      acceptedAt: Date.now(),
    };

    this.orders.set(stored.orderId, stored);

    // Cloned again on the way out: handing back the stored object would let
    // the caller reach into accepted history through the value it just
    // received. An accepted order is a historical fact, so nothing outside
    // this class ever holds a reference into the Map.
    return structuredClone(stored);
  }

  /**
   * Inspection for tests and for a future confirmation step — deliberately
   * NOT part of POSProvider, because reading orders back is not something a
   * real POS integration has to offer, and deliberately not exposed as an
   * HTTP route, which would promise a durability this store does not have.
   *
   * Returns a copy, never the store's own record, for the same reason
   * submitOrder does: a reader must not be able to rewrite an accepted
   * order through the value it was given.
   */
  getOrder(orderId: string): SubmittedOrder | undefined {
    const stored = this.orders.get(orderId);
    return stored === undefined ? undefined : structuredClone(stored);
  }
}

export const mockPOSProvider = new MockPOSProvider();
