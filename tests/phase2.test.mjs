import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  filterRestaurants, hasNoBreak, isOpenAt, minPrice, officeAliases, openStatus, weeklyHoursText,
} from "../web/src/lib/catalog.ts";
import { getVisitMarks, setVisitMark } from "../web/src/lib/visitor-store.ts";
import { getWishlist, toggleWishlist } from "../web/src/lib/wishlist-store.ts";
import { catalogAliases, matchesQuery, toSlug } from "../lunch-spots/bot/lib/restaurants.ts";
import {
  fixedWon, parseHome, parseMenu, sameWeek, weeklyHours,
} from "../lunch-spots/scripts/lib/naver-detail.ts";
import { mergeOfficeRegion } from "../lunch-spots/db/import-catalog.mjs";

const office = JSON.parse(readFileSync(new URL("../web/data/restaurants.json", import.meta.url))).restaurants;
const spot = (name) => {
  const rows = office.filter((r) => r.name === name);
  assert.equal(rows.length, 1, name);
  return rows[0];
};

test("former names lead to the same restaurant in search, collection and the DB projection", () => {
  const aliases = officeAliases(office);
  assert.deepEqual(Object.fromEntries(aliases), catalogAliases(office));
  for (const [oldName, name] of [["미다재", "미담재 양재역점"], ["인덕원국수집", "인덕원비빔국수 양재직영점"]]) {
    const row = spot(name);
    assert.equal(aliases.get(toSlug(oldName)), row.slug);
    assert.equal(row.slug, toSlug(name));
    assert.deepEqual(filterRestaurants(office, { q: oldName }), [row]);
    assert.ok(matchesQuery(row, oldName));
    assert.ok(mergeOfficeRegion(row).legacy_slugs.includes(oldName));
  }
  assert.ok(spot("미담재 양재역점").mentionCount >= 3);
  assert.throws(() => catalogAliases([...office, { slug: "미다재" }]), /Ambiguous/);
});

test("saved visits and wishlists survive a merge, including removing an old mark", (t) => {
  const store = new Map();
  const prev = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true, value: { getItem: (k) => store.get(k), setItem: (k, v) => store.set(k, v) },
  });
  t.after(() => {
    if (prev) Object.defineProperty(globalThis, "localStorage", prev);
    else delete globalThis.localStorage;
  });
  const aliases = officeAliases(office);
  const slug = spot("미담재 양재역점").slug;
  store.set("lunch-radar:visits:v1", JSON.stringify({ 미다재: "visited" }));
  store.set("lunch-radar:wishlist:v1", JSON.stringify(["미다재", slug]));
  assert.deepEqual(getVisitMarks(aliases), { [slug]: "visited" });
  assert.deepEqual(getWishlist(aliases), [slug]);
  setVisitMark(slug, null, aliases);
  toggleWishlist(slug, aliases);
  assert.deepEqual(getVisitMarks(aliases), {});
  assert.deepEqual(getWishlist(aliases), []);
});

test("shared Naver link, verified address, lunch prices and break stay together", () => {
  const row = spot("인덕원비빔국수 양재직영점");
  assert.equal(row.naver.placeId, "1090964067");
  assert.match(row.address, /남부순환로 2656/);
  assert.deepEqual(row.location, { lat: 37.485222, lng: 127.0410552 });
  assert.equal(row.menu.find((m) => m.name === "비빔국수").price, 10000);
  assert.equal(minPrice(row), 9000);
  assert.equal(openStatus(row.hours, 960, "일").kind, "break");
  assert.equal(isOpenAt(row.hours, 1020, "일"), true);
});

test("wrong links stay detached and an unverified timetable does not become all-day", () => {
  const ids = office.map((row) => row.naver?.placeId);
  for (const id of ["1780112044", "2094934063", "1444094897"]) assert.ok(!ids.includes(id));
  assert.equal(spot("전주콩뿌리콩나물국밥 서초점").naver.placeId, "38704938");
  assert.equal(spot("청계숲양대창 강남직영점").naver.placeId, "1880659013");
  for (const row of office.filter((r) => r.availability)) {
    assert.equal(row.hours, undefined);
    assert.equal(isOpenAt(row.hours, 720, "금"), false);
  }
  assert.equal(spot("신향원양꼬치마라탕 양재역").availability, "inactive");
  assert.equal(spot("백년교동짬뽕 강남본점").availability, "unconfirmed");
  assert.equal(minPrice(spot("백년교동짬뽕 강남본점")), undefined);
  assert.equal(openStatus(spot("장모사랑").hours, 720, "목").kind, "unknown");
});

test("verified data has positive item prices, valid Seoul points and disjoint overrides", () => {
  const reviewed = new Set(["미담재-양재역점", "인덕원비빔국수-양재직영점", "양재동김밥-도시미점",
    "부대옥-양재역점", "신향원양꼬치마라탕-양재역"]);
  for (const r of office) {
    if (reviewed.has(r.slug)) {
      assert.ok(r.location.lat > 37.46 && r.location.lat < 37.50);
      assert.ok(r.location.lng > 127.02 && r.location.lng < 127.05);
      reviewed.delete(r.slug);
    }
    for (const item of r.menu ?? []) {
      if (item.price !== undefined) assert.ok(Number.isSafeInteger(item.price) && item.price > 0, r.slug);
    }
    for (const day of Object.keys(r.hours?.byDay ?? {})) {
      assert.ok("월화수목금토일".includes(day) && !r.hours.closedDays?.includes(day), r.name);
    }
  }
  assert.equal(reviewed.size, 0);
  assert.equal(spot("트래키").category, "양식");
});

test("separate order amounts never count as a per-person budget", () => {
  const row = spot("해남미가");
  assert.equal(row.menu[0].price, 30000);
  assert.equal(minPrice(row), undefined);
  assert.deepEqual(filterRestaurants([row], { budget: 50000 }), []);
  assert.equal(minPrice({ menu: [...row.menu, { name: "정식", price: 12000 }] }), 12000);
});

test("weekday changes replace default breaks and drive both filters and status", () => {
  const r = spot("청계숲양대창 강남직영점");
  assert.equal(openStatus(r.hours, 960, "수").kind, "break");
  assert.equal(openStatus(r.hours, 960, "토").kind, "open");
  assert.equal(hasNoBreak(r.hours, "수"), false);
  assert.equal(hasNoBreak(r.hours, "토"), true);
  assert.equal(filterRestaurants([r], { noBreak: true, weekday: "일" }).length, 1);
  assert.equal(filterRestaurants([r], { openAt: 960, weekday: "수" }).length, 0);
  assert.match(weeklyHoursText(r.hours), /토·일 11:30–22:00/);
  const g = spot("양재동김밥 도시미점");
  assert.equal(openStatus(g.hours, 18 * 60 + 50, "토").kind, "closingSoon");
  assert.equal(isOpenAt(g.hours, 19 * 60, "토"), false);
  assert.equal(isOpenAt(g.hours, 19 * 60, "화"), true);
  assert.equal(openStatus(g.hours, 720, "일").lunchOk, false);
});

test("overnight service follows yesterday, even if today is a closing day", () => {
  const h = { open: "18:00", close: "01:00", closedDays: ["일"] };
  assert.equal(isOpenAt(h, 30, "일"), true);
  assert.equal(openStatus(h, 40, "일").label, "20분 후 마감");
  assert.equal(isOpenAt(h, 60, "일"), false);
  assert.equal(isOpenAt(h, 30, "월"), false);
  assert.equal(isOpenAt(spot("깐부치킨 양재역점").hours, 49, "목"), true);
  const soup = spot("콩부자 전주콩나물국밥 양재역점").hours;
  assert.equal(isOpenAt(soup, 0, "일"), true);
  assert.equal(isOpenAt(soup, 1260, "일"), false);
  assert.equal(isOpenAt(soup, 539, "월"), false);
  assert.equal(isOpenAt(soup, 540, "월"), true);
  assert.equal(isOpenAt(soup, 0, "화"), true);
});

test("Naver fixed prices reject ranges, promotions, malformed separators and mismatched IDs", () => {
  const fixed = (displayText) => ({ priceType: "fixed", displayText });
  assert.equal(fixedWon(fixed("12,500원")), 12500);
  assert.equal(fixedWon(fixed("9000")), 9000);
  for (const value of ["3,900~4,100원", "2인 25,000원", "10,000원~", "1,20원", "0원", "변동"]) {
    assert.equal(fixedWon(fixed(value)), undefined);
  }
  assert.equal(fixedWon({ priceType: "dynamic", displayText: "55,000원" }), undefined);
  const state = { "PlaceDetailBase:7": { id: "7", name: "가게" },
    "PlaceMenuItem:1": { name: "국수", price: fixed("9,000원") } };
  assert.deepEqual(parseMenu("7", state), [{ name: "국수", price: 9000 }]);
  assert.deepEqual(parseMenu("8", state), []);
  assert.throws(() => parseHome("8", state), /ID mismatch/);
});

test("only complete recurring schedules can be filled automatically", () => {
  const regular = [..."월화수목금토일"].map((day) =>
    ({ day, businessHours: { start: "11:00", end: "21:00" } }));
  const all = weeklyHours(regular);
  assert.ok(sameWeek(all, weeklyHours([{ ...regular[0], day: "매일" }])));
  regular[5].businessHours.end = "20:00";
  regular[6] = { day: "일", description: "정기휴무 (매주 일요일)" };
  const result = weeklyHours(regular);
  assert.equal(result.byDay.토.close, "20:00");
  assert.deepEqual(result.closedDays, ["일"]);
  assert.ok(!sameWeek(all, result));
  assert.equal(weeklyHours(regular.slice(1)), undefined);
  regular[4].day = "금(12/25)";
  assert.equal(weeklyHours(regular), undefined);
  assert.equal(weeklyHours([{ day: "매일", businessHours: { start: "25:00", end: "29:00" } }]), undefined);
});
