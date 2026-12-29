// Operational state is only used to suppress duplicate work. No catalog content is restored from the cache.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { slotKey } from "./lib/refresh-policy.ts";

const env = process.env;
const state = path.dirname(env.LUNCH_MAP_COOLDOWN!);
const dir = env.LUNCH_RUN_DIR!;
const slots = path.join(state, "completed.json");
const load = (f: string) => JSON.parse(readFileSync(f, "utf8"));
const dump = (f: string, value: unknown) => writeFileSync(f, JSON.stringify(value, null, 2) + "\n");
const read = (file: string) => existsSync(path.join(dir, file)) ? load(path.join(dir, file)) : undefined;
const output = (key: string, value: string) => appendFileSync(env.GITHUB_OUTPUT!, key + "=" + value + "\n");
const completed = existsSync(slots) ? load(slots) : {};
mkdirSync(dir, { recursive: true });
mkdirSync(state, { recursive: true });

if (process.argv[2] === "start") {
  const now = Date.now();
  const slot = env.LUNCH_SLOT!;
  const key = slotKey(now, slot);
  const snapshot = read("start.json");
  const already = slot !== "manual" && !!completed[key];
  const created = Date.parse(env.RUN_CREATED ?? "");
  const local = new Date((created || now) + 9 * 3600_000).toISOString().slice(0, 10);
  const planned = env.GITHUB_EVENT_NAME === "schedule" ?
    Date.parse(local + (slot === "morning" ? "T00:17:00+09:00" : "T14:43:00+09:00")) : NaN;
  const scheduled = planned > created ? planned - 86_400_000 : planned;
  const late = Number.isFinite(scheduled) && Number.isFinite(created) ? Math.round((created - scheduled) / 60000) : null;
  const record = { run: env.GITHUB_RUN_ID, event: env.GITHUB_EVENT_NAME, slot: key, createdAt: env.RUN_CREATED || null,
    scheduledAt: Number.isFinite(scheduled) ? new Date(scheduled).toISOString() : null,
    delayMinutes: late, runnerAt: new Date(now).toISOString(), status: already ? "SKIPPED" : "STARTED" };
  if (snapshot) throw new Error("Run directory must be fresh");
  if (late != null && late >= 30) console.warn("::warning::예약 대비 실행 생성 지연 " + late + "분");
  dump(path.join(dir, "start.json"), record);
  output("skip", String(already));
  output("slot", slot);
  console.log(JSON.stringify(record));
} else if (process.argv[2] === "finish") {
  const start = read("start.json");
  const result = read("recovery.json") ?? read("attempt.json");
  const verified = env.VERIFIED === "success";
  const published = env.COMMIT === "success";
  const requested = env.PAGES === "success" && env.CLOUDFLARE === "success";
  const preview = env.GITHUB_EVENT_NAME === "push";
  const complete = verified && (preview ? env.COMMIT === "skipped" : env.CHANGED === "true" ? published && requested : env.COMMIT === "skipped");
  const finishedAt = new Date().toISOString();
  const record = { ...start, finishedAt, preview, status: complete ? result?.status : "FAILED",
    sourceStatus: result?.status, verification: env.VERIFIED, commit: env.COMMIT, head: env.HEAD_SHA,
    deployRequests: { github: env.PAGES, cloudflare: env.CLOUDFLARE },
    deploymentVerified: false, catalogChanged: published, changes: result?.changes, recovery: result?.attempt === 2 };
  if (complete && start && result && start.slot === result.slot && !start.slot.endsWith("-manual") &&
      ["SUCCESS","PARTIAL"].includes(result.status)) {
    const keep = Object.entries(completed).filter(([, t]) => typeof t === "string" && Date.parse(t) > Date.now() - 3 * 86400_000);
    dump(slots, { ...Object.fromEntries(keep), [start.slot]: finishedAt });
  }
  dump(path.join(dir, "receipt.json"), record);
  console.log(JSON.stringify(record));
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, [
    "### 기존 매장 정보 갱신 결과", "",
    "- 처리 결과 " + record.status + " · 자료 검증 " + record.verification,
    "- 커밋 " + record.head + " · 변경 반영 " + published,
    "- GitHub 배포 요청 " + env.PAGES + " · Cloudflare 배포 요청 " + env.CLOUDFLARE,
    "- 배포 완료는 각 배포 작업의 커밋과 종료 시각으로 확인합니다.", "",
  ].join("\n"));
} else throw new Error("Unknown task");
