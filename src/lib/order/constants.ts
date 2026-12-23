/**
 * An ORDER-POLICY bound: Ariia will not accept an order of more than 50
 * distinct lines, which is far beyond any plausible single table. NOT rate
 * limiting.
 *
 * Explicitly NOT transport or request-body-size protection, and it must not
 * be described as such. `request.json()` has already parsed and allocated
 * the entire body before the order validator ever sees it, so this limit
 * cannot stop a large payload from being read — by the time it applies, the
 * cost has been paid. Ariia does not currently configure any request-size
 * limit; a production deployment that needs one must enforce it upstream.
 */
export const MAX_ORDER_LINES = 50;

/**
 * `TableSession.startedAt` is written by the guest's phone (`Date.now()`)
 * and compared against the server's clock, so the two clocks genuinely
 * differ. A device several minutes fast or slow is ordinary and must not be
 * rejected, which is why the server's freshness window is two-sided and
 * wider than the client's own restore-time rule (`isTableSessionFresh`,
 * which requires `age >= 0` — correct there, because the clock that wrote
 * the timestamp is the same clock reading it).
 */
export const CLOCK_SKEW_TOLERANCE_MS = 5 * 60 * 1000;

/**
 * Intentionally mirrors DishSheet's current private `MAX_COMMENT_LENGTH`
 * (250) rather than importing it — DishSheet's constant is a UI textarea
 * guard belonging to the components layer, and the server must enforce its
 * own bound independently of whatever the client does. DishSheet is
 * deliberately not modified to share this; unifying the two is optional
 * later client work, not a trust-boundary requirement.
 */
export const MAX_ORDER_COMMENT_LENGTH = 250;

/**
 * Intentionally mirrors the service-request route's `MAX_TABLE_ID_LENGTH`
 * (64), for the same reason and with the same meaning: a bound on a string,
 * never proof that the table exists. There is no table registry in Phase 1.
 */
export const MAX_ORDER_TABLE_CODE_LENGTH = 64;

/**
 * Bounds on the client-generated idempotency key (Step 13B.2).
 *
 * The key is OPAQUE to the server: it is never parsed, decoded, or trusted to
 * mean anything, and the server never generates a replacement for a missing or
 * malformed one — silently minting one would hand back a key the client cannot
 * reuse, turning a retry into a duplicate order.
 *
 * The minimum length is an entropy floor, not a formatting preference.
 * Possession of a key is the only thing that permits replaying an accepted
 * order's confirmation (the table session is forgeable and authenticates
 * nothing), so a short or guessable key would let one guest pull another's
 * order. 16 characters is the shortest the two supported generators produce:
 * 32 hex characters from `getRandomValues`, 36 from `randomUUID`.
 *
 * The alphabet is URL-safe characters only. Both generators stay well inside
 * it, and restricting it keeps the value safe to log, index and compare as an
 * exact string with no normalization step that could differ between client and
 * server.
 */
export const MAX_ORDER_IDEMPOTENCY_KEY_LENGTH = 100;
export const MIN_ORDER_IDEMPOTENCY_KEY_LENGTH = 16;
export const ORDER_IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]+$/;
