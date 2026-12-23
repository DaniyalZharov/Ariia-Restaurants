import { Pool } from "pg";
import { migrate } from "./migrate";

/**
 * `npm run db:migrate` — applies pending migrations to DATABASE_URL, or to
 * DATABASE_URL_TEST when `--test` is passed.
 *
 * Builds its own pool rather than using the shared one, so the target is
 * explicit in the output and a mis-set variable cannot silently migrate the
 * wrong database. The URL is never printed; only the host and database name
 * are, so the log is useful without exposing a password.
 */

async function main(): Promise<void> {
  const useTest = process.argv.includes("--test");
  const variable = useTest ? "DATABASE_URL_TEST" : "DATABASE_URL";
  const url = process.env[variable];

  if (!url || url.trim() === "") {
    console.error(`${variable} is not set. See .env.example.`);
    process.exit(1);
  }

  // Parsed only to describe the target safely. A URL that does not parse is
  // reported as such rather than echoed back.
  let target = "(unparseable connection string)";
  try {
    const parsed = new URL(url);
    target = `${parsed.host}${parsed.pathname}`;
  } catch {
    // Keep the placeholder; never print the raw string.
  }

  const pool = new Pool({ connectionString: url });
  try {
    const applied = await migrate(pool);
    if (applied.length === 0) {
      console.log(`${variable} ${target}: already up to date`);
    } else {
      for (const { version, name } of applied) {
        console.log(`${variable} ${target}: applied ${version} ${name}`);
      }
    }
  } finally {
    await pool.end();
  }
}

// Deliberately NOT top-level `await`: this package has no `"type": "module"`,
// so tsx transforms the file to CJS, where top-level await is a build error.
// An explicit catch also gives the CLI a real exit code and keeps a stack
// trace (which can carry a connection string) out of the output.
main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(
      error instanceof Error ? error.message : "Migration failed",
    );
    process.exit(1);
  },
);
