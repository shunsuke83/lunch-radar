// Read-only snapshot for the weekly report. Optional argument: previous office JSON path.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Restaurant } from "./lib/restaurants.ts";
import { distanceM } from "./lib/place-sources.ts";
import { compareChanges, needsRoute, WALK_ORIGIN, WALK_ORIGIN_VERSION } from "./lib/refresh-policy.ts";

const load = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const root = path.resolve(import.meta.dirname, "..");
const web = path.resolve(root, "../web");
const catalog = load(path.join(web, "data/restaurants.json"));
const rows: Restaurant[] = catalog.restaurants;
const active = rows.filter((row) => !row.availability);
const history = load(path.join(root, "scripts/uncategorized-review.json"));
const index = load(path.join(web, "data/regions.json"));
const regional = new Map<string, Restaurant>();
const byNaver = new Map<string, string[]>();
for (const { id } of index.regions) {
  const items: Restaurant[] = load(path.join(web, "public/regions", id + ".json")).restaurants;
  for (const row of items) {
    const key = id + "/" + row.slug;
    if (regional.has(key)) throw new Error("Duplicate regional key");
    regional.set(key, row);
    const naver = row.naver?.placeId;
    if (naver) byNaver.set(naver, [...(byNaver.get(naver) ?? []), key]);
  }
}
type Entry = { key: string; name: string; slug: string; naverUrl?: string; nonFoodCandidate?: boolean };
const matches = (history.places as Entry[]).map((entry) => {
  const id = entry.naverUrl?.match(/place\/(\d+)/)?.[1] ?? entry.slug.match(/^naver-(\d+)$/)?.[1];
  const same = regional.get(entry.key);
  const ids = id ? byNaver.get(id) ?? [] : [];
  const currentKey = same ? entry.key : ids.length === 1 ? ids[0] : null;
  const current = currentKey ? regional.get(currentKey) : undefined;
  return { key: entry.key, previousType: entry.nonFoodCandidate ? "nonFoodCandidate" : "foodCandidate",
    method: same ? "key" : current ? "naverId" : ids.length ? "ambiguous" : "unmatched", currentKey,
    category: current?.category ?? null, nameMatches: current ? current.name === entry.name : null };
});
const now = Date.now();
const previous = process.argv[2] ? load(process.argv[2]) : null;
const food = matches.filter((m) => m.previousType === "foodCandidate");
const summary = {
  generatedAt: new Date(now).toISOString(), source: process.env.GITHUB_SHA ?? null,
  office: rows.length, active: active.length, held: rows.length - active.length, nationwide: regional.size,
  missingCategory: [...rows, ...regional.values()].filter((r) => !r.category).length,
  missingHours: active.filter((r) => !r.hours?.open || !r.hours.close).map((r) => r.slug),
  staleReviews: active.filter((r) => !(Date.parse(r.naverCheckedAt ?? "") > now - 7 * 86400000)).length,
  staleRoutes: active.filter((r) => needsRoute(r)).length,
  origin: { version: WALK_ORIGIN_VERSION, offsetMeters: Math.round(distanceM(catalog.office, WALK_ORIGIN)),
    boundary800m: active.filter((r) => r.location && (distanceM(r.location, WALK_ORIGIN) <= 800) !==
      (distanceM(r.location, catalog.office) <= 800)).map((r) => r.slug) },
  comparison: previous ? compareChanges(previous.restaurants, rows) : null,
  historicalReview: { asOf: history.generatedAt, foodCandidates: food.length,
    linkedFood: food.filter((m) => m.currentKey).length, nameConflicts: matches.filter((m) => m.nameMatches === false).length,
    nonFoodCandidates: matches.length - food.length, searchCompletion: null,
    linkedById: food.filter((m) => m.method === "naverId").length },
};
const out = path.join(root, ".cache");
mkdirSync(out, { recursive: true });
writeFileSync(path.join(out, "operations-report.json"), JSON.stringify({ ...summary, matches }, null, 2) + "\n");
console.log(JSON.stringify(summary));
