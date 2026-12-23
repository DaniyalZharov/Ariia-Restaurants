import { resolveTenantById } from "@/lib/tenant/resolve-tenant";
import type { ServiceRequestKind } from "@/components/service/types";

const SERVICE_REQUEST_KINDS: readonly ServiceRequestKind[] = [
  "call_waiter",
  "request_bill",
];

// There is no canonical table registry in Phase 1 (any non-empty string is
// accepted as a table code by the QR route itself) — this is the same
// intentionally shallow rule, not proof the table exists or that a guest is
// physically present.
const MAX_TABLE_ID_LENGTH = 64;

const EXPECTED_KEYS = ["restaurantId", "tableId", "kind"] as const;

function isServiceRequestKind(value: unknown): value is ServiceRequestKind {
  return (
    typeof value === "string" &&
    (SERVICE_REQUEST_KINDS as readonly string[]).includes(value)
  );
}

type ParsedIntent = {
  restaurantId: string;
  tableId: string;
  kind: ServiceRequestKind;
};

/**
 * Structural validation only: right shape, right types, no extra keys.
 * `tableId`'s actual content rule (non-empty, bounded length) is checked
 * later, after tenant/capability resolution — see `isAcceptableTableId` —
 * so that an empty or oversized tableId gets the same generic 404 as an
 * unknown restaurant, rather than a distinguishing 400.
 */
function parseIntentShape(value: unknown): ParsedIntent | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const candidate = value as Record<string, unknown>;

  const keys = Object.keys(candidate);
  if (
    keys.length !== EXPECTED_KEYS.length ||
    !EXPECTED_KEYS.every((key) => keys.includes(key))
  ) {
    return null;
  }

  const { restaurantId, tableId, kind } = candidate;

  if (typeof restaurantId !== "string" || restaurantId.trim().length === 0) {
    return null;
  }
  if (typeof tableId !== "string") {
    return null;
  }
  if (!isServiceRequestKind(kind)) {
    return null;
  }

  return { restaurantId: restaurantId.trim(), tableId, kind };
}

function isAcceptableTableId(tableId: string): boolean {
  const trimmed = tableId.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_TABLE_ID_LENGTH;
}

// Deliberately identical for every "well-formed but not accepted" reason —
// unknown restaurant, disabled capability, rejected table — so the response
// never discloses which restaurants/tables are real or configured.
function genericNotFound(): Response {
  return new Response(null, { status: 404 });
}

/**
 * Prototype request boundary only. Validates and immediately discards the
 * intent — no persistence, no staff notification, no generated id, no
 * guarantee anyone is coming. See docs/ordering.md.
 */
export async function POST(request: Request): Promise<Response> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return new Response(null, { status: 400 });
  }

  const intent = parseIntentShape(raw);
  if (!intent) {
    return new Response(null, { status: 400 });
  }

  const restaurant = await resolveTenantById(intent.restaurantId);
  if (!restaurant) {
    return genericNotFound();
  }

  if (restaurant.serviceRequestsEnabled !== true) {
    return genericNotFound();
  }

  if (!isAcceptableTableId(intent.tableId)) {
    return genericNotFound();
  }

  return new Response(null, { status: 202 });
}
