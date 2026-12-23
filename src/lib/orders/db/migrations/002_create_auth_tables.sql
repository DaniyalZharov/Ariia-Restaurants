-- 002 — Better Auth core schema for staff authentication.
--
-- GENERATED, then reviewed and committed here rather than applied by Better
-- Auth's own `migrate` command. Our versioned runner stays the single schema
-- authority: one mechanism, one history, one rollback story. Produced by
-- `@better-auth/cli@1.4.21 generate` against `better-auth@1.7.12` and the
-- real `staffAuthOptions` config, so these tables match what the library
-- actually expects at that version. Re-generate and add a NEW migration if
-- the library is ever upgraded; never edit this file in place.
--
-- Quoted camelCase identifiers are the library's own convention and must stay
-- exactly as generated — unquoting them would fold to lowercase and the
-- library's queries would stop matching.
--
-- `rateLimit` is present because rate limiting is configured with
-- `storage: "database"`, so throttling counters survive a restart and hold
-- across instances instead of resetting on every deploy.
--
-- `IF NOT EXISTS` throughout so a rerun of the whole migration history is a
-- no-op rather than an error; the runner already records applied versions, so
-- this is belt and braces.

CREATE TABLE IF NOT EXISTS "user" ("id" text not null primary key, "name" text not null, "email" text not null unique, "emailVerified" boolean not null, "image" text, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz default CURRENT_TIMESTAMP not null);

CREATE TABLE IF NOT EXISTS "session" ("id" text not null primary key, "expiresAt" timestamptz not null, "token" text not null unique, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz not null, "ipAddress" text, "userAgent" text, "userId" text not null references "user" ("id") on delete cascade);

CREATE TABLE IF NOT EXISTS "account" ("id" text not null primary key, "accountId" text not null, "providerId" text not null, "userId" text not null references "user" ("id") on delete cascade, "accessToken" text, "refreshToken" text, "idToken" text, "accessTokenExpiresAt" timestamptz, "refreshTokenExpiresAt" timestamptz, "scope" text, "password" text, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz not null);

CREATE TABLE IF NOT EXISTS "verification" ("id" text not null primary key, "identifier" text not null, "value" text not null, "expiresAt" timestamptz not null, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz default CURRENT_TIMESTAMP not null);

CREATE TABLE IF NOT EXISTS "rateLimit" ("id" text not null primary key, "key" text not null unique, "count" integer not null, "lastRequest" bigint not null);

CREATE INDEX IF NOT EXISTS "session_userId_idx" on "session" ("userId");

CREATE INDEX IF NOT EXISTS "account_userId_idx" on "account" ("userId");

CREATE INDEX IF NOT EXISTS "verification_identifier_idx" on "verification" ("identifier");