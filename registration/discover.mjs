import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { catalogIndex } from "./catalog-index.mjs";
import { candidate, dailyLimit, dateKST, duplicate, radius } from "./discovery-rules.mjs";
import { collect, firstKakaoPage, matchPermit } from "./discovery-sources.mjs";
import { inCatalog, InputError } from "./places.mjs";
import { call } from "./runner-api.mjs";

const score = (row) => Number(!!row.permit) + Number(!!row.newOpening);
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
  const priority = (a, b) => score(b.row) - score(a.row) ||
    (b.row.permit?.date ?? "").localeCompare(a.row.permit?.date ?? "") ||
    a.meters - b.meters || a.row.key.localeCompare(b.row.key);
  const picks = [];
  for (const group of groups) {
    if (group.listed) stats.catalog += group.items.length;
    else {
      stats.repeated += group.items.length - 1;
      picks.push(group.items.sort(priority)[0]);
    }
  }
  return { stats, picks: picks.sort(priority).map((p) => p.row) };
}

export async function enqueue(picks, remaining, dryRun, request) {
  const result = { submitted: 0, eligible: 0, queued: 0, exists: 0, invalid: 0, limit: 0,
    naver: 0, permits: 0, both: 0, ordinary: 0 };
  let offset = 0;
  while (remaining > 0 && offset < picks.length) {
    const rows = picks.slice(offset, offset + Math.min(remaining, 4));
    const { results, remaining: left } = await request({ action: "discover", rows, dryRun });
    if (!Array.isArray(results) || results.length !== rows.length || !Number.isInteger(left) || left < 0) {
      throw new Error("Invalid discovery response");
    }
    for (const [i, status] of results.entries()) {
      const row = rows[i];
      if (status === (dryRun ? "eligible" : "submitted")) {
        result[status]++;
        remaining--;
        if (row.newOpening) result.naver++;
        if (row.permit) result.permits++;
        if (score(row) === 2) result.both++;
        if (!score(row)) result.ordinary++;
      } else if (["queued", "exists", "invalid", "limit"].includes(status)) result[status]++;
      else throw new Error("Unexpected discovery status");
    }
    offset += rows.length;
    remaining = result.limit ? 0 : Math.min(remaining, left);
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

export async function runScan({ catalog, source, now, remaining, dryRun, request, log = report }) {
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
  if (!request) {
    log("로컬 미리보기 · 운영 대기 목록 조회 및 저장 생략 · 개업 단서 " + picks.filter(score).length + "곳");
    return;
  }
  const r = await enqueue(picks, remaining, dryRun, request);
  log("기접수·처리 이력 " + r.queued + "곳 · 배포 목록 중복 " + r.exists + "곳 · 검증 제외 " + r.invalid +
    "곳 · 한도 도달 후 미처리 " + (r.deferred + r.limit) + "곳", !!r.invalid);
  log((dryRun ? "저장 없이 접수 가능 " + r.eligible : "승인 대기 추가 " + r.submitted) + "곳 · 네이버 신규 오픈 " +
    r.naver + "곳 · 최근 인허가 " + r.permits + "곳 · 두 근거 모두 " + r.both + "곳 · 일반 발견 " + r.ordinary + "곳");
  return r;
}

export function scanMode(env, args, state) {
  const initial = env.GITHUB_EVENT_NAME === "workflow_run" || args.includes("--initial");
  const dryRun = args.includes("--dry-run") || (env.GITHUB_EVENT_NAME === "workflow_dispatch" && env.DRY_RUN !== "false");
  if (initial && state?.total) return "verify";
  if (dryRun) return "preview";
  return state && !state.remaining ? "full" : "intake";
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
  if (action === "full") return report("자동 접수 한도 도달 · 오늘 " + state.today + "곳 · 자동 발견 승인 대기 " + state.pending + "곳", true);
  const catalog = catalogIndex();
  report(dateKST(now) + " 한국 시간 · 반경 " + radius + "m · 등록 및 보류 " + catalog.count + "건 대조");
  const key = process.env.KAKAO_REST_API_KEY?.trim();
  const firstPage = await firstKakaoPage(catalog.office, key);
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
  const source = await collect({ office: catalog.office, now, key, firstPage });
  const result = await runScan({ catalog, source, now, remaining: state?.remaining ?? dailyLimit,
    dryRun, request: remote ? call : undefined });
  if (state) {
    const after = await readState();
    report("자동 접수 누계 " + state.total + " → " + after.total + "곳 · 오늘 " + after.today +
      "곳 · 자동 발견 승인 대기 " + after.pending + "곳");
    if (after.total !== state.total + result.submitted) throw new Error("자동 접수 저장 건수 불일치");
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
