import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Restaurant } from "@/lib/domain/types";
import type { MembershipReader } from "./membership";
import {
  requireRestaurantAccess,
  resolveStaffContext,
  type StaffAccessDeps,
  type StaffIdentity,
} from "./staff-access";

/**
 * Authorization rules, exercised through the ACTUAL helpers the protected
 * pages call — not by checking whether a membership row exists.
 *
 * Every dependency is injected, so these need no database, no request and no
 * running server. That is what makes the cases that matter most testable at
 * all: a lookup that throws, a forged session, a membership removed between
 * requests.
 */

const ARIIA: Restaurant = {
  id: "rst_ariia",
  slug: "ariia",
} as unknown as Restaurant;

const OTHER: Restaurant = {
  id: "rst_other",
  slug: "other-place",
} as unknown as Restaurant;

const REGISTRY = [ARIIA, OTHER];

const STAFF: StaffIdentity = { userId: "usr_1", email: "staff@example.com" };

function reader(options: {
  memberships?: Record<string, string[]>;
  fail?: boolean;
}): MembershipReader {
  const map = options.memberships ?? {};
  return {
    listRestaurantIds: async (userId) => {
      if (options.fail) throw new Error("database unreachable");
      return map[userId] ?? [];
    },
    hasMembership: async (userId, restaurantId) => {
      if (options.fail) throw new Error("database unreachable");
      return (map[userId] ?? []).includes(restaurantId);
    },
  };
}

function deps(options: {
  identity?: StaffIdentity | null;
  sessionThrows?: boolean;
  memberships?: Record<string, string[]>;
  membershipFails?: boolean;
  registryThrows?: boolean;
}): StaffAccessDeps {
  return {
    readSession: async () => {
      if (options.sessionThrows) throw new Error("auth store unreachable");
      return options.identity ?? null;
    },
    memberships: reader({
      memberships: options.memberships,
      fail: options.membershipFails,
    }),
    resolveRestaurantById: async (id) => {
      if (options.registryThrows) throw new Error("registry unreachable");
      return REGISTRY.find((r) => r.id === id) ?? null;
    },
    resolveRestaurantBySlug: async (slug) => {
      if (options.registryThrows) throw new Error("registry unreachable");
      return REGISTRY.find((r) => r.slug === slug) ?? null;
    },
  };
}

function denialOf(result: { ok: boolean; denial?: { reason: string } }): string {
  assert.equal(result.ok, false);
  assert.ok(result.denial, "a denial must carry a reason");
  return result.denial.reason;
}

describe("resolveStaffContext", () => {
  it("denies with no session", async () => {
    assert.equal(
      denialOf(await resolveStaffContext(deps({ identity: null }))),
      "unauthenticated",
    );
  });

  it("returns only restaurants backed by a membership", async () => {
    const result = await resolveStaffContext(
      deps({ identity: STAFF, memberships: { usr_1: ["rst_ariia"] } }),
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(
      result.value.restaurants.map((r) => r.slug),
      ["ariia"],
    );
    // The other restaurant exists in the registry and is simply absent —
    // there is nothing to hide with CSS.
    assert.ok(!result.value.restaurants.some((r) => r.slug === "other-place"));
  });

  it("returns an empty list for a provisioned account with no memberships", async () => {
    const result = await resolveStaffContext(
      deps({ identity: STAFF, memberships: {} }),
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.value.restaurants, []);
  });

  it("drops a membership naming a restaurant the registry does not know", async () => {
    // A stale row must contribute nothing rather than a broken entry.
    const result = await resolveStaffContext(
      deps({ identity: STAFF, memberships: { usr_1: ["rst_deleted"] } }),
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.value.restaurants, []);
  });

  it("denies — never returns an empty list — when the session read fails", async () => {
    assert.equal(
      denialOf(await resolveStaffContext(deps({ sessionThrows: true }))),
      "unavailable",
    );
  });

  it("denies when the membership lookup fails", async () => {
    // The critical distinction: an outage must not look like "no restaurants
    // assigned", which a staff member would read as a working account.
    assert.equal(
      denialOf(
        await resolveStaffContext(
          deps({ identity: STAFF, membershipFails: true }),
        ),
      ),
      "unavailable",
    );
  });

  it("denies when the registry lookup fails", async () => {
    assert.equal(
      denialOf(
        await resolveStaffContext(
          deps({
            identity: STAFF,
            memberships: { usr_1: ["rst_ariia"] },
            registryThrows: true,
          }),
        ),
      ),
      "unavailable",
    );
  });

  it("never exposes a token, session id or account internals", async () => {
    const result = await resolveStaffContext(
      deps({ identity: STAFF, memberships: { usr_1: ["rst_ariia"] } }),
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const serialized = JSON.stringify(result.value);
    for (const leak of ["token", "password", "sessionId", "hash"]) {
      assert.ok(!serialized.includes(leak), `${leak} must not appear`);
    }
    assert.deepEqual(Object.keys(result.value.identity).sort(), [
      "email",
      "userId",
    ]);
  });
});

describe("requireRestaurantAccess", () => {
  it("allows a member of that restaurant", async () => {
    const result = await requireRestaurantAccess(
      "ariia",
      deps({ identity: STAFF, memberships: { usr_1: ["rst_ariia"] } }),
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.value.restaurant.id, "rst_ariia");
  });

  it("denies cross-restaurant access", async () => {
    // A member of Ariia asking for another restaurant gets nothing, even
    // though both the session and the slug are perfectly valid.
    assert.equal(
      denialOf(
        await requireRestaurantAccess(
          "other-place",
          deps({ identity: STAFF, memberships: { usr_1: ["rst_ariia"] } }),
        ),
      ),
      "forbidden",
    );
  });

  it("denies an authenticated account with no memberships", async () => {
    assert.equal(
      denialOf(
        await requireRestaurantAccess(
          "ariia",
          deps({ identity: STAFF, memberships: {} }),
        ),
      ),
      "forbidden",
    );
  });

  it("a slug from the URL grants nothing on its own", async () => {
    // The slug resolves to a real restaurant, so the only thing standing
    // between the request and the data is the membership row.
    assert.equal(
      denialOf(
        await requireRestaurantAccess(
          "ariia",
          deps({ identity: null, memberships: { usr_1: ["rst_ariia"] } }),
        ),
      ),
      "unauthenticated",
    );
  });

  it("rejects an unknown slug before any membership query", async () => {
    let queried = false;
    const base = deps({ identity: STAFF });
    const result = await requireRestaurantAccess("no-such-place", {
      ...base,
      memberships: {
        listRestaurantIds: async () => {
          queried = true;
          return [];
        },
        hasMembership: async () => {
          queried = true;
          return true;
        },
      },
    });
    assert.equal(denialOf(result), "unknown_restaurant");
    assert.equal(queried, false, "an unresolvable slug must not be queried");
  });

  it("denies when the membership check fails", async () => {
    assert.equal(
      denialOf(
        await requireRestaurantAccess(
          "ariia",
          deps({ identity: STAFF, membershipFails: true }),
        ),
      ),
      "unavailable",
    );
  });

  it("denies when session validation fails", async () => {
    assert.equal(
      denialOf(
        await requireRestaurantAccess("ariia", deps({ sessionThrows: true })),
      ),
      "unavailable",
    );
  });

  it("re-reads membership on every call, so removal takes effect immediately", async () => {
    // No permission is cached across calls: the second call sees the removal.
    const granted = new Set(["rst_ariia"]);
    const reads: number[] = [];
    const accessDeps: StaffAccessDeps = {
      ...deps({ identity: STAFF }),
      memberships: {
        listRestaurantIds: async () => [...granted],
        hasMembership: async (_userId, restaurantId) => {
          reads.push(reads.length);
          return granted.has(restaurantId);
        },
      },
    };

    const first = await requireRestaurantAccess("ariia", accessDeps);
    assert.equal(first.ok, true);

    granted.delete("rst_ariia");

    const second = await requireRestaurantAccess("ariia", accessDeps);
    assert.equal(denialOf(second), "forbidden");
    assert.equal(reads.length, 2, "membership must be read on each call");
  });
});
