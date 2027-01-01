"use client";

import { useEffect, useState } from "react";
import { ArrowLeft, Check, ExternalLink, Link2, LoaderCircle, Send } from "lucide-react";
import { Badge, Button, LinkButton, PageHeader, SegmentedControl, Tag } from "@/components/ds";
import { type Check as Result, problem, repeated, send, splitLinks } from "@/lib/submission";
import { Review } from "./review";

const label = {
  checking: "확인 대기", submitted: "승인 대기", ready: "등록 가능", invalid: "주소 오류",
  repeated: "입력 중복", queued: "접수 이력 있음", exists: "이미 등록됨", error: "확인 필요",
};
const max = 20;

export default function AddPlace() {
  const [input, setInput] = useState("");
  const [view, setView] = useState<"submit" | "review" | "approved">("submit");
  const [results, setResults] = useState<Result[]>([]);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const sync = () => setView(window.location.hash === "#approved" ? "approved" : window.location.hash === "#review" ? "review" : "submit");
    const frame = window.requestAnimationFrame(sync);
    window.addEventListener("hashchange", sync);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("hashchange", sync);
    };
  }, []);
  const links = splitLinks(input);
  const count = results.filter((r) => r.status === "ready" && r.selected).length;
  const total = results.filter((r) => r.status === "ready").length;
  const submitted = results.filter((r) => r.status === "submitted").length;

  async function inspect() {
    if (busy || !links.length || links.length > max) return;
    setNotice("");
    const rows: Result[] = links.map((link) => ({ link, status: "checking" }));
    setResults(rows.slice());
    for (const [i, link] of links.entries()) {
      setBusy("링크 확인 중 " + (i + 1) + " / " + links.length);
      if (!/^https:\/\//i.test(link)) {
        rows[i] = { link, status: "invalid", reason: "https로 시작하는 매장 링크를 붙여넣어 주세요." };
      } else if (links.indexOf(link) !== i) {
        rows[i] = { link, status: "repeated", reason: (links.indexOf(link) + 1) + "번과 같은 주소입니다." };
      } else {
        try {
          const result = await send<Result>({ action: "inspect", link });
          const found = rows.findIndex((r, j) => j < i && repeated(r, result));
          rows[i] = found >= 0
            ? { ...result, link, status: "repeated", reason: (found + 1) + "번과 같은 매장입니다." }
            : { ...result, link, selected: result.status === "ready" };
        } catch (e) { rows[i] = { link, status: "error", reason: problem(e) }; }
      }
      setResults(rows.slice());
    }
    setBusy("");
  }

  async function submit() {
    const rows = results.slice();
    let done = 0;
    if (busy || !count) return;
    setNotice("");
    for (const [i, row] of rows.entries()) {
      if (row.status !== "ready" || !row.selected) continue;
      setBusy("등록 요청 중 " + (++done) + " / " + count);
      try {
        const saved = await send<Result>({ action: "submit", link: row.url });
        rows[i] = { ...saved, link: row.link };
      } catch (e) {
        rows[i] = { ...row, reason: problem(e) };
      }
      setResults(rows.slice());
    }
    const success = rows.filter((r) => r.status === "submitted").length - submitted;
    setNotice(success + "건을 접수했습니다. " + (success < count ? "나머지 항목의 상태를 확인해 주세요." : "승인 후 목록에 표시됩니다."));
    setBusy("");
  }

  return (
    <main className="mx-auto flex w-full max-w-content flex-col gap-stack-xl px-inline-lg py-stack-xl sm:px-inline-xxl">
      <nav className="flex flex-wrap items-center justify-between gap-group-sm" aria-label="맛집 관리">
        <LinkButton target="_self" href={(process.env.NEXT_PUBLIC_BASE_PATH ?? "") + "/"} variant="ghost">
          <ArrowLeft aria-hidden className="size-size-icon-sm" /> 맛집 목록
        </LinkButton>
        <SegmentedControl label="등록 메뉴" value={view==="approved" ? "review" : view}
          options={[{ value: "submit", label: "맛집 등록" }, { value: "review", label: "관리자 승인" }]}
          onChange={(v) => {
            if (busy) return;
            setView(v);
            window.history.replaceState(null, "", v === "review" ? "#review" : window.location.pathname);
          }} />
      </nav>
      {view !== "submit" ? <Review key={view} initialStatus={view==="approved" ? "approved" : "pending"} /> : <>
        <PageHeader title="지도 링크로 맛집 등록" description="네이버지도나 카카오맵에서 공유한 매장 링크를 붙여넣어 주세요." />
        <section className="flex flex-col gap-stack-lg rounded-sm border border-border-default bg-surface-default p-inline-lg sm:p-inline-xxl">
          <label className="flex min-w-0 flex-col gap-group-sm" htmlFor="map-links">
            <span className="flex items-center justify-between gap-group-sm">
              <span className="inline-flex items-center gap-group-sm typography-headline-sm">
                <Link2 aria-hidden className="size-size-icon-md" /> 매장 링크
              </span>
              <Tag color={links.length > max ? "red" : "brand"}>{links.length} / {max}건</Tag>
            </span>
            <textarea id="map-links" rows={5} autoComplete="off" spellCheck={false} disabled={!!busy}
              className="w-full resize-y rounded-xs border border-border-default bg-surface-subtle px-inline-md py-stack-md text-text-primary outline-none typography-body-md-regular placeholder:text-text-tertiary focus:border-border-primary-default"
              placeholder={"링크 1개 또는 여러 개를 한 줄에 하나씩 입력하세요.\nhttps://naver.me/…\nhttps://place.map.kakao.com/…"}
              value={input} onChange={(e) => { setInput(e.target.value); setResults([]); setNotice(""); }} />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-group-md">
            <p className="text-text-tertiary typography-body-sm-regular">
              {links.length > max ? "한 번에 20개까지 확인할 수 있습니다." : "회사 근처와 전국 목록, 기존 접수 내역을 함께 확인합니다."}
            </p>
            <div className="flex flex-wrap gap-group-sm">
              <Button disabled={!!busy || !input} size="md" onClick={() => { setInput(""); setResults([]); setNotice(""); }}>비우기</Button>
              <Button disabled={!!busy || !links.length || links.length > max} size="md" variant="primary" onClick={inspect}>
                {busy && <LoaderCircle className="size-size-icon-sm animate-spin" aria-hidden />} {busy || "중복 확인"}
              </Button>
            </div>
          </div>
        </section>
        {results.length > 0 && <section className="flex flex-col gap-stack-md" aria-label="확인 결과">
          <div className="flex flex-wrap items-center justify-between gap-group-sm">
            <h2 className="typography-headline-md">확인 결과 · {results.length}건</h2>
            {total > 0 && <Button disabled={!!busy} variant="ghost" onClick={() =>
              setResults(results.map((r) => r.status === "ready" ? { ...r, selected: count !== total } : r))}>
              {count === total ? "선택 해제" : "등록 가능 전체 선택"}</Button>}
          </div>
          <ol className="divide-y divide-border-default overflow-hidden rounded-sm border border-border-default bg-surface-default">
            {results.map((r, i) => (
              <li key={i} className="flex min-w-0 flex-wrap items-center gap-group-md px-inline-lg py-stack-lg">
                {r.status === "ready" ? <input type="checkbox" aria-label={(i + 1) + "번 등록 선택"} checked={!!r.selected} disabled={!!busy}
                  className="size-size-icon-md cursor-pointer" onChange={() => setResults(results.map((v, j) =>
                    j === i ? { ...v, selected: !v.selected } : v))} /> : <span className="text-text-tertiary typography-label-sm-medium">{i + 1}</span>}
                <div className="flex min-w-0 flex-1 flex-col gap-group-xs">
                  <span className="break-words typography-body-md-medium">{r.name || r.details?.name || r.key || "링크 " + (i + 1)}</span>
                  <span className="truncate text-text-tertiary typography-body-sm-regular">{r.details?.address || r.url || r.link}</span>
                  {r.url && <a className="inline-flex w-fit items-center gap-group-xs text-text-brand-default typography-label-sm-medium"
                    href={r.url} target="_blank" rel="noreferrer">{r.key?.startsWith("naver:") ? "네이버지도" : "카카오맵"}
                    <ExternalLink aria-hidden className="size-size-icon-xs" /></a>}
                  {r.status === "ready" && !r.details?.name && <span className="text-text-warning-default typography-body-sm-regular">상세정보는 관리자가 확인합니다.</span>}
                  {r.reason && <span className="text-text-danger-default typography-body-sm-regular">{r.reason}</span>}
                </div>
                <Badge status={r.status === "submitted" || r.status === "ready" ? "success" :
                  r.status === "error" || r.status === "invalid" ? "error" : "default"}>
                  {label[r.status]}{r.status === "submitted" ? " #" + r.id : ""}
                </Badge>
              </li>
            ))}
          </ol>
          <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-group-sm rounded-sm border border-border-default bg-surface-default px-inline-lg py-stack-md shadow-default-sm">
            <span role="status" className="inline-flex items-center gap-group-sm typography-body-sm-regular">
              {submitted > 0 && <Check aria-hidden className="size-size-icon-sm text-text-success-default" />}
              {busy || notice || "선택한 매장만 관리자에게 전달됩니다."}
            </span>
            {total > 0 && <Button variant="primary" size="md" onClick={submit} disabled={!count || !!busy}>
              <Send aria-hidden className="size-size-icon-sm" /> {count}건 등록 요청
            </Button>}
          </div>
        </section>}
      </>}
    </main>
  );
}
