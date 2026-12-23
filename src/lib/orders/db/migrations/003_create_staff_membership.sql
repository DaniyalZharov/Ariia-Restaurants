-- 003 — Which staff account may see which restaurant.
--
-- This is Ariia's OWN authorization data, deliberately not Better Auth's
-- `organization` plugin: that would bring invitations, teams and role tiers
-- which are out of scope, and would put a third-party schema in charge of our
-- access rules.
--
-- One row means "this account may see this restaurant's data", and that is
-- the entire role model for now. There is no role column, because there is
-- exactly one role; adding a hierarchy later is a new migration, not a
-- nullable column added speculatively now.

CREATE TABLE IF NOT EXISTS staff_membership (
    -- References the auth user, so deleting an account removes its access in
    -- the same statement rather than leaving a row that grants nothing but
    -- still has to be reasoned about.
    user_id       text        NOT NULL
                  REFERENCES "user" ("id") ON DELETE CASCADE,

    -- Our registry id (`rst_ariia`), matching `orders.restaurant_id`.
    -- Deliberately NOT a foreign key: restaurants live in a static registry,
    -- not the database. A row is only meaningful once the id resolves through
    -- `resolveTenantById`, which the authorization helper does on every call —
    -- so a row naming an unknown restaurant grants nothing.
    restaurant_id text        NOT NULL,

    created_at    timestamptz NOT NULL DEFAULT now(),

    -- One membership per (account, restaurant). The primary key is also the
    -- index the existence probe in `hasMembership` uses, so no second index
    -- is created.
    PRIMARY KEY (user_id, restaurant_id)
);

-- The staff landing page lists one account's restaurants, which the primary
-- key already serves (user_id is its leading column). No extra index.
