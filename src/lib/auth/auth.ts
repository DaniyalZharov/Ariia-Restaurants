import "server-only";
import { betterAuth } from "better-auth";
import { staffAuthOptions } from "./options";

/**
 * The web application's auth instance. Server-only by import assertion, so a
 * client component importing it is a build error rather than a leak.
 *
 * Sign-up is hard-coded off here. The provisioning CLI builds its own
 * instance with sign-up enabled; that override lives in a script that no web
 * route imports, so there is no code path by which an HTTP request can reach
 * an instance that accepts new accounts.
 *
 * Created LAZILY on first use. `staffAuthOptions` reads required environment
 * variables and calls `getPool()`, so building the instance at module load
 * would make `next build`, `tsc` and `eslint` require a secret and a database.
 */

type StaffAuth = ReturnType<typeof betterAuth>;

let instance: StaffAuth | null = null;

export function getStaffAuth(): StaffAuth {
  if (instance) return instance;
  instance = betterAuth(staffAuthOptions({ allowSignUp: false }));
  return instance;
}
