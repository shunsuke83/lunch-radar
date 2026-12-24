import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { kakaoSearch, naverSearch, sameListing, setHostDelay } from "../scripts/lib/place-sources.ts";
import { assertRefreshOnly } from "../scripts/lib/refresh-guard.ts";

const point = { lat: 37.49, lng: 127.03 };
const known = {
  slug: "국수", name: "국수", location: point,
  place: { kakaoId: "10", kakaoUrl: "https://place.map.kakao.com/10" },
  naver: { placeId: "20", url: "https://map.naver.com/p/entry/place/20" },
  hours: { open: "09:00", close: "21:00" },
  menu: [{ name: "국수", price: 9000 }], legacySlugs: ["옛국수"],
};
const before = {
  source: "catalog",
  office: { name: "플래그원", address: "서울 강남구 남부순환로 2621", ...point },
  restaurants: [known, { slug: "밥", name: "밥" }, { slug: "보류", name: "보류", availability: "unconfirmed" }],
};

test("allow updates to known places and fill only missing details", () => {
  const updated = structuredClone(before);
  updated.restaurants[0].naverReviews = 150;
  updated.restaurants[1].location = point;
  updated.restaurants[1].naver = { placeId: "21", url: "https://map.naver.com/p/entry/place/21" };
  updated.restaurants[1].hours = known.hours;
  assertRefreshOnly(before, updated);
});

test("block addition, deletion, substitution, provider collisions, data loss and changes to held listings", () => {
  assert.throws(() => assertRefreshOnly({ restaurants: [] }, { restaurants: [] }));
  for (const change of [
    (r) => r.push({ slug: "추가", name: "추가" }), (r) => r.pop(), (r) => r.reverse(),
    (r) => r[0].slug = "다른지점", (r) => r[0].name = "다른상호",
    (r) => r[0].naver.placeId = "99", (r) => delete r[0].place, (r) => r[0].place.kakaoId = "99",
    (r) => r[1].naver = known.naver, (r) => r[1].place = known.place,
    (r) => delete r[0].location, (r) => r[0].location.lat += 0.01,
    (r) => r[0].legacySlugs.pop(), (r) => r[0].menu[0].price = 1, (r) => delete r[0].hours,
    (r) => r[2].naverReviews = 42,
  ]) {
    const next = structuredClone(before);
    change(next.restaurants);
    assert.throws(() => assertRefreshOnly(before, next), Error, String(change));
  }
});

test("ambiguous search results cannot attach a new listing or displace an existing ID", async (t) => {
  const entries = ["10", "11"].map((id) => ({ id, name: known.name, place_name: known.name, x: point.lng, y: point.lat }));
  const state = Object.fromEntries(entries.map((e) => ["PlaceListBusinessesItem:" + e.id, e]));
  setHostDelay("m.place.naver.com", 0);
  t.mock.method(globalThis, "fetch", async (url) => url.includes("dapi.kakao.com")
    ? Response.json({ documents: entries })
    : new Response("window.__APOLLO_STATE__=" + JSON.stringify(state) + ";window.x=1;"));
  assert.equal(await kakaoSearch("local", known.name, point, 100), undefined);
  assert.equal(await naverSearch(known.name, point, 100), undefined);
  assert.equal((await kakaoSearch("local", known.name, point, 100, "11")).id, "11");
  assert.equal((await naverSearch(known.name, point, 100, "11")).placeId, "11");
  assert.equal(await naverSearch(known.name, point, 100, "90"), undefined);
});

test("run the real refresh on an isolated catalog with only map requests and verify the saved file", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "lunch-refresh-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = path.join(root, "lunch-spots/scripts");
  mkdirSync(scripts, { recursive: true });
  cpSync(new URL("../scripts/lib/", import.meta.url), path.join(scripts, "lib"), { recursive: true });
  for (const file of ["enrich-places.ts", "verify-refresh.ts"]) {
    cpSync(new URL("../scripts/" + file, import.meta.url), path.join(scripts, file));
  }
  const input = { ...before, restaurants: [known, before.restaurants[2]] };
  const file = path.join(root, "web/data/restaurants.json");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(input));
  writeFileSync(path.join(root, "before.json"), JSON.stringify(input));
  writeFileSync(path.join(root, "mock.mjs"), `
    globalThis.fetch = async (url) => {
      const { host, pathname, searchParams } = new URL(url);
      const key = host + pathname;
      if (key === "dapi.kakao.com/v2/local/search/keyword.json" && searchParams.get("query") === "국수") {
        return Response.json({ documents: [{ place_name: "국수", id: "10", x: 127.0301, y: 37.49 }] });
      }
      if (key === "place-api.map.kakao.com/places/panel3/10") {
        return Response.json({ kakaomap_review: { score_set: { average_score: 4.3, review_count: 50 } } });
      }
      if (key === "m.place.naver.com/restaurant/list" && searchParams.get("query") === "국수") {
        const item = { name: "국수", id: "20", x: 127.03, y: 37.49, visitorReviewCount: 100 };
        return new Response("window.__APOLLO_STATE__=" + JSON.stringify({ "PlaceListBusinessesItem:20": item }) + ";window.x=1;");
      }
      if (key === "dapi.kakao.com/v2/routing/walk") {
        return Response.json({ route: { properties: { totalDistance: 400, totalTime: 300 } } });
      }
      console.error("Unexpected request", key);
      process.exit(2);
    };
  `);
  const run = (...args) => execFileSync(process.execPath, ["--experimental-strip-types", ...args], {
    cwd: root, env: { KAKAO_REST_API_KEY: "local" }, timeout: 30000, encoding: "utf8",
  });
  run("--import", "./mock.mjs", "lunch-spots/scripts/enrich-places.ts");
  run("lunch-spots/scripts/verify-refresh.ts", "before.json", file);
  const updated = JSON.parse(readFileSync(file, "utf8"));
  const [row, held] = updated.restaurants;
  assert.deepEqual(held, input.restaurants[1]);
  assert.equal(row.location.lng, 127.0301);
  assert.equal(row.walkMinutes, 5);
  assert.equal(row.rating.score, 4.3);
  assert.equal(row.naverReviews, 100);
  assert.deepEqual(row.hours, known.hours);
  assert.deepEqual(row.menu, known.menu);
});

test("a verified spelling still needs the right location, and coordinates alone are insufficient", () => {
  const point = { lat: 37.49, lng: 127.03 };
  const row = { name: "라망드셰프", naver: { verifiedName: "라망드쉐프" }, location: point };
  assert.ok(sameListing(row, { name: "라망드쉐프", point }));
  assert.ok(!sameListing(row, { name: "라망드쉐프", point: { ...point, lng: 127.05 } }));
  assert.ok(!sameListing(row, { name: "다른 가게", point }));
  assert.ok(!sameListing(row, { name: "라망드셰프" }));
});
