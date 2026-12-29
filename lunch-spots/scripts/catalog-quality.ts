// Office catalog only. Remote checks are read-only, paced and separate from publication.
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { catalogAliases, type Restaurant } from "./lib/restaurants.ts";
import { naverAssignments } from "./lib/enrich-health.ts";
import { sameWeek } from "./lib/naver-detail.ts";
import { auditHome, sameListing, distanceM } from "./lib/place-sources.ts";

import { WALK_ORIGIN, WALK_ORIGIN_VERSION } from "./lib/refresh-policy.ts";
import { mapHttp } from "./lib/map-http.ts";

const file = new URL("../../web/data/restaurants.json", import.meta.url);
const catalog = JSON.parse(await readFile(file, "utf8"));
const rows: Restaurant[] = catalog.restaurants;
catalogAliases(rows);
naverAssignments(rows);

const lines: string[] = [];
const names = (places: Restaurant[]) => places.slice(0, 30).map((r) =>
  r.name.replace(/[<>|\r\n]/g, " ").replaceAll("]", "")).join(", ") || "없음";
const validPrice = (price?: number) => Number.isSafeInteger(price) && Number(price) > 0;
const active = rows.filter((r) => !r.availability);
const hasPrice = (r: Restaurant) => r.menu?.some((m) => validPrice(m.price));
const hasLocation = (r: Restaurant) => !!r.location &&
  Number.isFinite(r.location.lat) && Number.isFinite(r.location.lng) &&
  r.location.lat >= 33 && r.location.lat <= 39.5 && r.location.lng >= 124 && r.location.lng <= 132;

function report() {
  const checks: [string, (r: Restaurant) => unknown][] = [
    ["메뉴 가격", hasPrice],
    ["영업시간", (r) => r.hours?.open && r.hours.close],
    ["좌표", hasLocation],
    ["분류", (r) => r.category],
  ];
  lines.push("### 사무실 주변 데이터 품질", "",
    "| 항목 | 전체 기록 | 운영 확인 대상 제외 | 일반 매장 누락 |", "|---|---:|---:|---|");
  for (const [label, has] of checks) {
    lines.push(`| ${label} | ${rows.filter(has).length}/${rows.length} | ${active.filter(has).length}/${active.length} | ${names(active.filter((r) => !has(r)))} |`);
  }
  if (catalog.office) {
    const boundary = active.filter((r) => r.location &&
      (distanceM(r.location, WALK_ORIGIN) <= 800) !== (distanceM(r.location, catalog.office) <= 800));
    lines.push("", "- 도보 기준 " + WALK_ORIGIN_VERSION + " · 지도 중심과의 차이 " +
      Math.round(distanceM(catalog.office, WALK_ORIGIN)) + "m · 800m 경계 점검 " + boundary.length + "곳 — " + names(boundary));
  }
  const invalid = rows.filter((r) => (r.location && !hasLocation(r)) ||
    r.menu?.some((m) => m.price !== undefined && !validPrice(m.price)));
  const seen = new Set<string>();
  const duplicates = rows.filter((row) => {
    const keys = ["slug:" + row.slug, "name:" + row.name.replace(/\s+/g, "").toLowerCase()];
    if (row.place?.kakaoId) keys.push("kakao:" + row.place.kakaoId);
    const repeated = keys.some((key) => seen.has(key));
    keys.forEach((key) => seen.add(key));
    return repeated;
  });
  lines.push("", `- 자동 보강·추천 보류 — ${names(rows.filter((r) => r.availability))}`,
    `- 영업 확인 표시 — ${names(active.filter((r) => r.tags?.includes("영업확인필요")))}`,
    `- 중복 검토 후보 — ${names(duplicates)}`,
    `- 잘못된 가격·좌표 — ${names(invalid)}`);
  if (invalid.length || new Set(rows.map((r) => r.slug)).size !== rows.length) {
    console.error("::error::Invalid office data. Check the data quality summary.");
    process.exitCode = 1;
  }
}

async function reviewHours() {
  const day = new Date(Date.now() + 9 * 3600_000).getUTCDay();
  const batch = active.filter((r) => r.hours && r.naver?.placeId && Number(r.naver.placeId) % 7 === day);
  const missing: Restaurant[] = [], mismatch: Restaurant[] = [], changed: Restaurant[] = [];
  let checked = 0;
  for (const r of batch) {
    try {
      const detail = await auditHome(r.naver!.placeId);
      if (!detail) missing.push(r);
      else if (!sameListing(r, detail)) mismatch.push(r);
      else if (!detail.hours) missing.push(r);
      else if (!r.hours || !sameWeek(r.hours, detail.hours)) changed.push(r);
      checked++;
    } catch {
      console.warn("::warning::Stopped the read-only hours review after a provider error.");
      break;
    }
  }
  if (process.env.LUNCH_RUN_DIR) {
    await writeFile(process.env.LUNCH_RUN_DIR + "/hours.json", JSON.stringify({
      total: batch.length, checked, skipped: batch.length - checked,
      blocked: mapHttp.stopped("home"), mismatch: mismatch.map((r) => r.slug),
      noSchedule: missing.map((r) => r.slug), changed: changed.map((r) => r.slug),
      matched: checked - mismatch.length - missing.length - changed.length,
    }, null, 2));
  }
  lines.push("### 영업시간 주간 순환 점검", "",
    `- 오늘 조회 ${checked}/${batch.length}곳 · 네이버 연결 없는 매장 ${active.filter((r) => !r.naver).length}곳은 수동 확인`,
    `- 시간 변경·보완 후보 ${changed.length}곳 — ${names(changed)}`,
    `- 상호·위치 불일치 ${mismatch.length}곳 — ${names(mismatch)}`,
    `- 상세 정보 또는 정규 시간표 미확인 ${missing.length}곳 — ${names(missing)}`,
    "- 기존 영업시간은 변경하지 않았습니다. 공휴일이나 임시 휴무가 포함된 주간 시간표는 보류합니다.");
}

if (process.argv.includes("--review-hours")) await reviewHours();
else report();
const summary = lines.join("\n") + "\n\n";
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
