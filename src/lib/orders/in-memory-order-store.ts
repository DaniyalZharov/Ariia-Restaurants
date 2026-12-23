import { buildAcceptance, type AcceptanceFactories } from "./accepted-order";
import type {
  AcceptOrderInput,
  AcceptOrderResult,
  OrderStore,
  StoredOrder,
} from "./types";

/**
 * A TEST ADAPTER, and nothing else.
 *
 * It implements the same three outcomes and the same restaurant scoping as the
 * PostgreSQL store, so the shared contract tests can run with no database.
 * It is NOT durable and must never stand in for durable storage: the data
 * lives in one process's heap, is lost on restart, and is not shared between
 * instances. Passing the contract tests here is evidence about the CONTRACT,
 * never evidence that persistence works — only the PostgreSQL integration
 * tests can show that.
 *
 * Nothing in the application wires this up; it is constructed by tests only.
 * There is deliberately no fallback path from the PostgreSQL store to this
 * one, because silently degrading to a heap would turn a visible outage into
 * quietly lost orders.
 */
export class InMemoryOrderStore implements OrderStore {
  private readonly rows = new Map<string, StoredOrder>();

  constructor(private readonly factories: AcceptanceFactories = {}) {}

  /**
   * Scoping lives in the key itself, so a restaurant boundary cannot be
   * forgotten at a call site. JSON rather than string concatenation: a
   * `restaurantId` containing the separator could otherwise be crafted to
   * collide with another restaurant's key.
   */
  private rowKey(restaurantId: string, idempotencyKey: string): string {
    return JSON.stringify([restaurantId, idempotencyKey]);
  }

  async findByIdempotencyKey(
    restaurantId: string,
    idempotencyKey: string,
  ): Promise<StoredOrder | null> {
    const row = this.rows.get(this.rowKey(restaurantId, idempotencyKey));
    // Cloned on the way out for the same reason MockPOSProvider clones: a
    // reader must not be able to rewrite an accepted order through the value
    // it was handed.
    return row ? structuredClone(row) : null;
  }

  async acceptOrder(input: AcceptOrderInput): Promise<AcceptOrderResult> {
    const key = this.rowKey(input.restaurantId, input.idempotencyKey);
    const existing = this.rows.get(key);

    if (existing) {
      if (existing.fingerprint !== input.fingerprint) {
        // Nothing written, and the stored order deliberately NOT returned.
        return { outcome: "conflict" };
      }
      return { outcome: "replayed", stored: structuredClone(existing) };
    }

    const { order, response } = buildAcceptance(input.draft, this.factories);
    const stored: StoredOrder = {
      restaurantId: input.restaurantId,
      idempotencyKey: input.idempotencyKey,
      fingerprint: input.fingerprint,
      orderId: order.orderId,
      acceptedAt: order.acceptedAt,
      order,
      response,
    };

    this.rows.set(key, stored);
    return { outcome: "created", stored: structuredClone(stored) };
  }
}
