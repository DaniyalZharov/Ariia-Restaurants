import { createInterface } from "node:readline";
import { betterAuth } from "better-auth";
import { getPool, closePool } from "@/lib/orders/db/pool";
import { resolveTenantById } from "@/lib/tenant/resolve-tenant";
import { staffAuthOptions } from "@/lib/auth/options";

/**
 * Private staff-account provisioning. There is no public signup, by design.
 *
 * WHY THIS NEEDS ITS OWN AUTH INSTANCE
 * ------------------------------------
 * The web instance sets `emailAndPassword.disableSignUp: true`, which also
 * blocks `auth.api.signUpEmail` — the supported way to create a credential
 * account with Better Auth's own scrypt hashing. So this script builds a
 * second instance with sign-up enabled.
 *
 * That override is confined to this file, which **no web route imports**:
 * `src/lib/auth/auth.ts` hard-codes `allowSignUp: false`, and the catch-all
 * HTTP route only ever uses that instance. There is therefore no code path by
 * which an HTTP request reaches an instance that accepts new accounts, and
 * signup is never temporarily enabled in the running application.
 *
 * Using the library's own sign-up is deliberate: this project does not
 * implement password hashing. Writing a hash by hand here would be exactly
 * the custom cryptography we are avoiding, and would silently diverge the
 * moment the library changed its parameters.
 */

type Args = { email: string; restaurantId: string; name: string };

function parseArgs(argv: string[]): Args | string {
  const get = (flag: string): string | undefined => {
    const index = argv.indexOf(flag);
    return index === -1 ? undefined : argv[index + 1];
  };

  // Passwords are NEVER accepted as an argument: argv lands in shell history,
  // process listings and CI logs. It is read from the terminal below.
  if (argv.some((arg) => /^--password/.test(arg))) {
    return "Refusing --password: a password on the command line leaks into shell history and process listings. It is prompted for instead.";
  }

  const email = get("--email")?.trim().toLowerCase();
  const restaurantId = get("--restaurant")?.trim();
  const name = get("--name")?.trim() || "Staff";

  if (!email || !restaurantId) {
    return "Usage: npm run staff:create -- --email <address> --restaurant <rst_id> [--name <display name>]";
  }
  if (!email.includes("@")) return `Not an email address: ${email}`;
  return { email, restaurantId, name };
}

/**
 * Reads a line with echo suppressed, so the password never appears on screen
 * or in a scrollback buffer.
 *
 * Node has no built-in hidden prompt. This mutes the output stream while the
 * line is read — the standard approach — and restores it afterwards, including
 * on failure, so a thrown error cannot leave the terminal silently muted.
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

    // Suppress echo by swallowing the writes readline makes for typed
    // characters. The prompt above is already on screen.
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
  const parsed = parseArgs(process.argv.slice(2));
  if (typeof parsed === "string") {
    console.error(parsed);
    process.exit(1);
  }

  // Validated against the registry BEFORE anything is created, so an unknown
  // restaurant cannot leave a usable account behind with no membership.
  const restaurant = await resolveTenantById(parsed.restaurantId);
  if (!restaurant) {
    console.error(
      `Unknown restaurant id: ${parsed.restaurantId}. Nothing was created.`,
    );
    process.exit(1);
  }

  const pool = getPool();

  // Does the account already exist? Checked up front so an existing staff
  // member gains a membership WITHOUT their password being touched.
  const existing = await pool.query<{ id: string }>(
    'SELECT "id" FROM "user" WHERE lower("email") = $1 LIMIT 1',
    [parsed.email],
  );

  let userId: string;

  if (existing.rows.length > 0) {
    userId = existing.rows[0].id;
    console.log(
      `Account already exists for ${parsed.email}. Password left unchanged.`,
    );
  } else {
    const password = await promptHidden("Password (min 12 chars, hidden): ");
    const confirm = await promptHidden("Confirm password: ");

    if (password !== confirm) {
      console.error("Passwords did not match. Nothing was created.");
      process.exit(1);
    }
    if (password.length < 12) {
      console.error("Password too short (minimum 12). Nothing was created.");
      process.exit(1);
    }

    // The CLI-only instance. See the file header for why this exists and why
    // it is unreachable from the web.
    const provisioningAuth = betterAuth(
      staffAuthOptions({ allowSignUp: true }),
    );

    const created = await provisioningAuth.api.signUpEmail({
      body: { email: parsed.email, password, name: parsed.name },
      asResponse: false,
    });

    if (!created?.user?.id) {
      console.error("Account creation failed. Nothing was created.");
      process.exit(1);
    }
    userId = created.user.id;
    console.log(`Created account for ${parsed.email}.`);
  }

  // Idempotent: re-running for an existing pair changes nothing rather than
  // failing on the primary key.
  const granted = await pool.query(
    `INSERT INTO staff_membership (user_id, restaurant_id)
       VALUES ($1, $2)
       ON CONFLICT (user_id, restaurant_id) DO NOTHING`,
    [userId, restaurant.id],
  );

  console.log(
    granted.rowCount === 0
      ? `Membership in ${restaurant.slug} already present.`
      : `Granted membership in ${restaurant.slug}.`,
  );
  // Deliberately prints no password, no user id, no session and no
  // connection detail.
}

main().then(
  async () => {
    await closePool();
    process.exit(0);
  },
  async (error: unknown) => {
    // Message only. A stack or a driver error object can carry a connection
    // string, and this script runs with real credentials in the environment.
    console.error(
      error instanceof Error ? error.message : "Provisioning failed.",
    );
    await closePool().catch(() => {});
    process.exit(1);
  },
);
