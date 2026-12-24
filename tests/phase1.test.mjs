import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  BUDGET_OPTIONS, displayWalkMinutes, expandRegionRows, filterRestaurants,
  mergeRegionDetails, minPrice, NEAR_MINUTES,
} from "../web/src/lib/catalog.ts";
import { enrichmentHealth, naverAssignments } from "../lunch-spots/scripts/lib/enrich-health.ts";
import { buildPlaceRows } from "../lunch-spots/db/import-catalog.mjs";

const read = (file) => JSON.parse(readFileSync(new URL("../web/" + file, import.meta.url), "utf8"));
const office = read("data/restaurants.json").restaurants;
const slugs = (rows) => rows.map((r) => r.slug).sort();

test("near prefers route minutes, falls back to meters and excludes unknown distances", () => {
  const rows = [
    { slug: "slow", walkMeters: 350, walkMinutes: 6 },
    { slug: "fast", walkMeters: 402, walkMinutes: 5 },
    { slug: "minutes", walkMinutes: 4 },
    { slug: "edge", walkMeters: 400 },
    { slug: "far", walkMeters: 401 },
    { slug: "unknown" },
  ];
  assert.deepEqual(slugs(filterRestaurants(rows, { near: true })), ["edge", "fast", "minutes"]);
});

test("office filter includes exactly the restaurants displaying at most five minutes", () => {
  const expected = office.filter((r) => displayWalkMinutes(r) <= NEAR_MINUTES);
  assert.deepEqual(slugs(filterRestaurants(office, { near: true })), slugs(expected));
});

test("region list price works before detail and the menu wins on merge", () => {
  const rows = [{ slug: "a", listMinPrice: 9000 }, { slug: "b" }];
  assert.deepEqual(slugs(filterRestaurants(rows, { budget: 9000 })), ["a"]);
  const full = mergeRegionDetails(rows, { details: { a: { menu: [{ price: 11000 }] } } });
  assert.equal(minPrice(full[0]), 11000);
  assert.equal("listMinPrice" in full[0], false);
  assert.equal(filterRestaurants(full, { budget: 9000 }).length, 0);
});

test("generated list, merged detail and source agree on every regional price", (t) => {
  let checked = 0;
  for (const { id, count } of read("data/regions.json").regions) {
    const source = read(`public/regions/${id}.json`).restaurants;
    const list = expandRegionRows(read(`public/region-data/${id}.list.json`));
    const merged = mergeRegionDetails(list, read(`public/region-data/${id}.detail.json`));
    assert.equal(list.length, count, id);
    assert.equal(source.length, count, id);
    for (const [i, row] of source.entries()) {
      assert.equal(list[i].slug, row.slug);
      assert.equal(minPrice(list[i]), minPrice(row), row.slug);
      assert.equal(minPrice(merged[i]), minPrice(row), row.slug);
    }
    for (const budget of BUDGET_OPTIONS) {
      const expected = source.filter((r) => minPrice(r) <= budget);
      assert.deepEqual(slugs(filterRestaurants(list, { budget })), slugs(expected), id);
    }
    checked += count;
  }
  t.diagnostic(`Verified ${checked} regional rows, ${BUDGET_OPTIONS.length} budgets`);
});

test("similar names cannot overwrite or share an assigned Naver ID", () => {
  const a = { slug: "a", naver: { placeId: "11" } };
  const b = { slug: "b" };
  const assign = naverAssignments([b, a]);
  assert.equal(assign(b, "11"), false);
  assert.equal(assign(a, "22"), false);
  assert.equal(assign(a, "11"), true);
  assert.equal(assign(b, "22"), true);
  assert.equal(assign({ slug: "c" }, "22"), false);
  assert.equal(b.naver.url, "https://map.naver.com/p/entry/place/22");
  assert.throws(() => naverAssignments([a, { ...a, slug: "bad" }]), /Duplicate/);
});

test("the two Yangjae restaurants stay distinct in the office and DB projection", () => {
  naverAssignments(office);
  const { placeRows, stats } = buildPlaceRows();
  assert.equal(stats.inOffice, office.length);
  for (const [name, naver, kakao] of [
    ["양재순대", "1751873950", "770374120"],
    ["양재순대국", "37883012", "16877084"],
  ]) {
    const row = office.find((r) => r.slug === name);
    assert.equal(row.naver.placeId, naver);
    assert.equal(row.place.kakaoId, kakao);
    const db = placeRows.find((r) => r.in_office && r.naver_place_id === naver);
    assert.equal(db.kakao_id, kakao);
    assert.ok(JSON.parse(db.legacy_slugs).includes(name));
  }
});

test("enrichment tolerates no work and warns up to 5%, then blocks publishing", () => {
  assert.equal(enrichmentHealth(0, 0).level, "ok");
  assert.equal(enrichmentHealth(200, 1).level, "warning");
  assert.equal(enrichmentHealth(20, 1).level, "warning");
  assert.equal(enrichmentHealth(19, 1).level, "error");
});
