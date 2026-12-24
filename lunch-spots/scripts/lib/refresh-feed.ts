import { isDeepStrictEqual } from "node:util";
import { enrichmentHealth } from "./enrich-health.ts";
import { MapError } from "./map-http.ts";

export type Result = {
  label: string;
  total: number;
  ok: number;
  missed: number;
  failed: number;
  notFound: number;
  skipped: number;
  changed: number;
  accepted: boolean;
  percent: string;
};

// A batch only owns the fields it looks up. Apply its changes after a separate
// quality check so a failed host cannot overwrite good data or veto other hosts.
export async function runFeed<T extends { name: string }>(
  label: string,
  targets: T[],
  update: (draft: T) => Promise<string | undefined>,
): Promise<Result> {
  const staged: { row: T; draft: T }[] = [];
  const total = targets.length;
  let ok = 0, missed = 0, failed = 0, skipped = 0, notFound = 0, consecutive = 0;
  console.log("[" + label + "] 대상 " + total + "건");
  for (const [i, row] of targets.entries()) {
    const start = Date.now();
    const name = row.name.replace(/[\x00-\x1f]/g, " ").slice(0, 90);
    const draft = structuredClone(row);
    let status: string;
    try {
      if (consecutive >= 3) {
        skipped++;
        status = "건너뜀 · 항목 연속 실패";
      } else {
        const message = await update(draft);
        consecutive = 0;
        if (message === undefined) {
          missed++;
          status = "미확인 · 기존 값 유지";
        } else {
          ok++;
          const changed = !isDeepStrictEqual(row, draft);
          if (changed) staged.push({ row, draft });
          status = "성공 · " + message + (changed ? " · 변경 후보" : " · 동일");
        }
      }
    } catch (err) {
      if (err instanceof MapError && err.code === "SKIPPED") {
        skipped++;
        status = "건너뜀 · 해당 호스트 요청 중단";
      } else if (err instanceof MapError && err.operation === "rating" && err.code === "HTTP_404") {
        // The panel endpoint is per place. One removed panel must not discard other scores.
        notFound++;
        missed++;
        consecutive = 0;
        status = "평점 패널 HTTP_404 · 지도 ID 검토 필요 · 기존 값 유지";
      } else {
        failed++;
        consecutive++;
        if (consecutive === 3) console.warn("::warning::" + label + " 연속 3건 실패 · 남은 조회 중단");
        // Third-party response fragments and nested fetch messages can contain credentials.
        status = "실패 · " + (err instanceof MapError ? err.message :
          err instanceof SyntaxError ? "INVALID_JSON" : "INVALID_DATA");
      }
    }
    console.log("[" + label + " " + (i + 1) + "/" + total + "] " + name + " · " + status +
      " · " + (Date.now() - start) + "ms | 성공 " + ok + " 미확인 " + missed + " 실패 " + failed + " 건너뜀 " + skipped);
  }

  const health = enrichmentHealth(total - skipped, failed);
  const accepted = health.level !== "error" && skipped === 0 && !(notFound && !ok);
  if (notFound) console.warn("::warning::평점 패널 HTTP 404 " + notFound + "건 · 기존 평점 유지 · 지도 ID 검토 필요");
  if (accepted) {
    for (const { row, draft } of staged) Object.assign(row, draft);
  }
  if (failed || skipped) {
    console.warn("::warning::" + label + " 실패 " + failed + "/" + (total - skipped) +
      "건 (" + health.percent + "%) · 건너뜀 " + skipped + "건 · " +
      (accepted ? "성공 건만 반영" : "이 항목의 변경 보류"));
  }
  return { label, total, ok, missed, failed, skipped, notFound, changed: accepted ? staged.length : 0,
    accepted, percent: health.percent };
}

export function outcome(results: Result[]) {
  const broken = results.some((r) => !r.accepted);
  const usable = results.some((r) => r.accepted && r.ok > 0);
  if (broken && !usable) return "failed";
  return results.some((r) => !r.accepted || r.failed || r.skipped) ? "partial" : "ok";
}

export function report(results: Result[]) {
  return [
    "| 갱신 항목 | 대상 | 성공 | 미확인 | 실패 | 건너뜀 | 실패율 | 변경 | 판정 |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
    ...results.map((r) => "| " + [r.label, r.total, r.ok, r.missed, r.failed, r.skipped,
      r.skipped === r.total ? "—" : r.percent + "%", r.changed,
      !r.total ? "대상 없음" : !r.accepted ? "반영 보류" : r.failed ? "일부 성공" : "정상"].join(" | ") + " |"),
    "",
    ...results.filter((r) => r.notFound).map((r) =>
      "- 평점 패널 HTTP 404 " + r.notFound + "건은 미확인에 포함됩니다. 기존 평점을 유지하고 해당 매장 ID를 검토합니다."),
    "항목별로 실제 조회한 건 중 오류 비율이 5%를 초과하거나 중단으로 건너뛴 건이 있으면 해당 항목의 변경을 보류합니다.",
    "같은 매장이 여러 항목에 포함될 수 있습니다. 미확인은 검색 결과나 확인할 정보가 없는 경우입니다.",
  ];
}
