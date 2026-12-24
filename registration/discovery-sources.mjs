import { apolloState } from "../lunch-spots/scripts/lib/naver-detail.ts";
import { MapHttp, MapError, networkCode } from "../lunch-spots/scripts/lib/map-http.ts";
import { categories, normalize } from "./places.mjs";
import { addressKey, branch, districts, firstDay, dateKST, radius, recent } from "./discovery-rules.mjs";

const agent = { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)", "Accept-Language": "ko-KR,ko;q=0.9" };
const text = (v) => typeof v === "string" ? v.trim() : "";
const typeRules = [
  ["분식", /김밥|떡볶이|분식/], ["샐러드", /샐러드|포케/], ["일식", /일식|초밥|스시|일본식|돈[까가]스|돈카츠|라멘|우동/],
  ["양식", /양식|이탈리|파스타|피자|스테이크|햄버거/], ["중식", /중식|중국|마라탕|짜장|짬뽕/],
  ["아시안", /아시아|태국|베트남|인도요리|쌀국수/], ["주점", /주점|요리주점|술집|호프/],
  ["한식", /한식|국밥|찌개|해장국|한정식|닭갈비|곰탕|설렁탕|냉면|백반|삼겹살|불고기/],
];
const excluded = /카페|커피|제과|디저트|베이커리|배달전문|유흥주점|단란주점/;
function cuisine(value) {
  return categories.includes(value) ? value : typeRules.find(([, re]) => re.test(value))?.[0] ?? "";
}

export function naverRows(html) {
  const state = apolloState(html);
  if (!state || !Object.keys(state).some((k) => k.startsWith("PlaceListBusinessesItem:"))) throw new Error("INVALID_PAGE");
  const rows = [];
  for (const [k, v] of Object.entries(state)) {
    if (!k.startsWith("PlaceListBusinessesItem:") || v?.businessCategory !== "restaurant" || v.isClosed === true) continue;
    const district = text(v.fullAddress).match(/^서울(?:특별시)?\s+(강남구|서초구)\s/);
    const street = text(v.roadAddress);
    const address = street && district && !street.startsWith("서울") ? "서울 " + district[1] + " " + street :
      street.startsWith("서울") ? street : text(v.fullAddress);
    const hint = text(v.category);
    if (excluded.test(hint)) continue;
    rows.push({ key: "naver:" + v.id, name: text(v.name), address, hint, category: cuisine(hint),
      location: { lat: Number(v.y), lng: Number(v.x) }, newOpening: v.newOpening === true });
  }
  return rows;
}

export function kakaoRows(body) {
  const parsed = JSON.parse(body);
  if (!Array.isArray(parsed.documents) || typeof parsed.meta?.is_end !== "boolean") throw new Error("INVALID_PAGE");
  const rows = parsed.documents.filter((v) => v?.category_group_code === "FD6" &&
    !excluded.test(text(v.category_name))).map((v) => {
    const type = text(v.category_name);
    const hint = type.split(" > ").slice(1).join(" · ").slice(0, 45);
    return { key: "kakao:" + v.id, name: text(v.place_name), hint, category: cuisine(type),
      address: text(v.road_address_name) || text(v.address_name),
      location: { lat: Number(v.y), lng: Number(v.x) } };
  });
  return { rows, end: parsed.meta.is_end };
}

export function permits(json, district, now) {
  if (!Array.isArray(json?.DATA)) throw new Error("INVALID_PERMIT_FILE");
  const result = [];
  for (const row of json.DATA) {
    const date = text(row.apvpermymd);
    if (text(row.opnsfteamcode) !== district.code || !recent(date, now) || text(row.dcbymd) ||
        text(row.trdstategbn) !== "01" || text(row.dtlstategbn) !== "01" ||
        text(row.trdstatenm) !== "영업/정상" || text(row.dtlstatenm) !== "영업") continue;
    const name = text(row.bplcnm).replace(/^(?:㈜|\(주\)|주식회사)\s*/, "");
    const road = addressKey(row.rdnwhladdr);
    if (!name || !road.startsWith(district.name + " ")) continue;
    result.push({ name, road, date, dataset: district.id });
  }
  if (json.DATA.length && !json.DATA.some((r) => text(r.opnsfteamcode) === district.code && text(r.apvpermymd))) {
    throw new Error("INVALID_DISTRICT");
  }
  return result;
}

// A license is not an opening date. Require a map ID, matching name and street number.
export function matchPermit(row, list) {
  const road = addressKey(row.address);
  if (!road) return;
  const hits = list.filter((p) => p.road === road && normalize(p.name) === normalize(row.name));
  if (hits.length === 1) return { date: hits[0].date, dataset: hits[0].dataset };
  if (hits.length > 1) return;
  const similar = list.filter((p) => p.road === road && branch(p.name) === branch(row.name));
  if (similar.length === 1) return { date: similar[0].date, dataset: similar[0].dataset };
}

export function permitYears(now) {
  return [...new Set([dateKST(now).slice(0, 4), firstDay(now).slice(0, 4)])];
}

export async function fetchPermits(district, year, now, request = fetch) {
  // Seoul Open Data Plaza's public district JSON download, filtered by license year.
  const params = new URLSearchParams({ srvType: "S", infId: district.id, serviceKind: "1", pageNo: "1",
    gridTotalCnt: "", ssUserId: "SAMPLE_VIEW", strWhere: " AND OPNSFTEAMCODE = " + district.code,
    strOrderby: "", filterCol: "APVPERMYMD", txtFilter: year });
  const response = await request("https://datafile.seoul.go.kr/bigfile/iot/sheet/json/download.do", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(35000), body: params,
    headers: { Referer: "https://data.seoul.go.kr/dataList/" + district.id + "/S/1/datasetView.do" },
  });
  if (!response.ok) throw new Error("HTTP_" + response.status);
  const content = await response.text();
  if (content.length > 16000000) throw new Error("INVALID_PERMIT_FILE");
  return permits(JSON.parse(content), district, now);
}

function failureCode(err) {
  if (err instanceof MapError) return err.code;
  if (err instanceof SyntaxError) return "INVALID_JSON";
  return /^(?:HTTP_\d{3}|INVALID_(?:PAGE|PERMIT_FILE|DISTRICT))$/.test(err?.message) ? err.message : networkCode(err);
}

async function categoryPage(http, headers, x, y, distance, page) {
  const params = new URLSearchParams({ category_group_code: "FD6", x: String(x), y: String(y),
    radius: String(distance), sort: "distance", size: "15", page: String(page) });
  return kakaoRows(await http.get("category", "https://dapi.kakao.com/v2/local/search/category.json?" + params, headers));
}

// Read the first real page before contacting other sources. A fresh runner can retry
// a connection failure before any insert. Keep the successful page for the scan.
export async function firstKakaoPage(office, key, http = new MapHttp(16000)) {
  if (!key) return { error: "KEY_MISSING" };
  try {
    return await categoryPage(http, { Authorization: "KakaoAK " + key }, office.lng, office.lat, radius, 1);
  } catch (err) { return { error: failureCode(err) }; }
}

export async function collect({ office, key, now, http = new MapHttp(16000), getPermits = fetchPermits, firstPage }) {
  const reports = [], raw = [], licenses = [];
  const index = Math.floor(Date.parse(dateKST(now)) / 86400000);
  async function source(label, fn) {
    const log = { label, success: 0, records: 0, issues: [] };
    reports.push(log);
    async function attempt(task) {
      try {
        const data = await task();
        log.success++;
        log.records += (data.rows ?? data).length;
        return data;
      } catch (err) {
        log.issues.push(failureCode(err));
      }
    }
    await fn(attempt);
  }

  for (const district of districts) await source("서울시 " + district.name, async (attempt) => {
    for (const year of permitYears(now)) {
      const data = await attempt(() => getPermits(district, year, now));
      if (data) licenses.push(...data);
    }
  });
  await source("네이버", async (attempt) => {
    const rotate = ["양재역 한식", "양재역 중식", "양재역 일식", "양재역 분식", "양재역 국밥", "양재역 양식", "양재역 점심"];
    for (const query of ["양재역 맛집", "뱅뱅사거리 맛집", rotate[index % rotate.length]]) {
      if (http.stopped("search")) break;
      const params = new URLSearchParams({ query, x: String(office.lng), y: String(office.lat) });
      const data = await attempt(async () => naverRows(await http.get("search",
        "https://m.place.naver.com/restaurant/list?" + params, agent)));
      if (data) raw.push(...data);
    }
  });
  // Rotate off-center searches to cover streets beyond the first pages in a dense neighborhood.
  if (!key || firstPage?.error) reports.push({ label: "카카오", success: 0, records: 0, issues: [firstPage?.error ?? "KEY_MISSING"] });
  else {
    const headers = { Authorization: "KakaoAK " + key };
    await source("카카오", async (attempt) => {
      for (const turn of [-1, index % 8, (index + 4) % 8]) {
        const angle = turn * Math.PI / 4;
        const x = office.lng + (turn < 0 ? 0 : 460 * Math.cos(angle) / 89000);
        const y = office.lat + (turn < 0 ? 0 : 460 * Math.sin(angle) / 111000);
        for (let page = 1; page <= 3 && !http.stopped("category"); page++) {
          const data = await attempt(() => turn === -1 && page === 1 && firstPage
            ? firstPage : categoryPage(http, headers, x, y, turn < 0 ? radius : 330, page));
          if (!data) break;
          raw.push(...data.rows);
          if (data.end) break;
        }
      }
      // Prioritize recent local licenses on the streets of the office catchment.
      const near = licenses.filter((p) => / (?:남부순환로|강남대로|도곡로|바우뫼로|효령로|양재천로|논현로)/.test(p.road))
        .sort((a, b) => b.date.localeCompare(a.date) || a.road.localeCompare(b.road));
      const unique = [...new Map(near.map((p) => [p.road + "|" + p.name, p])).values()];
      const scan = [...unique.slice(0, 4)];
      const pool = unique.slice(4);
      for (let i = 0; i < Math.min(pool.length, 8); i++) scan.push(pool[(index * 8 + i) % pool.length]);
      for (const permit of scan) {
        if (http.stopped("keyword")) break;
        const params = new URLSearchParams({ query: permit.name, x: String(office.lng), y: String(office.lat),
          category_group_code: "FD6", radius: String(radius), sort: "distance", size: "5" });
        const data = await attempt(async () => kakaoRows(await http.get("keyword",
          "https://dapi.kakao.com/v2/local/search/keyword.json?" + params, headers)));
        if (data) raw.push(...data.rows.filter((row) => matchPermit(row, [permit])));
      }
    });
  }
  return { raw, licenses, reports };
}
