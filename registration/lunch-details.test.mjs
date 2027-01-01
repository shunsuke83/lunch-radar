import test from "node:test";
import assert from "node:assert/strict";
import { parseMenu } from "../lunch-spots/scripts/lib/naver-detail.ts";
import { lunchMenus } from "../lunch-spots/scripts/lib/lunch-menu.ts";
import { candidate, districts, duplicate } from "./discovery-rules.mjs";
import { permits, matchPermit, lookupHistory, collect } from "./discovery-sources.mjs";
import { hourSummary, weekdayLunch, ownerOpening, inspectPlace, naverDetails, kakaoDetails } from "./lunch-details.mjs";
import { premises, compareSite, previousOccupant } from "./premises.mjs";
import { rankCandidates, runScan, screen } from "./discover.mjs";
import { InputError } from "./places.mjs";

const now = Date.parse("2026-12-24T09:00:00Z");
const office = { lat: 37.48526, lng: 127.03662 };
const store = { key: "naver:123", name: "프로티너 양재역점", location: office, category: "샐러드",
  address: "서울 서초구 남부순환로 2614 한솔로이젠트 1층 101호, 112호" };
const old = { name: "부대옥 양재역점", address: "서울 서초구 남부순환로 2614 1층 101, 112호", availability: "inactive" };
const permit = { mgtno: "3210000-101-2024-00236", bplcnm: "프로티너(PROTEINER) 양재역점",
  apvpermymd: "2024-05-10", lastmodts: "2026-10-14 11:15:27", trdstategbn: "01", dtlstategbn: "01",
  trdstatenm: "영업/정상", dtlstatenm: "영업", opnsfteamcode: "3210000", rdnwhladdr: store.address };
const catalog = { office, rows: [old], index: {} };
const time = (start, end) => ({ start, end });
const daily = (start, end, ...breakHours) => [{ day: "매일", businessHours: time(start, end), breakHours }];
const feed = { __typename: "Feed", id: "123_999", feedId: "999", isDeleted: false, createdString: "20260909",
  title: "9월 28일 양재에 옵니다!", desc: "양재 직영점으로 새롭게 오픈합니다!" };

test("a successor is separate from an inactive former tenant, not from its other map ID", () => {
  assert.deepEqual(premises(old.address), premises(store.address));
  assert.deepEqual(previousOccupant(store, [old]), { kind: "unit", name: old.name, closed: true });
  assert.equal(duplicate(store, old), false);
  const { picks } = rankCandidates({ raw: [store, { ...store, key: "kakao:789" }], licenses: [] }, catalog, now);
  assert.deepEqual(picks.map((p) => p.key), [store.key]);
  assert.equal(previousOccupant({ ...store, permit: { id: permit.mgtno } },
    [{ ...old, permitId: permit.mgtno, address: "이전 주소" }]).kind, "permit");
});

test("same building is insufficient and unit letters and basements are significant", () => {
  const at = (suffix) => premises("서울 강남구 도곡로7길 19 " + suffix);
  assert.equal(compareSite(at("지하1층 101호"), at("1층 101호")), "different");
  assert.equal(compareSite(at("지상1층 101-A호"), at("1층 101-B호")), "different");
  assert.equal(compareSite(at("1층 101호"), at("지상1층 105호")), "different");
  assert.equal(compareSite(at("1층"), at("1층 105호")), "floor");
  assert.equal(compareSite(at(""), at("1층")), "building");
  assert.equal(previousOccupant(store, [{ ...old, address: "서울 서초구 남부순환로 2614" }]), undefined);
  assert.equal(duplicate(store, { ...store, address: store.address.replace("101호, 112호", "103호") }), false);
});

test("recent modification is a succession clue only, including a license older than 90 days", () => {
  const list = permits({ DATA: [permit, ...[{ mgtno: "" }, { lastmodts: "2025-12-01" }, { lastmodts: "2027-01-02" },
    { dcbymd: "2026-12-02" }, { dtlstategbn: "02" }, { lastmodts: "2026-11-31" }].map((x) => ({ ...permit, ...x }))] }, districts[0], now);
  assert.equal(list.length, 1);
  const hit = matchPermit(store, list);
  const value = candidate({ ...store, permit: hit }, office, now).details.discovery.permit;
  assert.equal(value.changedOnly, true);
  assert.equal(value.date, "2024-05-10");
  assert.equal(value.modified, "2026-10-14");
  assert.equal(value.legalName, permit.bplcnm);
  assert.equal(value.id, permit.mgtno);
  for (const change of [{ id: "3220000-101-2024-00236" }, { id: "" }, { modified: "2027-01-02" }]) {
    assert.throws(() => candidate({ ...store, permit: { ...hit, ...change } }, office, now), InputError);
  }
});

test("legal brand variants need a unique street, number and compatible unit", () => {
  const row = { name: "샤브한끼 강남2호점", address: "서울 강남구 도곡로7길 19 102호" };
  const p = { ...permit, opnsfteamcode: "3220000", mgtno: "3220000-101-2026-01106", bplcnm: "나를위한식사 샤브한끼",
    apvpermymd: "2026-10-16", lastmodts: "2026-10-16", rdnwhladdr: "서울특별시 강남구 도곡로7길 19, 지하1층 102호" };
  const list = permits({ DATA: [p] }, districts[1], now);
  assert.equal(matchPermit(row, list).id, p.mgtno);
  assert(!matchPermit(row, [...list, ...list]));
  assert(!matchPermit({ ...row, address: row.address.replace("102", "103") }, list));
  assert(!matchPermit({ ...row, name: "샤브한끼국수 강남2호점" }, list));
  assert(!matchPermit({ ...row, name: "샤브" }, list));
});

test("change and issue downloads are separately requested and deduplicated by management ID", async () => {
  const columns = [];
  const { licenses } = await collect({ office, now, http: { stopped: () => true },
    getPermits: async (district, year, time, _, column) => {
      columns.push(column);
      return district.code === permit.opnsfteamcode ? permits({ DATA: [permit] }, district, time) : [];
    } });
  assert.deepEqual(columns, ["APVPERMYMD", "LASTMODTS", "APVPERMYMD", "LASTMODTS"]);
  assert.equal(licenses.length, 1);
});

test("an old street entry under another name is for review, never assigned as the new permit", async () => {
  const row = { ...store, name: "찐쭈꾸미 양재직영점", address: "서울 서초구 남부순환로356길 51 1층" };
  const former = { ...permit, mgtno: "3210000-101-2018-00480", bplcnm: "쿠파", rdnwhladdr: row.address,
    apvpermymd: "2018-11-15", lastmodts: "2019-05-02" };
  const fetcher = (items) => async (_, init) => {
    assert.equal(init.body.get("filterCol"), "RDNWHLADDR");
    assert.equal(init.body.get("txtFilter"), "남부순환로356길 51");
    return Response.json({ DATA: items });
  };
  const legacy = await lookupHistory(row, now, fetcher([former, { ...former, rdnwhladdr: row.address.replace("1층", "2층") }]));
  const d = candidate({ ...row, legacy }, office, now).details.discovery;
  assert.equal(d.legacy.name, "쿠파");
  assert.equal(d.legacy.kind, "floor");
  assert.equal(d.permit, undefined);
  assert(!await lookupHistory(row, now, fetcher([former, { ...former, bplcnm: "옆집" }])));
});

test("weekday window is half-open, overnight and multiple breaks are not lunch", () => {
  assert.equal(weekdayLunch(daily("17:00", "02:00")), "no");
  assert.equal(weekdayLunch(daily("08:30", "11:30")), "no");
  assert.equal(weekdayLunch(daily("13:30", "23:00")), "no");
  assert.equal(weekdayLunch(daily("10:30", "22:00", time("11:30", "12:30"), time("12:30", "14:00"))), "no");
  assert.equal(weekdayLunch(daily("11:00", "24:00", time("14:30", "16:00"))), "yes");
  assert.equal(weekdayLunch([{ day: "토", businessHours: time("11:00", "20:00") }]), "unknown");
  assert.equal(weekdayLunch(daily("11:00", "11:00")), "unknown");
  assert.equal(weekdayLunch(daily("11:00", "invalid")), "unknown");
  assert.equal(weekdayLunch(daily("10:00", "14:00", time("bad", "12:00"))), "unknown");
  assert.throws(() => candidate({ ...store, lunch: "no" }, office, now), InputError);
});

test("feed evidence requires the actual owner, a relevant message and plausible dates", () => {
  const get = (extra) => ownerOpening({ feed: { ...feed, ...extra } }, "123", now);
  assert.deepEqual(get({}), { posted: "2026-09-09", date: "2026-09-28", feedId: "999" });
  const post = { title: "양재점 GRAND OPEN!", desc: "", createdString: "20261120" };
  assert.deepEqual(get(post), { posted: "2026-11-20", feedId: "999" });
  assert(!get({ ...post, title: "신메뉴 오픈!" }));
  assert(!get({ ...post, title: "예약 오픈합니다!" }));
  assert(!get({ ...post, title: "12월 26일 개업" }));
  assert(!get({ ...post, title: "1월 5일 개업", createdString: "20261210" }));
  assert(!get({ __typename: "Review" }));
  assert(!get({ id: "456_999" }));
  assert(!get({ isDeleted: true }));
  assert(!get({ createdString: "20260231" }));
  assert(!get({ createdString: "20250101" }));
  assert(!get({ createdString: "20261225" }));
  assert.equal(get({ ...post, title: "11월 20일 오픈! 11월 22일 행사" }).date, undefined);
  assert.equal(ownerOpening({ feed: { ...feed, title: "1월 5일 신규 개업", createdString: "20261224" } }, "123",
    Date.parse("2027-01-08")).date, "2027-01-05");
});

test("lunch items are selected before truncation and exclude shared, promotional and variable prices", () => {
  const meal = (name, price, repr = false) => ({ name, price, repr });
  const data = [meal("100% 국내산", 0), meal("리뷰 이벤트", 100), meal("2인 이상 점심", 14000), meal("특선(2人)", 12000),
    meal("정식 1인", 16000), meal("모둠구이(510g)", 53000, true), meal("음료 추가", 1000), meal("저녁세트", 9000),
    meal("[점심특선] 차돌순두부", 9000), meal("한우", 32000), meal("정식", -1), meal("예약금", 12000)];
  assert.deepEqual(lunchMenus(data), [{ name: "[점심특선] 차돌순두부", price: 9000 }, { name: "정식 1인", price: 16000 }]);
  const state = { "PlaceDetailBase:123": { id: "123", name: "할머니의 부뚜막" } };
  const item = (name, priceType, displayText) => ({ name, price: { priceType, displayText }, badges: ["repr"] });
  state["PlaceMenuItem:1"] = item("우리 쌀을 사용합니다", "free", "무료");
  state["PlaceMenuItem:2"] = item("오늘의 메뉴", "variable", "변동");
  state["PlaceMenuItem:3"] = item("부뚜막 정식", "fixed", "14,000원");
  state["PlaceMenuItem:4"] = item("청국장 백반", "fixed", "10,000원");
  assert.equal(parseMenu("123", state)[0].name, "청국장 백반");
  assert.equal(parseMenu("123", state).length, 2);
  assert(!parseMenu("456", state).length);
  assert(!candidate({ ...store, meal: { name: "리뷰 이벤트", price: 500 } }, office, now).details.menuName);
});

test("Naver detail and Kakao week panels verify IDs and exclude breaks", async () => {
  const state = { "PlaceDetailBase:123": { id: "123", name: "식당" }, feed,
    ROOT_QUERY: { placeDetail: { newBusinessHours: [{ businessHours: daily("17:00", "02:00") }] } } };
  assert.equal(naverDetails(state, "123", now).lunch, "no");
  assert.throws(() => naverDetails(state, "456", now));
  const days = [..."월화수목금"].map((d) => ({ day_of_the_week_desc: d + "(12/24)",
    on_days: { start_end_time_desc: "10:00 ~ 19:00", break_times_desc: ["11:00 ~ 14:00 브레이크타임"] } }));
  const body = { summary: { confirm_id: "123" }, open_hours: { week_from_today: { week_periods: [{ days }] } },
    menu: { menus: { items: [{ name: "쿠폰", price: 1 }, { name: "한식 백반", price: 9900 }] } } };
  assert.throws(() => kakaoDetails(body, "456"));
  const http = { get: async (op, url) => {
    if (op === "home") {
      assert.equal(url, "https://m.place.naver.com/restaurant/123/feed");
      return "window.__APOLLO_STATE__=" + JSON.stringify(state) + "; window.done=1";
    }
    assert.equal(url, "https://place-api.map.kakao.com/places/panel3/123");
    return JSON.stringify(body);
  } };
  assert.equal((await inspectPlace(http, store, now)).announcement.date, "2026-09-28");
  const detail = await inspectPlace(http, { ...store, key: "kakao:123" }, now);
  assert.equal(detail.lunch, "no");
  assert.equal(detail.meal.price, 9900);
});

test("preflight skips previously handled stores, replaces night-only entries and never writes during preview", async () => {
  const picks = ["기처리", "포차", "국수", "시간 미확인", "정식"].map((name, i) => ({ ...store, key: "naver:" + (10 + i), name }));
  const source = { raw: picks, licenses: [], reports: [{ label: "네이버", records: 5, success: 1, issues: [] }] };
  const inspect = async (p) => {
    assert.notEqual(p.name, "기처리");
    if (p.name === "시간 미확인") throw new Error("private provider error");
    return { lunch: p.name === "포차" ? "no" : "yes" };
  };
  const writes = [];
  const request = async (body) => {
    if (!body.dryRun) writes.push(...body.rows);
    return { results: body.rows.map((r) => r.name === "기처리" ? "queued" : body.dryRun ? "eligible" : "submitted"), remaining: 8 };
  };
  const config = { catalog, now, remaining: 3, source, request, inspect, log: (s) => assert(!s.includes("private")) };
  const before = await screen(picks, config);
  assert.equal(before.stats.closed, 1);
  assert.equal(before.stats.failed, 1);
  assert.equal(before.stats.queued, 1);
  assert.equal(before.rows.length, 3);
  await runScan({ ...config, dryRun: true, remaining: 0 });
  assert.equal(writes.length, 0);
  await runScan({ ...config, dryRun: false });
  assert.deepEqual(writes.map((r) => r.name), ["국수", "정식", "시간 미확인"]);
});

test("hours keep midnight, multiple breaks, closures and partial coverage explicit", () => {
  assert.equal(hourSummary(daily("10:00","24:00")), "매일 10:00~24:00");
  assert.equal(hourSummary(daily("11:30","0:30",time("14:00","16:00"),time("20:00","20:30"))),
    "매일 11:30~익일 00:30 (휴게 14:00~16:00, 20:00~20:30)");
  assert.equal(hourSummary([{day:"월",closed:true}]),"월 휴무 · 화~일 미확인");
  assert.equal(hourSummary([{day:"월",uncertain:true}]),undefined);
  assert.equal(hourSummary(daily("17:30","24:01")),undefined);
  const period = {day_of_the_week_desc:"월(1/1)",on_days:{start_end_time_desc:"17:00 ~ 22:00"}};
  const data = {summary:{confirm_id:"50"}, open_hours:{ week_from_today:{week_periods:[{days:[period]}]},
    all:{ periods:[{period_title:"기본 영업시간",days:[{day_of_the_week:"월",on_days:{start_end_time_desc:"11:30 ~ 21:00"}}]}]}}};
  const info = kakaoDetails(data,"50");
  assert.equal(info.hours,"기본 월 11:30~21:00 · 화~일 미확인");
  assert.equal(info.lunch,"unknown");
});

test("provider aliases match a numbered branch only at compatible premises", () => {
  const a = {...store,name:"가상백반 3호점"};
  const b = {...store,name:"가상백반 양재3호점"};
  assert(duplicate(a,b));
  assert(duplicate(b,a));
  assert(!duplicate(a,{...b,name:"가상백반 양재4호점"}));
  assert(!duplicate(a,{...b,address:b.address.replace("101호, 112호","103호")}));
  assert(!duplicate(a,{...b,address:b.address.replace("2614","2616")}));
});
