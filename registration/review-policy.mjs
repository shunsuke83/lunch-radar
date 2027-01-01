import { lane, recent } from "./discovery-rules.mjs";
import { fromKey, InputError, validate } from "./places.mjs";

export const day = 86400000;
export const week = 7 * day;
export const reviewBudgetWon = 15_000;
export function reviewStatus(row, now) {
  const h = row.details.hold;
  if (row.status !== "pending" || !h) return row.status;
  return h.archiveAt <= now ? "archived" : "held";
}

export function holdUntil(reason, date, now) {
  if (!["missing", "opening", "duplicate"].includes(reason)) throw new InputError("보류 사유를 선택해 주세요.");
  const due = reason === "opening" ? Date.parse(String(date) + "T00:00:00+09:00") : now + week;
  if (!Number.isFinite(due) || due <= now || due > now + 366 * day) throw new InputError("1년 안의 개업 예정일을 선택해 주세요.");
  return { reason, since: now, due, archiveAt: (reason === "opening" ? due : now) + 30 * day };
}

// Use only typed, bounded evidence. The runner cannot choose a disposition, score or approval.
export function checkedEvidence(v, now) {
  if (!v || !["yes", "no", "unknown", "failed"].includes(v.lunch) ||
      !["match", "different", "unknown"].includes(v.identity)) throw new InputError("검증 결과가 올바르지 않습니다.");
  const out = { at: now, lunch: v.lunch, identity: v.identity, next: now + (v.lunch === "failed" ? day : week) };
  for (const name of ["duplicate", "prior", "menu"]) {
    if (typeof v[name] === "string" && v[name].length <= 100 && !/[<>\u0000-\u001f]/.test(v[name])) out[name] = v[name].trim();
  }
  for (const [key, max] of [["walk", 50000], ["minutes", 999], ["price", 10000000]]) {
    if (Number.isSafeInteger(v[key]) && v[key] > 0 && v[key] <= max) out[key] = v[key];
  }
  if (v.identity === "match" && typeof v.hours === "string" && v.hours.length <= 420 &&
      /^[월화수목금토일매휴무미확인익게주조회간기본 ·~:,/()0-9-]+$/.test(v.hours)) {
    out.hours = v.hours;
  }
  if (v.identity === "match" && typeof v.days === "string" && /^월?화?수?목?금?$/.test(v.days)) out.days = v.days;
  if (v.identity === "match" && v.peer) {
    const p = v.peer;
    if (["unavailable", "ambiguous", "unmatched"].includes(p.state)) out.peer = {state:p.state};
    else if (p.state === "matched" && typeof p.key === "string") {
      const key = fromKey(p.key).key;
      const {lunch, days, hours, menu, price} = checkedEvidence({identity:"match", lunch:p.lunch,
        days:p.days, hours:p.hours, menu:p.menu, price:p.price}, now);
      out.peer = {state:"matched", key, lunch, days, hours, menu, price};
    } else throw new InputError("대조 지도를 확인해 주세요.");
  }
  if (recent(v.opened, now)) out.opened = v.opened;
  return out;
}

// Human review is separate from map evidence and from all queue transitions.
export function checkedAdvice(input, now) {
  const fail = () => { throw new InputError("검토 의견의 항목과 형식을 확인해 주세요."); };
  if (!["승인 추천","조건부","보류 권고","중복"].includes(input?.verdict) ||
      !Number.isSafeInteger(input.price) || input.price < 1 || input.price > 10000000) fail();
  const out = { at: now, verdict: input.verdict, price: input.price };
  for (const [key, max] of [["menu",80],["hours",300],["reason",240]]) {
    const value = input[key];
    if (typeof value !== "string" || !value.trim() || value.length > max ||
        /[<>\u0000-\u001f\u202a-\u202e\u2066-\u2069]|https?:\/\//i.test(value)) fail();
    out[key] = value.trim();
  }
  if (input.other) {
    if (typeof input.other !== "string") fail();
    out.other = fromKey(input.other).key;
  }
  return out;
}

// Keep a generated suggestion separate from a saved review. It cannot grant
// eligibility, replace a meal, or change the queue state.
function suggest(d, grade, blockers) {
  const v = d.verification;
  if (d.advice || !d.discovery || d.hold || !v) return;
  if (v.duplicate) return {verdict:"중복", reason:"기존 목록에 같은 지점 후보가 있습니다."};
  if (v.lunch === "no" || v.identity === "different") return {verdict:"보류 권고", reason:blockers.join(" · ")};
  if (!["A","B"].includes(grade)) return;
  if (!v.peer) return v.days === undefined ? undefined : {verdict:"조건부",reason:"대조 지도 정보가 없어 원본 확인이 필요합니다."};
  const peer = v.peer;
  if (blockers.length) return {verdict:"조건부", reason:blockers.join(" · ")};
  if (peer.state !== "matched") {
    const reason = {ambiguous:"다른 지도에서 같은 지점 후보가 여러 곳입니다.", unavailable:"다른 지도 조회에 실패했습니다.",
      unmatched:"다른 지도에서 같은 지점을 특정하지 못했습니다."}[peer.state];
    return {verdict:"조건부", reason:reason + " 원본을 확인하세요."};
  }
  const reasons = [];
  const common = [...(v.days || "")].filter(day=>peer.days?.includes(day)).join("");
  if (peer.lunch !== "yes" || !common || !v.hours || !peer.hours) reasons.push("두 지도에서 같은 평일의 12시~12시 30분 영업을 확인해 주세요.");
  const label = name => name?.normalize("NFKC").replace(/\s/g, "");
  if (!v.menu || !v.price || !peer.menu || !peer.price) reasons.push("두 지도의 대표 메뉴 또는 가격이 부족합니다.");
  else if (label(v.menu) !== label(peer.menu)) reasons.push("두 지도의 대표 메뉴가 다릅니다.");
  else if (v.price !== peer.price) reasons.push("같은 메뉴의 가격이 다릅니다.");
  if (!v.minutes || v.minutes > 10) reasons.push(v.minutes ? "편도 10분을 넘습니다." : "도보 시간이 없습니다.");
  if (v.price > reviewBudgetWon) reasons.push("한 끼 " + reviewBudgetWon.toLocaleString("ko-KR") + "원을 넘습니다.");
  if (d.category === "주점" || !/점심|런치|1인|정식|백반|밥|찌개|국수|순두부|탕|국$|냉면|돈[까가]스|카츠|포케|샐러드|라멘|라면|우동|짜장|짬뽕|한그릇|덮밥|카레|파스타/.test(v.menu || "")) {
    reasons.push("점심에 한 사람이 주문할 수 있는 식사인지 확인하세요.");
  }
  if (reasons.length) return {verdict:peer.lunch === "no" ? "보류 권고" : "조건부", reason:reasons.join(" ")};
  const days = common === "월화수목금" ? "월~금" : [...common].join("·");
  return {verdict:"승인 추천", reason:"두 지도의 지점·메뉴·가격이 일치합니다. " + days + " 12시~12시 30분 영업 · 편도 " + v.minutes + "분"};
}

export function assessment(d, now) {
  const info = d.discovery;
  const v = d.verification;
  const kind = lane(info);
  const lunch = v?.lunch ?? info?.lunch ?? "unknown";
  const walk = v?.walk;
  const price = v?.price ?? d.price;
  const meal = v?.menu || d.menuName;
  const opened = v?.opened || info?.announcement?.date;
  const fresh = (opened && recent(opened, now)) || (info?.announcement && recent(info.announcement.posted, now)) ||
    (info?.newOpening && recent(info.found, now)) ||
    (info?.permit && !info.permit.changedOnly && recent(info.permit.date, now));
  const parts = [
    lunch === "yes" ? 25 : 0,
    !walk ? 0 : walk <= 400 ? 20 : walk <= 650 ? 16 : walk <= 900 ? 12 : walk <= 1200 ? 6 : 0,
    !price ? 0 : price <= 10000 ? 20 : price <= 13000 ? 16 : price <= 15000 ? 12 : price <= 20000 ? 6 : 0,
    meal && price ? 15 : meal ? 7 : 0,
    v?.identity === "match" && v.next > now ? 10 : 0,
    fresh ? 10 : 0,
  ];
  const score = parts.reduce((a, b) => a + b, 0);
  const blockers = [];
  if (lunch === "no") blockers.push("점심 미영업");
  if (v?.duplicate) blockers.push("기존 목록 중복 후보");
  if (v?.identity === "different") blockers.push("상호 또는 지점 불일치");
  if (kind === "changed" || v?.prior) blockers.push("기존 점포와 대조");
  const grade = lunch === "no" ? "E" : blockers.length ? "D" :
    !v || v.next <= now || v.identity !== "match" || lunch !== "yes" || !meal || !price || !walk || !d.category ? "C" :
    score >= 85 && fresh ? "A" : score >= 70 ? "B" : score < 50 ? "E" : "C";
  if (lunch === "unknown" || lunch === "failed") blockers.push(lunch === "failed" ? "상세 조회 실패" : "점심시간 미확인");
  if (!v || v.next <= now || v.identity === "unknown") blockers.push("지점 재확인 필요");
  if (!d.category) blockers.push("분류 미입력");
  if (!walk) blockers.push("도보 미확인");
  if (!meal || !price) blockers.push("메뉴·가격 미확인");
  if (v?.menu && d.menuName && v.menu !== d.menuName || v?.price && d.price && v.price !== d.price) blockers.push("메뉴·가격 변경");
  if (info?.lunch === "unknown" && lunch === "yes") blockers.push("최초 점심시간 미확인");
  const advice = d.advice;
  if (advice) {
    if (advice.verdict !== "승인 추천") blockers.push(advice.verdict + " · 개별 검토");
    if (advice.at + week <= now) blockers.push("검토 의견 갱신 필요");
    if (advice.other && v?.peer?.key && advice.other !== v.peer.key) blockers.push("검토 의견과 대조 지도 지점이 다름");
  }
  const suggestion = suggest(d, grade, blockers);
  if (suggestion && suggestion.verdict !== "승인 추천" && !blockers.length) blockers.push("지도 대조 · 개별 검토");
  // The report previews the stored review. The legacy selection shows the
  // original menu, so it cannot silently apply a different meal or price.
  let canRegister = ["A", "B"].includes(grade) && !blockers.length && !!info && !d.hold;
  if (canRegister) {
    try { validate(registrationDraft(d)); } catch { canRegister = false; blockers.push("필수 정보 확인"); }
  }
  if (advice && (advice.menu !== meal || advice.price !== price)) blockers.push("검토 메뉴·가격과 원본이 다름");
  const ready = canRegister && !blockers.length;
  return { kind, grade, parts, score, lunch, blockers, ready, canRegister, opened, suggestion,
    reviewExpired: !!advice && advice.at + week <= now };
}

export function registrationDraft(d) {
  return d.advice ? { ...d, menuName: d.advice.menu, price: d.advice.price } : proposed(d);
}

export function proposed(d) {
  const v = d.verification;
  return { ...d, menuName: d.menuName || v?.menu, price: d.price || v?.price };
}

export function needsConfirmation(d) {
  const v = d.verification;
  return lane(d.discovery) === "changed" || d.discovery?.lunch === "unknown" ||
    Boolean(v && (v.lunch !== "yes" || v.identity !== "match" || v.duplicate || v.prior));
}

export function summary(rows, now) {
  const stats = { reviewBudgetWon, active: 0, manual: 0, opening: 0, changed: 0, ordinary: 0, held: 0, archived: 0,
    due: 0, oldestDays: 0, over7: 0, checked: 0, matched: 0, mismatch: 0, duplicate: 0, prior: 0,
    walk: 0, meal: 0, yes: 0, no: 0, unknown: 0, failed: 0, A: 0, B: 0, C: 0, D: 0, E: 0, ready: 0,
    checkable: 0, recommended: 0, conditional: 0, defer: 0, repeat: 0, unreviewed: 0, expired: 0, suggested: 0, compared: 0 };
  for (const row of rows) {
    const d = row.details, v = d.verification;
    const status = reviewStatus(row, now);
    if (!d.discovery) { if (status === "pending") stats.manual++; continue; }
    if (dueAt(d) <= now && status !== "archived") stats.due++;
    if (status !== "pending") { stats[status]++; continue; }
    const a = assessment(d, now);
    stats.active++; stats[a.kind]++; stats[a.grade]++; stats[a.lunch]++;
    if (a.ready) stats.ready++;
    if (a.canRegister) stats.checkable++;
    if (a.suggestion) stats.suggested++;
    if (v?.peer?.state === "matched") stats.compared++;
    const verdict = d.advice?.verdict || a.suggestion?.verdict;
    const bucket = { "승인 추천":"recommended", "조건부":"conditional", "보류 권고":"defer", "중복":"repeat" }[verdict];
    stats[a.reviewExpired ? "expired" : bucket || "unreviewed"]++;
    stats.oldestDays = Math.max(stats.oldestDays, Math.floor((now - row.created) / day));
    if (now - row.created >= week) stats.over7++;
    if (v) stats.checked++;
    if (v?.identity === "match") stats.matched++;
    if (v?.identity === "different") stats.mismatch++;
    if (v?.duplicate) stats.duplicate++;
    if (a.kind === "changed" || v?.prior) stats.prior++;
    if (v?.walk) stats.walk++;
    if (v?.menu && v?.price || d.menuName && d.price) stats.meal++;
  }
  return stats;
}

export function dueAt(d) {
  return d.hold && (!d.verification || d.verification.at < d.hold.since) ? d.hold.due : d.verification?.next ?? 0;
}
