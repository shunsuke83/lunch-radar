// Run after the normal scan even when no intake slots remain. The public log
// contains aggregates only. Raw map responses never go to disk or artifacts.
import { fileURLToPath } from "node:url";
import { appendFileSync } from "node:fs";
import { mapHttp } from "../lunch-spots/scripts/lib/map-http.ts";
import { kakaoWalkRoute } from "../lunch-spots/scripts/lib/place-sources.ts";
import { WALK_ORIGIN } from "../lunch-spots/scripts/lib/refresh-policy.ts";
import { catalogIndex } from "./catalog-index.mjs";
import { branch, duplicate, meters } from "./discovery-rules.mjs";
import { inspectPlace } from "./lunch-details.mjs";
import { otherListings } from "./discovery-sources.mjs";
import { compareSite, premises, previousOccupant } from "./premises.mjs";
import { fromKey, inCatalog } from "./places.mjs";
import { call } from "./runner-api.mjs";

export function compareBranch(entry, found) {
  if (!found.name || !entry.name) return "unknown";
  if (branch(found.name) !== branch(entry.name)) return "different";
  const a = premises(entry.address), b = premises(found.address);
  if (a.road && b.road && ["different", "other"].includes(compareSite(a, b))) return "different";
  const distance = meters(entry.location, found.location);
  if (Number.isFinite(distance) && distance > 100) return "different";
  return a.road && a.road === b.road || distance <= 50 ? "match" : "unknown";
}

// Require agreement on the branch, street number, compatible floor/unit and
// coordinates both in search results and on the returned provider detail.
function sameBranch(row, hit) {
  return duplicate(row, hit) && meters(row.location, hit.location) <= 35 &&
    ["unit", "floor", "building"].includes(compareSite(premises(row.address), premises(hit.address)));
}

export async function compareMaps(row, info, lookup, inspect) {
  try {
    const other = fromKey(row.key).provider === "naver" ? "kakao" : "naver";
    const hits = (await lookup(row)).filter(h => h.key.startsWith(other + ":") && sameBranch(row, h));
    if (hits.length !== 1) return {state:hits.length ? "ambiguous" : "unmatched"};
    const hit = hits[0];
    const key = fromKey(hit.key).key;
    const detail = await inspect(hit);
    if (!sameBranch(row, detail) || !sameBranch(hit, detail)) return {state:"unmatched"};
    const label = s => s?.normalize("NFKC").replace(/\s/g, "");
    const meal = detail.meals?.find(m=>label(m.name)===label(info.meal.name)) ?? detail.meal;
    return {state:"matched", key, lunch:detail.lunch, days:detail.days, hours:detail.hours, menu:meal?.name, price:meal?.price};
  } catch {
    return {state:"unavailable"};
  }
}

export async function verifyOne(row, catalog, inspect, route, lookup) {
  const same = inCatalog(catalog.index, row.key, row) || catalog.rows.find(r => duplicate(row, r))?.name;
  const prior = previousOccupant(row, catalog.rows);
  const result = { id: row.id, changed: row.changed, duplicate: same, prior: prior?.name || (prior ? "복수 후보" : undefined),
    lunch: "failed", identity: "unknown" };
  try {
    const info = await inspect(row);
    result.identity = compareBranch(row, info);
    result.lunch = result.identity === "different" ? "unknown" : info.lunch;
    if (result.identity === "match") {
      result.hours = info.hours;
      result.days = info.days;
      result.menu = info.meal?.name;
      result.price = info.meal?.price;
      result.opened = info.announcement?.date;
      if (lookup && !same && !prior && info.lunch === "yes" && info.meal?.price) {
        result.peer = await compareMaps(row, info, lookup, inspect);
        if (result.peer.key) result.duplicate = inCatalog(catalog.index, result.peer.key);
      }
    }
  } catch { /* a failed request remains distinct from unknown hours */ }
  try {
    const path = await route(row);
    if (path?.distanceM > 0 && path.durationSec > 0) {
      result.walk = path.distanceM;
      result.minutes = Math.ceil(path.durationSec / 60);
    }
  } catch { /* never turn straight-line distance into a walking route */ }
  return result;
}

export async function recheck({ request, catalog, inspect, route, lookup, log }) {
  const before = await request({ action: "reviewSnapshot", due: true });
  if (!Array.isArray(before.targets) || before.targets.length > 50) throw new Error("Invalid review batch");
  log("before", before.stats);
  let saved = 0;
  // Bound the complete UTF-8 body, including the second timetable.
  let rows = [];
  const bytes = batch => Buffer.byteLength(JSON.stringify({action:"recordChecks", rows:batch}));
  async function flush() {
    if (!rows.length) return;
    const reply = await request({action:"recordChecks", rows});
    if (!Number.isInteger(reply.saved) || reply.saved < 0 || reply.saved > rows.length) throw new Error("Invalid receipt");
    saved += reply.saved;
    rows = [];
  }
  for (const target of before.targets) {
    const result = await verifyOne(target, catalog, inspect, route, lookup);
    if (bytes([result]) > 8192) {
      if (result.peer) result.peer = {state:"unavailable"};
      delete result.hours;
    }
    if (rows.length >= 5 || bytes([...rows,result]) > 8192) await flush();
    rows.push(result);
  }
  await flush();
  const after = await request({ action: "reviewSnapshot" });
  log("result", { attempted: before.targets.length, saved, stale: before.targets.length - saved });
  log("after", after.stats);
  if (after.pipeline) log("pipeline", after.pipeline);
  log("capacity", after.capacity.groups);
  return after.stats;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const key = process.env.KAKAO_REST_API_KEY?.trim();
  const deadline = Date.now() + 240000;
  const stats = await recheck({
    lookup: row => Date.now() < deadline ? otherListings(mapHttp, row, key) : [],
    request: call, catalog: catalogIndex(), inspect: row => inspectPlace(mapHttp, row, Date.now()),
    route: row => key && row.location ? kakaoWalkRoute(key, WALK_ORIGIN, row.location) : undefined,
    log: (phase, values) => {
      const line = "[review] " + phase + " " + JSON.stringify(values);
      console.log(line);
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, "- " + line + "\n");
    },
  });
  if (stats.failed || stats.due) console.warn("::warning::일부 후보는 재조회가 필요합니다. 검토 내역은 관리자 화면에서 확인하세요.");
}
