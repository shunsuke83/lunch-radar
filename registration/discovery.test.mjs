import test from "node:test";
import assert from "node:assert/strict";
import { candidate, districts, duplicate, meters, recent, dateKST, midnight } from "./discovery-rules.mjs";
import { collect, firstKakaoPage, fetchPermits, kakaoRows, matchPermit, naverRows, permits, permitYears } from "./discovery-sources.mjs";
import { enqueue, rankCandidates, retryNetwork, runScan, scanMode } from "./discover.mjs";
import { trustedRun } from "./auth.mjs";
import { indexRow, InputError } from "./places.mjs";

const now = Date.parse("2026-12-31T15:02:00Z");
const office = { lat: 37.4852652574455, lng: 127.036620497399 };
const sample = { key: "naver:1200", name: "테스트국수 양재역점", address: "서울 서초구 남부순환로356길 87-1 2층",
  hint: "한식", category: "한식", newOpening: true, location: { lat: 37.485, lng: 127.037 } };
const other = { ...sample, key: "kakao:2200", name: "테스트 국수", newOpening: false };
const license = { apvpermymd: "2026-12-12", trdstategbn: "01", dtlstategbn: "01", trdstatenm: "영업/정상",
  dtlstatenm: "영업", dcbymd: " ", opnsfteamcode: "3210000", bplcnm: "(주)테스트국수",
  rdnwhladdr: "서울특별시 서초구 남부순환로356길 87-1, 2층", phone: "omitted" };
const licenses = permits({ DATA: [license] }, districts[0], now);
const catalog = { office, index: {}, rows: [] };
const n = { id: "1200", name: sample.name, x: "127.037", y: "37.485", category: sample.category,
  fullAddress: "서울특별시 서초구 양재동 1", roadAddress: "남부순환로356길 87-1 2층", businessCategory: "restaurant", newOpening: true };
const html = (...places) => "window.__APOLLO_STATE__ = " + JSON.stringify(Object.fromEntries(places.map((p, i) =>
  ["PlaceListBusinessesItem:" + i, p]))) + "; window.done = true;";
const kakao = JSON.stringify({ meta: { is_end: true }, documents: [
  { category_group_code: "FD6", id: "2200", place_name: other.name, category_name: "음식점 > 한식",
    x: n.x, y: n.y, road_address_name: sample.address }, { category_group_code: "CE7" },
] });

test("Korean calendar includes today and 89 previous days across the year boundary", () => {
  assert.equal(dateKST(now), "2027-01-01");
  assert.equal(midnight(now), Date.parse("2026-12-31T15:00:00Z"));
  assert.deepEqual(permitYears(now), ["2027", "2026"]);
  assert.deepEqual(permitYears(Date.parse("2026-12-01")), ["2026"]);
  assert(recent("2026-10-04", now));
  for (const d of ["2026-10-03", "2027-01-02", "2026-11-31", "yesterday", null]) assert(!recent(d, now));
});

test("Seoul data requires active general restaurant licenses and a unique name + road number", async () => {
  const excluded = [{ trdstategbn: "03" }, { dtlstategbn: "02" }, { trdstatenm: "폐업" },
    { dtlstatenm: "휴업" }, { dcbymd: "2026-12-20" }, { apvpermymd: "2024-01-01" }, { opnsfteamcode: "wrong" },
    { rdnwhladdr: "서울 강남구 가상로 2" }].map((r) => ({ ...license, ...r }));
  const list = await fetchPermits(districts[0], "2026", now, async (url, init) => {
    assert.equal(new URL(url).hostname, "datafile.seoul.go.kr");
    assert.equal(init.body.get("infId"), "OA-18673");
    assert.equal(init.body.get("txtFilter"), "2026");
    return Response.json({ DATA: [license, ...excluded] });
  });
  assert.deepEqual(list, [{ road: "서초구 남부순환로356길 87-1", name: "테스트국수", date: license.apvpermymd, dataset: "OA-18673" }]);
  assert.deepEqual(matchPermit(sample, list), { date: license.apvpermymd, dataset: "OA-18673" });
  assert(!matchPermit(sample, [...list, ...list]));
  assert(!matchPermit({ ...sample, name: "옆집" }, list));
  assert(!matchPermit({ ...sample, address: sample.address.replace("-1", "-2") }, list));
  assert.throws(() => permits({}, districts[0], now));
  assert.throws(() => permits({ DATA: [license] }, districts[1], now));
});

test("parse only restaurants with explicit newOpening flag, FD6 coordinates and canonical map IDs", () => {
  const data = naverRows(html(n, { ...n, businessCategory: "hotel" }, { ...n, isClosed: true },
    { ...n, category: "카페" }, { ...n, id: "5", newOpening: "true" }));
  assert.deepEqual(data, [sample, { ...sample, key: "naver:5", newOpening: false }]);
  const { newOpening, ...expected } = other;
  assert.deepEqual(kakaoRows(kakao), { rows: [expected], end: true });
  assert.throws(() => naverRows("<html>error</html>"));
  assert.throws(() => kakaoRows("{}"));
});

test("worker verifies map, evidence, strict radius and district and drops untrusted fields", () => {
  assert(meters(office, sample.location) < 100);
  const x = candidate({ ...other, newOpening: true, status: "approved", phone: "omitted", category: "unknown",
    scope: "region", discovery: { newOpening: true } }, office, now);
  assert.equal(x.details.scope, "office");
  assert.equal(x.details.category, "");
  assert.equal(x.details.discovery.newOpening, undefined);
  assert(!("phone" in x.details || "status" in x.details));
  const at = (m) => ({ lat: office.lat + m / 6371000 * 180 / Math.PI, lng: office.lng });
  assert(candidate({ ...sample, location: at(799.99) }, office, now));
  for (const input of [null, {}, ...[{ name: "<a>" }, { address: "서울 송파구 가상로 1" }, { key: "other:1" },
    { location: at(800.01) }, { location: { ...office, lat: NaN } }, { name: "테스트 임시휴업" },
    { permit: { dataset: "OA-18674", date: license.apvpermymd } },
    { permit: { dataset: "OA-18673", date: "2027-02-01" } }].map((p) => ({ ...sample, ...p }))]) {
    assert.throws(() => candidate(input, office, now), InputError);
  }
});

test("legacy, held and cross-provider hits block the entire group, stronger evidence ranks first", () => {
  const index = {};
  indexRow(index, { name: "이전 상호", availability: "inactive", legacySlugs: ["kakao-2200"] });
  const raw = [sample, other, { ...sample, key: "naver:314", name: "별개", newOpening: false, location: office }];
  const held = rankCandidates({ raw, licenses }, { ...catalog, index }, now);
  assert.equal(held.stats.catalog, 2);
  assert.deepEqual(held.picks.map((p) => p.name), ["별개"]);
  const fresh = rankCandidates({ raw: [...raw, null, sample], licenses }, catalog, now);
  assert.deepEqual(fresh.stats, { input: 5, invalid: 1, repeated: 2, catalog: 0 });
  assert.equal(fresh.picks[0].key, sample.key);
  assert.equal(fresh.picks[0].permit.date, license.apvpermymd);
  assert(!duplicate(sample, { ...other, name: "테스트국수집" }));
  assert(!duplicate(sample, { ...other, location: { lat: 37.488, lng: 127.037 } }));
  assert.equal(rankCandidates({ raw: [other], licenses }, { ...catalog, rows: [sample] }, now).picks.length, 0);
});

test("rotating category and targeted license search are bounded and isolated on partial failures", async () => {
  const calls = [];
  const http = { stopped: () => false, get: async (op, url, headers) => {
    calls.push(op);
    const u = new URL(url);
    if (op === "search") {
      assert(!headers.Authorization);
      return html(n);
    }
    assert.equal(u.hostname, "dapi.kakao.com");
    assert.equal(u.searchParams.get("category_group_code"), "FD6");
    assert.equal(headers.Authorization, "KakaoAK test");
    return kakao;
  } };
  const source = await collect({ office, key: "test", now, http, getPermits: async (district, year) => {
    if (district === districts[1]) throw new Error("not in logs");
    return year === "2026" ? licenses : [];
  } });
  assert.deepEqual(calls, ["search","search","search","category","category","category","keyword"]);
  assert.equal(source.raw.length, 7);
  assert(!JSON.stringify(source.reports).includes("not in logs"));
  const warnings = [];
  const result = await runScan({ catalog, source, now, remaining: 10, dryRun: true, log: (s, warn) => warn && warnings.push(s),
    request: async (body) => {
      assert(body.dryRun);
      assert.equal(body.rows.length, 1);
      return { results: ["eligible"], remaining: 9 };
    } });
  assert.equal(warnings.length, 1);
  assert.equal(result.both, 1);
  assert.equal(result.submitted, 0);
});

test("fail closed without map data, refuse invalid responses and skip queued items without spending quota", async () => {
  const source = await collect({ office, now, http: { stopped: () => false, get: async () => "error" }, getPermits: async () => licenses });
  let writes = 0;
  await assert.rejects(runScan({ source, now, catalog, request: () => writes++, log() {} }), /두 지도/);
  assert.equal(writes, 0);
  await assert.rejects(enqueue([sample], 1, false, async () => ({})));
  await assert.rejects(enqueue([sample], 1, true, async () => ({ results: ["submitted"], remaining: 0 })));
  const r = await enqueue([other, sample, other], 1, false, async () => ({ results: [writes++ ? "submitted" : "queued"], remaining: 1 }));
  assert.equal(r.queued, 1);
  assert.equal(r.submitted, 1);
  assert.equal(r.deferred, 1);
});

test("runner identity is scoped to discovery only", () => {
  const claims = { repository: "shunsuke83/lunch-radar", repository_id: "1447705583", repository_owner_id: "191452684",
    ref: "refs/heads/main", runner_environment: "github-hosted", actor_id: "191452684",
    workflow_ref: "shunsuke83/lunch-radar/.github/workflows/discover-restaurants.yml@refs/heads/main" };
  for (const event_name of ["schedule", "workflow_run", "workflow_dispatch"]) {
    const p = { ...claims, event_name };
    assert(trustedRun(p, false, true));
    assert(!trustedRun(p, false));
    assert(!trustedRun(p, true, true));
    for (const key of ["ref", "repository_id", "repository_owner_id", "workflow_ref", "runner_environment", "event_name"]) {
      assert(!trustedRun({ ...p, [key]: "other" }, false, true));
    }
  }
  assert(!trustedRun({ ...claims, event_name: "workflow_dispatch", actor_id: "other" }, false, true));
});

test("reuse the first FD6 page, retry only transient connection errors before intake", async () => {
  const urls = [];
  const http = { stopped: () => false, get: async (op, url) => {
    if (op === "search") return html(n);
    urls.push(url);
    return kakao;
  } };
  const firstPage = await firstKakaoPage(office, "test", http);
  assert.equal(firstPage.rows[0].key, other.key);
  const result = await collect({ office, key: "test", now, http, firstPage, getPermits: async () => [] });
  assert.equal(result.reports.at(-1).records, 3);
  assert.equal(urls.length, 3);
  assert.equal(new Set(urls).size, 3);
  const failed = await firstKakaoPage(office, "test", { get: async () => { throw { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } }; } });
  assert(retryNetwork(failed.error, []));
  assert(!retryNetwork(failed.error, ["--retry-network"]));
  for (const e of ["HTTP_401", "HTTP_403", "HTTP_429", "INVALID_PAGE", "KEY_MISSING", undefined]) {
    assert(!retryNetwork(e, []));
  }
  const fallback = await collect({ office, key: "test", now, http, firstPage: failed, getPermits: async () => [] });
  assert.deepEqual(fallback.reports.at(-1).issues, ["UND_ERR_CONNECT_TIMEOUT"]);
  assert.equal(urls.length, 3);
  assert.equal(fallback.raw.length, 3);
});

test("fresh runner retains manual preview, one-time deployment and daily cap semantics", () => {
  const deploy = { GITHUB_EVENT_NAME: "workflow_run" };
  const manual = { GITHUB_EVENT_NAME: "workflow_dispatch" };
  const scheduled = { GITHUB_EVENT_NAME: "schedule" };
  for (const args of [[], ["--retry-network"]]) {
    assert.equal(scanMode(deploy, args, { total: 0, remaining: 10 }), "intake");
    assert.equal(scanMode(deploy, args, { total: 10, remaining: 0 }), "verify");
    assert.equal(scanMode(deploy, args, { total: 10, remaining: 10 }), "verify");
    assert.equal(scanMode(manual, args, { remaining: 10 }), "preview");
    assert.equal(scanMode({ ...manual, DRY_RUN: "true" }, args, { remaining: 0 }), "preview");
    assert.equal(scanMode({ ...manual, DRY_RUN: "false" }, args, { remaining: 10 }), "intake");
    assert.equal(scanMode(scheduled, args, { remaining: 10 }), "intake");
    assert.equal(scanMode(scheduled, args, { remaining: 0 }), "preview");
  }
});
