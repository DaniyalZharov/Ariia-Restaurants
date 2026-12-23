export type CartLineModifierSelection = {
  groupId: string;
  optionIds: string[];
};

/**
 * Distinct from ConfiguredDish (src/components/dish/types.ts) on purpose —
 * same fields today, but this is the cart-domain boundary and that's the
 * dish/UI boundary; deriving one from the other via extension/intersection
 * would couple two things that should stay free to evolve independently.
 * `key` doubles as both this line's equality identity and its public
 * identifier — no separate random/UUID id exists or is needed. `unitPrice`
 * participates in `key` (see cart-line.ts): two additions that would price
 * differently must never collapse into the same line.
 */
export type CartLine = {
  key: string;
  restaurantId: string;
  itemId: string;
  quantity: number;
  selectedModifiers: CartLineModifierSelection[];
  comment?: string;
  unitPrice: number;
};

// Prototype safety cap, matching DishSheet's own per-addition 1-99 limit.
// What happens when a merge would exceed this (clamp vs. reject vs.
// something else) is a Step 10B decision — 10A only establishes the
// constant, it does not clamp or merge anything.
export const MAX_CART_LINE_QUANTITY = 99;

/**
 * add()'s synchronous result (see cart-state.ts). `key` is always the
 * canonical CartLine key, whether this call created a new line or merged
 * into an existing one — there's no `created`/`merged` distinction because
 * nothing in Step 10B needs to tell those apart. `capped` means the
 * resulting quantity was clamped to MAX_CART_LINE_QUANTITY, whether that
 * happened on a new line or a merge.
 */
export type AddCartResult =
  | {
      ok: true;
      key: string;
      capped: boolean;
    }
  | {
      ok: false;
      reason: "restaurant_mismatch" | "invalid_quantity";
    };
