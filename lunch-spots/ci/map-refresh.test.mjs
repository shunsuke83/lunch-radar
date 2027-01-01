import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { MapHttp, MapError, networkCode } from "../scripts/lib/map-http.ts";
import { runFeed, outcome } from "../scripts/lib/refresh-feed.ts";
import { assertRefreshOnly } from "../scripts/lib/refresh-guard.ts";

const walk = "https://dapi.kakao.com/v2/routing/walk?hidden=never-print";
const headers = { Authorization: "KakaoAK never-print" };
const noWait = async () => {};
const failure = (code) => new TypeError("fetch failed: never-print", { cause: { code } });
function quiet(t) {
  const output = [];
  for (const fn of ["warn", "log"]) t.mock.method(console, fn, (...args) => output.push(args.join(" ")));
  return output;
}

test("classifies nested connection, DNS, TLS and timeout failures without copying untrusted strings", () => {
  for (const code of ["UND_ERR_CONNECT_TIMEOUT", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "CERT_HAS_EXPIRED"]) {
    assert.equal(networkCode(failure(code)), code);
  }
  assert.equal(networkCode({ cause: new AggregateError([failure("ETIMEDOUT")]) }), "ETIMEDOUT");
  assert.equal(networkCode({ name: "TimeoutError" }), "REQUEST_TIMEOUT");
  assert.equal(networkCode(failure("never-print")), "NETWORK_ERROR");
});

test("timeouts abort the full request including a hanging body, and retry only once", async (t) => {
  const output = quiet(t);
  const http = new MapHttp(30, noWait);
  let attempts = 0;
  t.mock.method(globalThis, "fetch", async (_url, { signal }) => ({
    ok: true, text: () => new Promise((resolve, reject) => {
      attempts++;
      const timer = setTimeout(() => resolve("late"), 1000);
      signal.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
    }),
  }));
  await assert.rejects(http.get("walk", walk, headers), /REQUEST_TIMEOUT/);
  assert.equal(attempts, 2);
  assert.match(output.join(" "), /elapsedMs=\d+ timeoutMs=30/);
  assert.doesNotMatch(output.join(" "), /never-print/);
});

test("a 503 recovers, then three failed calls stop the shared REST host without affecting other hosts", async (t) => {
  const output = quiet(t);
  const http = new MapHttp(1000, noWait);
  let attempts = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (!url.includes("dapi.kakao.com")) return new Response("other service");
    attempts++;
    if (attempts === 1) return new Response("never-print", { status: 503 });
    if (attempts === 2) return new Response("recovered");
    throw failure("UND_ERR_CONNECT_TIMEOUT");
  });
  assert.equal(await http.get("walk", walk, headers), "recovered");
  for (let i = 0; i < 3; i++) await assert.rejects(http.get("walk", walk, headers), /UND_ERR_CONNECT_TIMEOUT/);
  assert.equal(attempts, 8);
  for (const op of ["address", "keyword", "walk"]) await assert.rejects(http.get(op, walk, headers), /SKIPPED/);
  assert.equal(attempts, 8);
  assert.equal(await http.get("search", "https://m.place.naver.com/restaurant/list", {}), "other service");
  assert.equal(await http.get("rating", "https://place-api.map.kakao.com/places/panel3/123", {}), "other service");
  assert.doesNotMatch(output.join(" "), /never-print/);
});

test("a successful response resets the consecutive error counter", async (t) => {
  quiet(t);
  const http = new MapHttp(1000, noWait);
  const codes = [400, 400, 200, 400, 400, 200];
  t.mock.method(globalThis, "fetch", async () => new Response("ok", { status: codes.shift() }));
  for (let i = 0; i < 2; i++) {
    await assert.rejects(http.get("walk", walk, headers), /HTTP_400/);
    await assert.rejects(http.get("walk", walk, headers), /HTTP_400/);
    assert.equal(await http.get("walk", walk, headers), "ok");
  }
});

test("authentication, permission and quota responses stop immediately and never leak credentials", async (t) => {
  const output = quiet(t);
  const codes = [401, 403, 429];
  const mock = t.mock.method(globalThis, "fetch", async () => new Response("never-print", { status: codes.shift() }));
  for (const status of [...codes]) {
    const http = new MapHttp(1000, noWait);
    await assert.rejects(http.get("walk", walk, headers), { code: "HTTP_" + status });
    await assert.rejects(http.get("walk", walk, headers), /SKIPPED/);
  }
  assert.equal(mock.mock.callCount(), 3);
  assert.doesNotMatch(output.join(" "), /never-print|Authorization/);
});

test("a source keeps verified changes at 5%, rolls them back above 5%, and never applies a failed draft", async (t) => {
  quiet(t);
  for (const n of [19, 20]) {
    const rows = Array.from({ length: n }, (_, i) => ({ name: String(i), value: 1 }));
    const result = await runFeed("test", rows, async (draft) => {
      draft.value = 2;
      if (draft.name === "0") throw new MapError("walk", "NO_ROUTE");
      return "verified";
    });
    assert.equal(result.accepted, n === 20);
    assert.equal(rows[0].value, 1);
    assert.equal(rows.at(-1).value, n === 20 ? 2 : 1);
    assert.equal(outcome([result]), n === 20 ? "partial" : "failed");
  }
});

// Run the entry point with a private catalog and no network. REST fails before
// any coordinate/route changes. Only the Naver review for the active row is due.
function refresh(t, mode) {
  const root = mkdtempSync(path.join(tmpdir(), "refresh-isolation-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = path.join(root, "lunch-spots/scripts");
  mkdirSync(scripts, { recursive: true });
  cpSync(new URL("../scripts/lib/", import.meta.url), path.join(scripts, "lib"), { recursive: true });
  cpSync(new URL("../scripts/enrich-places.ts", import.meta.url), path.join(scripts, "enrich-places.ts"));
  const file = path.join(root, "web/data/restaurants.json");
  mkdirSync(path.dirname(file), { recursive: true });
  const row = {
    name: "국수", slug: "국수", location: { lat: 37.49, lng: 127.03 }, walkMeters: 312, walkMinutes: 4,
    walkFromMap: true, hours: { open: "09:00", close: "21:00" },
    naver: { placeId: "42", url: "https://map.naver.com/p/entry/place/42" }, naverReviews: 5,
  };
  const before = {
    source: "catalog", updatedAt: "2025-01-01T00:00:00Z",
    office: { name: "플래그원", address: "서울 강남구 남부순환로 2621", ...row.location },
    restaurants: [row, { name: "보류", slug: "보류", availability: "unconfirmed" }],
  };
  writeFileSync(file, JSON.stringify(before));
  writeFileSync(path.join(root, "mock.mjs"), `
    globalThis.fetch = async (url) => {
      const u = new URL(url);
      if (u.host === "dapi.kakao.com") return new Response("never-print", { status: 403 });
      if (u.host === "m.place.naver.com" && u.pathname === "/restaurant/42/home") {
        if (process.env.MODE === "outage") return new Response("never-print", { status: 429 });
        if (process.env.MODE === "invalid") return new Response("<html>never-print</html>");
        const match = { name: "국수", id: "42", coordinate: { x: 127.03, y: 37.49 }, visitorReviewsTotal: 100 };
        return new Response("window.__APOLLO_STATE__=" + JSON.stringify({ "PlaceDetailBase:42": match }) + ";window.x=1;");
      }
      process.exit(9);
    };
  `);
  const output = path.join(root, "output");
  const args = ["--experimental-strip-types", "--import", "./mock.mjs", "lunch-spots/scripts/enrich-places.ts"];
  if (mode === "dry") args.push("--dry-run");
  const r = spawnSync(process.execPath, args, {
    cwd: root, env: { KAKAO_REST_API_KEY: "never-print", MODE: mode, GITHUB_OUTPUT: output },
    timeout: 30000, encoding: "utf8",
  });
  const logs = r.stdout + r.stderr;
  assert.doesNotMatch(logs, /never-print/);
  assert.match(logs, /카카오 위치 1\/1.*실패/);
  assert.match(logs, /카카오 도보 1\/1.*건너뜀/);
  const next = readFileSync(file, "utf8");
  assertRefreshOnly(before, JSON.parse(next));
  return { status: r.status, logs, next, before, result: readFileSync(output, "utf8").trim() };
}

test("a Kakao REST outage still saves independent Naver changes and preserves every other field", (t) => {
  const { status, next, before, result, logs } = refresh(t, "partial");
  assert.equal(status, 0, logs);
  assert.equal(result, "refresh_result=partial");
  const updated = JSON.parse(next);
  assert.equal(updated.restaurants[0].naverReviews, 100);
  assert.ok(updated.restaurants[0].naverCheckedAt);
  delete updated.restaurants[0].naverCheckedAt;
  before.restaurants[0].naverReviews = 100;
  assert.deepEqual(updated.restaurants, before.restaurants);
});

test("full outage or malformed Naver data fails closed, and dry run never writes", (t) => {
  for (const mode of ["outage", "invalid", "dry"]) {
    const { status, next, before, result, logs } = refresh(t, mode);
    assert.equal(status, mode === "dry" ? 0 : 1, logs);
    assert.equal(result, mode === "dry" ? "refresh_result=partial" : "refresh_result=failed");
    assert.equal(next, JSON.stringify(before));
  }
});

test("a missing individual rating panel is reported, while verified ratings and unrelated hosts proceed", async (t) => {
  const logs = quiet(t);
  const rows = [{ name: "first", score: 2 }, { name: "second", score: 3 }];
  const result = await runFeed("rating", rows, async (row) => {
    row.score = 4;
    if (row.name === "first") throw new MapError("rating", "HTTP_404");
    return "rated";
  });
  assert.equal(result.notFound, 1);
  assert.equal(result.missed, 1);
  assert.equal(result.ok, 1);
  assert.equal(result.accepted, true);
  assert.equal(rows[0].score, 2);
  assert.equal(rows[1].score, 4);
  assert.match(logs.join(" "), /first.*HTTP_404/);
  const all = await runFeed("rating", rows, async () => { throw new MapError("rating", "HTTP_404"); });
  assert.equal(outcome([all]), "failed");
  const walk = await runFeed("walk", rows, async () => { throw new MapError("walk", "HTTP_404"); });
  assert.equal(walk.failed, 2);
});

test("three consecutive bad responses stop the feed and leave the remaining 160 unattempted", async (t) => {
  const logs = quiet(t);
  const rows = Array.from({ length: 163 }, (_, i) => ({ name: String(i), data: 1 }));
  let calls = 0;
  const result = await runFeed("walk", rows, async (r) => {
    calls++;
    r.data = 2;
    throw new SyntaxError("never-print");
  });
  assert.equal(calls, 3);
  assert.equal(result.failed, 3);
  assert.equal(result.skipped, 160);
  assert.equal(result.percent, "100.0");
  assert.equal(outcome([result]), "failed");
  assert.ok(rows.every((r) => r.data === 1));
  assert.match(logs.join(" "), /163\/163.*실패 3 건너뜀 160/);
  assert.doesNotMatch(logs.join(" "), /never-print/);
});
