import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_ORDER_IDEMPOTENCY_KEY_LENGTH,
  MIN_ORDER_IDEMPOTENCY_KEY_LENGTH,
  ORDER_IDEMPOTENCY_KEY_PATTERN,
} from "./constants";
import { createIdempotencyKey } from "./idempotency-key";

/**
 * The LAN-HTTP case is the whole reason this module exists, so it is tested
 * by actually removing `randomUUID` — which is exactly what an insecure
 * context does — rather than by trusting a comment.
 */

const realCrypto = globalThis.crypto;

function withCrypto(replacement: unknown): void {
  Object.defineProperty(globalThis, "crypto", {
    value: replacement,
    configurable: true,
    writable: true,
  });
}

afterEach(() => {
  withCrypto(realCrypto);
});

function assertServerAcceptable(key: string): void {
  assert.ok(key.length >= MIN_ORDER_IDEMPOTENCY_KEY_LENGTH, `too short: ${key}`);
  assert.ok(key.length <= MAX_ORDER_IDEMPOTENCY_KEY_LENGTH, `too long: ${key}`);
  assert.match(key, ORDER_IDEMPOTENCY_KEY_PATTERN);
}

describe("createIdempotencyKey — secure contexts", () => {
  it("uses randomUUID when available", () => {
    const key = createIdempotencyKey();
    assert.ok(key);
    assertServerAcceptable(key);
    assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });

  it("produces a distinct key per call", () => {
    const keys = new Set(Array.from({ length: 200 }, () => createIdempotencyKey()));
    assert.equal(keys.size, 200);
  });
});

describe("createIdempotencyKey — LAN HTTP (no randomUUID)", () => {
  it("falls back to getRandomValues and still satisfies the server", () => {
    // `randomUUID` is absent in an insecure context; `getRandomValues` is not.
    withCrypto({ getRandomValues: realCrypto.getRandomValues.bind(realCrypto) });

    const key = createIdempotencyKey();
    assert.ok(key, "a key must still be produced over plain http");
    assertServerAcceptable(key);
    // 16 bytes of hex — 128 bits, matching UUIDv4's random content.
    assert.match(key, /^[0-9a-f]{32}$/);
  });

  it("produces distinct fallback keys", () => {
    withCrypto({ getRandomValues: realCrypto.getRandomValues.bind(realCrypto) });
    const keys = new Set(Array.from({ length: 200 }, () => createIdempotencyKey()));
    assert.equal(keys.size, 200);
  });
});

describe("createIdempotencyKey — refuses rather than guessing", () => {
  it("returns null when no secure source exists", () => {
    // Deliberately NOT a Math.random fallback: possession of a key is what
    // permits replaying an accepted order, so a guessable key would let one
    // guest pull another's. The caller must refuse to submit.
    withCrypto(undefined);
    assert.equal(createIdempotencyKey(), null);
  });

  it("returns null when getRandomValues is missing", () => {
    withCrypto({});
    assert.equal(createIdempotencyKey(), null);
  });

  it("returns null when getRandomValues throws", () => {
    withCrypto({
      getRandomValues: () => {
        throw new Error("blocked by policy");
      },
    });
    assert.equal(createIdempotencyKey(), null);
  });

  it("ignores a randomUUID that returns a non-string", () => {
    withCrypto({
      randomUUID: () => 12345,
      getRandomValues: realCrypto.getRandomValues.bind(realCrypto),
    });
    const key = createIdempotencyKey();
    assert.ok(key);
    assert.match(key, /^[0-9a-f]{32}$/);
  });
});
