// Derives the two files the site downloads for a region from public/regions/<id>.json:
//
//   public/region-data/<id>.list.json    rows for the list and map (first paint)
//   public/region-data/<id>.detail.json  the remaining fields keyed by slug (menu, notes, address…)
//
// list ⊕ detail rebuilds every row of the full file exactly; --check proves it.
// The full files stay the source of truth and no data script has to change.
// The output folder is git-ignored and rebuilt by `npm run build:pages`.
//
// Usage: node scripts/build-region-assets.mjs [--check]
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

const root = path.resolve(import.meta.dirname, "..");
const regionsDir = path.join(root, "public", "regions");
const outDir = path.join(root, "public", "region-data");
const check = process.argv.includes("--check");

/** Fields the list and map read before the detail file arrives. */
const LIST_KEYS = [
  "slug", "name", "area", "district", "category", "subcategory", "location", "naverReviews", "naverScore",
  "rating", "collections", "addedAt", "tags", "walkMeters", "walkMinutes", "hours", "naver", "place",
];
const HOURS_KEYS = ["open", "close", "breakStart", "breakEnd", "closedDays", "byDay"];

const kakaoPlaceUrl = (id) => `https://place.map.kakao.com/${id}`;
const naverPlaceUrl = (id) => `https://map.naver.com/p/entry/place/${id}`;

function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}

/** Slim row: drops what the client can rebuild from ids (see expandRegionRows in src/lib/catalog.ts). */
function listRow(r) {
  const o = pick(r, LIST_KEYS);
  // The budget filter and price sort must work before the menu download.
  const prices = (r.menu ?? []).filter((m) => m.priceBasis !== "order")
    .map((m) => m.price).filter((price) => Number.isSafeInteger(price) && price > 0);
  if (prices.length) o.listMinPrice = Math.min(...prices);
  if (Array.isArray(o.tags) && o.tags.length === 0) delete o.tags;
  if (o.hours) o.hours = pick(o.hours, HOURS_KEYS);
  if (o.place) {
    o.place = o.place.kakaoUrl === kakaoPlaceUrl(o.place.kakaoId)
      ? { kakaoId: o.place.kakaoId }
      : pick(o.place, ["kakaoId", "kakaoUrl"]);
  }
  if (o.naver && o.naver.url === naverPlaceUrl(o.naver.placeId)) o.naver = { placeId: o.naver.placeId };
  if (o.rating) {
    o.rating = pick(o.rating, ["score", "count", "source", "url"]);
    if (r.place?.kakaoUrl && o.rating.url === r.place.kakaoUrl) delete o.rating.url;
  }
  return o;
}

/** Mirror of expandRegionRows() in src/lib/catalog.ts. Keep the two in step; --check compares the result. */
function expand(row, defaults) {
  const r = structuredClone(row);
  r.tags ??= [];
  r.mentionCount ??= 0;
  r.updatedAt ??= defaults.updatedAt ?? "";
  if (r.place?.kakaoId && !r.place.kakaoUrl) r.place.kakaoUrl = kakaoPlaceUrl(r.place.kakaoId);
  if (r.naver?.placeId && !r.naver.url) r.naver.url = naverPlaceUrl(r.naver.placeId);
  if (r.rating && !r.rating.url && r.place?.kakaoUrl) r.rating.url = r.place.kakaoUrl;
  return r;
}

function mostCommon(values) {
  const counts = new Map();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best;
  for (const [v, n] of counts) if (!best || n > best[1]) best = [v, n];
  return best?.[0];
}

mkdirSync(outDir, { recursive: true });
const report = [];
let mismatches = 0;
for (const file of readdirSync(regionsDir).filter((f) => f.endsWith(".json") && !f.includes(".summary"))) {
  const id = file.replace(/\.json$/, "");
  const fullText = readFileSync(path.join(regionsDir, file), "utf8");
  const full = JSON.parse(fullText);
  const rows = full.restaurants ?? [];
  const defaults = { updatedAt: mostCommon(rows.map((r) => r.updatedAt).filter(Boolean)) };

  const list = rows.map(listRow);
  const details = {};
  rows.forEach((r, i) => {
    const rebuilt = expand(list[i], defaults);
    const d = {};
    for (const [k, v] of Object.entries(r)) {
      if (!isDeepStrictEqual(rebuilt[k], v)) d[k] = v;
    }
    if (Object.keys(d).length) details[r.slug] = d;
    if (check) {
      const merged = { ...rebuilt, ...d };
      delete merged.listMinPrice;
      for (const [k, v] of Object.entries(r)) {
        if (!isDeepStrictEqual(merged[k], v)) {
          mismatches++;
          if (mismatches <= 5) console.error(`mismatch ${id}/${r.slug} field ${k}`);
        }
      }
    }
  });

  const listText = `${JSON.stringify({ updatedAt: full.updatedAt, rowDefaults: defaults, restaurants: list })}\n`;
  const detailText = `${JSON.stringify({ updatedAt: full.updatedAt, details })}\n`;
  writeFileSync(path.join(outDir, `${id}.list.json`), listText);
  writeFileSync(path.join(outDir, `${id}.detail.json`), detailText);
  report.push({ id, places: rows.length, fullKB: Math.round(fullText.length / 1024), listKB: Math.round(listText.length / 1024), detailKB: Math.round(detailText.length / 1024) });
}

const sum = (k) => report.reduce((s, r) => s + r[k], 0);
console.log(
  JSON.stringify(
    { regions: report.length, places: sum("places"), fullKB: sum("fullKB"), listKB: sum("listKB"), detailKB: sum("detailKB"), ...(check ? { mismatches } : {}) },
    null,
    2,
  ),
);
if (check && mismatches) process.exit(1);
