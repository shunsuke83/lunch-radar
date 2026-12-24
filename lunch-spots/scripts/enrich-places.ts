// Refresh only known listings. No single source can overwrite another source's results.
import { appendFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { GeoPoint } from "./lib/restaurants.ts";
import { assertRefreshOnly, type Catalog } from "./lib/refresh-guard.ts";
import { naverAssignments } from "./lib/enrich-health.ts";
import { outcome, report, runFeed, type Result } from "./lib/refresh-feed.ts";
import { MapError } from "./lib/map-http.ts";
import {
  distanceM, kakaoAddress, kakaoRating, kakaoSearch, kakaoWalkRoute,
  naverPlaceDetail, naverSearch, sameListing,
} from "./lib/place-sources.ts";

const OFFICE_NAME = process.env.LUNCH_OFFICE_NAME ?? "플래그원";
const OFFICE_ADDRESS = process.env.LUNCH_OFFICE_ADDRESS ?? "서울 강남구 남부순환로 2621";
const MATCH_RADIUS_M = 100;
const REFRESH_DAYS = 7;
/**
 * Origin for walking-distance math only (fitted from historical "도보 약 Nm",
 * RMS ≈18m). The map "회사" pin uses the geocoded office address instead —
 * the two differ by ~170m along 남부순환로.
 */
const WALK_ORIGIN: GeoPoint = { lat: 37.48487, lng: 127.03472 };
const walkOnly = process.argv.includes("--walk");
const hoursOnly = process.argv.includes("--hours");

const KAKAO_KEY = process.env.KAKAO_REST_API_KEY?.trim();
const dryRun = process.argv.includes("--dry-run");
const force = process.argv.includes("--force");

const file = path.resolve(import.meta.dirname, "..", "..", "web", "data", "restaurants.json");

const stale = (checkedAt: string | undefined) =>
  force || !checkedAt || Date.now() - Date.parse(checkedAt) > REFRESH_DAYS * 24 * 60 * 60 * 1000;

const catalog = JSON.parse(await readFile(file, "utf8")) as Catalog;
const original = structuredClone(catalog);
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

// Run Naver independently using the last verified locations. No failed lookup advances its clock.
if (fullPass) {
  results.push(await runFeed("네이버 리뷰", active.filter((r) => r.location && stale(r.naverCheckedAt)), async (r) => {
    const hit = await naverSearch(r.naver?.verifiedName ?? r.name, r.location!, MATCH_RADIUS_M, r.naver?.placeId);
    if (!hit || !assignNaver(r, hit.placeId)) return;
    if (hit.reviews) r.naverReviews = hit.reviews;
    if (hit.score) r.naverScore = hit.score;
    r.naverCheckedAt = new Date().toISOString();
    return "지점 일치";
  }));
}

if (!walkOnly) {
  results.push(await runFeed("네이버 상세", active.filter((r) => !r.hours && r.naver?.placeId), async (r) => {
    const detail = await naverPlaceDetail(r.naver!.placeId);
    if (!sameListing(r, detail)) return;
    if (detail.hours) r.hours = detail.hours;
    if (detail.menu?.length && !r.menu?.length) r.menu = detail.menu;
    if (detail.reviews) r.naverReviews = detail.reviews;
    if (detail.score) r.naverScore = detail.score;
    return detail.hours ? "정규 영업시간 확인" : "지점 일치 · 정규 영업시간 미확인";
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

  const targets = active.filter((r) => r.location && (!r.place || stale(r.ratingCheckedAt)));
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
  const targets = active.filter((r) => r.location && (force || r.walkFromMap || r.walkMinutes === undefined));
  results.push(await runFeed("카카오 도보", targets, async (r) => {
    const route = await kakaoWalkRoute(key, WALK_ORIGIN, r.location!);
    if (!route) throw new MapError("walk", "NO_ROUTE");
    r.walkMeters = route.distanceM;
    r.walkMinutes = Math.max(1, Math.ceil(route.durationSec / 60));
    r.walkFromMap = true;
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
const summary = [
  "### 기존 매장 갱신 · " + state, "",
  "전체 " + rows.length + "곳 · 보류 " + held + "곳 · 변경 후보 " + changed +
    "곳(조회 시각 포함) · 영업시간 보완 " + changedHours + "곳", "",
  ...report(results), "",
];
console.log(summary.join("\n"));
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary.join("\n") + "\n");
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, "refresh_result=" + result + "\n");
if (result === "failed") throw new Error("No healthy source returned a verified result. Catalog unchanged.");
if (result === "partial") console.warn("::warning::일부 조회 실패 · 검증에 통과한 항목만 반영합니다.");
if (!dryRun && !isDeepStrictEqual(original, catalog)) {
  catalog.updatedAt = new Date().toISOString();
  await writeFile(file, JSON.stringify(catalog, null, 2) + "\n", "utf8");
  console.log("wrote " + file);
}
