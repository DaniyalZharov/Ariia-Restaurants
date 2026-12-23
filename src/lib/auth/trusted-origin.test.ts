import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isTrustedOrigin } from "./trusted-origin";

/**
 * The origin policy for Ariia's own state-changing staff routes, as a truth
 * table. No database and no Better Auth: this is the pure decision, and it is
 * the one that has to be right before a write is reachable.
 */

/**
 * A LAN-style second entry, because that is the real configuration staff
 * testing uses. The address is RFC 5737 documentation space, deliberately not
 * anyone's actual network.
 */
const TRUSTED = ["http://localhost:3000", "http://192.0.2.10:3000"];

function request(headers: Record<string, string>): Request {
  return new Request("http://localhost:3000/api/staff/orders/acknowledge", {
    method: "POST",
    headers,
  });
}

describe("isTrustedOrigin — Origin present", () => {
  it("accepts an exact trusted origin", () => {
    assert.equal(
      isTrustedOrigin(request({ Origin: "http://localhost:3000" }), TRUSTED),
      true,
    );
  });

  it("accepts a LAN origin that is configured", () => {
    assert.equal(
      isTrustedOrigin(request({ Origin: "http://192.0.2.10:3000" }), TRUSTED),
      true,
    );
  });

  it("accepts spellings of the same origin, and nothing broader", () => {
    // A trailing slash and a capitalized host are the same origin; a
    // different port, host or scheme is not.
    assert.equal(
      isTrustedOrigin(request({ Origin: "http://LOCALHOST:3000/" }), TRUSTED),
      true,
    );
    for (const origin of [
      "https://localhost:3000",
      "http://localhost:3001",
      "http://localhost",
      "http://localhost.evil.com:3000",
      "http://192.0.2.100:3000",
    ]) {
      assert.equal(isTrustedOrigin(request({ Origin: origin }), TRUSTED), false, origin);
    }
  });

  it("rejects the opaque origin a sandboxed context sends", () => {
    assert.equal(isTrustedOrigin(request({ Origin: "null" }), TRUSTED), false);
  });

  it("rejects malformed and empty values", () => {
    for (const origin of ["", "not a url", "://nope", "mailto:a@b.c", "/relative"]) {
      assert.equal(isTrustedOrigin(request({ Origin: origin }), TRUSTED), false, origin);
    }
  });

  /**
   * These all have `new URL(value).origin === "http://localhost:3000"`, or an
   * inherited one, which is exactly why extracting `.origin` from any
   * parseable URL was not enough. `.origin` reports the origin a URL belongs
   * to, not the origin it is.
   */
  it("rejects values whose .origin collapses onto a trusted origin", () => {
    for (const origin of [
      // A non-root path.
      "http://localhost:3000/path",
      "http://localhost:3000/staff/ariia/orders",
      // Embedded credentials.
      "http://user:pass@localhost:3000",
      "http://user@localhost:3000",
      "http://:pass@localhost:3000",
      // A non-HTTP scheme wrapping an HTTP URL.
      "blob:http://localhost:3000/example",
      "filesystem:http://localhost:3000/temporary/x",
      "view-source:http://localhost:3000",
      // A query string or a fragment.
      "http://localhost:3000/?x=1",
      "http://localhost:3000?x=1",
      "http://localhost:3000/#f",
      "http://localhost:3000#f",
      "http://localhost:3000/?a=1#f",
      // Several origins in one header value.
      "http://localhost:3000 http://evil.example",
      "http://evil.example http://localhost:3000",
      "http://localhost:3000,http://evil.example",
      // Credentials and a path together, for good measure.
      "http://user:pass@localhost:3000/path?x=1#f",
    ]) {
      assert.equal(
        isTrustedOrigin(request({ Origin: origin }), TRUSTED),
        false,
        origin,
      );
    }
  });

  it("rejects non-HTTP schemes outright", () => {
    for (const origin of [
      "ftp://localhost:3000",
      "ws://localhost:3000",
      "wss://localhost:3000",
      "file:///etc/passwd",
      "data:text/html,<b>x</b>",
      "javascript:alert(1)",
      "chrome-extension://abcdefghijklmnop",
      "android-app://com.example",
    ]) {
      assert.equal(
        isTrustedOrigin(request({ Origin: origin }), TRUSTED),
        false,
        origin,
      );
    }
  });

  it("never falls back to Sec-Fetch-Site for an invalid present Origin", () => {
    // The whole point of rule 1 returning unconditionally: a rejected Origin
    // must not be rescued by a header the same request also carries.
    for (const origin of [
      "http://localhost:3000/path",
      "http://user:pass@localhost:3000",
      "blob:http://localhost:3000/example",
      "http://localhost:3000/?x=1",
      "http://localhost:3000#f",
      "null",
      "",
      "not a url",
    ]) {
      assert.equal(
        isTrustedOrigin(
          request({ Origin: origin, "Sec-Fetch-Site": "same-origin" }),
          TRUSTED,
        ),
        false,
        origin,
      );
    }
  });

  it("still normalizes default ports and host case", () => {
    // The compatibility that must survive the tightening.
    assert.equal(
      isTrustedOrigin(request({ Origin: "http://Example.test" }), [
        "http://example.test:80",
      ]),
      true,
    );
    assert.equal(
      isTrustedOrigin(request({ Origin: "https://example.test:443/" }), [
        "https://EXAMPLE.test",
      ]),
      true,
    );
  });

  it("ignores a misconfigured trusted entry rather than matching loosely", () => {
    // A configured entry carrying a path or credentials normalizes to null and
    // can never match. Fails closed; never widens the list.
    for (const configured of [
      "http://localhost:3000/path",
      "http://user:pass@localhost:3000",
      "blob:http://localhost:3000/x",
      "not a url",
    ]) {
      assert.equal(
        isTrustedOrigin(request({ Origin: "http://localhost:3000" }), [configured]),
        false,
        configured,
      );
    }
  });

  it("ignores Sec-Fetch-Site when Origin is present and untrusted", () => {
    // The fallback must never be usable to override a bad origin.
    assert.equal(
      isTrustedOrigin(
        request({
          Origin: "http://evil.example",
          "Sec-Fetch-Site": "same-origin",
        }),
        TRUSTED,
      ),
      false,
    );
  });

  it("rejects everything when nothing is configured as trusted", () => {
    assert.equal(isTrustedOrigin(request({ Origin: "http://localhost:3000" }), []), false);
  });
});

describe("isTrustedOrigin — Origin absent", () => {
  it("accepts Sec-Fetch-Site: same-origin", () => {
    assert.equal(
      isTrustedOrigin(request({ "Sec-Fetch-Site": "same-origin" }), TRUSTED),
      true,
    );
  });

  it("rejects every other Sec-Fetch-Site value", () => {
    for (const value of ["same-site", "cross-site", "none", "", "SAME-ORIGIN"]) {
      assert.equal(
        isTrustedOrigin(request({ "Sec-Fetch-Site": value }), TRUSTED),
        false,
        value,
      );
    }
  });

  it("rejects a request carrying neither header", () => {
    // Strict by decision: no header, no write.
    assert.equal(isTrustedOrigin(request({}), TRUSTED), false);
  });

  it("does not trust Host or forwarded headers", () => {
    // These are client-supplied, and trusting them is how origin checks get
    // bypassed. None of them may stand in for Origin or Sec-Fetch-Site.
    assert.equal(
      isTrustedOrigin(
        request({
          Host: "localhost:3000",
          "X-Forwarded-Host": "localhost:3000",
          "X-Forwarded-Proto": "http",
          Referer: "http://localhost:3000/staff/ariia/orders",
        }),
        TRUSTED,
      ),
      false,
    );
  });
});
