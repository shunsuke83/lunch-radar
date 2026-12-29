// Map lookups for existing places. The read-only hours audit shares the same host limits.
import { mapHttp, MapError } from "./map-http.ts";
export { sleep } from "./map-http.ts";
import type { GeoPoint, Restaurant } from "./restaurants.ts";
import { matchesPlaceName } from "./place-match.ts";
import { apolloState, parseHome, parseMenu, type NaverPlaceDetail } from "./naver-detail.ts";
export { apolloState, type NaverPlaceDetail };

const MOBILE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)";

export function distanceM(a: GeoPoint, b: GeoPoint): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

export function setHostDelay(host: string, ms: number) {
  mapHttp.setDelay(host, ms);
}

const num = (v: unknown): number | undefined => {
  const n = Number(String(v ?? "").replace(/,/g, ""));
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

export type NaverHit = {
  placeId: string;
  name: string;
  point: GeoPoint;
  reviews?: number;
  /** Only when the owner publishes it. */
  score?: number;
};

/**
 * Naver Map place search (the mobile list page), unique match within
 * `maxMeters` of `near`. The list carries the review count and, unlike the
 * place page, the star score when the owner publishes it.
 */
export async function naverSearch(name: string, near: GeoPoint, maxMeters: number, placeId?: string): Promise<NaverHit | undefined> {
  const url = `https://m.place.naver.com/restaurant/list?query=${encodeURIComponent(name)}&x=${near.lng}&y=${near.lat}`;
  const state = apolloState(
    await mapHttp.get("search", url, { "User-Agent": MOBILE_UA, "Accept-Language": "ko-KR,ko;q=0.9" }),
  );
  if (!Object.keys(state).length) throw new MapError("search", "INVALID_PAGE");
  const hits = Object.entries(state)
    .filter(([k]) => k.startsWith("PlaceListBusinessesItem:"))
    .map(([, v]) => ({
      placeId: String(v.id),
      name: String(v.name ?? ""),
      point: { lat: Number(v.y), lng: Number(v.x) },
      reviews: num(v.visitorReviewCount),
      score: num(v.visitorReviewScore),
    }))
    .filter((h) => matchesPlaceName(name, h.name) && distanceM(near, h.point) <= maxMeters)
    .filter((h) => !placeId || h.placeId === placeId);
  return hits.length === 1 ? hits[0] : undefined;
}

export async function kakaoAddress(key: string, query: string): Promise<GeoPoint | undefined> {
  const url = `https://dapi.kakao.com/v2/local/search/address.json?${new URLSearchParams({ query })}`;
  const body = await mapHttp.get("address", url, { Authorization: `KakaoAK ${key}` });
  const { documents } = JSON.parse(body) as { documents: { x: string; y: string }[] };
  if (!Array.isArray(documents)) throw new MapError("address", "INVALID_RESPONSE");
  const doc = documents[0];
  if (!doc) return;
  const point = { lat: Number(doc.y), lng: Number(doc.x) };
  if (!Number.isFinite(point.lat) || !Number.isFinite(point.lng)) throw new MapError("address", "INVALID_POINT");
  return point;
}

export type KakaoPlace = {
  id: string;
  place_name: string;
  place_url: string;
  category_name?: string;
  x: string;
  y: string;
  road_address_name?: string;
  address_name?: string;
};

/** Kakao Local keyword search (official API, REST key), unique matching listing. */
export async function kakaoSearch(
  key: string,
  name: string,
  near: GeoPoint,
  radius: number,
  kakaoId?: string,
): Promise<KakaoPlace | undefined> {
  for (const category of ["FD6", "CE7", ""]) {
    const params = new URLSearchParams({
      query: name,
      x: String(near.lng),
      y: String(near.lat),
      radius: String(radius),
      sort: "distance",
      size: "5",
    });
    if (category) params.set("category_group_code", category);
    const body = await mapHttp.get("keyword", `https://dapi.kakao.com/v2/local/search/keyword.json?${params}`,
      { Authorization: `KakaoAK ${key}` });
    const { documents } = JSON.parse(body) as { documents: KakaoPlace[] };
    if (!Array.isArray(documents)) throw new MapError("keyword", "INVALID_RESPONSE");
    const hits = documents.filter((d) => matchesPlaceName(name, d.place_name) && (!kakaoId || d.id === kakaoId));
    if (hits.length > 1) return undefined;
    if (hits.length === 1) return hits[0];
  }
  return undefined;
}

/** Kakao Map review score from the place panel (no official API). */
export async function kakaoRating(kakaoId: string): Promise<{ score: number; count: number } | undefined> {
  const text = await mapHttp.get("rating", `https://place-api.map.kakao.com/places/panel3/${kakaoId}`, {
    "User-Agent": "Mozilla/5.0",
    Referer: "https://place.map.kakao.com/",
    pf: "web",
    appversion: "6.6.0",
  });
  const data = JSON.parse(text) as {
    kakaomap_review?: { score_set?: { average_score?: number; review_count?: number } };
  };
  const set = data.kakaomap_review?.score_set;
  if (!set?.review_count) return undefined;
  if (!Number.isSafeInteger(set.review_count) || set.review_count < 0 ||
      typeof set.average_score !== "number" || !Number.isFinite(set.average_score) ||
      set.average_score < 0 || set.average_score > 5) throw new MapError("rating", "INVALID_SCORE");
  return { score: Math.round(set.average_score * 10) / 10, count: set.review_count };
}

const placeHeaders = {
  "User-Agent": MOBILE_UA,
  "Accept-Language": "ko-KR,ko;q=0.9",
  Referer: "https://map.naver.com/",
};

export async function naverPlaceDetail(sid: string, includeMenu = true): Promise<NaverPlaceDetail> {
  const url = `https://m.place.naver.com/restaurant/${sid}`;
  const home = parseHome(sid, apolloState(await mapHttp.get("home", url + "/home", placeHeaders)));
  if (!includeMenu) return home;
  const menu = parseMenu(sid, apolloState(await mapHttp.get("menu", url + "/menu/list", placeHeaders)));
  return { ...home, menu };
}

/** One read per audit target. Abort the batch on throttling instead of retrying during refresh. */
export async function auditHome(sid: string): Promise<NaverPlaceDetail | undefined> {
  let state;
  try {
    state = apolloState(await mapHttp.get("home", "https://m.place.naver.com/restaurant/" + sid + "/home", placeHeaders));
  } catch (err) {
    if (err instanceof MapError && err.code === "HTTP_404") return;
    throw err;
  }
  if (!state["PlaceDetailBase:" + sid]) return;
  return parseHome(sid, state);
}

export function sameListing(row: Restaurant, detail: NaverPlaceDetail): boolean {
  if (!detail.name || (row.naver?.verifiedName !== detail.name && !matchesPlaceName(row.name, detail.name))) return false;
  if (row.location && detail.point) return distanceM(row.location, detail.point) <= 100;
  const address = row.address || row.place?.address;
  return !!address && !!detail.roadAddress && address === detail.roadAddress;
}

/** Kakao walk routing; returns path distance (m) and duration (sec). */
export async function kakaoWalkRoute(
  key: string,
  origin: GeoPoint,
  dest: GeoPoint,
): Promise<{ distanceM: number; durationSec: number; landingUrl?: string } | undefined> {
  const params = new URLSearchParams({
    start_x: String(origin.lng),
    start_y: String(origin.lat),
    end_x: String(dest.lng),
    end_y: String(dest.lat),
  });
  const body = await mapHttp.get("walk", `https://dapi.kakao.com/v2/routing/walk?${params}`,
    { Authorization: `KakaoAK ${key}` });
  const data = JSON.parse(body) as {
    route?: {
      properties?: { totalDistance?: number; totalTime?: number; landingUrl?: string };
      legs?: { properties?: { distance?: number; time?: number } }[];
    };
  };
  const props = data.route?.properties;
  const leg = data.route?.legs?.[0]?.properties;
  const distanceM = props?.totalDistance ?? leg?.distance;
  const durationSec = props?.totalTime ?? leg?.time;
  if (!distanceM || !Number.isFinite(distanceM) || distanceM < 0 ||
      !durationSec || !Number.isFinite(durationSec) || durationSec < 0) return undefined;
  return {
    distanceM: Math.round(distanceM),
    durationSec: Math.round(durationSec),
    landingUrl: props?.landingUrl,
  };
}
