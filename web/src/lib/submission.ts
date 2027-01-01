export const verdicts = ["승인 추천", "조건부", "보류 권고", "중복"] as const;
export type Advice = {
  at: number; verdict: typeof verdicts[number]; reason: string; hours: string;
  menu: string; price: number; other?: string;
};
export type Details = {
  advice?: Advice;
  name?: string; address?: string; category?: string; hint?: string;
  location?: { lat: number; lng: number }; scope?: "office" | "region";
  menuName?: string; price?: number;
  reviewedEvidence?: boolean;
  verification?: { at:number; next:number; identity:"match"|"unknown"|"different"; walk?:number; minutes?:number;
    duplicate?:string; prior?:string; price?:number; menu?:string; hours?:string;
    peer?: {state:"matched"|"ambiguous"|"unavailable"|"unmatched"; key?:string; menu?:string; price?:number; hours?:string} };
  hold?: { reason:"missing"|"duplicate"|"opening"; since:number; due:number; archiveAt:number };
  history?: { at:number; note:string; action:string }[];
  discovery?: {
    found: string; meters: number; newOpening?: boolean; lunch?: "yes" | "unknown";
    permit?: { date: string; dataset: string; changedOnly?: boolean; id?: string; legalName?: string; modified?: string };
    previous?: { kind: "permit" | "floor" | "unit"; name?: string; count?: number; closed: boolean };
    legacy?: { kind: "floor" | "unit"; name: string; id: string };
    announcement?: { posted: string; feedId: string; date?: string };
  };
};
export type Check = {
  status: "checking" | "invalid" | "exists" | "queued" | "repeated" | "ready" | "submitted" | "error";
  link: string; name?: string; key?: string; details?: Details; url?: string;
  selected?: boolean; reason?: string; id?: number;
};

export const api = "https://lunch-radar.pages.dev/api/submissions";
export const workflow = "https://github.com/shunsuke83/lunch-radar/actions/workflows/manage-submissions.yml";

export async function send<T>(body: object, token?: string): Promise<T> {
  const res = await fetch(api, {
    method: "POST", credentials: "omit", redirect: "error", cache: "no-store",
    referrerPolicy: "no-referrer", signal: AbortSignal.timeout(35000),
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "처리할 수 없습니다. 잠시 후 다시 시도해 주세요.");
  return data;
}

export function splitLinks(text: string) {
  return text.split(/\r?\n/).flatMap((line) => {
    const urls = line.match(/https?:\/\/[^\s<>"'，]+/gi);
    if (urls) return urls.map((s) => s.replace(/[.,;)\]}>]+$/, ""));
    return line.trim() ? [line.trim()] : [];
  });
}

const normalize = (s = "") => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
export function repeated(a: Check, b: Check) {
  if (a.key && b.key === a.key) return true;
  const first = a.details, second = b.details;
  if (!first?.name || !second?.name || normalize(first.name) !== normalize(second.name)) return false;
  if (first.address && normalize(first.address) === normalize(second.address)) return true;
  if (!first.location || !second.location) return false;
  return Math.hypot((first.location.lat - second.location.lat) * 111000,
    (first.location.lng - second.location.lng) * 89000) <= 50;
}

export const problem = (error: unknown) => error instanceof Error && /[가-힣]/.test(error.message)
  ? error.message : "등록 서버의 응답을 확인할 수 없습니다. 다시 시도해 주세요.";
