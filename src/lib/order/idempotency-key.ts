/**
 * One cryptographically random idempotency key per logical submission.
 *
 * Why this is not a one-liner: `crypto.randomUUID` requires a **secure
 * context**, so it is `undefined` when the app is opened over plain `http://`
 * on a LAN address — which is exactly how Ariia is tested on a physical
 * iPhone. `crypto.getRandomValues` has no such restriction, so it is the
 * fallback rather than an alternative style.
 *
 * `Math.random` is NEVER used, at any point, for any reason. Possession of a
 * key is the only thing that permits replaying an accepted order's
 * confirmation — the table session is forgeable and authenticates nothing — so
 * a predictable key would let one guest pull another guest's order. If neither
 * secure generator exists, this returns null and the caller must refuse to
 * submit rather than send something guessable.
 */

/** 128 bits, matching UUIDv4's random content. */
const KEY_BYTES = 16;

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

/**
 * Returns a key, or null when no secure source is available.
 *
 * Both outputs stay inside the server's URL-safe alphabet and length bounds:
 * `randomUUID` gives 36 characters of hex and hyphens, the fallback 32 of hex.
 */
export function createIdempotencyKey(): string | null {
  // `globalThis.crypto` rather than a bare `crypto`, so this is safe to import
  // in any environment — including a server render, where it simply is not
  // called.
  const source = globalThis.crypto;
  if (!source) return null;

  // Optional-call on purpose: in an insecure context the property is absent
  // entirely rather than present-and-throwing.
  const uuid = source.randomUUID?.();
  if (typeof uuid === "string" && uuid.length > 0) return uuid;

  if (typeof source.getRandomValues !== "function") return null;

  try {
    return toHex(source.getRandomValues(new Uint8Array(KEY_BYTES)));
  } catch {
    // Some hardened environments expose the method and then refuse. Failing
    // closed is correct; the caller shows an error instead of submitting.
    return null;
  }
}
