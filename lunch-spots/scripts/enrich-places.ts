// Refresh existing listings in ../web/data/restaurants.json.
//   KAKAO_REST_API_KEY     office geocode + place search → location, place (Kakao Local API)
//   (no key)               Kakao Map review score → rating; Naver place search →
//                          naver, naverReviews, naverScore (both refreshed after REFRESH_DAYS)
// Usage: npm run catalog:enrich [-- --dry-run] [-- --force]
import { appendFile, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { GeoPoint, PlaceRating, Restaurant } from "./lib/restaurants.ts";
import { assertRefreshOnly, type Catalog } from "./lib/refresh-guard.ts";
import { isDeepStrictEqual } from "node:util";
import { enrichmentHealth, naverAssignments } from "./lib/enrich-health.ts";
import {
  distanceM,
  kakaoRating,
  kakaoSearch,
  kakaoWalkRoute,
  naverPlaceDetail,
  naverSearch,
  sameListing,
  setHostDelay,
} from "./lib/place-sources.ts";

setHostDelay("place-api.map.kakao.com", 1000);
setHostDelay("m.place.naver.com", 3000);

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

async function kakaoAddress(query: string): Promise<GeoPoint | undefined> {
  const url = `https://dapi.kakao.com/v2/local/search/address.json?${new URLSearchParams({ query })}`;
  const res = await fetch(url, { headers: { Authorization: `KakaoAK ${KAKAO_KEY}` } });
  if (!res.ok) throw new Error(`Kakao address HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const doc = ((await res.json()) as { documents: { x: string; y: string }[] }).documents[0];
  return doc ? { lat: Number(doc.y), lng: Number(doc.x) } : undefined;
}

const stale = (checkedAt: string | undefined) =>
  force || !checkedAt || Date.now() - Date.parse(checkedAt) > REFRESH_DAYS * 24 * 60 * 60 * 1000;

const catalog = JSON.parse(await readFile(file, "utf8")) as Catalog;
const original = structuredClone(catalog);
assertRefreshOnly(original, catalog);
const kakaoIds = new Set(catalog.restaurants.map((r) => r.place?.kakaoId).filter(Boolean));
const assignNaver = naverAssignments(catalog.restaurants);
const attempted = new Set<string>();
const stats = {
  held: 0,
  identityMisses: 0,
  located: 0,
  notFound: [] as string[],
  walkComputed: 0,
  rated: 0,
  unrated: 0,
  naverFound: 0,
  naverMissed: [] as string[],
  hoursFilled: 0,
  walkRouted: 0,
  walkFailed: 0,
  errors: [] as string[],
};

const fullPass = !hoursOnly && !walkOnly;

if (KAKAO_KEY && (force || !catalog.office || catalog.office.address !== OFFICE_ADDRESS)) {
  const point = await kakaoAddress(OFFICE_ADDRESS);
  if (!point) throw new Error(`Kakao could not geocode ${OFFICE_ADDRESS}`);
  catalog.office = { name: OFFICE_NAME, address: OFFICE_ADDRESS, ...point };
}
const office = catalog.office;

for (const r of catalog.restaurants) {
  // Historical and disputed listings require review before attaching any new map data.
  if (r.availability) {
    stats.held++;
    continue;
  }
  try {
    // Only query the existing restaurant, anchored to its known location or address.
    if (fullPass && KAKAO_KEY && !r.location && r.address) {
      attempted.add(r.slug);
      const point = await kakaoAddress(r.address);
      if (point) {
        r.location = point;
        stats.located++;
      } else {
        stats.notFound.push(r.name);
      }
    }
    if (fullPass && KAKAO_KEY && r.location && (!r.place || stale(r.ratingCheckedAt))) {
      attempted.add(r.slug);
      const place = await kakaoSearch(KAKAO_KEY, r.name, r.location, MATCH_RADIUS_M, r.place?.kakaoId);
      if (place && (r.place || !kakaoIds.has(place.id))) {
        const point = { lat: Number(place.y), lng: Number(place.x) };
        if (distanceM(r.location, point) <= MATCH_RADIUS_M) {
          if (!r.place) {
            kakaoIds.add(place.id);
            r.place = {
              kakaoId: place.id,
              kakaoUrl: place.place_url.replace(/^http:/, "https:"),
              address: place.road_address_name || place.address_name || undefined,
            };
          }
          if (!isDeepStrictEqual(r.location, point)) {
            r.location = point;
            stats.located++;
          }
        }
      } else if (place) {
        stats.identityMisses++;
      }
    }

    if (fullPass && r.location && (r.walkMeters === undefined || r.walkFromMap) && !r.walkMinutes) {
      r.walkMeters = Math.round(distanceM(WALK_ORIGIN, r.location));
      r.walkFromMap = true;
      stats.walkComputed++;
    }

    if (fullPass && r.place?.kakaoId && (stale(r.ratingCheckedAt) || (r.rating && r.rating.source !== "kakao"))) {
      attempted.add(r.slug);
      const score = await kakaoRating(r.place.kakaoId);
      r.ratingCheckedAt = new Date().toISOString();
      if (score) {
        const rating: PlaceRating = {
          ...score,
          source: "kakao",
          url: r.place.kakaoUrl,
          fetchedAt: r.ratingCheckedAt,
        };
        r.rating = rating;
        stats.rated++;
      } else {
        delete r.rating;
        stats.unrated++;
      }
    }

    if (fullPass && r.location && stale(r.naverCheckedAt)) {
      attempted.add(r.slug);
      const hit = await naverSearch(r.naver?.verifiedName ?? r.name, r.location, MATCH_RADIUS_M, r.naver?.placeId);
      r.naverCheckedAt = new Date().toISOString();
      if (hit && assignNaver(r, hit.placeId)) {
        if (hit.reviews) r.naverReviews = hit.reviews;
        else delete r.naverReviews;
        if (hit.score) r.naverScore = hit.score;
        else delete r.naverScore;
        stats.naverFound++;
      } else {
        stats.naverMissed.push(r.name);
      }
    }

    if ((hoursOnly || fullPass) && !r.hours && r.naver?.placeId) {
      attempted.add(r.slug);
      console.log(`hours: ${r.name}`);
      const detail = await naverPlaceDetail(r.naver.placeId);
      if (sameListing(r, detail)) {
        if (detail.hours) {
          r.hours = detail.hours;
          stats.hoursFilled++;
        }
        if (detail.menu?.length && !r.menu?.length) r.menu = detail.menu;
        if (detail.reviews) r.naverReviews = detail.reviews;
        if (detail.score) r.naverScore = detail.score;
      } else {
        stats.identityMisses++;
      }
    }

    if (
      (walkOnly || fullPass) &&
      KAKAO_KEY &&
      r.location &&
      (force || r.walkFromMap || r.walkMinutes === undefined)
    ) {
      attempted.add(r.slug);
      const route = await kakaoWalkRoute(KAKAO_KEY, WALK_ORIGIN, r.location);
      await new Promise((resolve) => setTimeout(resolve, 200));
      if (route) {
        r.walkMeters = route.distanceM;
        r.walkMinutes = Math.max(1, Math.ceil(route.durationSec / 60));
        r.walkFromMap = true;
        stats.walkRouted++;
      } else {
        stats.walkFailed++;
      }
    }
  } catch (err) {
    stats.errors.push(`${r.name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

console.log(
  [
    office ? `office: ${office.name} (${office.lat.toFixed(5)}, ${office.lng.toFixed(5)})` : "office: -",
    KAKAO_KEY ? `kakao located ${stats.located}, not found ${stats.notFound.length}` : "kakao search: skipped (no key)",
    `walk straight-line: ${stats.walkComputed}`,
    `walk routed: ${stats.walkRouted}, failed ${stats.walkFailed}`,
    `hours filled: ${stats.hoursFilled}`,
    `manual holds: ${stats.held}, identity mismatches: ${stats.identityMisses}`,
    `kakao rating: rated ${stats.rated}, no reviews ${stats.unrated}`,
    `naver: found ${stats.naverFound}, missed ${stats.naverMissed.length}`,
  ]
    .filter(Boolean)
    .join("\n"),
);
if (stats.notFound.length) console.log(`kakao not found: ${stats.notFound.join(", ")}`);
if (stats.naverMissed.length) console.log(`naver missed: ${stats.naverMissed.join(", ")}`);
if (stats.errors.length) console.log(`errors:\n  ${stats.errors.join("\n  ")}`);

// A caught exception ends that row. A missing walk route is the last lookup,
// so a row cannot be counted in both groups.
const failures = stats.errors.length + stats.walkFailed;
const health = enrichmentHealth(attempted.size, failures);
const result = `보강 실패 ${failures}/${attempted.size}곳 (${health.percent}%)`;
if (process.env.GITHUB_STEP_SUMMARY) {
  await appendFile(process.env.GITHUB_STEP_SUMMARY, [
    "### 장소 정보 보강",
    "",
    `- ${result} · 조회 예외 ${stats.errors.length}곳 · 도보 경로 없음 ${stats.walkFailed}곳`,
    `- 카카오 좌표 갱신 ${stats.located}곳 · 좌표 미확인 ${stats.notFound.length}곳 · 평점 갱신 ${stats.rated}곳`,
    `- 네이버 일치 ${stats.naverFound}곳 · 미일치 ${stats.naverMissed.length}곳 · 영업시간 추가 ${stats.hoursFilled}곳`,
    `- 자동 보강 보류 ${stats.held}곳 · 지점 대조 실패 ${stats.identityMisses}곳`,
    `- 도보 경로 갱신 ${stats.walkRouted}곳`,
    "",
  ].join("\n") + "\n");
}
if (health.level === "error") {
  throw new Error(`${result} — 5% 초과로 카탈로그 게시 중단`);
}
if (health.level === "warning") console.warn(`::warning::${result}`);

assertRefreshOnly(original, catalog);
if (!dryRun && !isDeepStrictEqual(original, catalog)) {
  catalog.updatedAt = new Date().toISOString();
  await writeFile(file, `${JSON.stringify(catalog, null, 2)}\n`, "utf8");
  console.log(`wrote ${file}`);
}
