import { getMenu } from "@/lib/menu/get-menu";
import { resolveTenant } from "@/lib/tenant/resolve-tenant";
import { getPool } from "@/lib/orders/db/pool";
import { handleOrderSubmission } from "@/lib/orders/handle-order-submission";
import { PostgresOrderStore } from "@/lib/orders/postgres-order-store";

/**
 * Ariia's order-creation boundary — a thin adapter that supplies production
 * dependencies to `handleOrderSubmission`, which holds the whole sequence.
 *
 * The split is deliberate: this module reaches for the real PostgreSQL pool,
 * and ordinary tests must be able to exercise parsing, validation, replay and
 * conflict without a database. See `handleOrderSubmission` for what a 201
 * actually means — and what it does not: no staff, kitchen, printer, iiko or
 * r_keeper has received anything. Ariia records the order; nobody has been
 * handed it.
 *
 * `MockPOSProvider` is deliberately NOT in this path any more. Durable
 * storage is Ariia's own record of acceptance; `POSProvider` remains the
 * separate, still-unimplemented seam to a restaurant's own system.
 */

/** Built per request. The pool itself is a lazily-created singleton. */
function store(): PostgresOrderStore {
  return new PostgresOrderStore(getPool());
}

export async function POST(request: Request): Promise<Response> {
  return handleOrderSubmission(request, {
    store: store(),
    resolveTenant,
    getMenu,
    now: Date.now,
  });
}
