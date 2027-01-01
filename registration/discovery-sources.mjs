import { apolloState } from "../lunch-spots/scripts/lib/naver-detail.ts";
import { MapHttp, MapError, networkCode } from "../lunch-spots/scripts/lib/map-http.ts";
import { categories, normalize } from "./places.mjs";
import { compareSite, premises, validPermitId } from "./premises.mjs";
import { addressKey, branch, districts, firstDay, dateKST, radius, recent, recentlyChanged, validDate, evidenceSince } from "./discovery-rules.mjs";

const agent = { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)", "Accept-Language": "ko-KR,ko;q=0.9" };
const text = (v) => typeof v === "string" ? v.trim() : "";
const typeRules = [
  ["분식", /김밥|떡볶이|분식/], ["샐러드", /샐러드|포케/], ["일식", /일식|초밥|스시|일본식|돈[까가]스|돈카츠|라멘|우동/],
  ["양식", /양식|이탈리|파스타|피자|스테이크|햄버거/], ["중식", /중식|중국|마라탕|짜장|짬뽕/],
  ["아시안", /아시아|태국|베트남|인도요리|쌀국수/], ["주점", /주점|요리주점|술집|호프/],
  ["한식", /한식|국밥|감자탕|주꾸미|곱창|찌개|해장국|한정식|닭갈비|곰탕|설렁탕|냉면|백반|삼겹살|불고기/],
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

// Only look up an existing review target. This path never enqueues search results.
export async function otherListings(http, row, key) {
  const params = new URLSearchParams({ query: row.name, x: String(row.location.lng), y: String(row.location.lat) });
  if (row.key.startsWith("kakao:")) {
    return naverRows(await http.get("search", "https://m.place.naver.com/restaurant/list?" + params, agent));
  }
  if (!key) return [];
  params.set("category_group_code", "FD6");
  params.set("radius", "100");
  return kakaoRows(await http.get("keyword", "https://dapi.kakao.com/v2/local/search/keyword.json?" + params,
    { Authorization: "KakaoAK " + key })).rows;
}

export function permits(json, district, now, historical = false) {
  if (!Array.isArray(json?.DATA)) throw new Error("INVALID_PERMIT_FILE");
  const result = [];
  for (const row of json.DATA) {
    const date = text(row.apvpermymd);
    const modified = text(row.lastmodts).slice(0, 10);
    const id = text(row.mgtno);
    const identified = validPermitId(id) && id.startsWith(district.code + "-");
    const changed = identified && recentlyChanged(modified, now) && modified > date;
    if (text(row.opnsfteamcode) !== district.code || !validDate(date) || date > dateKST(now) || (!historical && !recent(date, now) && !changed) || text(row.dcbymd) ||
        text(row.trdstategbn) !== "01" || text(row.dtlstategbn) !== "01" ||
        text(row.trdstatenm) !== "영업/정상" || text(row.dtlstatenm) !== "영업") continue;
    const name = text(row.bplcnm).replace(/^(?:㈜|\(주\)|주식회사)\s*/, "");
    const road = addressKey(row.rdnwhladdr);
    if (!name || !road.startsWith(district.name + " ")) continue;
    result.push({ name, road, date, dataset: district.id,
      ...(identified ? { id, site: premises(row.rdnwhladdr), ...(historical ? { address: text(row.rdnwhladdr) } : {}) } : {}), ...(changed ? { modified } : {}) });
  }
  if (json.DATA.length && !json.DATA.some((r) => text(r.opnsfteamcode) === district.code && text(r.apvpermymd))) {
    throw new Error("INVALID_DISTRICT");
  }
  return result;
}

// Strip only known legal-name decorations and local branch suffixes. A substring
// match or the street number alone can attach a neighbouring restaurant's permit.
const brand = (name) => branch(name).replace(/^나를위한식사(?=샤브한끼$)/, "");
export function matchPermit(row, list) {
  const site = premises(row.address);
  if (!site.road) return;
  const possible = list.filter((p) => p.road === site.road && compareSite(site, p.site) !== "different");
  const exact = possible.filter((p) => normalize(p.name) === normalize(row.name));
  const hits = exact.length ? exact : possible.filter((p) => brand(p.name) === brand(row.name));
  if (hits.length !== 1) return;
  const { date, dataset, id, modified, name } = hits[0];
  return { date, dataset, ...(id ? { id, legalName: name } : {}), ...(modified ? { modified } : {}) };
}

export function permitYears(now) {
  return [...new Set([dateKST(now).slice(0, 4), firstDay(now).slice(0, 4)])];
}

export async function fetchPermits(district, year, now, request = fetch, column = "APVPERMYMD") {
  // Seoul Open Data Plaza's public district JSON download, filtered by approval or last change.
  const params = new URLSearchParams({ srvType: "S", infId: district.id, serviceKind: "1", pageNo: "1",
    gridTotalCnt: "", ssUserId: "SAMPLE_VIEW", strWhere: " AND OPNSFTEAMCODE = " + district.code,
    strOrderby: "", filterCol: column, txtFilter: year });
  const response = await request("https://datafile.seoul.go.kr/bigfile/iot/sheet/json/download.do", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(35000), body: params,
    headers: { Referer: "https://data.seoul.go.kr/dataList/" + district.id + "/S/1/datasetView.do" },
  });
  if (!response.ok) throw new Error("HTTP_" + response.status);
  const content = await response.text();
  if (content.length > 16000000) throw new Error("INVALID_PERMIT_FILE");
  return permits(JSON.parse(content), district, now, column === "RDNWHLADDR");
}

// A stale permit under another trade name is a review lead only. Never assign
// its dates or management number to the new listing based on location alone.
export async function lookupHistory(row, now, request = fetch) {
  const site = premises(row.address);
  const district = districts.find((d) => site.road?.startsWith(d.name + " "));
  if (!district || !(site.floor || site.units.length)) return;
  const road = site.road.slice(district.name.length + 1);
  const list = await fetchPermits(district, road, now, request, "RDNWHLADDR");
  if (matchPermit(row, list)) return;
  const hits = list.filter((p) => p.id && ["floor", "unit"].includes(compareSite(site, p.site)));
  if (hits.length !== 1 || brand(hits[0].name) === brand(row.name)) return;
  const { name, address, id } = hits[0];
  return { name, address, id };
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

  const uniquePermits = new Map();
  for (const district of districts) await source("서울시 " + district.name, async (attempt) => {
    const changedYears = new Set([dateKST(now).slice(0, 4), evidenceSince(now).slice(0, 4)]);
    for (const [column, years] of [["APVPERMYMD", permitYears(now)], ["LASTMODTS", changedYears]]) {
      for (const year of years) {
        const data = await attempt(() => getPermits(district, year, now, undefined, column));
        for (const record of data ?? []) {
          const key = record.id || [record.dataset, record.road, record.name, record.date].join("|");
          const old = uniquePermits.get(key);
          if (!old || (old.modified ?? old.date) < (record.modified ?? record.date)) uniquePermits.set(key, record);
        }
      }
    }
  });
  licenses.push(...uniquePermits.values());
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
        .sort((a, b) => (b.modified ?? b.date).localeCompare(a.modified ?? a.date) || a.road.localeCompare(b.road));
      const unique = [...new Map(near.map((p) => [p.road + "|" + p.name, p])).values()];
      const scan = [...unique.slice(0, 4)];
      const pool = unique.slice(4);
      for (let i = 0; i < Math.min(pool.length, 8); i++) scan.push(pool[(index * 8 + i) % pool.length]);
      for (const permit of scan) {
        if (http.stopped("keyword")) break;
        const params = new URLSearchParams({ query: brand(permit.name), x: String(office.lng), y: String(office.lat),
          category_group_code: "FD6", radius: String(radius), sort: "distance", size: "5" });
        const data = await attempt(async () => kakaoRows(await http.get("keyword",
          "https://dapi.kakao.com/v2/local/search/keyword.json?" + params, headers)));
        if (data) raw.push(...data.rows.filter((row) => matchPermit(row, [permit])));
      }
    });
  }
  return { raw, licenses, reports };
}
