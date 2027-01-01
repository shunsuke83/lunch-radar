import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { MapHttp } from "../lunch-spots/scripts/lib/map-http.ts";
import { inspectPlace } from "./lunch-details.mjs";
import { previousOccupant } from "./premises.mjs";
import { catalogIndex } from "./catalog-index.mjs";
import { candidate, dailyLimit, dateKST, duplicate, radius, evidenceScore, lane } from "./discovery-rules.mjs";
import { collect, firstKakaoPage, matchPermit, lookupHistory } from "./discovery-sources.mjs";
import { inCatalog, InputError } from "./places.mjs";
import { call } from "./runner-api.mjs";

const issued = (row) => !!row.permit && !row.permit.changedOnly;
const score = (row) => Number(issued(row)) + Number(!!row.newOpening);
export function rankCandidates({ raw, licenses }, { office, rows, index }, now) {
  const stats = { input: raw.length, invalid: 0, catalog: 0, repeated: 0 };
  const groups = [];
  for (const input of raw) {
    let valid;
    try {
      valid = candidate({ ...input, permit: input && matchPermit(input, licenses) }, office, now);
    } catch (e) {
      if (!(e instanceof InputError)) throw e;
      stats.invalid++;
      continue;
    }
    const { key, details } = valid;
    const { discovery, name, address, location, category, hint } = details;
    const row = { key, name, address, location, category, hint,
      newOpening: discovery.newOpening, permit: discovery.permit };
    // A hit for ANY provider ID or legacy alias blocks the entire group.
    const listed = inCatalog(index, key, row) || rows.some((r) => duplicate(row, r));
    const group = { listed, items: [{ row, meters: discovery.meters }] };
    for (let i = groups.length - 1; i >= 0; i--) {
      if (!groups[i].items.some((x) => x.row.key === key || duplicate(x.row, row))) continue;
      group.items.push(...groups[i].items);
      group.listed ||= groups[i].listed;
      groups.splice(i, 1);
    }
    groups.push(group);
  }
  const priority = (a, b) => evidenceScore(b.row, now) - evidenceScore(a.row, now) ||
    (b.row.permit?.modified ?? b.row.permit?.date ?? "").localeCompare(a.row.permit?.modified ?? a.row.permit?.date ?? "") ||
    a.meters - b.meters || a.row.key.localeCompare(b.row.key);
  const picks = [];
  for (const group of groups) {
    if (group.listed) stats.catalog += group.items.length;
    else {
      stats.repeated += group.items.length - 1;
      const best = group.items.sort(priority)[0];
      const naver = group.items.find((p) => p.row.key.startsWith("naver:"));
      // Prefer the Naver listing for its owner feed when provider evidence and ID agree.
      if (naver && best.row.key.startsWith("kakao:") && evidenceScore(naver.row, now) === evidenceScore(best.row, now) &&
          naver.row.permit?.id === best.row.permit?.id) picks.push(naver);
      else picks.push(best);
    }
  }
  return { stats, picks: picks.sort(priority).map((p) => p.row) };
}

export async function enqueue(picks, remaining, dryRun, request) {
  const result = { changed: 0, opening: 0, submitted: 0, eligible: 0, queued: 0, exists: 0, invalid: 0, limit: 0,
    naver: 0, permits: 0, both: 0, ordinary: 0 };
  let offset = 0;
  while (remaining > 0 && offset < picks.length) {
    const rows = picks.slice(offset, offset + Math.min(remaining, 4));
    const { results, groups, remaining: left } = await request({ action: "discover", rows, dryRun });
    if (!Array.isArray(results) || results.length !== rows.length || !Number.isInteger(left) || left < 0) {
      throw new Error("Invalid discovery response");
    }
    let accepted = 0;
    for (const [i, status] of results.entries()) {
      const row = rows[i];
      if (status === (dryRun ? "eligible" : "submitted")) {
        result[status]++;
        remaining--;
        if (row.newOpening) result.naver++;
        if (issued(row)) result.permits++;
        if (score(row) === 2) result.both++;
        const kind = groups?.[accepted++] ?? lane(row);
        if (!["ordinary", "changed", "opening"].includes(kind)) throw new Error("Invalid intake group");
        result[kind]++;
      } else if (["queued", "exists", "invalid", "limit"].includes(status)) result[status]++;
      else throw new Error("Unexpected discovery status");
    }
    offset += rows.length;
    remaining = Math.min(remaining, left);
  }
  return { ...result, deferred: picks.length - offset };
}

async function readState() {
  for (let n = 0; ; n++) {
    try {
      const state = await call({ action: "discoveryState" });
      if (![state.today, state.total, state.pending, state.remaining].every((v) => Number.isSafeInteger(v) && v >= 0)) {
        throw new Error("Invalid discovery state");
      }
      return state;
    } catch (err) {
      if (n >= 3) throw err;
      await wait(8000);
    }
  }
}

function report(line, warning = false) {
  console.log((warning ? "::warning::" : "") + "[discover] " + line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, "- " + line + "\n");
}

// Ask the Worker to screen previously reviewed rows before spending map requests.
// This pass never writes. Final intake repeats every check and enforces the real cap.
export async function screen(picks, { catalog, now, remaining, request, inspect, history }) {
  const rows = [];
  const stats = { checked: 0, closed: 0, unknown: 0, failed: 0, prior: 0, changed: 0,
    notices: 0, meals: 0, queued: 0, historyFailed: 0 };
  const target = Math.max(remaining, dailyLimit);
  let offset = 0, histories = 0;
  while (offset < picks.length && rows.length < target && stats.checked < 24 && offset < 100) {
    const batch = picks.slice(offset, offset + Math.min(4, 24 - stats.checked));
    offset += batch.length;
    const { results } = request ? await request({ action: "discover", dryRun: true, preflight: true, rows: batch })
      : { results: batch.map(() => "eligible") };
    if (!Array.isArray(results) || results.length !== batch.length ||
        results.some((s) => !["queued", "exists", "invalid", "eligible"].includes(s))) throw new Error("Invalid preflight");
    for (const [i, pick] of batch.entries()) {
      if (results[i] !== "eligible") { stats.queued++; continue; }
      stats.checked++;
      let detail;
      try { detail = await inspect(pick, now); }
      catch { detail = { lunch: "unknown" }; stats.failed++; }
      if (detail.lunch === "no") { stats.closed++; continue; }
      const row = { ...pick, lunch: detail.lunch, meal: detail.meal, announcement: detail.announcement };
      if (!row.permit && (row.newOpening || row.announcement) && history && histories < 4) {
        histories++;
        try { row.legacy = await history(row, now); } catch { stats.historyFailed++; }
      }
      if (row.lunch === "unknown") stats.unknown++;
      if (row.permit?.changedOnly) stats.changed++;
      if (row.announcement) stats.notices++;
      if (row.meal) stats.meals++;
      if (row.legacy || previousOccupant(row, catalog.rows)) stats.prior++;
      rows.push(row);
    }
  }
  rows.sort((a, b) => Number(lane(a) === "ordinary") - Number(lane(b) === "ordinary") || evidenceScore(b, now) - evidenceScore(a, now) || Number(b.lunch === "yes") - Number(a.lunch === "yes"));
  return { rows, stats, deferred: picks.length - offset };
}

export async function runScan({ catalog, source, now, remaining, dryRun, request, inspect, history, log = report }) {
  for (const r of source.reports) {
    const errors = [...new Set(r.issues)].join(", ");
    log(r.label + " · 요청 성공 " + r.success + "회 · 조회 " + r.records + "건" +
      (errors ? " · " + errors : ""), !!errors);
  }
  if (!source.reports.some((r) => ["네이버", "카카오"].includes(r.label) && r.success > 0 && r.records > 0)) {
    throw new Error("두 지도에서 음식점 정보를 얻지 못해 등록을 중단했습니다.");
  }
  const { stats, picks } = rankCandidates(source, catalog, now);
  log("검색 " + stats.input + "건 · 범위 외 또는 필수 정보 오류 " + stats.invalid +
    "건 · 기존 매장 " + stats.catalog + "건 · 검색 내 중복 " + stats.repeated + "건 · 대조 후보 " + picks.length + "곳");
  let ready = picks, unscreened = 0;
  if (inspect) {
    const screened = await screen(picks, { catalog, now, remaining, request, inspect, history });
    ready = screened.rows;
    unscreened = screened.deferred;
    const s = screened.stats;
    log("상세 확인 " + s.checked + "곳 · 이력 등 사전 제외 " + s.queued + "곳 · 점심 미영업 제외 " + s.closed +
      "곳 · 시간 미확인 " + s.unknown + "곳 · 상세 요청 실패 " + s.failed + "곳", !!s.failed);
    log("인허가 변경 " + s.changed + "곳 · 같은 자리·이전 상호 검토 " + s.prior + "곳 · 사업자 오픈 공지 " +
      s.notices + "곳 · 점심 메뉴 제안 " + s.meals + "곳 · 주소 이력 조회 실패 " + s.historyFailed + "곳", !!s.historyFailed);
    if (dryRun && !remaining) log("접수 한도 소진 · 한도 적용 전 검토 후보 " + ready.length + "곳 · 저장 없음");
  }
  if (!request) {
    log("로컬 미리보기 · 운영 대기 목록 조회 및 저장 생략 · 개업 단서 " + ready.filter((r) => score(r) || r.announcement).length + "곳");
    return;
  }
  const r = await enqueue(ready, remaining, dryRun, request);
  r.deferred += unscreened;
  log("기접수·처리 이력 " + r.queued + "곳 · 배포 목록 중복 " + r.exists + "곳 · 검증 제외 " + r.invalid +
    "곳 · 한도 도달 후 미처리 " + (r.deferred + r.limit) + "곳", !!r.invalid);
  log((dryRun ? "저장 없이 접수 가능 " + r.eligible : "승인 대기 추가 " + r.submitted) + "곳 · 네이버 신규 오픈 " +
    r.naver + "곳 · 최근 인허가 " + r.permits + "곳 · 두 근거 모두 " + r.both + "곳 · 일반 발견 " + r.ordinary + "곳 · 개업 후보 " + r.opening + "곳 · 변경 후보 " + r.changed + "곳");
  return r;
}

export function scanMode(env, args, state) {
  const initial = env.GITHUB_EVENT_NAME === "workflow_run" || args.includes("--initial");
  const dryRun = args.includes("--dry-run") || (env.GITHUB_EVENT_NAME === "workflow_dispatch" && env.DRY_RUN !== "false");
  if (initial && state?.total) return "verify";
  if (dryRun) return "preview";
  return state && !state.remaining ? "preview" : "intake";
}

export function retryNetwork(error, args) {
  return !args.includes("--retry-network") && ["UND_ERR_CONNECT_TIMEOUT", "ETIMEDOUT", "EAI_AGAIN",
    "ECONNRESET", "EHOSTUNREACH", "ENETUNREACH", "REQUEST_TIMEOUT"].includes(error);
}

async function main() {
  const now = Date.now();
  const remote = !!process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  if (!remote && (!process.argv.includes("--dry-run") || process.env.GITHUB_ACTIONS)) throw new Error("GitHub Actions identity required");
  const state = remote ? await readState() : null;
  const action = scanMode(process.env, process.argv, state);
  const dryRun = action === "preview";
  if (state) report("자동 발견 대기 " + state.pending + "곳 · 오늘 추가 가능 " + state.remaining + "곳");
  if (state && !state.remaining) report("접수 한도 도달 · 저장 없이 탐색을 계속합니다.");
  const catalog = catalogIndex();
  report(dateKST(now) + " 한국 시간 · 반경 " + radius + "m · 등록 및 보류 " + catalog.count + "건 대조");
  const key = process.env.KAKAO_REST_API_KEY?.trim();
  const http = new MapHttp(16000);
  const firstPage = await firstKakaoPage(catalog.office, key, http);
  if (remote && process.env.GITHUB_OUTPUT && retryNetwork(firstPage.error, process.argv)) {
    appendFileSync(process.env.GITHUB_OUTPUT, "retry_network=true\n");
    return report("카카오 " + firstPage.error + " · 접수 전 새 실행 환경에서 한 번 재시도합니다.", true);
  }
  if (action === "verify") {
    report("배포 후 읽기 전용 확인 · 자동 접수 누계 " + state.total + "곳 · 자동 발견 승인 대기 " + state.pending + "곳");
    if (firstPage.error) return report("카카오 연결 확인 실패 · " + firstPage.error, true);
    const { stats, picks } = rankCandidates({ raw: firstPage.rows, licenses: [] }, catalog, now);
    return report("카카오 FD6 조회 " + stats.input + "건 · 기존 매장 " + stats.catalog +
      "건 · 저장소 대조 후 후보 " + picks.length + "곳 · 대기 목록 변경 없음", !stats.input);
  }
  const source = await collect({ office: catalog.office, now, key, firstPage, http });
  const result = await runScan({ catalog, source, now, remaining: state?.remaining ?? dailyLimit,
    dryRun, request: remote ? call : undefined, inspect: (row) => inspectPlace(http, row, now), history: lookupHistory });
  if (state) {
    const after = await readState();
    report("자동 접수 누계 " + state.total + " → " + after.total + "곳 · 오늘 " + after.today +
      "곳 · 자동 발견 승인 대기 " + after.pending + "곳");
    if (after.total !== state.total + result.submitted) throw new Error("자동 접수 저장 건수 불일치");
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
