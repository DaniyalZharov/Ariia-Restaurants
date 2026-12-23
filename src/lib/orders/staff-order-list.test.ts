import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { MenuData } from "@/lib/menu/get-menu";
import type { MenuItem } from "@/lib/domain/types";
import { shortOrderReference } from "@/lib/order/short-order-reference";
import {
  decodeCursor,
  encodeCursor,
  STAFF_ORDER_PAGE_SIZE,
} from "./staff-order-list";
import {
  indexMenuItems,
  resolveStaffLineLabels,
} from "./staff-order-labels";
import { formatStaffOrderTime, STAFF_DISPLAY_TIME_ZONE } from "./staff-order-time";

/**
 * The inbox's pure logic: cursors, label resolution and time formatting. No
 * database and no React — the database-backed authorization-to-query path is
 * covered by the integration suite.
 */

describe("shortOrderReference — behaviour preserved after extraction", () => {
  it("still returns the first eight hex characters, uppercased", () => {
    assert.equal(
      shortOrderReference("ord_f36ceec8-1b2d-4e5a-9c3f-0a1b2c3d4e5f"),
      "F36CEEC8",
    );
  });

  it("still returns null for anything outside the expected shape", () => {
    for (const id of [
      "ord_f36ceec8-1b2d-4e5a-9c3f-0a1b2c3d4e5",
      "ord_f36ceec81b2d4e5a9c3f0a1b2c3d4e5f",
      "f36ceec8-1b2d-4e5a-9c3f-0a1b2c3d4e5f",
      "ord_zzzzzzzz-1b2d-4e5a-9c3f-0a1b2c3d4e5f",
      "",
    ]) {
      assert.equal(shortOrderReference(id), null, id);
    }
  });
});

describe("cursor encoding", () => {
  const cursor = {
    acceptedAt: 1_793_000_000_000,
    orderId: "ord_f36ceec8-1b2d-4e5a-9c3f-0a1b2c3d4e5f",
  };

  it("round-trips", () => {
    assert.deepEqual(decodeCursor(encodeCursor(cursor)), cursor);
  });

  it("returns null for a malformed cursor rather than throwing", () => {
    // A hand-edited, truncated or hostile `?after=` must render the newest
    // page — never a server error.
    for (const raw of [
      undefined,
      "",
      "not-a-cursor",
      ".",
      ".ord_f36ceec8-1b2d-4e5a-9c3f-0a1b2c3d4e5f",
      "1793000000000.",
      "1793000000000.not-an-order-id",
      "abc.ord_f36ceec8-1b2d-4e5a-9c3f-0a1b2c3d4e5f",
      "-1.ord_f36ceec8-1b2d-4e5a-9c3f-0a1b2c3d4e5f",
      "1.5.ord_f36ceec8-1b2d-4e5a-9c3f-0a1b2c3d4e5f",
      // Beyond any plausible length, so it never reaches the database.
      "1793000000000." + "a".repeat(500),
      // SQL-shaped input: parameterized either way, but rejected earlier.
      "1793000000000.ord_' OR 1=1--",
    ]) {
      assert.equal(decodeCursor(raw), null, JSON.stringify(raw));
    }
  });

  it("returns null for an array-shaped or repeated cursor", () => {
    // A repeated `?after=` arrives as an array. Even an array whose single
    // element is a VALID cursor must not be accepted — it would only work by
    // stringifying, and the newest page is the right answer.
    for (const raw of [
      [encodeCursor(cursor)],
      [encodeCursor(cursor), encodeCursor(cursor)],
      ["garbage"],
      [],
    ]) {
      assert.equal(decodeCursor(raw), null, JSON.stringify(raw));
    }
  });

  it("pages 25 at a time", () => {
    assert.equal(STAFF_ORDER_PAGE_SIZE, 25);
  });
});

describe("formatStaffOrderTime", () => {
  it("uses the named zone, not the process zone", () => {
    assert.equal(STAFF_DISPLAY_TIME_ZONE, "Asia/Almaty");
    // 09:32Z is 14:32 at UTC+5. Asserted on the value, so a server running
    // in another zone cannot change what staff read.
    assert.match(
      formatStaffOrderTime(Date.parse("2026-10-31T09:32:00Z"), "ru"),
      /31\.10.*14:32/,
    );
  });

  it("shows date and time, since the inbox pages back through older orders", () => {
    // 19:05Z is 00:05 the NEXT day at UTC+5 — exactly why the date is shown
    // and not the time alone: a time-only ticket would read as the 5th.
    const formatted = formatStaffOrderTime(Date.parse("2026-01-05T19:05:00Z"), "ru");
    assert.match(formatted, /06\.01/);
    assert.match(formatted, /00:05/);
  });
});

/** A menu with one dish, one group and one option, to resolve against. */
function menu(): MenuData {
  const item = {
    id: "tea",
    name: { en: "Tea", ru: "Чай", kk: "Шай" },
    price: 1200,
    isAvailable: true,
    modifierGroups: [
      {
        id: "size",
        name: { en: "Size", ru: "Размер", kk: "Өлшемі" },
        minSelections: 0,
        maxSelections: 1,
        options: [
          { id: "large", name: { en: "Large", ru: "Большой", kk: "Үлкен" }, priceDelta: 0 },
          { id: "small", name: { en: "Small", ru: "Малый", kk: "Кіші" }, priceDelta: 0 },
        ],
      },
    ],
  } as unknown as MenuItem;
  return { sections: [{ kind: "category", id: "c", category: {} as never, items: [item] }] } as MenuData;
}

describe("resolveStaffLineLabels — resolved cases", () => {
  it("names the dish and its modifiers from the current menu", () => {
    const labels = resolveStaffLineLabels(
      { itemId: "tea", selectedModifiers: [{ groupId: "size", optionIds: ["large"] }] },
      indexMenuItems(menu()),
      "ru",
    );
    assert.equal(labels.itemName, "Чай");
    assert.equal(labels.hasUnresolved, false);
    assert.equal(labels.modifiers[0].groupName, "Размер");
    assert.deepEqual(
      labels.modifiers[0].options.map((o) => o.name),
      ["Большой"],
    );
  });

  it("lists options in the menu's authored order, not the stored order", () => {
    // Stored selections are canonicalized (sorted by id) for order identity,
    // so reading them back in that order would surface lexical id order.
    const labels = resolveStaffLineLabels(
      { itemId: "tea", selectedModifiers: [{ groupId: "size", optionIds: ["small", "large"] }] },
      indexMenuItems(menu()),
      "ru",
    );
    assert.deepEqual(
      labels.modifiers[0].options.map((o) => o.name),
      ["Большой", "Малый"],
    );
  });
});

describe("resolveStaffLineLabels — missing labels stay VISIBLE", () => {
  /**
   * The behavioural difference from the guest helper, which exists to make
   * unknown ids a non-event. For staff that is wrong: a line whose modifier
   * silently vanished reads as a plain dish and someone makes the wrong food.
   */

  it("flags a deleted dish and keeps its id", () => {
    const labels = resolveStaffLineLabels(
      { itemId: "deleted-dish", selectedModifiers: [] },
      indexMenuItems(menu()),
      "ru",
    );
    assert.equal(labels.itemName, null, "null signals the fallback to the UI");
    assert.equal(labels.itemId, "deleted-dish", "the id must survive");
    assert.equal(labels.hasUnresolved, true);
  });

  it("keeps a modifier group that no longer exists, rather than dropping it", () => {
    const labels = resolveStaffLineLabels(
      { itemId: "tea", selectedModifiers: [{ groupId: "gone", optionIds: ["x", "y"] }] },
      indexMenuItems(menu()),
      "ru",
    );
    assert.equal(labels.modifiers.length, 1, "the selection must not vanish");
    assert.equal(labels.modifiers[0].groupName, null);
    assert.equal(labels.modifiers[0].groupId, "gone");
    // Both options are retained and distinguishable from each other.
    assert.deepEqual(
      labels.modifiers[0].options.map((o) => o.optionId),
      ["x", "y"],
    );
    assert.equal(labels.hasUnresolved, true);
  });

  it("keeps an option that no longer exists inside a group that does", () => {
    const labels = resolveStaffLineLabels(
      {
        itemId: "tea",
        selectedModifiers: [{ groupId: "size", optionIds: ["large", "removed"] }],
      },
      indexMenuItems(menu()),
      "ru",
    );
    const group = labels.modifiers[0];
    assert.equal(group.groupName, "Размер");
    assert.equal(group.options.length, 2, "the unknown option must not vanish");
    // Resolved first, unresolved appended — the menu cannot place the latter.
    assert.deepEqual(group.options[0], { name: "Большой", optionId: "large" });
    assert.deepEqual(group.options[1], { name: null, optionId: "removed" });
    assert.equal(labels.hasUnresolved, true);
  });

  it("distinguishes two unresolved selections from each other", () => {
    // Enough information retained that staff can tell them apart, which a
    // single generic "unknown" label would destroy.
    const labels = resolveStaffLineLabels(
      {
        itemId: "tea",
        selectedModifiers: [
          { groupId: "gone-a", optionIds: ["x"] },
          { groupId: "gone-b", optionIds: ["y"] },
        ],
      },
      indexMenuItems(menu()),
      "ru",
    );
    assert.deepEqual(
      labels.modifiers.map((m) => m.groupId),
      ["gone-a", "gone-b"],
    );
    assert.deepEqual(
      labels.modifiers.map((m) => m.options[0].optionId),
      ["x", "y"],
    );
  });

  it("resolves labels per locale", () => {
    const labels = resolveStaffLineLabels(
      { itemId: "tea", selectedModifiers: [{ groupId: "size", optionIds: ["large"] }] },
      indexMenuItems(menu()),
      "kk",
    );
    assert.equal(labels.itemName, "Шай");
    assert.equal(labels.modifiers[0].options[0].name, "Үлкен");
  });
});

describe("resolveStaffLineLabels — saved snapshot labels", () => {
  const savedLabels = {
    itemName: { ru: "Чай зелёный", kk: "Жасыл шай" },
    modifiers: [
      {
        groupId: "size",
        groupName: { ru: "Размер", kk: "Өлшемі" },
        options: [{ optionId: "large", optionName: { ru: "Большой", kk: "Үлкен" } }],
      },
    ],
  };

  const line = {
    itemId: "tea",
    selectedModifiers: [{ groupId: "size", optionIds: ["large"] }],
    labels: savedLabels,
  };

  it("shows historical RU labels with an explicit flag on an English ticket", () => {
    const labels = resolveStaffLineLabels(line, indexMenuItems(menu()), "en");
    assert.equal(labels.usedRussianFallback, true);
    assert.equal(labels.itemName, "Чай зелёный");
    assert.equal(labels.modifiers[0].groupName, "Размер");
    assert.equal(labels.modifiers[0].options[0].name, "Большой");
    assert.equal(labels.source, "snapshot");
    assert.equal(labels.hasUnresolved, false);
  });

  it("prefers the saved labels over the current menu", () => {
    // The menu fixture calls this dish "Чай"; the order saved "Чай зелёную".
    // The saved name must win — that is the whole point.
    const labels = resolveStaffLineLabels(line, indexMenuItems(menu()), "ru");
    assert.equal(labels.source, "snapshot");
    assert.equal(labels.itemName, "Чай зелёный");
    assert.equal(labels.modifiers[0].groupName, "Размер");
    assert.equal(labels.modifiers[0].options[0].name, "Большой");
    assert.equal(labels.hasUnresolved, false);
  });

  it("survives the dish being renamed in the menu", () => {
    const renamed = menu();
    renamed.sections[0].items[0].name = { en: "Renamed", ru: "СОВСЕМ ДРУГОЕ", kk: "БАСҚА" };
    const labels = resolveStaffLineLabels(line, indexMenuItems(renamed), "ru");
    assert.equal(labels.itemName, "Чай зелёный", "the rename must not reach a stored order");
  });

  it("survives the dish being REMOVED from the menu entirely", () => {
    // An empty menu: with saved labels the ticket still reads correctly,
    // which is exactly what the previous current-menu-only approach could
    // not do.
    const empty = new Map<string, MenuItem>();
    const labels = resolveStaffLineLabels(line, empty, "ru");
    assert.equal(labels.source, "snapshot");
    assert.equal(labels.itemName, "Чай зелёный");
    assert.equal(labels.modifiers[0].groupName, "Размер");
    assert.equal(labels.modifiers[0].options[0].name, "Большой");
    assert.equal(labels.hasUnresolved, false);
  });

  it("survives a modifier being renamed or removed", () => {
    const changed = menu();
    changed.sections[0].items[0].modifierGroups = [];
    const labels = resolveStaffLineLabels(line, indexMenuItems(changed), "ru");
    assert.equal(labels.modifiers[0].groupName, "Размер");
    assert.equal(labels.modifiers[0].options[0].name, "Большой");
  });

  it("uses the requested locale from the saved labels", () => {
    const labels = resolveStaffLineLabels(line, indexMenuItems(menu()), "kk");
    assert.equal(labels.itemName, "Жасыл шай");
    assert.equal(labels.modifiers[0].options[0].name, "Үлкен");
  });

  it("pairs labels by id, not by position", () => {
    const twoGroups = {
      itemId: "tea",
      selectedModifiers: [
        { groupId: "size", optionIds: ["large"] },
        { groupId: "milk", optionIds: ["oat"] },
      ],
      labels: {
        itemName: { ru: "Чай", kk: "Шай" },
        // Deliberately the reverse order of the selections above.
        modifiers: [
          {
            groupId: "milk",
            groupName: { ru: "Молоко", kk: "Сүт" },
            options: [{ optionId: "oat", optionName: { ru: "Овсяное", kk: "Сұлы" } }],
          },
          {
            groupId: "size",
            groupName: { ru: "Размер", kk: "Өлшемі" },
            options: [{ optionId: "large", optionName: { ru: "Большой", kk: "Үлкен" } }],
          },
        ],
      },
    };
    const labels = resolveStaffLineLabels(twoGroups, indexMenuItems(menu()), "ru");
    assert.equal(labels.modifiers[0].groupName, "Размер");
    assert.equal(labels.modifiers[1].groupName, "Молоко");
  });

  it("falls back to the identifier for a selection the labels do not cover", () => {
    // Display data must never be able to hide a selection the kitchen needs.
    const partial = {
      itemId: "tea",
      selectedModifiers: [
        { groupId: "size", optionIds: ["large"] },
        { groupId: "syrup", optionIds: ["vanilla"] },
      ],
      labels: savedLabels,
    };
    const labels = resolveStaffLineLabels(partial, indexMenuItems(menu()), "ru");
    assert.equal(labels.modifiers.length, 2, "the uncovered selection must not vanish");
    assert.equal(labels.modifiers[1].groupName, null);
    assert.equal(labels.modifiers[1].groupId, "syrup");
    assert.equal(labels.modifiers[1].options[0].optionId, "vanilla");
    assert.equal(labels.hasUnresolved, true);
  });
});

describe("resolveStaffLineLabels — legacy orders stay readable", () => {
  it("marks an order without labels as legacy and uses the current menu", () => {
    const labels = resolveStaffLineLabels(
      { itemId: "tea", selectedModifiers: [{ groupId: "size", optionIds: ["large"] }] },
      indexMenuItems(menu()),
      "ru",
    );
    assert.equal(labels.source, "legacy", "the inbox tags this on the card");
    assert.equal(labels.itemName, "Чай");
    assert.equal(labels.modifiers[0].groupName, "Размер");
  });

  it("falls through to identifiers when the current menu cannot help either", () => {
    const labels = resolveStaffLineLabels(
      { itemId: "long-gone", selectedModifiers: [{ groupId: "gone", optionIds: ["x"] }] },
      indexMenuItems(menu()),
      "ru",
    );
    assert.equal(labels.source, "legacy");
    // No name is invented; the ids survive so staff can still identify it.
    assert.equal(labels.itemName, null);
    assert.equal(labels.itemId, "long-gone");
    assert.equal(labels.modifiers[0].groupName, null);
    assert.equal(labels.modifiers[0].options[0].optionId, "x");
    assert.equal(labels.hasUnresolved, true);
  });

  it("never backfills a present-day name into a legacy order's stored data", () => {
    // The resolver returns a value for rendering; it must not mutate the line.
    const line = {
      itemId: "tea",
      selectedModifiers: [{ groupId: "size", optionIds: ["large"] }],
    };
    const snapshot = JSON.stringify(line);
    resolveStaffLineLabels(line, indexMenuItems(menu()), "ru");
    assert.equal(JSON.stringify(line), snapshot, "the stored line must be untouched");
    assert.equal("labels" in line, false, "no label block may be invented");
  });
});
