"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { RotateCw } from "lucide-react";
import { Button, Chip, EmptyState, FilterSelect, LinkButton, SearchField, Tag } from "@/components/ds";
import { verdicts, type Details } from "@/lib/submission";
import { otherMap, parseNotes, type NoteUpdate } from "@/lib/review-notes";
import type { Row } from "../add/review";

const date = (time:number) => new Date(time).toLocaleDateString("sv-SE",{timeZone:"Asia/Seoul"});
const original = (d: Details) => {
  const price = d.verification?.price ?? d.price;
  return (d.verification?.menu || d.menuName || "메뉴 미확인") + (price ? " · "+price.toLocaleString("ko-KR")+"원" : "");
};
const colors = { "승인 추천":"green", "조건부":"orange", "보류 권고":"red", "중복":"purple", "재확인":"orange", "미검토":"gray" } as const;
const choices = [...verdicts, "재확인", "미검토"] as const;
const version = (row:Row) => row.id + "/" + row.changed;
const verdict = (row:Row) => row.assessment.reviewExpired ? "재확인" :
  row.details.advice?.verdict ?? row.assessment.suggestion?.verdict ?? "미검토";
const priceOf = (row: Row) => row.details.advice?.price ?? row.details.verification?.price ?? row.details.price ?? Infinity;
function meal(d: Details) {
  return d.advice ? d.advice.menu+" · "+d.advice.price.toLocaleString("ko-KR")+"원" : original(d);
}
function OtherLink({place}:{place?:string}) {
  const url = otherMap(place);
  return url ? <LinkButton href={url}>{place?.startsWith("naver:")?"네이버":"카카오"}</LinkButton> : null;
}

export function AdviceDetail({details:d}:{details:Details}) {
  const note = d.advice;
  if (!note) return null;
  return <div className="flex flex-col gap-stack-sm rounded-xs bg-surface-subtle p-inline-md typography-body-sm-regular">
    <div className="flex flex-wrap items-center gap-group-sm">
      <Tag color={colors[note.verdict]}>{note.verdict}</Tag>
      <span>검토일 {date(note.at)} · {meal(d)}</span>
      <OtherLink place={note.other}/>
    </div>
    <p>{note.hours}</p><p>{note.reason}</p>
  </div>;
}

type Props = {
  reviewBudgetWon?: number;
  approved: number; register: (items:Row[])=>Promise<void>; decision: (row:Row)=>ReactNode;
  rows: Row[]; total: number; busy: boolean; logout: ()=>void; refresh: ()=>void;
  download: (rows:Row[])=>void; save: (updates: NoteUpdate[])=>Promise<boolean>;
};
export function Report({rows,total,approved,busy,logout,refresh,download,save,register,decision,reviewBudgetWon}:Props) {
  const [grade,setGrade] = useState(rows.some(r=>r.assessment.grade==="A") ? "A·B" : rows.some(r=>r.assessment.grade==="B") ? "B" : "전체");
  const [chip,setChip] = useState("전체");
  const [sort,setSort] = useState("review");
  const [query,setQuery] = useState("");
  const [draft,setDraft] = useState("");
  const [error,setError] = useState("");
  const [picked,setPicked] = useState<string[]>([]);
  const [confirming,setConfirming] = useState(false);
  const [editing,setEditing] = useState<string>();
  const preview = useRef<HTMLHeadingElement>(null);
  useEffect(()=>{
    if (confirming) {
      preview.current?.focus({preventScroll:true});
      window.scrollTo(0, 0);
    }
  }, [confirming]);
  const graded = rows.filter(row=>grade==="전체" || grade.split("·").includes(row.assessment.grade));
  const visible = graded.filter(row=>{
    const d = row.details;
    return (chip==="전체" || chip===verdict(row)) && [row.id,d.name,d.address,d.menuName,d.verification?.menu,d.advice?.menu,d.advice?.reason,row.assessment.suggestion?.reason]
      .join(" ").replace(/\s/g,"").toLowerCase().includes(query.replace(/\s/g,"").toLowerCase());
  }).sort((a,b)=>{
    const walk = (a.details.verification?.walk ?? Infinity) - (b.details.verification?.walk ?? Infinity);
    if (sort==="walk") return walk || a.id-b.id;
    if (sort==="price") return priceOf(a)-priceOf(b) || walk;
    if (sort==="id") return a.id-b.id;
    return choices.indexOf(verdict(a))-choices.indexOf(verdict(b)) || walk || a.id-b.id;
  });
  const eligible = visible.filter(row=>row.assessment.canRegister);
  const recommended = eligible.filter(row=>verdict(row)==="승인 추천");
  const selected = eligible.filter(row=>picked.includes(version(row)));
  function reset() {
    setPicked([]);
    setEditing(undefined);
    setConfirming(false);
  }
  function edit(row: Row) {
    const d = row.details, a = d.advice;
    setDraft([row.id,d.name,a?.verdict || "",a?.menu || d.verification?.menu || d.menuName,a?.price || d.verification?.price || d.price,
      a?.hours || d.verification?.hours,a?.reason,a?.other ?? d.verification?.peer?.key].join(" | "));
    setError("");
  }
  async function record() {
    setError("");
    try {
      const updates = parseNotes(draft,rows,verdicts);
      if (updates.length && await save(updates)) { reset(); setDraft(""); }
    } catch(e) { setError(e instanceof Error ? e.message : "입력 내용을 확인하세요."); }
  }

  if (confirming && selected.length) return <>
    <h2 className="typography-headline-md" ref={preview} tabIndex={-1}>등록 내용 확인 · {selected.length}곳</h2>
    <p className="typography-body-md-regular">
      원본과 메뉴 또는 가격이 다른 매장은 {selected.filter(r=>meal(r.details)!==original(r.details)).length}곳입니다.
      아래 지점과 점심 메뉴, 가격을 확인해 주세요.
    </p>
    <ul className="min-w-0">
      {selected.map(row=>{
        const d = row.details;
        return <li key={version(row)} className="grid min-w-0 gap-group-sm break-words border-b border-border-default py-stack-md typography-body-sm-regular sm:grid-cols-2">
          <div className="min-w-0">
            <h3 className="typography-label-md-medium">#{row.id} · {d.name}</h3>
            <p className="text-text-secondary">{d.scope==="office" ? "회사 근처" : "전국"} · {d.address}</p>
          </div>
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-group-sm">
            <div className="min-w-0">
              <p className="typography-label-md-medium">{meal(d)}</p>
              {meal(d)!==original(d) && <p className="text-text-secondary">원본 {original(d)}</p>}
            </div>
            <LinkButton href={row.url}>지도</LinkButton>
          </div>
        </li>;
      })}
    </ul>
    <div className="sticky bottom-0 flex flex-wrap items-center justify-between gap-group-sm rounded-sm border border-border-default bg-surface-default p-inline-md shadow-default-sm">
      <span className="text-text-secondary typography-body-sm-regular">확정한 매장만 게시 대기로 옮깁니다. 다음 정기 갱신 후 목록에 표시됩니다.</span>
      <div className="flex flex-wrap gap-group-sm">
        <Button disabled={busy} onClick={()=>setConfirming(false)}>취소</Button>
        <Button variant="primary" disabled={busy} onClick={async ()=>{
          window.scrollTo(0, 0);
          await register(selected);
          reset();
        }}>등록 확정 {selected.length}곳</Button>
      </div>
    </div>
  </>;

  return <>
    <div className="flex flex-wrap items-center justify-between gap-group-sm">
      <h2 className="typography-headline-md">{grade==="전체"?"전체":grade+"등급"} · {graded.length}건</h2>
      <div className="flex flex-wrap items-center gap-group-sm">
        <span className="text-text-secondary typography-body-sm-regular">승인 대기 {total}건{rows.length<total && " · 불러온 "+rows.length+"건 기준"}</span>
        <LinkButton target="_self" href={(process.env.NEXT_PUBLIC_BASE_PATH ?? "")+"/add/#approved"}>게시 대기 {approved}건</LinkButton>
        <Button aria-label="목록 새로고침" disabled={busy} onClick={()=>{reset();refresh();}}><RotateCw aria-hidden className="size-size-icon-sm"/></Button>
        <Button disabled={busy} onClick={logout}>로그아웃</Button>
      </div>
    </div>
    <div className="flex flex-wrap gap-group-sm">
      {["전체",...choices].map(label=><Chip key={label} selected={chip===label} onClick={()=>{reset();setChip(label);}}>
        {label} {label==="전체" ? graded.length : graded.filter(row=>verdict(row)===label).length}
      </Chip>)}
    </div>
    <div className="flex flex-wrap items-center gap-group-sm">
      <SearchField className="w-full sm:w-auto sm:flex-1" aria-label="후보 검색" placeholder="상호 · 메뉴 · 주소 · 검토 사유" value={query}
        onChange={e=>{reset();setQuery(e.target.value);}}/>
      <FilterSelect label="등급" value={grade} onChange={v=>{reset();setGrade(v);setChip("전체");}}
        options={["전체","A·B","A","B","C","D","E"].map(value=>({value,label:value}))}/>
      <FilterSelect label="정렬" value={sort} onChange={setSort}
        options={[{value:"review",label:"추천 순"},{value:"walk",label:"도보 거리순"},{value:"price",label:"가격순"},{value:"id",label:"접수번호순"}]}/>
      <Button disabled={busy || !visible.length} onClick={()=>download(visible)}>Excel {visible.length}건</Button>
    </div>
    <p className="typography-body-sm-regular text-text-secondary">
      자동 추천은 두 지도에서 지점·점심 메뉴·가격이 일치하고 회사에서 도보 편도 10분 이내인 매장이 대상입니다.
      {reviewBudgetWon != null && " 한 끼 가격은 "+reviewBudgetWon.toLocaleString("ko-KR")+"원 이하입니다."} 저장한 검토 의견이 우선하며 7일 후에는 재확인이 필요합니다.
    </p>
    {!!visible.length && <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-group-sm rounded-sm border border-border-default bg-surface-default px-inline-md py-stack-sm shadow-default-sm">
      <span role="status" className="typography-label-md-medium">선택 가능 {eligible.length}곳 · 선택 {selected.length}곳</span>
      <div className="flex flex-wrap items-center gap-group-sm">
        {recommended.length>0 && <Button disabled={busy} onClick={()=>{setEditing(undefined);setPicked(recommended.map(version));}}>추천 {recommended.length}곳 선택</Button>}
        {eligible.length>recommended.length && <Button disabled={busy} onClick={()=>{setEditing(undefined);setPicked(eligible.map(version));}}>가능한 매장 전체 선택</Button>}
        <Button disabled={busy || !selected.length} variant="tertiary" onClick={reset}>선택 해제</Button>
        <Button disabled={busy || !selected.length} variant="primary" onClick={()=>setConfirming(true)}>선택 등록</Button>
      </div>
    </div>}
    {!visible.length ? <EmptyState type="noResult" title="조건에 맞는 후보가 없습니다."/> :
      <div className="min-w-0">
        <div className="hidden border-b border-border-default bg-surface-subtle px-inline-md py-stack-sm typography-label-sm-medium text-text-secondary lg:grid lg:grid-cols-12 lg:gap-group-md">
          <span className="col-span-3">매장 · 도보</span><span className="col-span-2">점심 메뉴 · 가격</span>
          <span className="col-span-3">영업시간 · 휴게</span><span className="col-span-4">검토 의견</span>
        </div>
        {visible.map(row=>{
          const d=row.details, v=d.verification, a=d.advice, peer=v?.peer;
          const id = version(row), checked = picked.includes(id) && row.assessment.canRegister;
          const blocked = a?.verdict==="중복" || !!v?.duplicate || row.assessment.lunch==="no";
          return <article key={id} aria-label={d.name || row.key}
            className={"grid min-w-0 gap-group-sm break-words border-b border-border-default py-stack-lg typography-body-sm-regular lg:grid-cols-12 lg:gap-group-md lg:px-inline-md"+
              (checked ? " bg-surface-brand-subtle" : "")}>
            <div className="flex min-w-0 flex-col gap-stack-xs lg:col-span-3">
              <h3 className="typography-label-md-medium">
                <label className="flex items-center gap-group-sm">
                  <input type="checkbox" className="size-size-icon-md shrink-0 cursor-pointer disabled:cursor-not-allowed"
                    aria-label={"#"+row.id+" "+(d.name || row.key)+" 등록 선택"} disabled={busy || !row.assessment.canRegister} checked={checked}
                    onChange={e=>{setEditing(undefined);setPicked(e.target.checked ? [...picked,id] : picked.filter(k=>k!==id));}}/>
                  <span className="min-w-0">{d.name || row.key}</span>
                </label>
              </h3>
              <p className="text-text-secondary">#{row.id} · {row.assessment.grade}등급 · 도보 {v?.walk ? v.walk+"m"+(v.minutes?" / "+v.minutes+"분":"") : "미확인"}</p>
              <div className="flex flex-wrap gap-group-xs">
                <LinkButton href={row.url}>{row.key.startsWith("naver:")?"네이버":"카카오"}</LinkButton>
                <OtherLink place={a?.other ?? peer?.key}/>
                {!blocked && <Button aria-expanded={editing===id} disabled={busy || selected.length>0}
                  onClick={()=>setEditing(editing===id ? undefined : id)}>{editing===id ? "닫기" : "개별 검토"}</Button>}
              </div>
              {!row.assessment.canRegister && <p className="text-text-warning-default">
                {blocked ? (row.assessment.lunch==="no" ? "점심 미영업 · 등록 제외" : "중복 확인 필요 · 등록 제외") : "개별 검토 후 등록 가능"}
              </p>}
            </div>
            <div className="min-w-0 lg:col-span-2">
              <p className="typography-label-md-medium">{meal(d)}</p>
              {a && meal(d)!==original(d) && <p className="text-text-secondary">원본 {original(d)}</p>}
            </div>
            <p className="min-w-0 lg:col-span-3"><span className="text-text-secondary lg:hidden">영업시간 </span>{a?.hours || v?.hours || "미확인"}</p>
            <div className="flex min-w-0 flex-col items-start gap-stack-xs lg:col-span-4">
              <div className="flex flex-wrap items-center gap-group-sm">
                <Tag color={colors[verdict(row)]}>{verdict(row)}</Tag>
                {a && <span className="typography-body-sm-regular text-text-secondary">{date(a.at)} 검토{row.assessment.reviewExpired && " · 이전 의견 "+a.verdict}</span>}
                {!a && row.assessment.suggestion && <span className="text-text-secondary">자동 제안 {v && date(v.at)}</span>}
              </div>
              <p>{a?.reason || row.assessment.suggestion?.reason || row.assessment.blockers.join(" · ") || "점심 메뉴와 원본 지도를 확인하세요."}</p>
              {row.assessment.reviewExpired && <p className="text-text-warning-default">지도에서 다시 확인하고 검토 의견을 갱신하세요.</p>}
              {peer?.key && (!a?.other || peer.key===a.other) && <p className="text-text-secondary">
                {peer.key.startsWith("naver:")?"네이버":"카카오"} 대조 · {peer.menu || "메뉴 미확인"} · {peer.price ? peer.price.toLocaleString("ko-KR")+"원" : "가격 미확인"}
                <br/>{peer.hours || "영업시간 미확인"}
              </p>}
              <details className="w-full text-text-secondary">
                <summary className="cursor-pointer">주소와 조회 기록</summary>
                <p>{d.address || "주소 미확인"}</p>
                {v && <p>지도 조회 {date(v.at)} · {original(d)} {v.hours}</p>}
                {row.assessment.blockers.length>0 && <p>{row.assessment.blockers.join(" · ")}</p>}
              </details>
            </div>
            {editing===id && !blocked && <div className="flex min-w-0 flex-col gap-stack-md rounded-sm bg-surface-subtle p-inline-md lg:col-span-12">
              <h4 className="typography-label-md-medium">{d.name || row.key} · 개별 등록</h4>
              <p>{row.assessment.blockers.join(" · ") || "원본 지도에서 지점과 점심 영업을 확인하세요."}</p>
              {v?.prior && <p>같은 장소의 기존 점포 · {v.prior}</p>}
              {decision(row)}
            </div>}
          </article>;
        })}
      </div>}
    <details className="flex min-w-0 flex-col rounded-xs bg-surface-subtle p-inline-md typography-body-sm-regular">
      <summary className="cursor-pointer typography-label-md-medium">검토 의견 기록 · 수정</summary>
      <div className="mt-stack-md flex min-w-0 flex-col gap-stack-sm">
        <p>매장을 선택하면 입력 양식이 채워집니다. 여러 건은 Excel 열을 탭이나 | 로 구분해 한 줄에 한 건씩 붙여넣으세요.</p>
        <FilterSelect label="입력 양식" value="" onChange={id=>{ const row=rows.find(r=>String(r.id)===id); if (row) edit(row); }}
          options={[{value:"",label:"매장 선택"},...visible.map(r=>({value:String(r.id),label:"#"+r.id+" "+r.details.name}))]}/>
        <p>번호 | 상호 | 의견 | 메뉴 | 가격(원) | 영업시간 | 사유 | 대조 지도(선택)</p>
        <p>의견은 승인 추천, 조건부, 보류 권고, 중복 중 하나를 쓰세요. 대조 지도는 naver:번호 또는 kakao:번호로 적으세요. 의견만 지우려면 번호 | 상호 | 의견 삭제를 입력하세요.</p>
        <textarea className="min-w-0 w-full rounded-xs border border-border-default bg-surface-default p-inline-md" rows={5}
          aria-label="검토 의견 입력" value={draft} disabled={busy} onChange={e=>{setDraft(e.target.value);setError("");}}/>
        {error && <p role="alert" className="text-text-danger-default">{error}</p>}
        <Button className="self-start" disabled={busy || !draft.trim()} onClick={record}>의견 저장 {draft.split(/\r?\n/).filter(v=>v.trim()).length}건</Button>
      </div>
    </details>
  </>;
}
