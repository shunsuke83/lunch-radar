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

import { wake } from "../scheduler/clock.mjs";
import { evidenceScore, lane, lanes } from "../registration/discovery-rules.mjs";

test("only scheduled timer events can dispatch the fixed, deduplicated morning slot", async () => {
  const now = Date.now();
  const event = { scheduledTime: now, cron: "0 0 * * *" };
  const env = { DISPATCH_TOKEN: "test-only" };
  let sent = 0;
  const dispatch = async (url, options) => {
    sent++;
    assert.equal(url, "https://api.github.com/repos/shunsuke83/lunch-radar/actions/workflows/refresh-lunch.yml/dispatches");
    assert.equal(options.redirect, "error");
    assert.deepEqual(JSON.parse(options.body), { ref: "main", inputs: { slot: "morning" } });
    return new Response(null, { status: 204 });
  };
  await wake(event, env, dispatch, now);
  await wake({ ...event, cron: "30 1 * * *" }, env, dispatch, now);
  await assert.rejects(wake(event, {}, dispatch, now), /Missing/);
  await assert.rejects(wake(event, env, dispatch, now + 3600000), /delayed/);
  await assert.rejects(wake(event, env, async () => new Response(null, { status: 403 }), now), /403/);
  assert.equal(sent, 2);
});

test("ordinary limits cannot crowd out verified openings, old permits do not imply a new business", () => {
  const now = Date.parse("2026-12-28T00:00:00Z");
  assert.deepEqual(lanes, { opening: { daily: 5, limit: 20 }, changed: { daily: 3, limit: 10 }, ordinary: { daily: 3, limit: 20 } });
  assert.equal(lane({ permit: { changedOnly: true }, newOpening: true }), "changed");
  assert.equal(lane({ previous: { kind: "unit" } }), "changed");
  assert.equal(lane({ announcement: { date: "2026-12-20" } }), "opening");
  assert.equal(lane({}), "ordinary");
  assert.equal(lane(undefined), "manual");
  assert.equal(evidenceScore({ permit: { date: "2026-12-20" }, newOpening: true, lunch: "yes" }, now), 70);
  assert.equal(evidenceScore({ permit: { date: "2019-10-10", changedOnly: true } }, now), 1);
});

test("Excel export stores user strings as text and numeric columns as numbers", async () => {
  const { workbook } = await import("../web/src/lib/review-export.ts");
  const { unzipSync, strFromU8 } = await import("../web/node_modules/fflate/esm/index.mjs");
  const archive = unzipSync(workbook([["상호","가격"],["=1+1 & <업체>",12000]], [30,15]));
  const sheet = strFromU8(archive["xl/worksheets/sheet1.xml"]);
  assert.match(sheet, /inlineStr/);
  assert(sheet.includes("=1+1 &amp; &lt;업체&gt;"));
  assert(!sheet.includes("<f>"));
  assert(sheet.includes("<v>12000</v>"));
  assert(sheet.includes('autoFilter ref="A1:B2"'));
});
