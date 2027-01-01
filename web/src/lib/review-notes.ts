import type { Advice, Details } from "./submission";

type Target = {id: number; key: string; changed: number; details: Details};
export type NoteUpdate = Pick<Target,"id"|"changed"|"key"> & {advice: Omit<Advice,"at"> | null};

export function otherMap(key?: string) {
  if (!key || !/^(naver|kakao):[1-9]\d{0,14}$/.test(key)) return;
  const [provider,id] = key.split(":");
  return (provider === "naver" ? "https://map.naver.com/p/entry/place/" : "https://place.map.kakao.com/") + id;
}

export function parseNotes(raw: string, rows: Target[], labels: readonly string[]): NoteUpdate[] {
  const seen = new Set<number>();
  const lines = raw.split(/\r?\n/).filter(line=>line.trim());
  if (lines.length > 50) throw Error("한 번에 50건까지 입력하세요.");
  return lines.map((line,i) => {
    const cells = line.split(/\t|\|/).map(v=>v.trim());
    const [id,name,verdict,menu,won,hours,reason,other] = cells;
    const row = rows.find(r=>String(r.id)===id && r.details.name===name);
    if (!row || seen.has(row.id)) throw Error((i+1)+"행의 번호와 상호가 현재 목록과 다르거나 중복됩니다.");
    seen.add(row.id);
    const target = {id:row.id, key:row.key, changed:row.changed};
    if (cells.length===3 && verdict==="의견 삭제") return {...target,advice:null};
    const price = Number(won?.replace(/,/g,""));
    if (![7,8].includes(cells.length) || !labels.includes(verdict) || !menu || !reason || !hours ||
        !Number.isSafeInteger(price) || price<=0 || price>10000000 || menu.length>80 || hours.length>300 || reason.length>240 ||
        (other && (!otherMap(other) || other===row.key)) || /[<>\u0000-\u001f\u202a-\u202e\u2066-\u2069]|https?:\/\//i.test([menu,hours,reason].join(" "))) {
      throw Error((i+1)+"행의 의견, 메뉴, 가격, 시간, 사유 또는 지도 번호를 확인하세요.");
    }
    return {...target, advice:{verdict:verdict as Advice["verdict"], menu, price, hours, reason, other:other||undefined}};
  });
}
