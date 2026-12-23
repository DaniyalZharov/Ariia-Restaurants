import { Pool } from "pg";
import { OrderStoreError } from "../types";

/**
 * The server-side connection pool. Server-only: `pg` opens TCP sockets and
 * must never be reachable from a client component.
 *
 * Created LAZILY on first use, never at module load. Importing this module —
 * which `next build` does while collecting page data, and which the type
 * checker and linter do too — must not require a reachable database or even a
 * configured one. Nothing here runs until something actually asks for a
 * connection.
 */

let pool: Pool | null = null;

/** Normal application connection. Read from the environment at call time. */
export function databaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url || url.trim() === "") {
    throw new OrderStoreError(
      "DATABASE_URL is not set. See .env.example and docs/postgres-setup.md.",
    );
  }
  return url;
}

/**
 * Returns the shared pool, creating it on first call.
 *
 * TLS is deliberately left to the connection string: a managed provider URL
 * carries `?sslmode=require`, and `pg` honours it. Certificate verification is
 * NEVER disabled here — no `rejectUnauthorized: false`, and nothing touches
 * `NODE_TLS_REJECT_UNAUTHORIZED`, which would weaken TLS for the whole
 * process rather than one connection. A provider needing a custom CA should
 * supply it through the connection string's `sslrootcert`.
 */
export function getPool(): Pool {
  if (pool) return pool;
  pool = new Pool({ connectionString: databaseUrl() });
  // Without a listener, an idle client erroring (a provider dropping an idle
  // connection) reaches the process as an uncaught exception and takes the
  // server down. `pg` removes the broken client from the pool itself; this
  // only stops the crash. No connection detail or credential is logged.
  pool.on("error", () => {});
  return pool;
}

/**
 * Closes the shared pool. Used by integration tests to prove a row survives a
 * pool's lifetime, and available to any deliberate shutdown path. A later
 * `getPool()` builds a fresh pool.
 */
export async function closePool(): Promise<void> {
  const current = pool;
  pool = null;
  if (current) await current.end();
}
