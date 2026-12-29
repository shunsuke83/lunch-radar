// Refresh only known listings. No single source can overwrite another source's results.
import { appendFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { compareChanges, needsRoute, reviewWindow, routeKey, WALK_ORIGIN, slotKey } from "./lib/refresh-policy.ts";
import { assertRefreshOnly, type Catalog } from "./lib/refresh-guard.ts";
import { naverAssignments } from "./lib/enrich-health.ts";
import { outcome, report, retryFeeds, type Result } from "./lib/refresh-feed.ts";
import { MapError } from "./lib/map-http.ts";
import {
  distanceM, kakaoAddress, kakaoRating, kakaoSearch, kakaoWalkRoute,
  naverPlaceDetail, naverSearch, sameListing, auditHome,
} from "./lib/place-sources.ts";

const OFFICE_NAME = process.env.LUNCH_OFFICE_NAME ?? "플래그원";
const OFFICE_ADDRESS = process.env.LUNCH_OFFICE_ADDRESS ?? "서울 강남구 남부순환로 2621";
const MATCH_RADIUS_M = 100;
const REFRESH_DAYS = 7;
const walkOnly = process.argv.includes("--walk");
const hoursOnly = process.argv.includes("--hours");

const KAKAO_KEY = process.env.KAKAO_REST_API_KEY?.trim();
const dryRun = process.argv.includes("--dry-run");
const force = process.argv.includes("--force");

const file = path.resolve(import.meta.dirname, "..", "..", "web", "data", "restaurants.json");

const stale = (checkedAt: string | undefined) =>
  force || !checkedAt || Date.now() - Date.parse(checkedAt) > REFRESH_DAYS * 24 * 60 * 60 * 1000;

const catalog = JSON.parse(await readFile(file, "utf8")) as Catalog;
const runDir = process.env.LUNCH_RUN_DIR;
const resuming = process.argv.includes("--recover");
const previous = resuming ? JSON.parse(await readFile(path.join(runDir!, "attempt.json"), "utf8")) : undefined;
if (previous && (!previous.retry || previous.base !== process.env.LUNCH_BASE || previous.attempt !== 1)) {
  throw new Error("Invalid recovery snapshot");
}
const started = Date.now();
const runFeed = retryFeeds(previous?.feeds);
const original = resuming ? JSON.parse(await readFile(path.join(runDir!, "original.json"), "utf8")) as Catalog : structuredClone(catalog);
assertRefreshOnly(original, catalog);
const kakaoIds = new Set(catalog.restaurants.map((r) => r.place?.kakaoId).filter(Boolean));
const assignNaver = naverAssignments(catalog.restaurants);
const rows = catalog.restaurants;
const active = rows.filter((r) => !r.availability);
const fullPass = !hoursOnly && !walkOnly;
const results: Result[] = [];
const held = rows.length - active.length;
const key = KAKAO_KEY;

if (hoursOnly && walkOnly) throw new Error("Choose either --walk or --hours");
if (walkOnly && !key) throw new Error("The --walk mode requires KAKAO_REST_API_KEY");
console.log("기존 매장 " + rows.length + "곳 · 일반 " + active.length + "곳 · 보류 " + held + "곳");
if (!hoursOnly && !key) console.warn("::warning::카카오 REST 키 미설정 · 위치와 경로 조회 생략");

// Spend the provider budget on missing opening hours first. Never count a matching
// branch without a timetable as a successful hours extraction.
const issues: { key: string; reason: string }[] = previous?.issues ?? [];
const missing = active.filter((r) => !r.hours && r.naver?.placeId);
const checkedDetails = new Set(missing.map((r) => r.slug));
if (!walkOnly) {
  results.push(await runFeed("네이버 상세", missing, async (r) => {
    const detail = await naverPlaceDetail(r.naver!.placeId, !r.menu?.length);
    if (!sameListing(r, detail) || !detail.hours) {
      issues.push({ key: r.slug, reason: sameListing(r, detail) ? "NO_REGULAR_HOURS" : "BRANCH_MISMATCH" });
      return;
    }
    r.hours = detail.hours;
    if (detail.menu?.length && !r.menu?.length) r.menu = detail.menu;
    if (Number.isSafeInteger(detail.reviews) && detail.reviews! >= 0) {
      r.naverReviews = detail.reviews;
      r.naverCheckedAt = new Date().toISOString();
    }
    if (detail.score) r.naverScore = detail.score;
    return "정규 영업시간 확인";
  }));
}

const due = active.filter((r) => r.location && stale(r.naverCheckedAt) && !checkedDetails.has(r.slug));
const reviews = force ? due : reviewWindow(due);
if (fullPass) {
  results.push(await runFeed("네이버 리뷰", reviews, async (r) => {
    if (r.naver?.placeId) {
      const detail = await auditHome(r.naver.placeId);
      if (!detail || !sameListing(r, detail)) {
        issues.push({ key: r.slug, reason: detail ? "BRANCH_MISMATCH" : "LISTING_UNAVAILABLE" });
        return;
      }
      if (!Number.isSafeInteger(detail.reviews) || detail.reviews! < 0) return;
      r.naverReviews = detail.reviews;
      if (detail.score) r.naverScore = detail.score;
    } else {
      const hit = await naverSearch(r.name, r.location!, MATCH_RADIUS_M);
      if (!hit || !Number.isSafeInteger(hit.reviews) || hit.reviews! < 0 || !assignNaver(r, hit.placeId)) return;
      r.naverReviews = hit.reviews;
      if (hit.score) r.naverScore = hit.score;
    }
    r.naverCheckedAt = new Date().toISOString();
    return "지점 및 리뷰 확인";
  }));
}

if (fullPass && key) {
  if (force || !catalog.office || catalog.office.address !== OFFICE_ADDRESS) {
    const office = { name: OFFICE_NAME, address: OFFICE_ADDRESS, lat: 0, lng: 0 };
    const geo = await runFeed("회사 좌표", [office], async (draft) => {
      const point = await kakaoAddress(key, OFFICE_ADDRESS);
      if (!point) throw new MapError("address", "OFFICE_NOT_FOUND");
      Object.assign(draft, point);
      return "주소 확인";
    });
    results.push(geo);
    if (geo.accepted && geo.ok) catalog.office = office;
  }

  results.push(await runFeed("카카오 주소", active.filter((r) => !r.location && r.address), async (r) => {
    const point = await kakaoAddress(key, r.address!);
    if (!point) return;
    r.location = point;
    return "주소 확인";
  }));

  const targets = active.filter((r) => r.location && (!r.place || stale(r.ratingCheckedAt) ||
    previous?.feeds?.find((f: Result) => f.label === "카카오 위치")?.retryKeys.includes(r.slug)));
  results.push(await runFeed("카카오 위치", targets, async (r) => {
    const place = await kakaoSearch(key, r.name, r.location!, MATCH_RADIUS_M, r.place?.kakaoId);
    if (!place || (!r.place && kakaoIds.has(place.id))) return;
    const point = { lat: Number(place.y), lng: Number(place.x) };
    if (!(distanceM(r.location!, point) <= MATCH_RADIUS_M)) return;
    if (!r.place) {
      if (!/^\d+$/.test(place.id)) throw new MapError("keyword", "INVALID_ID");
      kakaoIds.add(place.id);
      r.place = {
        kakaoId: place.id,
        kakaoUrl: "https://place.map.kakao.com/" + place.id,
        address: place.road_address_name || place.address_name || undefined,
      };
    }
    r.location = point;
    return "지점 일치";
  }));
}

if (fullPass) {
  const targets = active.filter((r) => r.place?.kakaoId &&
    (stale(r.ratingCheckedAt) || (r.rating && r.rating.source !== "kakao")));
  results.push(await runFeed("카카오 평점", targets, async (r) => {
    const score = await kakaoRating(r.place!.kakaoId);
    if (!score) return;
    r.ratingCheckedAt = new Date().toISOString();
    r.rating = { ...score, source: "kakao", url: r.place!.kakaoUrl, fetchedAt: r.ratingCheckedAt };
    return "평점 확인";
  }));
}

if (!hoursOnly && key) {
  const routes = active.filter((r) => needsRoute(r, force));
  const targets = force || resuming ? routes : routes.slice(0, 25);
  results.push(await runFeed("카카오 도보", targets, async (r) => {
    const route = await kakaoWalkRoute(key, WALK_ORIGIN, r.location!);
    if (!route) throw new MapError("walk", "NO_ROUTE");
    r.walkMeters = route.distanceM;
    r.walkMinutes = Math.max(1, Math.ceil(route.durationSec / 60));
    r.walkFromMap = true;
    r.walkValidation = { key: routeKey(r.location!), checkedAt: new Date().toISOString() };
    return "경로 확인";
  }));
}

// Without a routing key we can still fill a missing straight-line distance.
if (fullPass && !key) {
  for (const r of active) {
    if (r.location && r.walkMeters === undefined && r.walkMinutes === undefined) {
      r.walkMeters = Math.round(distanceM(WALK_ORIGIN, r.location));
      r.walkFromMap = true;
    }
  }
}

assertRefreshOnly(original, catalog);
const result = outcome(results);
const changed = rows.filter((r, i) => !isDeepStrictEqual(r, original.restaurants[i])).length;
const changedHours = rows.filter((r, i) => r.hours && !original.restaurants[i].hours).length;
const state = result === "failed" ? "실패 · 전체 저장 중단" : result === "partial" ? "부분 성공" : "정상";
const changes = compareChanges(original.restaurants, rows);
const retry = !resuming && results.some((r) => r.retryKeys.length);
const metrics = {
  version: 1, attempt: resuming ? 2 : 1, base: process.env.LUNCH_BASE,
  startedAt: previous?.startedAt ?? new Date(started).toISOString(), finishedAt: new Date().toISOString(),
  slot: previous?.slot ?? slotKey(started, process.env.LUNCH_SLOT || "manual"),
  status: result === "ok" ? "SUCCESS" : result === "partial" ? "PARTIAL" : "FAILED",
  retry, feeds: results, issues, changedHours, changes,
  reviewDeferred: previous?.reviewDeferred ?? due.length - reviews.length,
  walkPending: active.filter((r) => needsRoute(r)).length,
  remainingReviews: active.filter((r) => stale(r.naverCheckedAt)).length,
  missingHours: active.filter((r) => !r.hours).length,
};
if (runDir) {
  if (!resuming) await writeFile(path.join(runDir, "original.json"), JSON.stringify(original));
  await writeFile(path.join(runDir, resuming ? "recovery.json" : "attempt.json"), JSON.stringify(metrics, null, 2));
}
const summary = [
  "### 기존 매장 갱신 · " + state, "",
  "전체 " + rows.length + "곳 · 보류 " + held + "곳 · 변경 후보 " + changed +
    "곳(조회 시각 포함) · 영업시간 보완 " + changedHours + "곳", "",
  "정보 변경 " + changes.information + "곳 · 확인 시각 및 경로 검증 이력만 변경 " + changes.timestampOnly +
    "곳 · 리뷰 대기 " + metrics.remainingReviews + "곳 · 도보 검증 대기 " + metrics.walkPending + "곳", "",
  ...report(results), "",
];
console.log(summary.join("\n"));
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary.join("\n") + "\n");
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, "refresh_result=" + result + "\n");
if (result === "failed" && !(runDir && retry)) throw new Error("No healthy source returned a verified result. Catalog unchanged.");
if (result === "partial") console.warn("::warning::일부 조회 실패 · 검증에 통과한 항목만 반영합니다.");
if (result !== "failed" && !dryRun && !isDeepStrictEqual(original, catalog)) {
  catalog.updatedAt = new Date().toISOString();
  await writeFile(file, JSON.stringify(catalog, null, 2) + "\n", "utf8");
  console.log("wrote " + file);
}
