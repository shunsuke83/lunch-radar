import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { MapError, MapHttp, retryAt } from "../scripts/lib/map-http.ts";
import { runFeed, retryFeeds, outcome } from "../scripts/lib/refresh-feed.ts";
import { compareChanges, needsRoute, routeKey, reviewWindow, slotKey } from "../scripts/lib/refresh-policy.ts";
import { assertRefreshOnly } from "../scripts/lib/refresh-guard.ts";

function work(t) {
  const dir = mkdtempSync(join(tmpdir(), "lr-check-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("a quota response survives restart and applies to all Naver paths, without storing requests", async (t) => {
  const file = join(work(t), "limits.json");
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return new Response("private", { status: 429, headers: { "Retry-After": "3600" } });
  });
  const get = (op) => new MapHttp(500, async () => {}, file).get(op, "https://m.place.naver.com/test", {});
  await assert.rejects(get("home"), /HTTP_429/);
  await assert.rejects(get("menu"), /SKIPPED/);
  await assert.rejects(get("search"), /SKIPPED/);
  assert.equal(calls, 1);
  const state = JSON.parse(readFileSync(file));
  assert.deepEqual(Object.keys(state), ["m.place.naver.com"]);
  assert.ok(state["m.place.naver.com"] > Date.now() + 3500_000);
  assert.equal(retryAt("Thu, 01 Jan 1970 01:00:00 GMT", 0), 3600000);
  assert.equal(retryAt("abc", 0), 21600000);
  writeFileSync(file, '{"m.place.naver.com": 1}');
  await assert.rejects(get("search"), /HTTP_429/);
  assert.equal(calls, 2);
});

test("recovery requests only failed Kakao IDs, never retries unauthorized requests or quotas", async () => {
  const rows = Array.from({length: 20}, (_, i) => ({name: "row", slug: String(i)}));
  const first = await runFeed("카카오 위치", rows, async (r) => {
    if (r.slug === "2") throw new MapError("keyword", "UND_ERR_CONNECT_TIMEOUT");
    r.valid = true;
    return "ok";
  });
  const calls = [];
  const second = await retryFeeds([first])("카카오 위치", rows, async (r) => {
    calls.push(r.slug); r.valid = true; return "ok";
  });
  assert.deepEqual(calls, ["2"]);
  assert.equal(second.ok, 20);
  assert.equal(second.failed, 0);
  assert.equal(outcome([second]), "ok");
  for (const code of ["HTTP_403", "HTTP_429", "INVALID_PAGE"]) {
    const f = await runFeed("카카오 위치", [rows[0]], async () => { throw new MapError("keyword", code); });
    assert.deepEqual(f.retryKeys, []);
    assert.equal(outcome([f]), "failed");
  }
});

test("the route cache expires after 90 days and respects manually entered route lengths", () => {
  const now = Date.parse("2026-12-29T01:00:00Z");
  const p = {lat:37.48,lng:127.03};
  const row = {name:"가게",slug:"a",location:p,walkMeters:300,walkMinutes:4,walkFromMap:true,
    walkValidation:{ key:routeKey(p), checkedAt:new Date(now).toISOString() }};
  assert.equal(needsRoute(row,false,now), false);
  assert.equal(needsRoute(row,false,now+90*86400000), true);
  assert.equal(needsRoute({...row,location:{...p,lat:37.49}},false,now),true);
  assert.notEqual(routeKey(p),routeKey(p,undefined,"new"));
  const manual = {...row,walkFromMap:false};
  assert.equal(needsRoute(manual,true),false);
  assert.throws(() => assertRefreshOnly({restaurants:[manual]}, {restaurants:[{...manual,walkMeters:10}]}), /manual/);
});

test("KST slot and rotating cap, with time-only changes distinct from business fields", () => {
  const now = Date.parse("2026-12-28T15:00:00Z");
  assert.equal(slotKey(now,"morning"),"2026-12-29-morning");
  const a = Array.from({length:126},(_,i)=>({slug:String(i),rating:{count:1,fetchedAt:"before"}}));
  const window = reviewWindow(a,now);
  assert.equal(window.length,25);
  assert.notDeepEqual(window,reviewWindow(a,now+43200000));
  const b=structuredClone(a);
  b[1].rating.fetchedAt="later";
  b[2].rating.count++;
  b[3].slug="new";
  assert.deepEqual(compareChanges(a,b),{added:1,removed:1,timestampOnly:1,information:1,unchanged:123});
});

test("production run records deduplicate the same day only after successful verification", (t) => {
  const dir=work(t);
  const env={LUNCH_RUN_DIR:dir,LUNCH_MAP_COOLDOWN:join(dir,"ops/host.json"), LUNCH_SLOT:"morning", GITHUB_OUTPUT:join(dir,"env")};
  const cmd=(arg,extra={}) => {
    const r=spawnSync(process.execPath,["--experimental-strip-types","scripts/run-record.ts",arg],{env:{...env,...extra},encoding:"utf8"});
    assert.equal(r.status,0,r.stderr);
  };
  cmd("start");
  const start=JSON.parse(readFileSync(join(dir,"start.json")));
  writeFileSync(join(dir,"attempt.json"),JSON.stringify({slot:start.slot,status:"SUCCESS",changes:{}}));
  cmd("finish",{VERIFIED:"failure",COMMIT:"skipped"});
  rmSync(join(dir,"start.json"));
  cmd("start");
  assert.match(readFileSync(env.GITHUB_OUTPUT,"utf8"), /skip=false\nslot=morning\nskip=false/);
  cmd("finish",{VERIFIED:"success",COMMIT:"skipped"});
  rmSync(join(dir,"start.json"));
  cmd("start");
  assert.match(readFileSync(env.GITHUB_OUTPUT,"utf8"),/skip=true/);
});

test("end to end: on another runner keep Naver hours, skip menu, retry only pending routes and verify safe output", (t) => {
  const dir=work(t);
  const root=join(dir,"lunch-spots/scripts");
  mkdirSync(root,{recursive:true});
  cpSync(new URL("../scripts/lib/",import.meta.url),join(root,"lib"),{recursive:true});
  cpSync(new URL("../scripts/enrich-places.ts",import.meta.url),join(root,"enrich-places.ts"));
  const file=join(dir,"web/data/restaurants.json");
  mkdirSync(join(dir,"web/data"),{recursive:true});
  const row={slug:"food",name:"국수",location:{lat:37.49,lng:127.03},naver:{placeId:"22"},menu:[{name:"국수",price:9000}],
    place:{kakaoId:"9"},ratingCheckedAt:new Date().toISOString()};
  const catalog={office:{address:"서울 강남구 남부순환로 2621"},restaurants:[row,{name:"보류",slug:"b",availability:"inactive"}]};
  writeFileSync(file,JSON.stringify(catalog));
  writeFileSync(join(dir,"mock.mjs"),`
    globalThis.fetch=async(url)=>{
      const u=new URL(url);
      if(u.pathname==="/restaurant/22/home" && !process.env.RECOVER){
        const item={"PlaceDetailBase:22":{name:"국수",id:"22",coordinate:{x:127.03,y:37.49}},
          ROOT_QUERY:{placeDetail:{newBusinessHours:[{businessHours:[{day:"매일",businessHours:{start:"10:00",end:"21:00"}}]}]}}};
        return new Response("window.__APOLLO_STATE__="+JSON.stringify(item)+";window.x=1;");
      }
      if(u.pathname==="/v2/routing/walk"){
        if(!process.env.RECOVER)throw Object.assign(new Error("not logged"),{code:"ENETUNREACH"});
        return Response.json({route:{properties:{totalDistance:400,totalTime:300}}});
      }
      process.exit(21);
    };
  `);
  for (const second of [false,true]) {
    const args=["--experimental-strip-types","--import","./mock.mjs","lunch-spots/scripts/enrich-places.ts"];
    if(second)args.push("--recover");
    const exec=spawnSync(process.execPath,args,{cwd:dir,encoding:"utf8",env:{
      LUNCH_RUN_DIR:dir,LUNCH_BASE:"sample",KAKAO_REST_API_KEY:"local",RECOVER:second?"yes":""}});
    assert.equal(exec.status,0,exec.stdout+exec.stderr);
    const record=JSON.parse(readFileSync(join(dir,second?"recovery.json":"attempt.json")));
    assert.equal(record.status,second?"SUCCESS":"PARTIAL",exec.stdout+exec.stderr);
    assert.equal(record.retry,!second);
  }
  const final=JSON.parse(readFileSync(file));
  assertRefreshOnly(catalog,final);
  assert.equal(final.restaurants[0].hours.open,"10:00");
  assert.equal(final.restaurants[0].walkMinutes,5);
  assert.deepEqual(final.restaurants[1],catalog.restaurants[1]);
});
