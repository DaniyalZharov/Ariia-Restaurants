-- 005 — Staff acknowledgement that an order has been SEEN.
--
-- Forward-only and additive: no existing migration is edited, no table is
-- altered, no row is touched. Creating the foreign key takes a brief lock on
-- `orders` and adds a referential check to future deletes; it adds no column
-- and changes no data.
--
-- The acknowledgement lives in its OWN table precisely so `orders` stays the
-- immutable acceptance record migration 001 describes. `orders` is never
-- UPDATEd, so `order_snapshot` and `response_payload` — the snapshot and the
-- verbatim replay body a guest already received — can never be disturbed by a
-- staff action.
--
-- "Acknowledged" means exactly one thing: a named staff member pressed a
-- button saying they had seen the order. It is NOT kitchen delivery,
-- preparation, payment or completion, and there is deliberately no status
-- column here that could later be widened into one. Absence of a row means no
-- acknowledgement has been recorded — never "seen by nobody", and never a
-- default applied to an order accepted before this table existed.

CREATE TABLE IF NOT EXISTS order_acknowledgement (
    -- One acknowledgement per order, and the PRIMARY KEY is what enforces it.
    -- Two staff pressing the button in the same instant produce exactly one
    -- row and the loser reads the winner's; no application check could hold
    -- that across requests, instances or a restart.
    --
    -- ON DELETE CASCADE because an acknowledgement of an order that no longer
    -- exists is meaningless. Production never deletes orders; test fixture
    -- cleanup does.
    order_id                text        NOT NULL
                            PRIMARY KEY
                            REFERENCES orders (order_id) ON DELETE CASCADE,

    -- Nullable ONLY so account deletion can clear it. The application always
    -- writes a verified session's user id, so NULL here means "acknowledged
    -- by an account that has since been deleted" and never "acknowledged by
    -- nobody". That is why this is ON DELETE SET NULL and not CASCADE: the
    -- fact and its time must survive the actor, because silently
    -- un-acknowledging an order would be a false statement about history.
    acknowledged_by_user_id text
                            REFERENCES "user" ("id") ON DELETE SET NULL,

    -- Server clock, milliseconds since epoch — the same convention and the
    -- same units as `orders.accepted_at`, so both reach
    -- `formatStaffOrderTime` identically with no conversion step to get
    -- wrong. bigint because a millisecond epoch exceeds int4.
    acknowledged_at         bigint      NOT NULL,

    -- Row bookkeeping, not acknowledgement data. Never displayed.
    created_at              timestamptz NOT NULL DEFAULT now()
);

-- Deleting a staff account has to find that account's acknowledgements in
-- order to null them. Without this index that is a sequential scan of the
-- whole table. Mirrors the auth schema's own `session_userId_idx`.
CREATE INDEX IF NOT EXISTS order_acknowledgement_user_idx
    ON order_acknowledgement (acknowledged_by_user_id);

-- No index on `order_id`: the primary key already serves both the conflict
-- check on write and the inbox's join on read.
