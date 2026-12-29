import { test } from "node:test";
import assert from "node:assert/strict";
import { pickable } from "../web/src/lib/pick-lunch.ts";
import { openLocal, insertPlaceSql, placeParams } from "../lunch-spots/db/client.mjs";
import { restaurantToRow, rowToRestaurant } from "../lunch-spots/db/map.mjs";
import { canonicalCatalog, diffMaps } from "../lunch-spots/db/verify-catalog.mjs";

test("unknown hours require opt-in, neither path suggests held or closed listings", () => {
  const open = { hours: true }, closed = { hours: "closed" }, unknown = {};
  const rows = [open, closed, unknown, { availability: "inactive" }, { hours: true, availability: "unconfirmed" }];
  assert.deepEqual(pickable(rows, (r) => r.hours === true), [open]);
  assert.deepEqual(pickable(rows, () => false), []);
  assert.deepEqual(pickable(rows, () => true, true), [unknown]);
});

test("canonical overlap keeps aliases, holds, permits, branch verification and regional provenance through SQL", () => {
  const dates = { addedAt: "2026-01-01", updatedAt: "2026-12-10" };
  const office = { slug: "old", name: "보류 식당", availability: "inactive", legacySlugs: ["former"],
    permitId: "test-1", naver: { placeId: "55", verifiedName: "검증 상호", url: "https://example.org" }, ...dates,
    walkValidation: { key: "origin", checkedAt: dates.updatedAt }, curated: { by: "office" } };
  const region = { ...dates, slug: "naver-55", name: "이전 상호", naver: { placeId: "55" },
    curated: { by: "region", geoFixedFrom: "경기", restoredFrom: "archive" } };
  const groups = canonicalCatalog([office], new Map([["seoul.json", [region]]]));
  const item = groups.get("office")[0];
  assert.equal(item.slug, "naver-55");
  const db = openLocal(":memory:");
  try {
    db.query(insertPlaceSql(), placeParams(restaurantToRow(item, { in_office: true, in_region: true })));
    const out = rowToRestaurant(db.query("SELECT * FROM places").results[0]);
    assert.deepEqual(out, item);
    assert.deepEqual(out.legacySlugs, ["old", "former"]);
    assert.equal(out.curated.geoFixedFrom, "경기");
    assert.equal(out.curated.restoredFrom, "archive");
    assert.equal(out.availability, "inactive");
    assert.equal(out.permitId, "test-1");
    assert.equal(out.naver.verifiedName, "검증 상호");
    delete out.availability;
    assert.equal(diffMaps("office", new Map([[item.slug, item]]), new Map([[item.slug, out]])).counts.changed, 1);
  } finally { db.close(); }
});
