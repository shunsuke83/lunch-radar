import { premises, compareSite } from "./premises.mjs";
// Shared by Pages Functions, the index builder and the main-only publisher.
import { parseRegion, PROVINCES, locationInProvince, isValidDistrict } from "../lunch-spots/scripts/lib/region-parse.mjs";

export const categories = ["한식", "중식", "일식", "양식", "아시안", "분식", "샐러드", "카페·디저트", "주점"];
export class InputError extends Error {}
const invalid = () => { throw new InputError("네이버·카카오의 매장 상세 링크를 확인해 주세요."); };
export function fromKey(key) {
  const m = /^(naver|kakao):([1-9]\d{0,14})$/.exec(String(key));
  if (!m) invalid();
  const [, provider, id] = m;
  const url = (provider === "naver" ? "https://map.naver.com/p/entry/place/" : "https://place.map.kakao.com/") + id;
  return { key: provider + ":" + id, provider, id, url };
}

function readUrl(value) {
  if (typeof value !== "string" || value.length > 2048 || /[\s\\\x00-\x1f]/.test(value)) invalid();
  let u;
  try { u = new URL(value); } catch { invalid(); }
  if (u.protocol !== "https:" || u.port || u.username || u.password) invalid();
  return u;
}
export function parseLink(value) {
  const u = readUrl(value);
  const host = u.hostname;
  const p = u.pathname;
  if (["naver.me", "kko.to"].includes(host) && /^\/[a-zA-Z0-9_-]{4,40}\/?$/.test(p)) {
    return { short: u.origin + p };
  }
  let id;
  if (["map.naver.com", "m.map.naver.com"].includes(host)) {
    id = /^\/(?:p\/|v5\/)?(?:entry\/|search\/[^/]+\/)?(?:place|restaurant)\/(\d+)(?:\/|$)/.exec(p)?.[1];
    if (!id && /^\/(?:p\/)?(?:entry|search|place)\/?$/.test(p)) id = u.searchParams.get("placeId");
  }
  if (["m.place.naver.com", "place.naver.com", "pcmap.place.naver.com"].includes(host)) {
    id = /^\/(?:place|restaurant|cafe)\/(\d+)(?:\/|$)/.exec(p)?.[1];
  }
  if (id) return fromKey("naver:" + id);
  if (host === "place.map.kakao.com") id = /^\/(?:m\/)?(\d+)\/?$/.exec(p)?.[1];
  if (host === "map.kakao.com" || host === "m.map.kakao.com") {
    id = /^\/link\/(?:map|to)\/(?:[^/]+,)?(\d+)\/?$/.exec(p)?.[1]
      ?? /^\/(?:actions\/)?(?:detailView|place)\/(\d+)\/?$/.exec(p)?.[1]
      ?? u.searchParams.get("itemId") ?? u.searchParams.get("id");
  }
  if (id) return fromKey("kakao:" + id);
  invalid();
}

// Never fetch the supplied destination. Only request fixed share hosts, manually
// inspecting every redirect. In particular a generic naver.me URL is not a place.
export async function resolveLink(value, request = fetch) {
  let next = parseLink(value);
  for (let i = 0; next.short && i < 3; i++) {
    const link = next.short;
    let location;
    try {
      const res = await request(link, { redirect: "manual", signal: AbortSignal.timeout(6000) });
      if ([301, 302, 303, 307, 308].includes(res.status)) location = res.headers.get("location");
      await res.body?.cancel();
    } catch { /* no raw errors, URLs or query parameters in logs */ }
    if (!location) throw new InputError("단축 링크를 풀 수 없습니다. 지도에서 매장 상세 주소를 복사해 주세요.");
    let absolute;
    try { absolute = new URL(location, link).href; } catch { invalid(); }
    next = parseLink(absolute);
  }
  if (!next.key) invalid();
  return next;
}

export const normalize = (s) => String(s || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
export function identity(row) {
  const name = normalize(row.name);
  const address = normalize(row.address || row.place?.address);
  const site = premises(row.address || row.place?.address);
  return { name, address, ...(site.road ? { site } : {}), lat: row.location?.lat, lng: row.location?.lng };
}
export const samePlace = (a, b) => Boolean(a.name && a.name === b.name && compareSite(a.site, b.site) !== "different" && (
  (a.address && b.address === a.address) ||
  Math.hypot((a.lat - b.lat) * 111000, (a.lng - b.lng) * 89000) <= 50
));
export function keys(row) {
  return [
    row.naver?.placeId && "naver:" + row.naver.placeId,
    row.place?.kakaoId && "kakao:" + row.place.kakaoId,
    ...[row.slug, ...(row.legacySlugs ?? [])].filter((s) => /^(naver|kakao)-\d+$/.test(s)).map((s) => s.replace("-", ":")),
  ].filter(Boolean);
}
export function indexRow(index, row) {
  const info = identity(row);
  const record = { ...info, display: row.name };
  for (const key of new Set([...keys(row), "name:" + info.name])) {
    const bucket = index[shard(key)] ??= Object.create(null);
    (bucket[key] ??= []).push(record);
  }
}
function shard(key) {
  let n = 0;
  for (const c of key) n = (n * 31 + c.charCodeAt(0)) & 255;
  return n;
}
export function inCatalog(index, key, details) {
  const exact = index[shard(key)]?.[key]?.[0];
  if (exact || !details?.name) return exact?.display;
  const info = identity(details);
  const k = "name:" + info.name;
  return index[shard(k)]?.[k]?.find((x) => samePlace(info, x))?.display;
}
export async function checkAssets(assets, key, details) {
  const index = {};
  const ids = [shard(key)];
  if (details?.name) ids.push(shard("name:" + normalize(details.name)));
  for (const id of new Set(ids)) {
    const response = await assets.fetch("https://lunch-radar.pages.dev/registration-index/" + id + ".json");
    if (!response.ok) throw new Error("Catalog index unavailable");
    index[id] = await response.json();
  }
  return inCatalog(index, key, details);
}

const clean = (value, max) => {
  const s = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (!s || s.length > max || /[\x00-\x1f<>]|https?:\/\/|[\u202a-\u202e\u2066-\u2069]/i.test(s)) {
    throw new InputError("상호·주소·메뉴 입력을 확인해 주세요.");
  }
  return s;
};
export function validate(draft) {
  const name = clean(draft?.name, 80);
  const address = clean(draft?.address, 160);
  if (!normalize(name)) throw new InputError("상호명을 확인해 주세요.");
  const region = parseRegion(address);
  const province = region?.province;
  if (!Object.hasOwn(PROVINCES, province) || !isValidDistrict(region.district)) {
    throw new InputError("시·도와 시·군·구가 포함된 주소를 입력해 주세요.");
  }
  const { lat, lng } = draft.location ?? {};
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < 33 || lat > 39.5 || lng < 124 || lng > 132 ||
      !locationInProvince(province, lat, lng)) throw new InputError("주소와 좌표를 다시 확인해 주세요.");
  if (!categories.includes(draft.category)) throw new InputError("음식 종류를 선택해 주세요.");
  if (!["office", "region"].includes(draft.scope)) throw new InputError("등록할 목록을 선택해 주세요.");
  const value = { name, address, location: { lat, lng }, category: draft.category,
    scope: draft.scope, region: PROVINCES[province].id, district: region.district };
  if (draft.menuName || draft.price != null) {
    value.menuName = clean(draft.menuName, 80);
    if (draft.price != null) {
      if (!Number.isSafeInteger(draft.price) || draft.price < 1 || draft.price > 10000000) {
        throw new InputError("가격은 원 단위의 양수로 입력해 주세요.");
      }
      value.price = draft.price;
    }
  }
  return value;
}

export function toRestaurant(key, draft, now) {
  const d = validate(draft);
  const link = fromKey(key);
  return {
    slug: link.provider + "-" + link.id, name: d.name, address: d.address, location: d.location,
    category: d.category, area: d.district, ...(d.scope === "region" ? { district: d.district } : {}),
    ...(d.menuName ? { menu: [{ name: d.menuName, ...(d.price ? { price: d.price } : {}) }] } : {}),
    ...(link.provider === "naver" ? { naver: { placeId: link.id, url: link.url } }
      : { place: { kakaoId: link.id, kakaoUrl: link.url, address: d.address } }),
    tags: [], mentionCount: 0, addedAt: now, updatedAt: now,
  };
}
