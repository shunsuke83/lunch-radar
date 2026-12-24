// No network or secrets in this module. The worker repeats these checks on intake.
import { categories, fromKey, identity, InputError, normalize, samePlace } from "./places.mjs";

export const radius = 800;
export const dailyLimit = 10;
export const backlogLimit = 50;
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
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= firstDay(now) && value <= dateKST(now) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
}

export function meters(a, b) {
  if (![a?.lat, a?.lng, b?.lat, b?.lng].every(Number.isFinite)) return Infinity;
  const r = Math.PI / 180;
  const h = Math.sin((a.lat - b.lat) * r / 2) ** 2 +
    Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((a.lng - b.lng) * r / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}

// Match only known local branch suffixes, never a substring ("양재순대" vs "양재순대국").
export function branch(name) {
  const raw = normalize(name);
  const short = raw.replace(/(?:양재역|서초구청|양재|도곡|뱅뱅사거리)(?:직영점|본점|점)?$/, "");
  return short.length >= 2 ? short : raw;
}
export function duplicate(a, b) {
  // Nearby index records only have coordinates. Skip distant rows before normalizing.
  if (!a.address && !a.place?.address && (Math.abs(a.location?.lat - b.location?.lat) > 0.0006 ||
      Math.abs(a.location?.lng - b.location?.lng) > 0.0006)) return false;
  return samePlace(identity(a), identity(b)) || Boolean(a.name && b.name &&
    branch(a.name) === branch(b.name) && meters(a.location, b.location) <= 35);
}

export function addressKey(value) {
  const m = String(value ?? "").match(/(?:^|\s)(서초구|강남구)\s+([가-힣0-9·.]+(?:로|길))\s+(\d+(?:-\d+)?)(?![\d-])/);
  return m ? m.slice(1).join(" ") : "";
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
    const { date, dataset } = raw.permit;
    const district = districts.find((d) => d.id === dataset);
    if (!district || !recent(date, now) || !addressKey(address).startsWith(district.name + " ")) {
      throw new InputError("인허가 근거를 확인해 주세요.");
    }
    info.permit = { date, dataset };
  }
  const details = { name, address, location: { lat, lng }, hint,
    category: categories.includes(raw.category) ? raw.category : "", scope: "office", discovery: info };
  return { key: link.key, details };
}
