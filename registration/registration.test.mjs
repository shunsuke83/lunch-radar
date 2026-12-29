import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { trustedRun, digest } from "./auth.mjs";
import { parseLink, fromKey, resolveLink, validate, indexRow, inCatalog, identity, samePlace } from "./places.mjs";
import { handle, initialize } from "./queue.mjs";
import { publish } from "./publish.mjs";
import { repeated, splitLinks } from "../web/src/lib/submission.ts";

const draft = { name: "테스트식당 양재점", address: "서울 서초구 가상로 110", location: { lat: 37.488, lng: 127.034 },
  category: "한식", menuName: "국수", price: 10000, scope: "office" };
const url = fromKey("naver:123").url;
const kakao = fromKey("kakao:456").url;
const share = "https://naver.me/GpCT6pRe";
const origin = "https://shunsuke83.github.io";
const secret = "a".repeat(64);
const runner = "unit-test-only";
const discovery = "discovery-fixture";
const office = { lat: 37.4852652574455, lng: 127.036620497399 };

function sqlite(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const db = {
    prepare(q) {
      const statement = sql.prepare(q);
      let params = [];
      return {
        bind(...values) { params = values; return this; },
        first() { return statement.get(...params) ?? null; },
        all() { return { results: statement.all(...params) }; },
        run() { const { changes, lastInsertRowid } = statement.run(...params); return { meta: { changes, last_row_id: lastInsertRowid } }; },
      };
    },
    batch(statements) { return statements.map((s) => s.run()); },
  };
  return db;
}

async function fixture(t) {
  const DB = sqlite(t);
  await initialize(DB);
  const idx = {};
  const nearby = { office, rows: [] };
  const env = { DB, ASSETS: { fetch: async (path) => Response.json(path.endsWith("/nearby.json") ? nearby : idx[path.match(/(\d+)\.json$/)[1]] || {}) } };
  let now = Date.now();
  const network = async (link, options) => {
    if (link === share) return new Response(null, { status: 307, headers: { location: url + "?from=share" } });
    if (link.includes("m.place.naver.com/restaurant/123")) {
      const state = { "PlaceDetailBase:123": { name: draft.name, id: "123", roadAddress: draft.address, category: "한식",
        coordinate: { x: 127.034, y: 37.488 } }, "PlaceMenuItem:1": { name: "국수", price: { priceType: "fixed", displayText: "10,000원" } } };
      return new Response("window.__APOLLO_STATE__ = " + JSON.stringify(state) + "; window.done=1;");
    }
    if (link.includes("places/panel3/456")) return Response.json({ summary: {
      confirm_id: "456", name: "테스트 식당 양재점", category: { name2: "한식" },
      point: { lat: 37.4881, lon: 127.034 }, address: { road: draft.address + " 1층" },
    } });
    return new Response(null, { status: 404 });
  };
  const call = async (action, data = {}, token, source = origin) => {
    const res = await handle(new Request("https://lunch-radar.pages.dev/api/submissions", { method: "POST",
      headers: { Origin: source, "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
      body: JSON.stringify({ action, ...data }) }), env, { network, authorize: async (value, _pairing, scan) => value === (scan ? discovery : runner), now: ++now });
    return { status: res.status, ...await res.json() };
  };
  const pair = async () => assert.equal((await call("pair", { code: await digest(secret) }, runner)).paired, true);
  return { call, pair, idx, env, nearby, advance: (ms) => { now += ms; } };
}

test("mobile, desktop and shared place paths canonicalize without tracking fields", async () => {
  for (const candidate of [url, url + "?c=12&token=fake", "https://m.place.naver.com/restaurant/123/home",
    "https://map.naver.com/p/search/foo/place/123", "https://map.naver.com/v5/entry/place/123",
    "https://pcmap.place.naver.com/place/123/menu/list"]) assert.equal(parseLink(candidate).url, url);
  for (const value of [kakao, "https://map.kakao.com/link/map/456", "https://map.kakao.com/?itemId=456",
    "https://map.kakao.com/link/to/매장,456", "https://m.map.kakao.com/actions/detailView?id=456"]) assert.equal(parseLink(value).url, kakao);
  for (const [s, target] of [[share, url], ["https://kko.to/AbC_De2", kakao]]) {
    const resolved = await resolveLink(s, async (u, opts) => {
      assert.equal(opts.redirect, "manual");
      assert.equal(u, s);
      return new Response(null, { status: 302, headers: { location: target + "?tracking=redacted" } });
    });
    assert.equal(resolved.url, target);
  }
});

test("unsupported schemes, lookalike hosts, credentials, invalid IDs, redirect escape and cycles fail closed", async () => {
  for (const bad of ["http://place.map.kakao.com/456", "https://naver.me.evil.invalid/AbCd1",
    "https://user@map.naver.com/p/entry/place/123", "https://naver.me:9999/AbCd1", "https://map.kakao.com/link/map/0",
    "https://map.kakao.com/link/map/명칭,37.4,127.1", "https://map.naver.com/p/search/test", "file:///tmp/x"]) {
    await assert.rejects(resolveLink(bad, () => assert.fail("unexpected fetch")));
  }
  for (const redirect of [share, "https://example.invalid/abc"]) {
    let calls = 0;
    await assert.rejects(resolveLink(share, async () => {
      calls++;
      return new Response(null, { status: 301, headers: { location: redirect } });
    }));
    assert.equal(calls, redirect === share ? 3 : 1);
  }
});

test("batch retains row order, invalid entries and cross-provider repeats but distinguishes branches", () => {
  assert.deepEqual(splitLinks("이름 " + url + "\n\n" + kakao + " " + share + "\r\nbad"), [url, kakao, share, "bad"]);
  assert(repeated({ key: "naver:123" }, { key: "naver:123" }));
  assert(repeated({ details: draft }, { details: { ...draft, name: "테스트식당양재점" } }));
  assert(!repeated({ details: draft }, { details: { ...draft, name: "테스트식당 강남점" } }));
  assert(!samePlace(identity(draft), identity({ ...draft, address: "서울 서초구 가상로 200", location: { lat: 37.49, lng: 127.04 } })));
  const idx = {};
  indexRow(idx, { ...draft, slug: "x", legacySlugs: ["naver-123"], place: { kakaoId: "456" } });
  assert.equal(inCatalog(idx, "naver:123"), draft.name);
  assert.equal(inCatalog(idx, "kakao:456"), draft.name);
  assert.equal(inCatalog(idx, "kakao:999", { ...draft, address: "다른 표기" }), draft.name);
});

test("office and nationwide catalog IDs are checked on preview and again on submit", async (t) => {
  const { idx, call } = await fixture(t);
  assert.equal((await call("inspect", { link: share })).details.price, 10000);
  indexRow(idx, { ...draft, slug: "naver-123" });
  assert.equal((await call("submit", { link: url })).status, "exists");
  assert.equal((await call("inspect", { link: kakao })).status, "exists");
  assert.equal((await call("export", {}, runner)).rows.length, 0);
});

test("one pending row per listing across redirects and providers, private until approved", async (t) => {
  const { call, pair } = await fixture(t);
  const a = await call("submit", { link: share, details: { ...draft, name: "forged" }, status: "approved" });
  assert.equal(a.status, "submitted");
  assert.equal(a.details.name, draft.name);
  assert.equal((await call("submit", { link: url })).status, "queued");
  assert.equal((await call("submit", { link: kakao })).status, "queued");
  assert.equal((await call("export", {}, runner)).rows.length, 0);
  await pair();
  const pending = await call("list", { status: "pending" }, secret);
  assert.equal(pending.rows.length, 1);
  const { id, changed } = pending.rows[0];
  const payload = { id, changed, details: draft };
  assert.equal((await call("approve", payload)).status, 403);
  assert.equal((await call("approve", payload, secret)).status, "approved");
  assert.equal((await call("reject", payload, secret)).status, 400);
  const approved = await call("export", {}, runner);
  assert.equal(approved.rows.length, 1);
  const receipt = { id, status: "published", changed: approved.rows[0].changed };
  assert.equal((await call("ack", { receipts: [receipt] }, secret)).status, 403);
  assert.equal((await call("ack", { receipts: [receipt] }, runner)).ok, true);
  assert.equal((await call("export", {}, runner)).rows.length, 0);
  assert.equal((await call("list", { status: "published" }, secret)).rows.length, 1);
});

test("incomplete profile is editable, invalid data and stale reviews blocked, rejection stays private", async (t) => {
  const { call, pair } = await fixture(t);
  await pair();
  await call("submit", { link: fromKey("naver:987").url });
  const { rows: [row] } = await call("list", { status: "pending" }, secret);
  const { id, changed } = row;
  assert.deepEqual(row.details, {});
  assert.equal((await call("approve", { id, changed, details: {} }, secret)).status, 400);
  assert.equal((await call("approve", { id, changed: 1, details: draft }, secret)).status, 400);
  assert.equal((await call("reject", { id, changed, note: "영업 종료" }, secret)).status, "rejected");
  assert.equal((await call("export", {}, runner)).rows.length, 0);
  assert.equal((await call("list", { status: "rejected" }, secret)).rows[0].note, "영업 종료");
  for (const change of [{ name: "" }, { location: { lat: 35, lng: 127 } }, { category: "bad" },
    { price: -1 }, { address: "?" }, { name: "<html>" }, { scope: "etc" }]) assert.throws(() => validate({ ...draft, ...change }));
});

test("admin requires the paired tab, login expires, logout revokes, requests are bounded", async (t) => {
  const { call, pair, advance } = await fixture(t);
  assert.equal((await call("pair", { code: secret }, secret)).status, 403);
  assert.equal((await call("list", { status: "pending" }, secret)).status, 403);
  await pair();
  assert.equal((await call("list", { status: "pending" }, await digest(secret))).status, 403);
  assert.equal((await call("list", { status: "pending" }, secret, "https://example.invalid")).status, 403);
  assert.equal((await call("logout", {}, secret)).ok, true);
  assert.equal((await call("list", { status: "pending" }, secret)).status, 403);
  await pair();
  advance(3600001);
  assert.equal((await call("list", { status: "pending" }, secret)).status, 403);
  assert.equal((await call("inspect", { link: "x".repeat(8400) })).status, 413);
  for (let n = 0; n < 100; n++) await call("inspect", { link: "invalid" });
  assert.equal((await call("inspect", { link: url })).status, 429);
});

test("runner claims exclude other workflows, forks, wrong branches and non-owner pairing", () => {
  const p = { actor_id: "191452684", repository: "shunsuke83/lunch-radar", repository_id: "1447705583",
    repository_owner_id: "191452684", workflow_ref: "shunsuke83/lunch-radar/.github/workflows/manage-submissions.yml@refs/heads/main",
    runner_environment: "github-hosted", ref: "refs/heads/main", event_name: "workflow_dispatch" };
  assert(trustedRun(p, true));
  for (const key of Object.keys(p)) assert(!trustedRun({ ...p, [key]: "different" }, true), key);
  assert(!trustedRun({ ...p, event_name: "workflow_run" }, true));
  assert(trustedRun({ ...p, event_name: "workflow_run" }, false));
});

test("publish appends only approvals, updates district counts, handles replay and races without replacing rows", (t) => {
  const root = mkdtempSync(join(tmpdir(), "lunch-approval-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "data"));
  mkdirSync(join(root, "public/regions"), { recursive: true });
  const office = "data/restaurants.json", regions = "data/regions.json", seoul = "public/regions/seoul.json";
  const read = (p) => JSON.parse(readFileSync(join(root, p)));
  const write = (p, v) => writeFileSync(join(root, p), JSON.stringify(v));
  const held = { name: "다른 식당", slug: "held", availability: "inactive" };
  write(office, { restaurants: [held] });
  write(regions, { regions: [{ id: "seoul", count: 0, districts: [] }] });
  write(seoul, { restaurants: [] });
  write("public/regions/seoul.summary.json", { restaurants: [] });
  function row(id, key, details) { return { changed: 101, status: "approved", id, key, details }; }
  const approvals = [row(1, "naver:123", { ...draft, discovery: {
    permit: { id: "3210000-101-2026-00678", legalName: "인허가명" }, previous: { name: "폐업 매장" } } }),
    row(2, "kakao:456", { ...draft, name: "다른 지점", scope: "region" }),
    row(3, "kakao:333", draft)];
  assert.throws(() => publish(root, [{ ...approvals[0], status: "pending" }]));
  const first = publish(root, approvals);
  assert.equal(first.added, 2);
  assert.deepEqual(first.receipts.map((r) => r.status), ["published", "published", "conflict"]);
  assert.deepEqual(read(office).restaurants[0], held);
  assert.equal(read(office).restaurants[1].naver.placeId, "123");
  assert.equal(read(office).restaurants[1].permitId, "3210000-101-2026-00678");
  assert.equal(read(office).restaurants[1].discovery, undefined);
  assert.equal(read(seoul).restaurants[0].place.kakaoId, "456");
  assert.equal(read("public/regions/seoul.summary.json").restaurants.length, 1);
  assert.deepEqual(read(regions).regions[0].districts, [{ name: "서초구", count: 1 }]);
  const second = publish(root, approvals);
  assert.equal(second.added, 0);
  assert.deepEqual(first.receipts, second.receipts);
  assert.equal(read(office).restaurants.length, 2);
});

const found = { ...draft, name: "테스트식당", key: "naver:123", newOpening: true, status: "approved", hint: "한식" };

test("automated intake is pending only, admin filter works and approval keeps original evidence", async (t) => {
  const { call, pair } = await fixture(t);
  await pair();
  const body = { dryRun: false, rows: [found] };
  for (const token of [undefined, secret, runner]) {
    assert.equal((await call("discover", body, token)).status, 403);
    assert.equal((await call("discoveryState", {}, token)).status, 403);
  }
  for (const action of ["list", "approve", "ack", "pair", "export"]) assert.equal((await call(action, {}, discovery)).status, 403);
  assert.equal((await call("discover", { rows: [found] }, discovery)).status, 400);
  assert.equal((await call("discover", { dryRun: true, rows: Array(5).fill(found) }, discovery)).status, 400);
  assert.deepEqual((await call("discover", { ...body, dryRun: true }, discovery)).results, ["eligible"]);
  assert.equal((await call("discoveryState", {}, discovery)).total, 0);
  assert.deepEqual((await call("discover", body, discovery)).results, ["submitted"]);
  assert.deepEqual((await call("discover", body, discovery)).results, ["queued"]);
  assert.equal((await call("submit", { link: kakao })).status, "queued");
  assert.equal((await call("submit", { link: fromKey("naver:777").url, discovery: {} })).status, "submitted");
  assert.equal((await call("export", {}, runner)).rows.length, 0);
  const list = (source) => call("list", { status: "pending", source }, secret);
  assert.equal((await list("manual")).counts.pending, 1);
  assert.equal((await list("auto")).rows.length, 1);
  assert.equal((await list("other")).status, 400);
  const { rows: [row], counts } = await list("opening");
  assert.equal(counts.pending, 1);
  assert.equal(row.status, "pending");
  assert.equal(row.details.discovery.newOpening, true);
  assert.equal(row.details.scope, "office");
  assert(!row.details.status && !row.details.price);
  const approved = await call("approve", { id: row.id, changed: row.changed,
    details: { ...draft, discovery: { found: "invalid" } } }, secret);
  assert.equal(approved.status, "approved");
  const { rows } = await call("export", {}, runner);
  assert.deepEqual(rows[0].details.discovery, row.details.discovery);
  assert.deepEqual(await call("discoveryState", {}, discovery), { status: 200, pending: 0, total: 1, today: 1, remaining: 9 });
});

test("recheck catalog and all statuses including a rejection on the other map", async (t) => {
  const { call, pair, idx, nearby } = await fixture(t);
  const scan = async (...rows) => (await call("discover", { rows, dryRun: false }, discovery)).results;
  indexRow(idx, { name: "기존 식당", naver: { placeId: "150" } });
  nearby.rows.push({ name: "가상 분식 양재직영점", location: draft.location });
  assert.deepEqual(await scan(null, { ...found, key: "naver:150" }, { ...found, name: "가상분식" },
    { ...found, location: { lat: 37, lng: 127 } }), ["invalid", "exists", "exists", "invalid"]);
  await pair();
  assert.equal((await call("submit", { link: url })).status, "submitted");
  const { rows: [row] } = await call("list", { status: "pending" }, secret);
  const other = { ...found, key: "kakao:456", name: "테스트 식당" };
  assert.deepEqual(await scan(other), ["queued"]);
  await call("reject", { id: row.id, changed: row.changed }, secret);
  assert.deepEqual(await scan(found, other), ["queued", "queued"]);
  assert.equal((await call("discoveryState", {}, discovery)).total, 0);
});

test("automatic cap survives multiple requests, resets daily, stops at 50 and leaves manual slots", async (t) => {
  const { call, advance } = await fixture(t);
  let i = 10000;
  const send = (n) => call("discover", { dryRun: false, rows: Array.from({ length: n }, () =>
    ({ ...found, key: "naver:" + (++i), name: "가상 후보 " + i })) }, discovery);
  const state = () => call("discoveryState", {}, discovery);
  for (let day = 0; day < 5; day++) {
    assert.equal((await state()).remaining, 10);
    await send(4);
    await send(4);
    assert.deepEqual((await send(4)).results, ["submitted", "submitted", "limit", "limit"]);
    assert.equal((await state()).today, 10);
    assert.equal((await state()).remaining, 0);
    advance(86400000);
  }
  assert.equal((await state()).pending, 50);
  assert.deepEqual((await send(1)).results, ["limit"]);
  assert.equal((await call("submit", { link: url })).status, "submitted");
  assert.equal((await state()).total, 50);
});

test("same unit and changed permits require reviewer acknowledgment and stay out of the opening filter", async (t) => {
  const { call, pair, nearby } = await fixture(t);
  await pair();
  const address = "서울 서초구 가상로 110 1층 101호,112호";
  nearby.rows.push({ name: "과거식당", address: "서울 서초구 가상로 110 지상1층 101, 112호",
    location: draft.location, availability: "inactive" });
  const modified = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const data = { ...found, address, newOpening: false, lunch: "yes", meal: { name: "백반", price: 10000 },
    permit: { date: "2021-01-01", dataset: "OA-18673", modified, id: "3210000-101-2021-00821" } };
  const saved = await call("discover", { dryRun: false, rows: [data] }, discovery);
  assert.deepEqual(saved.results, ["submitted"]);
  assert.equal((await call("list", { status: "pending", source: "opening" }, secret)).rows.length, 0);
  const [row] = (await call("list", { status: "pending", source: "changed" }, secret)).rows;
  assert.equal(row.details.discovery.previous.name, "과거식당");
  assert.equal(row.details.discovery.previous.closed, true);
  assert.equal(row.details.menuName, "백반");
  assert.equal(row.details.price, 10000);
  const approve = (details) => call("approve", { id: row.id, changed: row.changed, details }, secret);
  assert.equal((await approve({ ...draft, address, discovery: {} })).status, 400);
  assert.equal((await approve({ ...draft, address: address.replace("110", "113"), reviewedEvidence: true })).status, 400);
  assert.equal((await approve({ ...draft, address, reviewedEvidence: true })).status, "approved");
  const sent = (await call("export", {}, runner)).rows[0].details;
  assert.equal(sent.discovery.permit.modified, modified);
  assert.equal(sent.reviewedEvidence, undefined);
});

test("announcements retain only allowlisted fields, missing hours require human verification", async (t) => {
  const { call, pair } = await fixture(t);
  await pair();
  const posted = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const row = { ...found, newOpening: false, announcement: { feedId: "123", posted, desc: "not stored" }, lunch: "unknown" };
  assert.deepEqual((await call("discover", { dryRun: false, rows: [row, { ...row, key: "kakao:123" },
    { ...row, announcement: { posted, feedId: "invalid" } }, { ...found, lunch: "no" }] }, discovery)).results,
    ["submitted", "invalid", "invalid", "invalid"]);
  const [entry] = (await call("list", { status: "pending", source: "opening" }, secret)).rows;
  assert.deepEqual(entry.details.discovery.announcement, { feedId: "123", posted });
  assert.equal((await call("approve", { id: entry.id, changed: entry.changed, details: draft }, secret)).status, 400);
  assert.equal((await call("reject", { id: entry.id, changed: entry.changed, note: "점심 이용 불가" }, secret)).status, "rejected");
});

test("preflight never bypasses the write limit or stores a forecast even when full", async (t) => {
  const { call } = await fixture(t);
  const add = (i, dryRun) => call("discover", { dryRun, preflight: true,
    rows: [{ ...found, key: "naver:" + (2000 + i), name: "후보 " + i }] }, discovery);
  for (let i = 0; i < 10; i++) assert.deepEqual((await add(i, false)).results, ["submitted"]);
  assert.deepEqual((await add(2, true)).results, ["queued"]);
  assert.deepEqual((await add(11, true)).results, ["eligible"]);
  assert.deepEqual((await add(11, false)).results, ["limit"]);
  assert.equal((await call("discoveryState", {}, discovery)).total, 10);
});

test("same-name tenants on different explicit floors remain separate through atomic D1 insert", async (t) => {
  const { call } = await fixture(t);
  const check = (id, unit) => call("discover", { dryRun: false, rows: [
    { ...found, key: "naver:" + id, address: "서울 서초구 가상로 110 " + unit }] }, discovery);
  assert.deepEqual((await check(1110, "1층 101호")).results, ["submitted"]);
  assert.deepEqual((await check(1111, "지하1층 101호")).results, ["submitted"]);
  assert.deepEqual((await check(1112, "1층 102호")).results, ["submitted"]);
  assert.deepEqual((await check(1113, "지상1층 101호")).results, ["queued"]);
  assert.deepEqual((await check(1114, "1층")).results, ["queued"]);
});

test("ordinary discoveries throttle at 20, 30, 40 pending and preserve slots for opening evidence", async (t) => {
  const { call, advance } = await fixture(t);
  let seq = 50000;
  const add = async (newOpening, dryRun = false) => {
    const row = { ...found, name: "후보식당 " + (++seq), key: "naver:" + seq, newOpening };
    const ans = await call("discover", { rows: [row], dryRun }, discovery);
    return ans.results[0];
  };
  for (const cap of [10, 10, 5, 3, 0]) {
    for (let i = 0; i < cap; i++) assert.equal(await add(false), "submitted");
    assert.equal(await add(false, true), "limit");
    assert.equal(await add(false), "limit");
    for (let i = cap; i < 10; i++) assert.equal(await add(true), "submitted");
    advance(86400000);
  }
  assert.equal((await call("discoveryState", {}, discovery)).pending, 50);
});
