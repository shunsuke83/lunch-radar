"use client";

import { Fragment, useEffect, useState } from "react";
import { Check, Copy, ExternalLink, RotateCw } from "lucide-react";
import { Button, EmptyState, FilterSelect, LinkButton, PageHeader, SearchField, Tag } from "@/components/ds";
import { CATEGORY_GROUPS } from "@/lib/catalog";
import { Report, AdviceDetail } from "../admin/report";
import { otherMap, type NoteUpdate } from "@/lib/review-notes";
import { type Advice, type Details, problem, send, workflow } from "@/lib/submission";

const titles = { pending: "승인 대기", held: "보류", archived: "장기 보관", approved: "게시 대기", conflict: "재검토", rejected: "반려", published: "저장소 반영" };
const sources = { all: "전체", manual: "지도 링크 신청", auto: "주변 자동 발견", opening: "신규 개업 후보", changed: "이전 상호 · 인허가 변경", ordinary: "일반 발견" };
type Source = keyof typeof sources;
type Status = keyof typeof titles;
export type Row = {
  key: string; url: string; id: number; status: Status; changed: number; created: number;
  note: string; details: Details; needsReview: boolean;
  assessment: { kind: Source; grade: string; score: number; parts: number[]; ready: boolean; canRegister: boolean;
    blockers: string[]; lunch: keyof typeof meals; opened?: string;
    suggestion?: Pick<Advice,"verdict"|"reason">; reviewExpired?: boolean };
};
type Page = { rows: Row[]; counts: Partial<Record<Status, number>>; more: boolean; reviewBudgetWon?: number };
const field = "min-w-0 w-full rounded-xs border border-border-default bg-surface-subtle px-inline-md py-stack-sm typography-body-md-regular focus:border-border-primary-default";
const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (n) => n.toString(16).padStart(2, "0")).join("");
const meals = { yes: "영업", no: "미영업", unknown: "미확인", failed: "조회 실패" };
const order = { rank: "추천 순", walking: "도보 거리순", oldest: "오래된 순", latest: "최근 순" };
const holds = { missing: "정보 부족", duplicate: "중복 의심", opening: "개업 예정" };
const actions: Record<string,string> = { hold: "보류", resume: "보류 해제", approve: "승인", register: "선택 등록", reject: "반려" };
const grades: Record<string,string> = { A: "개업 우선 검토", B: "승인 검토", C: "정보 확인", D: "지점 대조", E: "제외 검토" };
const kst = (at?:number) => at ? new Date(at).toLocaleDateString("sv-SE", { timeZone:"Asia/Seoul" }) : "";
const searchMap = (r:Row) => (r.key.startsWith("naver:") ? "https://map.kakao.com/?q=" : "https://map.naver.com/p/search/") +
  encodeURIComponent([r.details.name, r.details.address].filter(Boolean).join(" "));
const session = "lunch-radar:review:v1";

// Keep the accepted meal visible in the queue and exports even when the
// original verification recorded a different price.
function listedMeal(row: Row, report: boolean) {
  const d = row.details;
  if (report && d.advice) return { menu: d.advice.menu, price: d.advice.price };
  if (["approved","published","conflict"].includes(row.status)) return { menu: d.menuName, price: d.price };
  return { menu: d.verification?.menu || d.menuName, price: d.verification?.price ?? d.price };
}

export function Review({ report = false, initialStatus = "pending" }: { report?: boolean; initialStatus?: "pending"|"approved" }) {
  const [token, setToken] = useState("");
  const [code, setCode] = useState("");
  const [status, setStatus] = useState<Status>("pending");
  const [source, setSource] = useState<Source>("all");
  const [page, setPage] = useState<Page>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [progress, setProgress] = useState("");
  const [copied, setCopied] = useState(false);

  const [sort, setSort] = useState<keyof typeof order>("rank");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<number[]>([]);
  const [expanded, setExpanded] = useState<number>();
  const [reason, setReason] = useState<keyof typeof holds>("missing");
  const [openingDate, setOpeningDate] = useState("");
  const [note, setNote] = useState("");
  const [filter, setFilter] = useState("all");
  const rows = (page?.rows || []).filter(r => {
    const a = r.assessment;
    return (filter === "all" || (filter === "ready" ? a.ready : filter === "unknown" ?
      ["unknown","failed"].includes(a.lunch) : a.grade === filter)) &&
      [r.details.name, r.details.address, r.details.menuName, r.details.verification?.menu, r.id]
        .join(" ").toLowerCase().includes(query.trim().toLowerCase());
  }).sort((a,b) => {
    if (sort === "oldest") return a.id-b.id;
    if (sort === "latest") return b.id-a.id;
    if (sort === "walking") return (a.details.verification?.walk ?? Infinity) - (b.details.verification?.walk ?? Infinity);
    return Number(b.assessment.ready) - Number(a.assessment.ready) ||
      a.assessment.grade.localeCompare(b.assessment.grade) || b.assessment.score-a.assessment.score || a.id-b.id;
  });
  const selected = rows.filter(r => picked.includes(r.id));
  const pending = status === "pending";
  const held = status === "held" || status === "archived";

  async function download(data: Row[] = rows) {
    const { downloadReview } = await import("@/lib/review-export");
    downloadReview([["접수번호","상호","상태","구분","등급","점수","점심 영업","도보 m","도보 분","직선 m","메뉴","가격 원",
      "주소","등록일","개업 추정일","인허가일","확인 사항","대조 대상","마지막 조회","다음 검토","처리 메모","지도 원본",
      "검토 영업시간","검토 의견","사유","대조 지도"],
      ...data.map(r => {
        const d = r.details, v = d.verification, a = r.assessment;
        const meal = listedMeal(r, report);
        const suggestion = r.status==="pending" ? a.suggestion : undefined;
        const reviewLabel = d.advice ? d.advice.verdict+" · "+kst(d.advice.at)+(a.reviewExpired ? " · 기한 경과" : "") :
          suggestion && "자동 제안 · "+suggestion.verdict;
        return [r.id, d.name, titles[r.status], sources[a.kind], a.grade, a.score, meals[a.lunch], v?.walk,
          v?.minutes, d.discovery?.meters, meal.menu,
          meal.price, d.address, kst(r.created),
          a.opened, d.discovery?.permit?.date, a.blockers.join(" · "), v?.duplicate || v?.prior || d.discovery?.previous?.name ||
          d.discovery?.legacy?.name, kst(v?.at), kst(nextCheck(d)), r.note, r.url, d.advice?.hours || v?.hours,
          reviewLabel, d.advice?.reason || suggestion?.reason, otherMap(d.advice?.other ?? v?.peer?.key)];
      })], [12,30,17,27,9,9,15,11,11,11,27,14,50,16,16,16,48,28,16,16,30,65,75,27,70,65]);
  }

  async function annotate(updates: NoteUpdate[]) {
    setBusy(true);
    const failures: string[] = [];
    for (const update of updates) {
      try {
        await send({action:"annotate", ...update}, token);
      } catch(e) {
        failures.push("#"+update.id+" "+problem(e));
        if (problem(e).includes("만료")) break;
      }
    }
    await load(status, token, source, undefined, failures.length ?
      "일부 의견을 저장하지 못했습니다. "+failures.join(" / ") : "검토 의견 "+updates.length+"건 저장 완료 · 승인 상태 유지");
    return !failures.length;
  }

  async function register(items: Row[]) {
    if (busy || !items.length) return;
    setBusy(true);
    const failures: string[] = [];
    let done = 0;
    for (const {id, key, changed, details} of items) {
      setProgress((done + failures.length + 1) + " / " + items.length + "곳 등록 중 · " + details.name);
      try {
        const result = await send<{status:string}>({action:"register", id, key, changed, confirmed:true}, token);
        if (result.status !== "approved") throw new Error("게시 대기 상태를 확인할 수 없습니다.");
        done++;
      } catch(e) {
        failures.push("#" + id + " " + details.name + " · " + problem(e));
        if (problem(e).includes("만료")) break;
      }
    }
    setProgress("");
    const skipped = items.length - done - failures.length;
    await load("pending", token, "all", undefined, done + "곳 등록 승인 · 게시 대기" +
      (failures.length ? " / 실패 " + failures.length + "곳 · " + failures.join(" / ") : "") +
      (skipped ? " / 미처리 " + skipped + "곳" : ""));
  }

  function decision(row: Row) {
    return <Decision key={row.changed} row={row} busy={busy} registrationOnly={report} decide={async (action,details,note)=>{
      setBusy(true);
      try {
        await send({action,id:row.id,changed:row.changed,details,note},token);
        await load(status,token,source,undefined,"#"+row.id+" "+(report ? "등록 승인 · 게시 대기" : actions[action]+" 완료"));
        if (report) window.scrollTo(0, 0);
      } catch(e) {setBusy(false);throw e;}
    }}/>;
  }

  async function load(state: Status, secret: string, filter: Source = "all", before?: number, notice = "", connecting = false) {
    setBusy(true);
    setMessage("");
    try {
      const data = await send<Page>({ action: "list", status: state, before, source: filter }, secret);
      if (data.rows.some(r => !r.assessment)) throw new Error("관리자 화면 업데이트 중입니다. 잠시 후 새로고침해 주세요.");
      window.sessionStorage.setItem(session, secret);
      setCode("");
      setPage((old) => old && before ? { ...data, rows: [...old.rows, ...data.rows] } : data);
      setPicked([]);
      setExpanded(undefined);
      if (!before && !notice) { setQuery(""); setFilter("all"); }
      setStatus(state);
      setSource(filter);
      setMessage(notice);
    } catch (error) {
      const failure = problem(error);
      setMessage(connecting && failure.includes("만료") ? "아직 연결되지 않았습니다. 이 탭을 유지하고 GitHub Actions에서 connect 성공 후 다시 확인하세요." :
        (notice ? "처리 결과를 다시 불러오지 못했습니다. 다시 연결한 뒤 게시 대기를 확인하세요. " : "") + failure);
      setPage(undefined);
      if (problem(error).includes("만료")) window.sessionStorage.removeItem(session);
    } finally { setBusy(false); }
  }

  async function apply(action:"hold"|"resume"|"approve"|"reject") {
    if (!selected.length || busy) return;
    const detail = action === "approve" ? "선택한 모든 매장의 지도 원본에서 지점, 점심 영업, 메뉴와 가격을 확인했으며 표의 정보로 승인합니다." :
      action === "hold" ? holds[reason] + " 항목으로 보류합니다." : action === "reject" ? "반려 후에는 자동으로 다시 접수되지 않습니다." : "승인 대기로 되돌립니다.";
    if (!window.confirm(selected.length + "곳 " + actions[action] + "\n" + detail + "\n" +
      selected.slice(0,6).map(r=>r.details.name || r.key).join(", ") + (selected.length>6 ? " 외" : ""))) return;
    setBusy(true);
    const failures: string[] = [];
    let done = 0;
    for (const r of selected) {
      try {
        await send({action, id:r.id, changed:r.changed, ...(action === "approve" ? {bulk:true,confirmed:true} :
          action === "hold" ? {reason, date:openingDate} : action === "reject" ? {note:note.trim()} : {})}, token);
        done++;
      } catch(e) { failures.push("#" + r.id + " " + problem(e)); }
    }
    setNote("");
    await load(status, token, source, undefined, actions[action] + " " + done + "곳 완료" +
      (failures.length ? " · 실패 " + failures.length + "곳 · " + failures.join(" / ") : ""));
  }

  async function createSession() {
    const secret = hex(crypto.getRandomValues(new Uint8Array(32)).buffer);
    const challenge = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret)));
    setToken(secret);
    setCode(challenge);
    setCopied(false);
    setMessage("");
  }
  useEffect(() => {
    const active = window.sessionStorage.getItem(session);
    if (!active) return;
    const timer = window.setTimeout(() => {
      setToken(active);
      void load(initialStatus, active);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [initialStatus]);

  async function logout() {
    setMessage("");
    try { await send({ action: "logout" }, token); }
    catch { setMessage("서버와 연결되지 않아 이 탭에서만 로그아웃했습니다. 서버 연결은 1시간 뒤 만료됩니다."); }
    window.sessionStorage.removeItem(session);
    setToken("");
    setCode("");
    setPage(undefined);
  }

  return <>
    {report ? <PageHeader title="점심 후보 검토" description="등록할 매장을 체크한 뒤 메뉴와 가격을 확인하세요. 등록을 확정한 매장은 다음 정기 갱신 때 게시됩니다." /> :
      <div className="flex flex-wrap items-center justify-between gap-group-sm">
        <PageHeader title="관리자 승인" description="원본 지도에서 지점과 정보를 확인한 후 회사 근처 또는 전국 목록에 추가하세요." />
        <LinkButton target="_self" href={(process.env.NEXT_PUBLIC_BASE_PATH ?? "")+"/admin/"}>검토 리포트</LinkButton>
      </div>}
    <section className="flex flex-col gap-stack-lg rounded-sm border border-border-default bg-surface-default p-inline-lg sm:p-inline-xxl">
      {(busy || message) && <p role="status" className="break-words text-text-secondary typography-body-md-medium">{busy ? progress || "요청을 확인하고 있습니다…" : message}</p>}
      {!page ? <>
        <h2 className="typography-headline-md">GitHub 저장소 소유자 연결</h2>
        <p className="text-text-secondary typography-body-md-regular">관리자 연결은 이 탭에서 1시간 동안 유효합니다. 다른 사람이 보내 준 코드는 입력하지 마세요.</p>
        {!code ? <Button variant="primary" className="self-start" disabled={busy} size="md"
          onClick={createSession}>연결 코드 만들기</Button> : <>
          <ol className="list-inside list-decimal space-y-stack-sm typography-body-md-regular">
            <li>아래 코드를 복사한 뒤 GitHub Actions를 엽니다.</li>
            <li>Run workflow에서 main을 선택하고 코드 입력란에 붙여넣어 실행합니다.</li>
            <li>connect 작업이 성공하면 이 화면에서 연결 확인을 누르세요.</li>
          </ol>
          <code className="break-all rounded-xs bg-surface-subtle px-inline-md py-stack-sm">{code}</code>
          <div className="flex flex-wrap gap-group-sm">
            <Button size="md" onClick={async () => {
              try { await navigator.clipboard.writeText(code); setCopied(true); }
              catch { setMessage("위 코드를 직접 선택해 복사해 주세요."); }
            }}><Copy aria-hidden className="size-size-icon-sm" />{copied ? "복사 완료" : "코드 복사"}</Button>
            <LinkButton size="md" href={workflow}>GitHub Actions 열기 <ExternalLink aria-hidden className="size-size-icon-sm" /></LinkButton>
            <Button size="md" variant="primary" disabled={busy} onClick={() => load(initialStatus, token, "all", undefined, "", true)}>연결 확인</Button>
          </div>
        </>}
      </> : report ? <Report rows={page.rows} busy={busy} total={page.counts.pending ?? 0}
        refresh={()=>load("pending",token)} logout={logout} save={annotate}
        approved={page.counts.approved ?? 0} register={register} decision={decision} reviewBudgetWon={page.reviewBudgetWon}
        download={data=>void download(data).catch(e=>setMessage(problem(e)))}/> : <>
        <div className="flex flex-wrap items-center justify-between gap-group-sm">
          <div className="flex flex-wrap gap-group-sm">
            {(Object.keys(titles) as Status[]).map((key) => <Button key={key} disabled={busy}
              variant={key === status ? "primary" : "tertiary"} aria-pressed={key === status}
              onClick={() => load(key, token, source)}>{titles[key]} {page.counts[key] ?? 0}</Button>)}
          </div>
          <div className="flex gap-group-xs">
            <Button disabled={busy} onClick={() => load(status, token, source)} aria-label="목록 새로고침">
              <RotateCw className="size-size-icon-sm" aria-hidden />
            </Button>
            <Button disabled={busy} onClick={logout}>로그아웃</Button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-group-sm">
          <FilterSelect label="접수 경로" value={source} onChange={(value: Source) => {
            if (!busy) void load(status, token, value);
          }} options={(Object.keys(sources) as Source[]).map((value) => ({ value, label: sources[value] }))} />
          {source !== "all" && <span className="text-text-secondary typography-body-sm-regular">상태별 건수는 선택한 경로 기준입니다.</span>}
        </div>
        <div className="flex flex-wrap items-center gap-group-sm">
          <SearchField aria-label="매장 검색" placeholder="상호 · 주소 · 메뉴" value={query} className="w-full sm:w-auto sm:flex-1"
            onChange={e => { setQuery(e.target.value); setPicked([]); }} />
          <FilterSelect label="검토" value={filter} onChange={v=>{setFilter(v);setPicked([]);}}
            options={[{value:"all",label:"전체"},{value:"ready",label:"일괄 승인 가능"},{value:"unknown",label:"점심 미확인"},
              ...Object.entries(grades).map(([value,name])=>({value,label:value+" · "+name}))]} />
          <FilterSelect label="정렬" value={sort} onChange={setSort}
            options={Object.entries(order).map(([value,label])=>({value:value as keyof typeof order,label}))}/>
          <Button disabled={busy || !rows.length} onClick={()=>void download().catch(e=>setMessage(problem(e)))}>Excel {rows.length}건</Button>
        </div>
        {status === "approved" && <div className="flex flex-wrap items-center justify-between gap-group-sm rounded-xs bg-surface-subtle p-inline-md">
          <p className="text-text-secondary typography-body-sm-regular">
            매일 00:17과 14:43에 시작하는 정기 갱신 후 승인 건을 게시합니다. 지금 게시하려면 GitHub Actions에서 코드를 비워 두고 main으로 실행하세요.
          </p>
          <LinkButton href={workflow}>게시 작업 열기 <ExternalLink aria-hidden className="size-size-icon-sm" /></LinkButton>
        </div>}
      </>}
      {!report && page && !rows.length && <EmptyState type="noResult" title={titles[status] + " 매장이 없습니다."} />}
      {!report && page && rows.length>0 && <>
        <div className="flex flex-wrap items-center justify-between gap-group-sm">
          <h2 className="typography-headline-sm">{titles[status]} · {rows.length}곳</h2>
          <span className="typography-body-sm-regular text-text-secondary">
            {page.more ? "불러온 목록 기준 · 아래에서 더 보기" : sources[source]} · 점심 영업 {rows.filter(r=>r.assessment.lunch==="yes").length}곳
            {pending && " · 일괄 승인 가능 " + rows.filter(r=>r.assessment.ready).length + "곳"}
          </span>
        </div>
        {(pending || held) && <div className="flex flex-col gap-stack-sm rounded-xs bg-surface-subtle p-inline-md">
          <div className="flex flex-wrap items-center gap-group-sm">
            <label className="inline-flex items-center gap-group-xs typography-label-md-medium">
              <input type="checkbox" aria-label="표시된 매장 모두 선택" disabled={busy} checked={selected.length===rows.length}
                onChange={e=>setPicked(e.target.checked ? rows.map(r=>r.id) : [])}/> 표시된 목록 선택 · {selected.length}곳
            </label>
            {pending ? <>
              <Button disabled={busy || !rows.some(r=>r.assessment.ready)}
                onClick={()=>setPicked(rows.filter(r=>r.assessment.ready).map(r=>r.id))}>승인 가능 항목 선택</Button>
              <Button variant="primary" disabled={busy || !selected.length || selected.some(r=>!r.assessment.ready)}
                onClick={()=>apply("approve")}>선택 승인</Button>
            </> : <Button disabled={busy || !selected.length} onClick={()=>apply("resume")}>보류 해제</Button>}
          </div>
          {pending && selected.length>0 && <div className="flex flex-wrap items-center gap-group-sm">
            <FilterSelect label="보류 사유" value={reason} onChange={setReason}
              options={Object.entries(holds).map(([value,label])=>({value:value as keyof typeof holds,label}))}/>
            {reason==="opening" && <input type="date" className={field} value={openingDate} aria-label="개업 예정일" onChange={e=>setOpeningDate(e.target.value)}/>}
            <Button disabled={busy || (reason==="opening" && !openingDate)} onClick={()=>apply("hold")}>선택 보류</Button>
            <input className={field+" min-w-0 flex-1"} maxLength={120} value={note} aria-label="선택 반려 사유" placeholder="반려 사유 입력"
              onChange={e=>setNote(e.target.value)}/>
            <Button disabled={busy || !note.trim()} onClick={()=>apply("reject")}>선택 반려</Button>
          </div>}
          <p className="typography-body-sm-regular text-text-secondary">{pending ?
            "일괄 승인은 A·B 중 추가 확인이 없는 항목만 가능합니다. 원본 지도를 확인하고, 수정이 필요하면 개별 검토를 이용하세요." :
            "자동 발견 건은 7일 후 또는 개업 예정일에 다시 확인합니다. 장기 보관함에서도 보류를 해제할 수 있습니다."}</p>
        </div>}
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full text-left typography-body-sm-regular">
            <thead className="border-b border-border-default text-text-secondary">
              <tr>{(pending || held) && <th scope="col" className="py-stack-sm">선택</th>}
                <th scope="col" className="px-inline-sm">매장 · 점심</th>
                <th scope="col" className="hidden px-inline-sm md:table-cell">대표 메뉴</th>
                <th scope="col" className="hidden px-inline-sm sm:table-cell">도보</th>
                <th scope="col" className="px-inline-sm">판정</th><th scope="col" className="text-right">검토</th></tr>
            </thead>
            <tbody>{rows.map(row=>{
              const a=row.assessment,d=row.details,v=d.verification,h=d.hold;
              const isOpen=expanded===row.id;
              const {menu,price}=listedMeal(row,false);
              const route=v?.walk ? v.walk+"m"+(v.minutes ? " · "+v.minutes+"분" : "") : "미확인";
              const label=(menu || "메뉴 미확인")+(price ? " · "+price.toLocaleString("ko-KR")+"원" : "");
              return <Fragment key={row.id}>
                <tr className="border-b border-border-default">
                  {(pending || held) && <td className="py-stack-md">
                    <input type="checkbox" aria-label={String(row.id)+"번 선택"} disabled={busy} checked={picked.includes(row.id)}
                      onChange={e=>setPicked(e.target.checked ? [...picked,row.id] : picked.filter(i=>i!==row.id))}/>
                  </td>}
                  <td className="break-words px-inline-sm py-stack-md">
                    <span className="typography-label-md-medium">{d.name || row.key}</span>
                    <p className="text-text-secondary">#{row.id} · {sources[a.kind]} · 점심 {meals[a.lunch]}</p>
                    {h && <p>{holds[h.reason]} · {status==="held" ? "확인 "+kst(nextCheck(d)||h.due) : "장기 보관"}</p>}
                    <p className="md:hidden">{label}</p><p className="sm:hidden">도보 {route}</p>
                  </td>
                  <td className="hidden px-inline-sm md:table-cell">{label}</td>
                  <td className="hidden whitespace-nowrap px-inline-sm sm:table-cell">{route}</td>
                  <td className="px-inline-sm">
                    <Tag color={a.ready?"green":a.grade==="E"?"red":a.grade==="D"?"orange":"gray"}>{a.grade} · {a.score}점</Tag>
                    <p className="hidden text-text-secondary lg:block">{status==="approved" ? "게시 대기" : status==="published" ? "저장소 반영" : a.blockers[0]||grades[a.grade]}</p>
                  </td>
                  <td className="text-right">
                    <div className="flex flex-wrap justify-end gap-group-xs">
                      <LinkButton href={row.url}>지도</LinkButton>
                      <Button aria-expanded={isOpen} disabled={busy} onClick={()=>setExpanded(isOpen?undefined:row.id)}>{isOpen?"닫기":"상세"}</Button>
                    </div>
                  </td>
                </tr>
                {isOpen && <tr><td colSpan={pending || held ? 6:5}>
                  <article className="flex min-w-0 flex-col gap-stack-md border-b border-border-default px-inline-sm py-stack-lg">
                    <h3 className="break-words typography-headline-sm">#{row.id} · {d.name || row.key}</h3>
                    <div className="flex flex-wrap items-center gap-group-sm">
                      <LinkButton href={row.url}>{row.key.startsWith("naver:")?"네이버":"카카오"} 원본</LinkButton>
                      {d.name && <LinkButton href={searchMap(row)}>{row.key.startsWith("naver:")?"카카오":"네이버"} 검색</LinkButton>}
                      <span className="break-words">{d.address} · {d.category || d.hint || "분류 미확인"}</span>
                    </div>
                    <p>접수 {kst(row.created)} · {grades[a.grade]} · {a.score}점</p>
                    <p className="text-text-secondary">{a.parts.map((p,i)=>["점심","도보","가격","메뉴","지점","개업"][i]+" "+p+"/"+[25,20,20,15,10,10][i]).join(" · ")}</p>
                    {a.blockers.length>0 && <p className="text-text-warning-default">{a.blockers.join(" · ")}</p>}
                    {v && <div className="flex flex-col gap-stack-xs">
                      <p>최근 조회 {kst(v.at)} · {({match:"지점 일치",different:"지점 불일치",unknown:"지점 미확인"})[v.identity]} · 점심 {meals[a.lunch]} · 도보 {route}</p>
                      <p>{label}{a.opened && " · 개업 추정일 "+a.opened}</p>
                      {v.duplicate && <p>등록 중복 후보 · {v.duplicate}</p>}
                      {v.prior && <p>같은 장소의 기존 점포 · {v.prior}</p>}
                      {(pending || status==="held") && <p>다음 확인 예정 {kst(nextCheck(d))}</p>}
                    </div>}
                    {d.advice && <AdviceDetail details={d} />}
                    {pending && a.suggestion && <p>자동 제안 · {a.suggestion.verdict} · {a.suggestion.reason}</p>}
                    {v?.hours && <p>지도 영업시간 · {v.hours}</p>}
                    {d.discovery && <DiscoveryInfo info={d.discovery} placeKey={row.key}/>}
                    {row.note && <p>{row.note}</p>}
                    {d.history?.map(e=><p key={e.at}>{kst(e.at)} · {actions[e.action]} {e.note}</p>)}
                    {(pending || status==="conflict") && decision(row)}
                  </article>
                </td></tr>}
              </Fragment>;
            })}</tbody>
          </table>
        </div>
      </>}
      {page?.more && <Button size="md" disabled={busy}
        onClick={() => load(status, token, source, page.rows[page.rows.length - 1].id)}>더 보기</Button>}
    </section>
  </>;
}

function nextCheck(d:Details) {
  if (!d.discovery) return;
  const h=d.hold, v=d.verification;
  return h && (!v || v.at < h.since) ? h.due : v?.next;
}

function DiscoveryInfo({ info, placeKey }: { info: NonNullable<Details["discovery"]>; placeKey: string }) {
  const { permit, previous, legacy, announcement } = info;
  const reasons = { permit: "같은 인허가 번호", unit: "같은 호실", floor: "같은 건물·층" };
  return <div className="flex flex-col gap-stack-sm rounded-xs bg-surface-subtle p-inline-md typography-body-sm-regular">
    <div className="flex flex-wrap items-center gap-group-sm">
      <Tag>접수 당시 기록</Tag>
      {info.newOpening && <Tag color="brand">네이버 신규 오픈</Tag>}
      {permit && !permit.changedOnly && <Tag color="brand">최근 인허가</Tag>}
      {permit?.changedOnly && <Tag color="orange">인허가 변경</Tag>}
      {announcement && <Tag color="brand">사업자 오픈 공지</Tag>}
      {info.lunch === "yes" && <Tag color="green">평일 점심 영업</Tag>}
      {info.lunch === "unknown" && <Tag color="orange">점심시간 미확인</Tag>}
      <span className="text-text-secondary">{info.found} 발견 · 회사에서 직선 {info.meters}m</span>
    </div>
    {permit && <div className="flex flex-wrap items-center gap-group-sm">
      <span className="break-all">{permit.legalName && permit.legalName + " · "}인허가일 {permit.date}
        {permit.modified && " · 변경일 " + permit.modified}{permit.id && " · " + permit.id}</span>
      <span>{permit.changedOnly ? "기존 인허가의 변경입니다. 상호 변경이나 영업 승계 여부를 확인하세요." : "인허가일은 실제 개업일과 다를 수 있습니다."}</span>
      <LinkButton href={"https://data.seoul.go.kr/dataList/" + permit.dataset + "/S/1/datasetView.do"}>
        서울시 인허가 자료 <ExternalLink aria-hidden className="size-size-icon-sm" />
      </LinkButton>
    </div>}
    {announcement && <div className="flex flex-wrap items-center gap-group-sm">
      <span>공지 게시일 {announcement.posted} · {announcement.date ? "공지 기준 개업 추정일 " + announcement.date : "개업일 미확인"}</span>
      <LinkButton href={"https://m.place.naver.com/restaurant/" + placeKey.split(":")[1] + "/feed"}>
        매장 소식 <ExternalLink aria-hidden className="size-size-icon-sm" />
      </LinkButton>
    </div>}
    {previous && <p className="break-all">{reasons[previous.kind]}의 기존 기록 · {previous.name ?? previous.count + "건"}
      {previous.closed ? " (폐업 기록)" : " · 중복 또는 매장 교체 여부를 확인하세요."}</p>}
    {legacy && <p className="break-all">{reasons[legacy.kind]}의 다른 인허가 상호 · {legacy.name} ({legacy.id}) · 실제 이전 상호인지 확인하세요.</p>}
    {info.lunch === "unknown" && <p>평일 11시 30분부터 13시 30분 사이에 식사 가능한지 확인하세요.</p>}
  </div>;
}

function Decision({ row, busy, decide, registrationOnly }: { row: Row; busy: boolean; registrationOnly: boolean;
  decide: (action: "approve" | "reject", details?: Details, note?: string) => Promise<void> }) {
  const d = row.details;
  const [category, setCategory] = useState(d.category || "");
  const [scope, setScope] = useState<"region" | "office">(d.scope || "region");
  const [error, setError] = useState("");
  const [check, setCheck] = useState(false);
  const [reviewedEvidence, setReviewedEvidence] = useState(false);
  const needsReview = row.needsReview;
  const [useReview,setUseReview] = useState(registrationOnly && !!d.advice);
  const reviewed = useReview ? d.advice : undefined;
  const fields = [
    ["name", "상호명", d.name], ["address", "주소", d.address],
    ["lat", "위도", d.location?.lat], ["lng", "경도", d.location?.lng],
    ["menuName", "대표 메뉴 (선택)", reviewed?.menu || d.menuName || d.verification?.menu], ["price", "가격 · 원 (선택)", reviewed?.price || d.price || d.verification?.price],
  ] as const;
  return <form className="flex flex-col gap-stack-md" onSubmit={async (event) => {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const text = (k: string) => String(data.get(k) || "").trim();
    const reject = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "reject";
    setError("");
    try {
      if (reject) {
        if (!window.confirm("이 등록 요청을 반려할까요?")) return;
        await decide("reject", undefined, text("note"));
      } else {
        if (!check) { setError("지도 원본에서 음식점과 지점을 먼저 확인해 주세요."); return; }
        if (needsReview && !reviewedEvidence) { setError("추가 확인 항목을 검토해 주세요."); return; }
        if (registrationOnly && !window.confirm("#" + row.id + " " + text("name") + "\n" + text("address") +
          "\n" + (text("menuName") || "메뉴 미입력") + (text("price") ? " · " + text("price") + "원" : "") +
          "\n이 매장을 등록하고 게시 대기로 옮길까요?")) return;
        await decide("approve", { ...(needsReview ? { reviewedEvidence } : {}), name: text("name"), address: text("address"), category, scope,
          menuName: text("menuName"), ...(text("price") ? { price: Number(text("price").replaceAll(",", "")) } : {}),
          location: { lat: Number(text("lat")), lng: Number(text("lng")) } });
      }
    } catch (e) { setError(problem(e)); }
  }}>
    {d.advice && <label className="flex items-center gap-group-sm typography-body-sm-regular">
      <input type="checkbox" checked={useReview} onChange={e=>setUseReview(e.target.checked)} />
      검토한 메뉴와 가격을 승인 양식에 적용 · {d.advice.menu} {d.advice.price.toLocaleString("ko-KR")}원
    </label>}
    <div className="grid gap-group-md sm:grid-cols-2">
      {fields.map(([key, title, value]) => <label key={key} className="flex min-w-0 flex-col gap-group-xs typography-body-sm-regular">
        {title}
        <input key={key==="menuName" || key==="price" ? String(useReview) : key} className={field} name={key} defaultValue={value} required={key !== "menuName" && key !== "price"}
          inputMode={key === "lat" || key === "lng" ? "decimal" : key === "price" ? "numeric" : "text"} />
      </label>)}
    </div>
    <div className="flex flex-wrap gap-group-sm">
      <FilterSelect label="목록" value={scope} onChange={setScope} options={[{ value: "region", label: "전국" }, { value: "office", label: "회사 근처" }]} />
      <FilterSelect label="종류" value={category} onChange={setCategory}
        options={["", ...CATEGORY_GROUPS].map((v) => ({ value: v, label: v || "선택" }))} />
    </div>
    <label className="flex items-center gap-group-sm typography-body-sm-regular">
      <input type="checkbox" checked={check} onChange={() => setCheck(!check)} />
      지도에서 영업 중인 음식점과 해당 지점을 확인했습니다.
    </label>
    {needsReview && <label className="flex items-center gap-group-sm typography-body-sm-regular">
      <input type="checkbox" checked={reviewedEvidence} onChange={() => setReviewedEvidence(!reviewedEvidence)} />
      점심 영업과 표시된 이전 상호·인허가 단서를 검토하고, 별도 등록할 매장임을 확인했습니다.
    </label>}
    {error && <p role="alert" className="text-text-danger-default typography-body-sm-regular">{error}</p>}
    <div className="flex flex-wrap items-center gap-group-sm">
      {!registrationOnly && <>
        <input className={field + " flex-1"} maxLength={120} name="note" aria-label="반려 사유" placeholder="반려 사유 (선택)" />
        <Button type="submit" value="reject" formNoValidate disabled={busy}>반려</Button>
      </>}
      <Button type="submit" value="approve" disabled={busy || row.assessment.lunch === "no" || !check || !category || (needsReview && !reviewedEvidence)} variant="primary">
        <Check aria-hidden className="size-size-icon-sm" /> {registrationOnly ? "개별 등록" : "승인"}
      </Button>
    </div>
  </form>;
}
