import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { Pool } from "pg";
import { OrderStoreError } from "../types";

/**
 * A deliberately small forward-only migration runner — not a migration
 * framework, and no ORM.
 *
 * Each migration is a numbered `.sql` file in `./migrations`, applied in
 * filename order, exactly once, inside its own transaction. There are no down
 * migrations: reversing a schema change on live order data is a decision that
 * needs a human writing a new forward migration, not an automated rollback.
 */

const MIGRATIONS_DIR = path.join(import.meta.dirname, "migrations");

/** Any integer; `pg_advisory_xact_lock` just needs one agreed value. */
const MIGRATION_LOCK_ID = 8_472_001;

const FILENAME_PATTERN = /^(\d{3,})_[a-z0-9_]+\.sql$/;

export type AppliedMigration = { version: number; name: string };

async function migrationFiles(): Promise<
  Array<{ version: number; name: string; file: string }>
> {
  const entries = await readdir(MIGRATIONS_DIR);
  const files = entries
    .filter((entry) => entry.endsWith(".sql"))
    .map((entry) => {
      const match = FILENAME_PATTERN.exec(entry);
      if (!match) {
        throw new OrderStoreError(
          `Migration filename not in NNN_lower_snake.sql form: ${entry}`,
        );
      }
      return { version: Number(match[1]), name: entry, file: entry };
    })
    // Sorted numerically, NOT lexicographically: "010" must follow "009", and
    // a plain string sort would break the moment versions reach three digits
    // of differing width.
    .sort((a, b) => a.version - b.version);

  const seen = new Set<number>();
  for (const { version, name } of files) {
    if (seen.has(version)) {
      throw new OrderStoreError(`Duplicate migration version ${version} (${name})`);
    }
    seen.add(version);
  }
  return files;
}

/**
 * Applies every migration not yet recorded, and returns the ones it applied.
 *
 * Takes a pool rather than reaching for the shared one, so a test can migrate
 * its own separate database without touching the development pool.
 *
 * Concurrency: a transaction-scoped advisory lock serialises two runners
 * started at once. The second waits, then finds the first's rows already
 * recorded and applies nothing. The lock is released automatically when the
 * transaction ends, including on failure, so a crashed migrator cannot leave
 * the lock held.
 */
export async function migrate(pool: Pool): Promise<AppliedMigration[]> {
  const files = await migrationFiles();
  const client = await pool.connect();
  const applied: AppliedMigration[] = [];

  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [MIGRATION_LOCK_ID]);

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version    integer     PRIMARY KEY,
        name       text        NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const { rows } = await client.query<{ version: number }>(
      "SELECT version FROM schema_migrations",
    );
    const done = new Set(rows.map((row) => row.version));

    for (const { version, name, file } of files) {
      if (done.has(version)) continue;
      const sql = await readFile(path.join(MIGRATIONS_DIR, file), "utf8");
      await client.query(sql);
      await client.query(
        "INSERT INTO schema_migrations (version, name) VALUES ($1, $2)",
        [version, name],
      );
      applied.push({ version, name });
    }

    await client.query("COMMIT");
    return applied;
  } catch (cause) {
    // One ROLLBACK for the whole run, so a failing migration leaves the
    // schema exactly as it was rather than half-applied.
    try {
      await client.query("ROLLBACK");
    } catch {
      // The connection is already unusable; the original failure is what
      // matters and is rethrown below.
    }
    throw new OrderStoreError("Migration failed", { cause });
  } finally {
    client.release();
  }
}
