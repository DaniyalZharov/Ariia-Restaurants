-- 004 — The index the staff inbox reads through. Forward-only and additive:
-- no existing migration is edited, no table altered, no data touched.
--
-- The inbox filters by one restaurant and pages newest-first. Neither
-- existing constraint serves that: `orders_restaurant_idempotency_key_unique`
-- leads on restaurant_id but orders by key, and `orders_order_id_unique` is
-- keyed on the id alone. Without this, every page would sequentially scan the
-- whole table and filter.
--
-- Column order mirrors the query exactly: equality on restaurant_id first,
-- then the two sort keys in their sort directions. `order_id` is part of the
-- index, not decoration — accepted_at is a millisecond value, so two orders
-- placed in the same millisecond would otherwise have no deterministic order
-- and keyset pagination could skip or repeat a row at a page boundary.
CREATE INDEX IF NOT EXISTS orders_restaurant_accepted_idx
    ON orders (restaurant_id, accepted_at DESC, order_id DESC);
