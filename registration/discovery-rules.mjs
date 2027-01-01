// No network or secrets in this module. The worker repeats these checks on intake.
import { categories, fromKey, identity, InputError, normalize, samePlace } from "./places.mjs";
import { addressKey, compareSite, premises, validPermitId } from "./premises.mjs";
import { lunchMenus } from "../lunch-spots/scripts/lib/lunch-menu.ts";
export { addressKey };
export const radius = 800;
// Quotas are independent. A change at an existing site always requires identity review.
export const lanes = {
  opening: { daily: 5, limit: 20 },
  changed: { daily: 3, limit: 10 },
  ordinary: { daily: 3, limit: 20 },
};
export const dailyLimit = Object.values(lanes).reduce((n, l) => n + l.daily, 0);
export function lane(info) {
  if (!info) return "manual";
  if (info.previous || info.legacy || info.permit?.changedOnly) return "changed";
  return info.newOpening || info.announcement || info.permit ? "opening" : "ordinary";
}

// Only rank evidence that this service validates. Never auto-approve by score.
export function evidenceScore(row, now) {
  const permit = row.permit;
  const fresh = permit && !permit.changedOnly && recent(permit.date, now);
  const points = fresh ? (permit.date >= dateKST(now - 29 * day) ? 40 : 20) : 0;
  return points + (row.newOpening ? 25 : 0) + (row.announcement ? 20 : 0) +
    (row.lunch === "yes" ? 5 : 0) + (permit?.changedOnly ? 1 : 0);
}
export const districts = [
  { id: "OA-18673", name: "서초구", code: "3210000" },
  { id: "OA-18674", name: "강남구", code: "3220000" },
];
const day = 86400000;
const offset = 9 * 3600000;
export const midnight = (now) => Math.floor((now + offset) / day) * day - offset;
export const dateKST = (now) => new Date(now + offset).toISOString().slice(0, 10);
export const firstDay = (now) => dateKST(now - 89 * day);
export function recent(value, now) {
  return validDate(value) && value >= firstDay(now) && value <= dateKST(now);
}

export const validDate = (date) => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
  Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date);
export const evidenceSince = (now) => dateKST(now - 179 * day);
export const recentlyChanged = (date, now) => validDate(date) && date >= evidenceSince(now) && date <= dateKST(now);

export function meters(a, b) {
  if (![a?.lat, a?.lng, b?.lat, b?.lng].every(Number.isFinite)) return Infinity;
  const r = Math.PI / 180;
  const h = Math.sin((a.lat - b.lat) * r / 2) ** 2 +
    Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((a.lng - b.lng) * r / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}

// Match only known local branch suffixes, never a substring ("양재순대" vs "양재순대국").
export function branch(name) {
  const raw = normalize(String(name ?? "").replace(/\([a-zA-Z0-9 &'.-]+\)/g, ""));
  const short = raw.replace(/(?:양재역|서초구청|양재|도곡|뱅뱅사거리|강남역?)(?:\d+호점|직영점|본점|점)?$/, "");
  return short.length >= 2 ? short : raw;
}
export function duplicate(a, b) {
  if (!a.name || !b.name) return false;
  // A provider may omit the district before the same numbered branch.
  const numbered = name => normalize(name).replace(/(?:양재역|양재|도곡|서초구청|강남역?)(?=\d+호점$)/, "");
  const n1 = numbered(a.name), n2 = numbered(b.name);
  if (/\d+호점$/.test(n1) && /\d+호점$/.test(n2) && n1 !== n2) return false;
  if (branch(a.name) !== branch(b.name) && !(n1 === n2 && /\d+호점$/.test(n1) &&
      addressKey(a.address) && addressKey(a.address) === addressKey(b.address))) return false;
  const left = identity(a), right = identity(b);
  if (compareSite(left.site, right.site) === "different") return false;
  return samePlace(left, right) || meters(a.location, b.location) <= 35;
}

const clean = (value, max) => typeof value === "string" && value.length <= max &&
  !/[<>\u0000-\u001f\u202a-\u202e\u2066-\u2069]|https?:\/\//i.test(value) ? value.trim() : "";

export function candidate(raw, office, now) {
  if (typeof raw?.key !== "string") throw new InputError("매장 ID가 없습니다.");
  const link = fromKey(raw.key);
  const name = clean(raw.name, 80), address = clean(raw.address, 160);
  const hint = clean(raw.hint, 45);
  const { lat, lng } = raw.location ?? {};
  const distance = meters(office, { lat, lng });
  if (!normalize(name) || /폐업|영업종료|휴점|공사중|오픈예정|임시휴업/.test(normalize(name)) ||
      !/^서울(?:특별시)?\s+(강남구|서초구)\s+\S/.test(address) || !(distance <= radius) ||
      !(lat >= 37.42 && lat <= 37.72 && lng >= 126.76 && lng <= 127.22)) {
    throw new InputError("회사 근처 음식점 조건을 확인해 주세요.");
  }
  const info = { found: dateKST(now), meters: Math.round(distance) };
  if (raw.newOpening === true && link.provider === "naver") info.newOpening = true;
  if (raw.permit) {
    const { date, dataset, modified, id, legalName } = raw.permit;
    const district = districts.find((d) => d.id === dataset);
    const changedOnly = !recent(date, now);
    if (!district || !validDate(date) || date > dateKST(now) || !addressKey(address).startsWith(district.name + " ") ||
        (id != null && (!validPermitId(id) || !id.startsWith(district.code + "-"))) ||
        (modified != null && (!recentlyChanged(modified, now) || modified < date)) ||
        (changedOnly && (!id || !modified || modified === date))) {
      throw new InputError("인허가 근거를 확인해 주세요.");
    }
    info.permit = { date, dataset, ...(changedOnly ? { changedOnly } : {}), ...(id ? { id } : {}),
      ...(modified ? { modified } : {}), ...(clean(legalName, 80) ? { legalName: clean(legalName, 80) } : {}) };
  }
  if (raw.legacy && !info.permit) {
    const { name: prior, address: priorAddress, id } = raw.legacy;
    const district = districts.find((d) => id?.startsWith?.(d.code + "-"));
    const kind = compareSite(premises(address), premises(priorAddress));
    if (district && validPermitId(id) && addressKey(address).startsWith(district.name + " ") &&
        clean(prior, 80) && ["unit", "floor"].includes(kind)) {
      info.legacy = { kind, id, name: clean(prior, 80) };
    }
  }
  if (raw.lunch === "no") throw new InputError("평일 점심시간에 영업하지 않습니다.");
  if (raw.lunch !== undefined) info.lunch = raw.lunch === "yes" ? "yes" : "unknown";
  if (raw.announcement) {
    const { posted, date, feedId } = raw.announcement;
    if (link.provider !== "naver" || !recentlyChanged(posted, now) || typeof feedId !== "string" ||
        !/^\d{1,20}$/.test(feedId) || !recent(date ?? posted, now) ||
        (date && (Date.parse(date) - Date.parse(posted) < -31 * day || Date.parse(date) - Date.parse(posted) > 60 * day))) {
      throw new InputError("매장 오픈 소식을 확인해 주세요.");
    }
    info.announcement = { posted, feedId, ...(date ? { date } : {}) };
  }
  const details = { name, address, location: { lat, lng }, hint,
    category: categories.includes(raw.category) ? raw.category : "", scope: "office", discovery: info };
  const meal = lunchMenus([raw.meal], 1)[0];
  if (meal && clean(meal.name, 80)) {
    details.menuName = meal.name;
    details.price = meal.price;
  }
  return { key: link.key, details };
}
