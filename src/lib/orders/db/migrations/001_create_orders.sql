-- 001 — Ariia's own durable record that an order was accepted.
--
-- One row per accepted order, and that row IS the idempotency record. There is
-- deliberately no separate "reservation" table: a single row means there can
-- never be a window where a key exists without its order, and there is nothing
-- to reap when a request dies mid-flight.
--
-- This table records ACCEPTANCE only. It intentionally has no kitchen,
-- preparation, POS-delivery or payment status column, because none of those
-- things exist in Ariia yet and a nullable column would invite code that
-- pretends they do.

CREATE TABLE IF NOT EXISTS orders (
    -- The resolved canonical restaurant id, never the client-supplied slug.
    restaurant_id         text        NOT NULL,

    -- Minted by the guest's browser, one per logical submission. Opaque here.
    idempotency_key       text        NOT NULL,

    -- Version-prefixed canonical fingerprint of the request intent, plus its
    -- version as its own column so a stored row can be identified by version
    -- without parsing the prefix.
    fingerprint           text        NOT NULL,
    fingerprint_version   integer     NOT NULL,

    -- Ariia's order id, format `ord_<uuid>`. Unique on its own so the id can
    -- be trusted as a reference independently of the idempotency key.
    order_id              text        NOT NULL,

    -- Server clock at acceptance, milliseconds since epoch. bigint because a
    -- millisecond epoch exceeds int4. Stored as the same integer the API
    -- returns rather than a timestamptz, so a replay is byte-identical and no
    -- timezone conversion can alter it.
    accepted_at           bigint      NOT NULL,

    -- The complete server-validated, server-priced order snapshot.
    order_snapshot        jsonb       NOT NULL,

    -- The exact successful response body the guest received, kept verbatim so
    -- a replay reproduces it rather than re-deriving it from the snapshot.
    response_payload      jsonb       NOT NULL,

    -- Row bookkeeping, not order data. Never returned to a guest.
    created_at            timestamptz NOT NULL DEFAULT now(),

    -- Database-enforced duplicate protection. This constraint, not any
    -- application check, is what guarantees one order per logical submission:
    -- a JavaScript pre-check or a process-local lock cannot hold across
    -- concurrent requests, instances or restarts.
    CONSTRAINT orders_restaurant_idempotency_key_unique
        UNIQUE (restaurant_id, idempotency_key),

    CONSTRAINT orders_order_id_unique UNIQUE (order_id)
);

-- The replay path looks a row up by (restaurant_id, idempotency_key) on every
-- submission, and the unique constraint above already provides that index, so
-- no additional index is created here.
