import type { OrderRequest, ValidatedOrderDraft } from "./types";

const ORDERS_ENDPOINT = "/api/orders";

/**
 * The order as the server accepted it. Structurally identical to
 * `SubmittedOrder` in `@/lib/pos/types`, but deliberately declared here from
 * the already client-safe `ValidatedOrderDraft` rather than imported: the
 * POS module is server infrastructure, and a cart component should not
 * depend on it merely to type an HTTP response. Only the two fields
 * acceptance adds are restated — no line or draft shape is duplicated.
 */
export type AcceptedOrder = ValidatedOrderDraft & {
  orderId: string;
  acceptedAt: number;
};

/**
 * Server validation codes the UI may receive. `PRICE_CHANGED` is absent
 * because it carries a draft and gets its own result branch.
 */
export type SubmitOrderValidationCode =
  | "INVALID_REQUEST"
  | "INVALID_TABLE_SESSION"
  | "EMPTY_ORDER"
  | "TOO_MANY_LINES"
  | "INVALID_ITEM"
  | "ITEM_UNAVAILABLE"
  | "INVALID_MODIFIERS"
  | "DUPLICATE_LINE";

/**
 * Every outcome the caller has to distinguish, and nothing more.
 *
 * `uncertain` is deliberately its own kind rather than folded into `server`,
 * and it is about what we KNOW rather than about what went wrong: it means
 * the order may or may not exist server-side and we cannot tell. Two
 * different failures land here for that same reason — a thrown request, and
 * a 201 whose body we cannot read. Both leave a real order possibly created,
 * so the UI must not invite an immediate retry: without server-side
 * idempotency, retrying would create a second one.
 *
 * `key_conflict` is the server reporting IDEMPOTENCY_KEY_REUSED: the key is
 * already bound to a DIFFERENT submission. No new order was created, and the
 * guest must not be shown the other order — see the route's own note.
 *
 * `server` is for a definite non-acceptance we cannot classify further (a
 * malformed error body on a status that still proves no order was created).
 *
 * A 5xx is deliberately NOT `server`: a request that commits and then fails
 * to respond is indistinguishable from one that never committed, so every
 * 5xx and every unexpected status is `uncertain`. Treating them as definite
 * failures is exactly how a retry creates a duplicate order.
 */
export type SubmitOrderResult =
  | { ok: true; order: AcceptedOrder }
  | { ok: false; kind: "price_changed"; draft: ValidatedOrderDraft }
  | { ok: false; kind: "validation"; code: SubmitOrderValidationCode }
  | { ok: false; kind: "key_conflict" }
  | { ok: false; kind: "not_found" }
  | { ok: false; kind: "server" }
  | { ok: false; kind: "uncertain" };

const VALIDATION_CODES: readonly SubmitOrderValidationCode[] = [
  "INVALID_REQUEST",
  "INVALID_TABLE_SESSION",
  "EMPTY_ORDER",
  "TOO_MANY_LINES",
  "INVALID_ITEM",
  "ITEM_UNAVAILABLE",
  "INVALID_MODIFIERS",
  "DUPLICATE_LINE",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The server is this same application, so the response shape is not
 * revalidated field by field — that would be a second schema to drift. But
 * nothing is blind-destructured either: a truncated, empty, or non-JSON body
 * must surface as a handled failure rather than a thrown error inside a
 * click handler.
 */
async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function readErrorCode(body: unknown): string | null {
  if (!isRecord(body) || !isRecord(body.error)) return null;
  return typeof body.error.code === "string" ? body.error.code : null;
}

function toValidationCode(code: string | null): SubmitOrderValidationCode | null {
  return VALIDATION_CODES.includes(code as SubmitOrderValidationCode)
    ? (code as SubmitOrderValidationCode)
    : null;
}

/**
 * Posts an already-built OrderRequest. Takes no CartLines and does no
 * folding — building the request is `buildOrderRequest`'s job, and keeping
 * the two apart is what lets the fold be tested without a network.
 *
 * Never throws: every failure, including a thrown fetch, comes back as a
 * result the caller must handle. There is deliberately no AbortController —
 * aborting the browser request would not un-create an order the server may
 * already hold, so it would imply cancellation semantics that do not exist.
 */
export async function submitOrder(
  request: OrderRequest,
): Promise<SubmitOrderResult> {
  let response: Response;
  try {
    response = await fetch(ORDERS_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });
  } catch {
    // The request may still have reached the server and created an order;
    // all we know is that we never saw the answer.
    return { ok: false, kind: "uncertain" };
  }

  if (response.status === 201) {
    const body = await readJson(response);
    if (isRecord(body) && body.ok === true && isRecord(body.order)) {
      return { ok: true, order: body.order as unknown as AcceptedOrder };
    }
    // A 201 means the server DID create the order — we simply cannot read
    // the confirmation. Reporting this as an ordinary failure would invite a
    // retry that duplicates an order we already know exists, so it takes the
    // same uncertain path as a thrown request.
    return { ok: false, kind: "uncertain" };
  }

  if (response.status === 409) {
    const body = await readJson(response);
    if (
      readErrorCode(body) === "PRICE_CHANGED" &&
      isRecord(body) &&
      isRecord(body.draft)
    ) {
      return {
        ok: false,
        kind: "price_changed",
        draft: body.draft as unknown as ValidatedOrderDraft,
      };
    }
    if (readErrorCode(body) === "IDEMPOTENCY_KEY_REUSED") {
      return { ok: false, kind: "key_conflict" };
    }
    return { ok: false, kind: "server" };
  }

  // Deliberately no body read: the route answers an unknown restaurant with
  // a bodiless 404 on purpose.
  if (response.status === 404) {
    return { ok: false, kind: "not_found" };
  }

  if (response.status === 400 || response.status === 422) {
    const code = toValidationCode(readErrorCode(await readJson(response)));
    if (code) {
      return { ok: false, kind: "validation", code };
    }
    return { ok: false, kind: "server" };
  }

  // 500 and anything unexpected. UNCERTAIN, not a failure: the server may
  // have committed the order and then failed to answer, and the client cannot
  // tell those apart. Reporting this as definite would let the next attempt
  // mint a fresh key and duplicate a real order. No status, message, or body
  // detail is carried into the UI.
  return { ok: false, kind: "uncertain" };
}
