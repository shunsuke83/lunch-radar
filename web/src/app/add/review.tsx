"use client";

import { useEffect, useState } from "react";
import { Check, Copy, ExternalLink, RotateCw } from "lucide-react";
import { Button, EmptyState, FilterSelect, LinkButton, PageHeader, Tag } from "@/components/ds";
import { CATEGORY_GROUPS } from "@/lib/catalog";
import { type Details, problem, send, workflow } from "@/lib/submission";

const titles = { pending: "승인 대기", approved: "게시 대기", conflict: "재검토", rejected: "반려", published: "저장소 반영" };
const sources = { all: "전체", manual: "지도 링크 신청", auto: "주변 자동 발견", opening: "신규 오픈 · 최근 인허가", changed: "이전 상호 · 인허가 변경" };
type Source = keyof typeof sources;
type Status = keyof typeof titles;
type Row = {
  key: string; url: string; id: number; status: Status; changed: number; created: number;
  note: string; details: Details;
};
type Page = { rows: Row[]; counts: Partial<Record<Status, number>>; more: boolean };
const field = "min-w-0 w-full rounded-xs border border-border-default bg-surface-subtle px-inline-md py-stack-sm typography-body-md-regular focus:border-border-primary-default";
const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (n) => n.toString(16).padStart(2, "0")).join("");
const session = "lunch-radar:review:v1";

export function Review() {
  const [token, setToken] = useState("");
  const [code, setCode] = useState("");
  const [status, setStatus] = useState<Status>("pending");
  const [source, setSource] = useState<Source>("all");
  const [page, setPage] = useState<Page>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [copied, setCopied] = useState(false);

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
      void load("pending", active);
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  async function load(state: Status, secret: string, filter: Source = "all", before?: number, notice = "") {
    setBusy(true);
    setMessage("");
    try {
      const data = await send<Page>({ action: "list", status: state, before, source: filter }, secret);
      window.sessionStorage.setItem(session, secret);
      setCode("");
      setPage((old) => old && before ? { ...data, rows: [...old.rows, ...data.rows] } : data);
      setStatus(state);
      setSource(filter);
      setMessage(notice);
    } catch (error) {
      setMessage(problem(error));
      setPage(undefined);
      window.sessionStorage.removeItem(session);
    } finally { setBusy(false); }
  }

  async function logout() {
    try { await send({ action: "logout" }, token); }
    catch { setMessage("서버와 연결되지 않아 이 탭에서만 로그아웃했습니다. 서버 연결은 1시간 뒤 만료됩니다."); }
    window.sessionStorage.removeItem(session);
    setToken("");
    setCode("");
    setPage(undefined);
  }

  return <>
    <PageHeader title="관리자 승인" description="원본 지도에서 지점과 정보를 확인한 후 회사 근처 또는 전국 목록에 추가하세요." />
    <section className="flex flex-col gap-stack-lg rounded-sm border border-border-default bg-surface-default p-inline-lg sm:p-inline-xxl">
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
            <Button size="md" variant="primary" disabled={busy} onClick={() => load("pending", token)}>연결 확인</Button>
          </div>
        </>}
      </> : <>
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
        <div className="flex flex-wrap items-center justify-between gap-group-sm rounded-xs bg-surface-subtle p-inline-md">
          <p className="text-text-secondary typography-body-sm-regular">
            승인 건은 정기 갱신 후 게시합니다. 지금 게시하려면 GitHub Actions에서 코드를 비워 두고 main으로 실행하세요.
          </p>
          <LinkButton href={workflow}>게시 작업 열기 <ExternalLink aria-hidden className="size-size-icon-sm" /></LinkButton>
        </div>
      </>}
      <p role="status" className="break-words text-text-secondary typography-body-md-medium">{busy ? "요청을 확인하고 있습니다…" : message}</p>
      {page && !page.rows.length && <EmptyState type="noResult" title={titles[status] + " 매장이 없습니다."} />}
      {page?.rows.map((row) => <article key={row.id} className="flex min-w-0 flex-col gap-stack-md border-t border-border-default py-stack-lg">
        <div className="flex flex-wrap items-center justify-between gap-group-sm">
          <h2 className="break-all typography-headline-sm">#{row.id} · {row.details.name || row.key}</h2>
          <div className="flex items-center gap-group-sm">
            <Tag color="brand">{row.key.split(":")[0] === "naver" ? "네이버" : "카카오"}</Tag>
            <LinkButton href={row.url}>지도 원본 <ExternalLink aria-hidden className="size-size-icon-sm" /></LinkButton>
          </div>
        </div>
        <p className="text-text-tertiary typography-body-sm-regular">
          {new Date(row.created).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })} · {row.key}
          {row.details.hint && " · " + row.details.hint} {row.note}
        </p>
        {row.details.discovery && <DiscoveryInfo info={row.details.discovery} placeKey={row.key} />}
        {status === "pending" || status === "conflict"
          ? <Decision row={row} busy={busy} decide={async (action, details, note) => {
              setBusy(true);
              try {
                await send({ action, id: row.id, changed: row.changed, details, note }, token);
                await load(status, token, source, undefined, "#" + row.id + (action === "approve" ? " 승인 완료 · 게시 대기" : " 반려 완료"));
              } catch (e) { setBusy(false); throw e; }
            }} />
          : <span className="text-text-secondary typography-body-md-regular">{row.details.address} {row.details.category}
            {row.details.scope && (row.details.scope === "office" ? " · 회사 근처" : " · 전국")}</span>}
      </article>)}
      {page?.more && <Button size="md" disabled={busy}
        onClick={() => load(status, token, source, page.rows[page.rows.length - 1].id)}>더 보기</Button>}
    </section>
  </>;
}

function DiscoveryInfo({ info, placeKey }: { info: NonNullable<Details["discovery"]>; placeKey: string }) {
  const { permit, previous, legacy, announcement } = info;
  const reasons = { permit: "같은 인허가 번호", unit: "같은 호실", floor: "같은 건물·층" };
  return <div className="flex flex-col gap-stack-sm rounded-xs bg-surface-subtle p-inline-md typography-body-sm-regular">
    <div className="flex flex-wrap items-center gap-group-sm">
      <Tag>주변 자동 발견</Tag>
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

function Decision({ row, busy, decide }: { row: Row; busy: boolean;
  decide: (action: "approve" | "reject", details?: Details, note?: string) => Promise<void> }) {
  const d = row.details;
  const [category, setCategory] = useState(d.category || "");
  const [scope, setScope] = useState<"region" | "office">(d.scope || "region");
  const [error, setError] = useState("");
  const [check, setCheck] = useState(false);
  const [reviewedEvidence, setReviewedEvidence] = useState(false);
  const evidence = d.discovery;
  const needsReview = Boolean(evidence?.previous || evidence?.legacy || evidence?.permit?.changedOnly || evidence?.lunch === "unknown");
  const fields = [
    ["name", "상호명", d.name], ["address", "주소", d.address],
    ["lat", "위도", d.location?.lat], ["lng", "경도", d.location?.lng],
    ["menuName", "대표 메뉴 (선택)", d.menuName], ["price", "가격 · 원 (선택)", d.price],
  ] as const;
  return <form className="flex flex-col gap-stack-md" onSubmit={async (event) => {
    event.preventDefault();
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
        await decide("approve", { ...(needsReview ? { reviewedEvidence } : {}), name: text("name"), address: text("address"), category, scope,
          menuName: text("menuName"), ...(text("price") ? { price: Number(text("price").replaceAll(",", "")) } : {}),
          location: { lat: Number(text("lat")), lng: Number(text("lng")) } });
      }
    } catch (e) { setError(problem(e)); }
  }}>
    <div className="grid gap-group-md sm:grid-cols-2">
      {fields.map(([key, title, value]) => <label key={key} className="flex min-w-0 flex-col gap-group-xs typography-body-sm-regular">
        {title}
        <input className={field} name={key} defaultValue={value} required={key !== "menuName" && key !== "price"}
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
      <input className={field + " flex-1"} maxLength={120} name="note" aria-label="반려 사유" placeholder="반려 사유 (선택)" />
      <Button type="submit" value="reject" formNoValidate disabled={busy}>반려</Button>
      <Button type="submit" value="approve" disabled={busy || !check || !category || (needsReview && !reviewedEvidence)} variant="primary">
        <Check aria-hidden className="size-size-icon-sm" /> 승인
      </Button>
    </div>
  </form>;
}
