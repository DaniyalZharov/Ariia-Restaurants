import {
  canonicalizeSelectedModifiers,
  normalizeCartComment,
} from "@/lib/cart/cart-line";
import { MAX_CART_LINE_QUANTITY, type CartLine } from "@/lib/cart/types";
import { getOrderLineIdentity } from "./order-line-identity";
import type { OrderRequest, OrderRequestLine } from "./types";

/**
 * The client-side map from "what the guest's cart holds" to "what the server
 * is allowed to be told". Pure and framework-free: no React, no fetch, no
 * storage, no menu data, no tenant or session context.
 *
 * It exists mainly to solve one problem that is easy to get wrong and
 * impossible to see in a screenshot. `CartLine.key` includes `unitPrice`, so
 * a price change mid-visit legitimately leaves two cart lines that are
 * identical in every way the SERVER cares about and differ only in the price
 * each captured. Sending those as two request lines would be rejected with
 * DUPLICATE_LINE — an opaque dead end for a guest whose real situation is
 * simply "the price changed". Folding here by a price-independent identity
 * is what keeps that case recoverable.
 */

export type BuildOrderRequestInput = {
  restaurantSlug: string;
  /**
   * Passed in rather than generated here, because the CALLER owns the
   * decision of what counts as one logical submission: a retry after an
   * uncertain outcome must reuse the same key, while accepting a changed
   * price is a new decision and gets a fresh one. A builder that minted its
   * own key would make every rebuild a new order.
   */
  idempotencyKey: string;
  table: {
    tableCode: string;
    startedAt: number;
  };
  lines: readonly CartLine[];
  /**
   * The amount the guest is consenting to, supplied explicitly rather than
   * derived here. Normal submission passes the cart subtotal currently on
   * screen; a PRICE_CHANGED retry passes the server's canonical subtotal
   * instead. The builder does not judge whether consent was actually given —
   * it only carries the number — and it never computes a price of its own.
   */
  expectedSubtotal: number;
};

/**
 * `QUANTITY_OVERFLOW` is the one failure that is genuinely the client's to
 * detect: it only becomes visible once folding has summed quantities that
 * were separate in the cart. Everything else — unknown items, availability,
 * modifier rules, session freshness, pricing — stays server authority and is
 * deliberately not re-implemented here.
 *
 * `itemId` rides along so the UI can name the dish rather than say
 * "something is over the limit".
 */
export type BuildOrderRequestResult =
  | { ok: true; request: OrderRequest }
  | { ok: false; reason: "QUANTITY_OVERFLOW"; itemId: string };

/**
 * Folds the cart into the minimal request the Step 11A parser accepts.
 *
 * Nothing the client could use to assert pricing or identity is carried
 * across: no `key`, no `restaurantId`, no `unitPrice`, no `lineTotal`, no
 * localized labels. Those are absent from `OrderRequestLine` entirely, so
 * this is enforced by the type rather than by remembering to omit them.
 *
 * The input cart is never mutated — not the array, not a line, not a line's
 * `selectedModifiers`, not a nested `optionIds`.
 */
export function buildOrderRequest(
  input: BuildOrderRequestInput,
): BuildOrderRequestResult {
  const lines: OrderRequestLine[] = [];
  const indexByFoldKey = new Map<string, number>();

  for (const line of input.lines) {
    // Canonicalized before identity is computed, so two lines that differ
    // only in the order the guest happened to tap options are recognised as
    // the same configuration. Both helpers return fresh values and leave the
    // source untouched.
    const selectedModifiers = canonicalizeSelectedModifiers(
      line.selectedModifiers,
    );
    const comment = normalizeCartComment(line.comment);

    // The shared identity — the same function Step 11C.3's price review uses
    // to match a server draft line back to the cart lines it came from. One
    // algorithm, so the two can never drift apart.
    const foldKey = getOrderLineIdentity({
      itemId: line.itemId,
      selectedModifiers,
      comment,
    });

    const existingIndex = indexByFoldKey.get(foldKey);
    const existingQuantity =
      existingIndex === undefined ? 0 : lines[existingIndex].quantity;
    const nextQuantity = existingQuantity + line.quantity;

    // One rule, applied to whatever the outgoing line would become, so a
    // fold that crosses the cap and a single line that somehow already
    // exceeds it are the same failure. Never clamped to the cap and never
    // partially submitted: silently turning a requested 120 into 99 would
    // charge the guest for an order they did not place, and a partial
    // request would break whole-order semantics. The caller must resolve it
    // by reducing quantity.
    if (nextQuantity > MAX_CART_LINE_QUANTITY) {
      return { ok: false, reason: "QUANTITY_OVERFLOW", itemId: line.itemId };
    }

    if (existingIndex === undefined) {
      // First appearance decides position; later folds only add quantity, so
      // outgoing order follows the cart the guest is looking at and is never
      // sorted by name, price, or id.
      indexByFoldKey.set(foldKey, lines.length);
      lines.push({
        itemId: line.itemId,
        quantity: nextQuantity,
        selectedModifiers,
        // Omitted entirely rather than sent as `comment: undefined` — the
        // parser's exact-key check treats an absent optional key and an
        // explicitly undefined one the same way, but the wire payload
        // should not carry a field the guest did not write.
        ...(comment !== undefined ? { comment } : {}),
      });
    } else {
      lines[existingIndex] = { ...lines[existingIndex], quantity: nextQuantity };
    }
  }

  return {
    ok: true,
    request: {
      restaurantSlug: input.restaurantSlug,
      idempotencyKey: input.idempotencyKey,
      table: {
        tableCode: input.table.tableCode,
        startedAt: input.table.startedAt,
      },
      // Copied through untouched. Folding changes how the order is
      // expressed, never what the guest agreed to pay — the server reprices
      // the folded lines from current menu data and answers PRICE_CHANGED if
      // the canonical total differs. Adjusting this number here would be
      // inventing a client-side price.
      expectedSubtotal: input.expectedSubtotal,
      lines,
    },
  };
}
