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
  const approvals = [row(1, "naver:123", { ...draft, advice: {other:"kakao:444", reason:"관리자 메모"}, discovery: {
    permit: { id: "3210000-101-2026-00678", legalName: "인허가명" }, previous: { name: "폐업 매장" } } }),
    row(2, "kakao:456", { ...draft, name: "다른 지점", scope: "region" }),
    row(3, "kakao:333", draft),
    row(4, "kakao:444", { ...draft, name:"다른 지도 표기" }),
    row(5, "naver:555", { ...draft, name:"또 다른 표기", advice:{other:"kakao:456"} })];
  assert.throws(() => publish(root, [{ ...approvals[0], status: "pending" }]));
  const first = publish(root, approvals);
  assert.equal(first.added, 2);
  assert.deepEqual(first.receipts.map((r) => r.status), ["published", "published", "conflict", "conflict", "conflict"]);
  assert.deepEqual(read(office).restaurants[0], held);
  assert.equal(read(office).restaurants[1].naver.placeId, "123");
  assert.equal(read(office).restaurants[1].permitId, "3210000-101-2026-00678");
  assert.equal(read(office).restaurants[1].discovery, undefined);
  assert.equal(read(office).restaurants[1].advice, undefined);
  assert(!JSON.stringify(read(office)).includes("kakao:444"));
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
  const { groups, ...state } = await call("discoveryState", {}, discovery);
  assert.deepEqual(state, { status: 200, pending: 0, total: 1, today: 1, remaining: 10 });
  assert.equal(groups.opening.remaining, 4);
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

test("opening slots reset daily, stop at 20 and leave capacity for other sources", async (t) => {
  const { call, advance } = await fixture(t);
  let i = 10000;
  const send = (n) => call("discover", { dryRun: false, rows: Array.from({ length: n }, () =>
    ({ ...found, key: "naver:" + (++i), name: "가상 후보 " + i })) }, discovery);
  const state = () => call("discoveryState", {}, discovery);
  for (let day = 0; day < 4; day++) {
    assert.equal((await state()).remaining, 11);
    await send(4);
    assert.deepEqual((await send(3)).results, ["submitted", "limit", "limit"]);
    assert.equal((await state()).today, 5);
    assert.equal((await state()).remaining, 6);
    advance(86400000);
  }
  assert.equal((await state()).pending, 20);
  assert.deepEqual((await send(1)).results, ["limit"]);
  assert.equal((await call("submit", { link: url })).status, "submitted");
  assert.equal((await state()).total, 20);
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
  for (let i = 0; i < 5; i++) assert.deepEqual((await add(i, false)).results, ["submitted"]);
  assert.deepEqual((await add(2, true)).results, ["queued"]);
  assert.deepEqual((await add(11, true)).results, ["eligible"]);
  assert.deepEqual((await add(11, false)).results, ["limit"]);
  assert.equal((await call("discoveryState", {}, discovery)).total, 5);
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

import { assessment, holdUntil, week } from "./review-policy.mjs";
import { compareBranch, recheck, verifyOne } from "./recheck.mjs";
import { enqueue } from "./discover.mjs";
import { guard } from "./discovery-intake.mjs";

const good = { lunch: "yes", identity: "match", menu: "백반", price: 9500, walk: 300, minutes: 5 };
async function seedAuto(call, overrides = {}) {
  const row = { ...found, newOpening: false, lunch: "yes", ...overrides };
  assert.deepEqual((await call("discover", { rows: [row], dryRun: false }, discovery)).results, ["submitted"]);
}

test("three independent daily and backlog caps, dry run, and atomic insert guards", async t => {
  const { call, advance, env, pair } = await fixture(t);
  let i = 20000;
  for (let n = 0; n < 7; n++) {
    for (const [j, kind] of ["ordinary", "changed", "opening"].entries()) {
      const cap = Math.min([3,3,5][j], Math.max(0, [20,10,20][j] - [3,3,5][j] * n));
      for (let y = 0; y <= cap; y++) {
        const row = { ...found, key: "naver:" + ++i, name: "테스트 " + i, newOpening: kind === "opening" };
        if (kind === "changed") row.permit = { date: "2021-03-01", dataset: "OA-18673",
          id: "3210000-101-2021-" + i, modified: new Date(Date.now() - 86400000).toISOString().slice(0,10) };
        const run = async dryRun => (await call("discover", { rows: [row], dryRun }, discovery)).results[0];
        assert.equal(await run(true), y === cap ? "limit" : "eligible");
        assert.equal(await run(false), y === cap ? "limit" : "submitted");
      }
    }
    advance(86400000);
  }
  const state = await call("discoveryState", {}, discovery);
  assert.equal(state.pending, 50);
  assert.equal(state.remaining, 0);
  await pair();
  for (const [source, count] of [["ordinary",20],["changed",10],["opening",20],["auto",50]]) {
    const list = await call("list", { status: "pending", source }, secret);
    assert.equal(list.rows.length, count);
    assert.equal(list.more, false);
    assert.equal(list.counts.pending, count);
  }
  for (const info of [{}, { newOpening: true }, { permit: { changedOnly: true } }]) {
    const { where, args } = guard(info, Date.now() + 9 * 86400000);
    assert.equal(env.DB.prepare("SELECT 1 WHERE 1 " + where).bind(...args).first(), null);
  }
  assert.equal((await call("submit", { link: url })).status, "submitted");
});

test("old 47 ordinary and 3 changed remain intact; blocked ordinary never stops an opening", async t => {
  const { env, call, pair } = await fixture(t);
  for (let i=1; i<=50; i++) {
    const details = { ...draft, name: "기존 " + i, discovery: { lunch: "yes",
      ...(i > 47 ? { permit: { changedOnly: true } } : {}) } };
    env.DB.prepare("INSERT INTO lr_submissions VALUES(?,?,'pending',?,?,1,1,'')").bind(
      i, "kakao:" + i, JSON.stringify(details), "기존"+i).run();
  }
  const before = await call("reviewSnapshot", { due: true }, discovery);
  assert.equal(before.targets.length, 50);
  assert.equal(before.stats.ordinary, 47);
  assert.equal(before.stats.changed, 3);
  assert.equal(before.capacity.remaining, 8);
  const result = await enqueue([{ ...found, newOpening: false }, { ...found, key:"naver:555", name:"별도지점" }], 8, false,
    body => call("discover", body, discovery));
  assert.equal(result.opening, 1);
  assert.equal(result.limit, 1);
  await pair();
  const page = await call("list", { status:"pending" }, secret);
  assert.equal(page.more, true);
  assert.equal((await call("list", {status:"pending",before:page.rows[49].id}, secret)).rows.length, 1);
});

test("verification cannot authorize itself, read manual records, publish, leak names or overwrite a decision", async t => {
  const { call, pair, advance } = await fixture(t);
  await seedAuto(call);
  await call("submit", { link: fromKey("naver:987").url });
  await pair();
  for (const token of [runner, secret, undefined]) {
    assert.equal((await call("reviewSnapshot", {due:true}, token)).status,403);
    assert.equal((await call("recordChecks",{rows:[good]},token)).status,403);
  }
  const request = body => call(body.action, body, discovery);
  const snap = () => request({action:"reviewSnapshot",due:true});
  const initial = await snap();
  assert.equal(initial.stats.manual,1);
  assert.equal(initial.targets.length,1);
  assert(!("note" in initial.targets[0]));
  const { id, changed } = initial.targets[0];
  const logs = [];
  const stats = await recheck({ request, catalog:{index:{},rows:[]},
    inspect: async row => ({...row, lunch:"yes", meal:{name:"백반", price:9500}}),
    route:async()=>({distanceM:300,durationSec:295}), log:(s,v)=>logs.push([s,v]) });
  assert(!JSON.stringify(logs).includes(found.name));
  assert.equal(stats.B,1);
  assert.equal(stats.checked,1);
  assert.equal(stats.ready,1);
  assert.equal((await snap()).targets.length,0);
  assert.equal((await request({action:"recordChecks",rows:[{id,changed,...good}]})).saved,0);
  assert.equal((await call("export",{},runner)).rows.length,0);
  const row = (await call("list",{status:"pending",source:"auto"},secret)).rows[0];
  assert.equal(row.details.verification.walk,300);
  assert.equal(row.details.discovery.lunch,"yes");
  assert.equal((await call("approve",{id,changed:row.changed,bulk:true},secret)).status,400);
  advance(week);
  assert.equal((await snap()).targets.length,1);
  await pair();
  assert.equal((await call("approve",{id,changed:row.changed,bulk:true,confirmed:true},secret)).status,400);
  assert.equal((await call("reject",{id,changed:row.changed,note:"중복"},secret)).status,"rejected");
  assert.equal((await request({action:"recordChecks",rows:[{id,changed:row.changed,...good}]})).saved,0);
});

test("bulk approval requires reviewable evidence and never trusts edited fields", async t=>{
  const { call, pair } = await fixture(t);
  await pair();
  await seedAuto(call,{ newOpening:true });
  const list = async status => (await call("list",{status},secret)).rows[0];
  const {id,changed} = await list("pending");
  assert.equal((await call("approve",{id,changed,bulk:true,confirmed:true},secret)).status,400);
  await call("recordChecks",{rows:[{id,changed,...good,status:"approved"}]},discovery);
  const ready = await list("pending");
  assert.equal(ready.assessment.grade,"A");
  assert.equal(ready.assessment.score,100);
  assert.equal((await call("approve",{id,changed:ready.changed,bulk:true,confirmed:true,details:{name:"외부 수정"}},secret)).status,"approved");
  const result=await list("approved");
  assert.equal(result.details.name,found.name);
  assert.equal(result.details.menuName,"백반");
  assert.equal(result.details.history[0].action,"approve");
});

test("hold, scheduled opening, due recheck, archive after 30 days and restore preserve the original row",async t=>{
  const {call,pair,advance}=await fixture(t);
  await pair(); await seedAuto(call);
  const list=async status=>(await call("list",{status},secret)).rows[0];
  const {id,changed}=await list("pending");
  assert.equal((await call("hold",{id,changed,reason:"opening",date:"2026-02-31"},secret)).status,400);
  assert.equal((await call("hold",{id,changed,reason:"missing"},discovery)).status,403);
  assert.equal((await call("hold",{id,changed,reason:"missing"},secret)).status,"held");
  const held=await list("held");
  assert.equal((await call("approve",{id,changed:held.changed,details:draft},secret)).status,400);
  const due=async()=>(await call("reviewSnapshot",{due:true},discovery)).targets.length;
  assert.equal(await due(),0);
  advance(week);assert.equal(await due(),1);
  advance(24*86400000);assert.equal(await due(),0);
  await pair();
  const a=await list("archived");
  assert.equal(a.id,id);
  assert.equal((await call("resume",{id,changed:a.changed},secret)).status,"pending");
  const r=await list("pending");
  assert.equal(r.details.history.length,2);
  assert.equal(r.details.discovery.lunch,"yes");
  assert.equal(holdUntil("opening","2027-01-05",Date.parse("2027-01-01")).due, Date.parse("2027-01-04T15:00:00Z"));
});

test("negative, mismatched and missing evidence never receive a fast approval",async()=>{
  const now=Date.now();
  for (const [extra,grade] of [[{lunch:"no"},"E"],[{lunch:"failed"},"C"],[{prior:"다른 점포"},"D"],
    [{identity:"different"},"D"],[{duplicate:"같은 점포"},"D"],[{walk:0},"C"]]) {
    const a=assessment({...draft,discovery:{},verification:{...good,next:now+week,...extra}},now);
    assert.equal(a.grade,grade);
    assert.equal(a.ready,false);
    assert.equal(a.canRegister,false);
  }
  assert.equal(compareBranch(draft,{...draft,address:"서울 서초구 가상로 111"}),"different");
  const result=await verifyOne(found,{index:{},rows:[found]},async()=>{throw Error()},async()=>{throw Error()});
  assert.equal(result.lunch,"failed");
  assert.equal(result.duplicate,found.name);
  assert.equal(result.walk,undefined);
});

import { parseNotes, otherMap } from "../web/src/lib/review-notes.ts";
import { verdicts } from "../web/src/lib/submission.ts";

test("owner advice is private, versioned and independent of intake, grading and publication", async t => {
  const { call, pair } = await fixture(t);
  await pair(); await seedAuto(call);
  const current = async () => (await call("list",{status:"pending"},secret)).rows[0];
  const first = await current();
  await call("recordChecks",{rows:[{id:first.id,changed:first.changed,...good,hours:"매일 11:00~22:00"}]},discovery);
  const row = await current();
  assert.equal(row.details.verification.hours,"매일 11:00~22:00");
  const text = row.id+" | "+row.details.name+" | 조건부 | 가상 정식 | 12,000 | 월~금 10:00~20:00 | 가격 대조 | kakao:123456";
  const [update] = parseNotes(text,[row],verdicts);
  assert.equal(update.advice.price,12000);
  assert.equal(otherMap(update.advice.other),"https://place.map.kakao.com/123456");
  assert.equal(otherMap("https://example.com"),undefined);
  for (const invalid of [text+"\n"+text,text.replace(row.details.name,"누락"),text.replace("조건부","승인"),text.replace("12,000","-1")])
    assert.throws(()=>parseNotes(invalid,[row],verdicts));
  for (const auth of [undefined,runner,discovery]) assert.equal((await call("annotate",update,auth)).status,403);
  assert.equal((await call("annotate",{...update,key:"kakao:777"},secret)).status,400);
  for (const bad of [{price:-1},{other:"javascript:test"},{reason:"<script>"},{verdict:"approve"}]) {
    assert.equal((await call("annotate",{...update,advice:{...update.advice,...bad}},secret)).status,400);
  }
  assert.equal((await call("annotate",{...update,advice:{...update.advice,status:"approved",at:1}},secret)).saved,true);
  assert.equal((await call("annotate",update,secret)).status,400);
  const annotated = await current();
  assert.equal(annotated.status,"pending");
  assert.equal(annotated.assessment.grade,"B");
  assert(!annotated.assessment.ready);
  assert(!annotated.details.advice.status);
  assert(annotated.details.advice.at>1);
  assert.deepEqual(annotated.details.verification,row.details.verification);
  assert.equal((await call("approve",{id:row.id,changed:annotated.changed,bulk:true,confirmed:true},secret)).status,400);
  assert.equal((await call("export",{},runner)).rows.length,0);
  const v = {id:row.id,changed:annotated.changed,...good,hours:"<html>"};
  await call("recordChecks",{rows:[v]},discovery);
  const next = await current();
  assert.equal(next.details.verification.hours,undefined);
  assert.deepEqual(next.details.advice,annotated.details.advice);
  assert.equal((await call("annotate",{...update,changed:next.changed,advice:null},secret)).saved,true);
  assert.equal((await current()).details.advice,undefined);
});

const lunchAdvice = {verdict:"승인 추천",menu:"점심 국수",price:8000,hours:"평일 11:00~21:00",reason:"점심 메뉴 확인",other:"kakao:555"};

async function checkedCandidate(t) {
  const f = await fixture(t);
  const {call,pair}=f;
  await pair(); await seedAuto(call);
  const current=async ()=>(await call("list",{status:"pending"},secret)).rows[0];
  const {id,changed,key}=await current();
  await call("recordChecks",{rows:[{id,changed,...good}]},discovery);
  const annotate=async advice=>{
    assert.equal((await call("annotate",{id,key,changed:(await current()).changed,advice},secret)).saved,true);
    return current();
  };
  return {...f,current,annotate,id,key};
}

test("checked registration requires a confirmed, current owner selection and applies only reviewed fields",async t=>{
  const {call,current,annotate,id,key}=await checkedCandidate(t);
  const initial = await current();
  assert(initial.assessment.canRegister);
  const row = await annotate(lunchAdvice);
  assert.equal(row.assessment.grade,"B");
  assert.equal(row.assessment.ready,false);
  assert.equal(row.assessment.canRegister,true);
  const body={id,key,changed:row.changed,confirmed:true,details:{name:"수정 시도",price:10,scope:"region"}};
  for (const token of [undefined,runner,discovery]) assert.equal((await call("register",body,token)).status,403);
  for (const patch of [{key:"naver:999"},{changed:initial.changed},{confirmed:false},{confirmed:undefined}])
    assert.equal((await call("register",{...body,...patch},secret)).status,400);
  assert.equal((await call("approve",{...body,bulk:true},secret)).status,400);
  assert.equal((await call("register",body,secret)).status,"approved");
  assert.equal((await call("register",body,secret)).status,400);
  assert.equal(await current(),undefined);
  const [entry]=(await call("export",{},runner)).rows;
  assert.equal(entry.details.menuName,lunchAdvice.menu);
  assert.equal(entry.details.price,lunchAdvice.price);
  assert.equal(entry.details.name,found.name);
  assert.equal(entry.details.scope,"office");
  assert.equal(entry.details.verification.price,good.price);
  assert.equal(entry.details.history.at(-1).action,"register");
});

test("conditional, deferred, duplicate and outdated reviews remain outside checked registration",async t=>{
  const {call,annotate,id,key,advance,pair}=await checkedCandidate(t);
  for (const verdict of ["조건부","보류 권고","중복"]) {
    const row=await annotate({...lunchAdvice,verdict});
    assert.equal(row.assessment.canRegister,false);
    assert.equal((await call("register",{id,key,changed:row.changed,confirmed:true},secret)).status,400);
  }
  const r=await annotate(lunchAdvice);
  assert.equal(assessment({...r.details,verification:{...r.details.verification,next:r.changed+week*2}},r.changed+week).canRegister,false);
  advance(week); await pair();
  assert.equal((await call("register",{id,key,changed:r.changed,confirmed:true},secret)).status,400);
  assert.equal((await call("export",{},runner)).rows.length,0);
});

test("checked registration checks both map identifiers against live catalog and approved aliases",async t=>{
  const {call,annotate,id,key,idx,env}=await checkedCandidate(t);
  indexRow(idx,{...draft,name:"기존 목록의 상호",place:{kakaoId:"555"}});
  const request=async other=>{
    const r=await annotate({...lunchAdvice,other});
    return call("register",{id,key,changed:r.changed,confirmed:true},secret);
  };
  assert.match((await request("kakao:555")).error,/이미 등록/);
  env.DB.prepare("INSERT INTO lr_submissions VALUES(2,?,'approved',?,?,1,1,'')")
    .bind("kakao:666",JSON.stringify({...draft,advice:{other:"naver:777"}}),"기존").run();
  assert.match((await request("kakao:666")).error,/같은 지도/);
  assert.match((await request("naver:777")).error,/같은 지도/);
  assert.equal((await request("kakao:888")).status,"approved");
});

test("checked registration can preserve an unchanged, verified meal",async t=>{
  const {call,annotate,id,key}=await checkedCandidate(t);
  const r=await annotate({...lunchAdvice,menu:good.menu,price:good.price});
  assert(r.assessment.canRegister && r.assessment.ready);
  assert.equal((await call("register",{id,key,changed:r.changed,confirmed:true},secret)).status,"approved");
  const [entry]=(await call("export",{},runner)).rows;
  assert.equal(entry.details.menuName,good.menu);
  assert.equal(entry.details.price,good.price);
});

import { compareMaps } from "./recheck.mjs";
import { noonDays } from "./lunch-details.mjs";
import { checkedEvidence } from "./review-policy.mjs";

const matchedPeer = {state:"matched",key:"kakao:999",days:"월화수목금",hours:"매일 11:00~20:00",lunch:"yes",menu:good.menu,price:good.price};
const verifiedLunch = {...good,days:"월화수목금",hours:"매일 10:00~18:00",peer:matchedPeer};

test("automatic suggestions require the same branch, menu, price, actual walking time and a shared lunch interval",()=>{
  const now=Date.now();
  const check=(overrides={}, peer={})=>assessment({...draft,menuName:good.menu,price:good.price,discovery:{lunch:"yes"},
    verification:checkedEvidence({...verifiedLunch,...overrides,peer:{...matchedPeer,...peer}},now)},now);
  const strong=check();
  assert.equal(strong.suggestion.verdict,"승인 추천");
  assert(strong.canRegister);
  assert.equal(check({minutes:10}).suggestion.verdict,"승인 추천");
  assert.equal(check({}, {lunch:"no"}).suggestion.verdict,"보류 권고");
  for (const [v,p] of [[{days:"수"},{days:"목"}],[{hours:undefined}],[{minutes:11}],[{minutes:undefined}],[{},{price:10500}],
    [{},{menu:"저녁 백반"}],[{},{state:"unavailable"}],[{},{state:"unmatched"}],[{},{state:"ambiguous"}]]) {
    const a=check(v,p);
    assert.equal(a.suggestion.verdict,"조건부");
    assert(!a.canRegister && !a.ready);
  }
  const priceTest=price=>assessment({...draft,menuName:good.menu,price,discovery:{lunch:"yes"},
    verification:checkedEvidence({...verifiedLunch,price,peer:{...matchedPeer,price}},now)},now);
  for (const price of [12001, 14999, 15000]) {
    const within = priceTest(price);
    assert.equal(within.suggestion.verdict,"승인 추천");
    assert(within.canRegister && within.ready);
  }
  const over = priceTest(15001);
  assert.equal(over.suggestion.verdict,"조건부");
  assert.match(over.suggestion.reason,/15,000원/);
  assert(!over.canRegister && !over.ready);
  assert.equal(check({duplicate:"다른 지도에 있음"}).suggestion.verdict,"중복");
  const span=(start,end)=>({start,end});
  const day=(day,businessHours,breakHours=[])=>({day,businessHours,breakHours});
  assert.equal(noonDays([day("매일",span("12:00","12:30"))]),"월화수목금");
  assert.equal(noonDays([day("월",span("11:00","18:00"),[span("12:25","13:00")]),
    day("화",span("12:01","14:00")),day("수",span("10:00","20:00"))]),"수");
});

test("second map matching fails closed on ambiguity, another unit, missing location and an unavailable host",async()=>{
  const source={...found,address:found.address+" 2층 201호"};
  const hit={...source,key:matchedPeer.key};
  const info={meal:{name:good.menu,price:good.price}};
  const detail={...hit,meals:[{name:"다른 메뉴",price:20000},info.meal],...matchedPeer};
  const compare=(list,d=detail)=>compareMaps(source,info,async()=>list,async()=>d);
  assert.equal((await compare([hit])).price,good.price);
  assert.equal((await compare([hit,{...hit,key:"kakao:111"}])).state,"ambiguous");
  assert.equal((await compare([source])).state,"unmatched");
  for (const wrong of [{address:found.address+" 2층 202호"},{address:found.address+" 3층"},{name:"다른 식당"},
    {address:"서울 서초구 가상로 111"},{location:null},{location:{lat:37.41,lng:127}}]) {
    assert.equal((await compare([{...hit,...wrong}])).state,"unmatched");
    assert.equal((await compare([hit],{...detail,...wrong})).state,"unmatched");
  }
  assert.equal((await compareMaps(source,info,async()=>{throw Error("network")},()=>{})).state,"unavailable");
});

test("suggestions never write owner advice or approve, and aggregate counts follow only confirmed transitions",async t=>{
  const {call,current,annotate,id,key}=await checkedCandidate(t);
  const snapshot=()=>call("reviewSnapshot",{},discovery);
  const write=async peer=>call("recordChecks",{rows:[{id,changed:(await current()).changed,
    ...verifiedLunch,peer,advice:lunchAdvice,suggestion:{verdict:"승인 추천"},status:"approved"}]},discovery);
  assert.equal((await write({...matchedPeer,key:"naver:444"})).saved,0);
  assert.equal((await write({...matchedPeer,price:20000})).saved,1);
  const first=await current();
  assert.equal(first.details.advice,undefined);
  assert.equal(first.assessment.suggestion.verdict,"조건부");
  assert.equal((await call("register",{id,key,changed:first.changed,confirmed:true},secret)).status,400);
  assert.equal((await write({...matchedPeer,raw:"private",note:"private"})).saved,1);
  const r=await current();
  assert.equal(r.details.verification.peer.raw,undefined);
  assert.equal(r.assessment.suggestion.verdict,"승인 추천");
  assert.equal((await call("export",{},runner)).rows.length,0);
  const {stats,pipeline}=await snapshot();
  assert.equal(stats.reviewBudgetWon,15000);
  assert.equal((await call("list",{status:"pending"},secret)).reviewBudgetWon,stats.reviewBudgetWon);
  assert.equal(stats.compared,1);
  assert.equal(stats.checkable,1);
  assert.equal(stats.suggested,1);
  assert.equal(stats.recommended,1);
  assert.equal(pipeline.approved,0);
  assert(!JSON.stringify({stats,pipeline}).includes(found.name));
  const owner = await annotate({...lunchAdvice,verdict:"보류 권고"});
  assert.equal(owner.assessment.suggestion,undefined);
  assert(!owner.assessment.canRegister);
  assert.equal((await snapshot()).stats.defer,1);
  const mismatch = await annotate(lunchAdvice);
  assert(!mismatch.assessment.canRegister);
  assert(mismatch.assessment.blockers.some(b => b.includes("대조 지도 지점")));
  const fresh = await annotate(null);
  assert.equal((await call("register",{id,key,changed:r.changed,confirmed:true},secret)).status,400);
  assert.equal((await call("register",{id,key,changed:fresh.changed,confirmed:true},secret)).status,"approved");
  const result=await snapshot();
  assert.equal(result.stats.active,0);
  assert.deepEqual(result.pipeline,{approved:1,published:0,conflict:0});
});

test("paired map evidence respects the 8 KiB request size and preserves every version",async()=>{
  const targets=Array.from({length:11},(_,i)=>({...found,id:i+1,changed:i+100}));
  const ids=[];
  const inspect=async row=>({...row,meal:{name:good.menu,price:good.price},days:"월",hours:"월".repeat(410),lunch:"yes"});
  await recheck({request:async body=>{
    if(body.action==="reviewSnapshot") return {targets,stats:{},capacity:{groups:{}}};
    assert(Buffer.byteLength(JSON.stringify(body))<=8192);
    for(const v of body.rows){ assert.equal(v.peer.key,matchedPeer.key); ids.push(v.id); }
    return {saved:body.rows.length};
  },catalog:{index:{},rows:[]},inspect,lookup:async row=>[{...row,key:matchedPeer.key}],
    route:async()=>({distanceM:300,durationSec:290}),log:()=>{}});
  assert.deepEqual(ids,targets.map(row=>row.id));
});
