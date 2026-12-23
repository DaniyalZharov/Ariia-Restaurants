import { createInterface } from "node:readline";
import { betterAuth } from "better-auth";
import { getPool, closePool } from "@/lib/orders/db/pool";
import { staffAuthOptions } from "@/lib/auth/options";

/**
 * Rotates a staff password and revokes that account's existing sessions.
 *
 * Needed because a password can leak without the account being compromised —
 * a credential that reached a URL, an address bar, browser history or a
 * request log must be replaced, and every session minted with it ended.
 *
 * It uses Better Auth's OWN hasher (`auth.$context.password.hash`), so the
 * stored credential is produced by exactly the same scrypt parameters the
 * library verifies against. No password hashing is implemented here. The
 * alternative paths were unusable on purpose: `changePassword` needs the
 * current password, and `resetPassword` needs an email token, and there is no
 * email infrastructure.
 *
 * Sessions are revoked by deleting the rows, which is what "server-revocable"
 * means in this project — and with the cookie cache disabled, it takes effect
 * on the very next request rather than whenever a cache expires.
 */

function promptHidden(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    const output = process.stdout;

    if (!input.isTTY) {
      reject(
        new Error(
          "A terminal is required to enter the password. Run this directly, not through a pipe.",
        ),
      );
      return;
    }

    const rl = createInterface({ input, output, terminal: true });
    output.write(question);

    // Echo suppressed, so the new password never appears on screen or in a
    // scrollback buffer.
    const muted = rl as unknown as { _writeToOutput?: (s: string) => void };
    muted._writeToOutput = () => {};

    const restore = () => {
      delete muted._writeToOutput;
      rl.close();
      output.write("\n");
    };

    rl.question("", (answer) => {
      restore();
      resolve(answer);
    });
    rl.on("error", (error) => {
      restore();
      reject(error);
    });
  });
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);

  // Never from argv: it lands in shell history and process listings.
  if (argv.some((arg) => /^--password/.test(arg))) {
    console.error(
      "Refusing --password: a password on the command line leaks into shell history and process listings. It is prompted for instead.",
    );
    process.exit(1);
  }

  const index = argv.indexOf("--email");
  const email = index === -1 ? undefined : argv[index + 1]?.trim().toLowerCase();
  if (!email) {
    console.error(
      "Usage: npm run staff:password -- --email <address>",
    );
    process.exit(1);
  }

  const pool = getPool();

  const found = await pool.query<{ id: string }>(
    'SELECT "id" FROM "user" WHERE lower("email") = $1 LIMIT 1',
    [email],
  );
  if (found.rows.length === 0) {
    console.error(`No account for ${email}. Nothing was changed.`);
    process.exit(1);
  }
  const userId = found.rows[0].id;

  const password = await promptHidden("New password (min 12 chars, hidden): ");
  const confirm = await promptHidden("Confirm new password: ");

  if (password !== confirm) {
    console.error("Passwords did not match. Nothing was changed.");
    process.exit(1);
  }
  if (password.length < 12) {
    console.error("Password too short (minimum 12). Nothing was changed.");
    process.exit(1);
  }

  // The library's own instance, purely to reach its hasher. Sign-up stays
  // disabled: nothing here creates an account.
  const auth = betterAuth(staffAuthOptions({ allowSignUp: false }));
  const ctx = await auth.$context;
  const hash = await ctx.password.hash(password);

  // One transaction, so a credential is never replaced without its sessions
  // also being ended — the half-applied state would leave live sessions
  // holding the old password's access.
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const updated = await client.query(
      `UPDATE "account" SET "password" = $1, "updatedAt" = now()
         WHERE "userId" = $2 AND "providerId" = 'credential'`,
      [hash, userId],
    );

    if (updated.rowCount === 0) {
      await client.query("ROLLBACK");
      console.error(
        "No credential account found for that user. Nothing was changed.",
      );
      process.exit(1);
    }

    const revoked = await client.query(
      'DELETE FROM "session" WHERE "userId" = $1',
      [userId],
    );

    await client.query("COMMIT");
    console.log(
      `Password replaced for ${email}. Sessions revoked: ${revoked.rowCount}.`,
    );
    // Deliberately prints no password, no hash, no user id and no session id.
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

main().then(
  async () => {
    await closePool();
    process.exit(0);
  },
  async (error: unknown) => {
    // Message only: a stack or driver error can carry a connection string.
    console.error(error instanceof Error ? error.message : "Reset failed.");
    await closePool().catch(() => {});
    process.exit(1);
  },
);
