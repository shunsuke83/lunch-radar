import assert from "node:assert/strict";
import test from "node:test";
import { INDEX_KEY, restaurantKey } from "../bot/lib/restaurants.ts";
import seed from "../bot/tools/seed-from-catalog.ts";
import upsert from "../bot/tools/upsert-restaurant.ts";
import pick from "../bot/tools/pick-lunch.ts";
import { sameListing } from "../scripts/lib/place-sources.ts";

test("a repeat mention under a previous name preserves the seeded place, prices and hours", async (t) => {
  const original = process.env.LUNCH_SPOTS_CHANNEL_ID;
  process.env.LUNCH_SPOTS_CHANNEL_ID = "local-test";
  t.after(() => {
    if (original === undefined) delete process.env.LUNCH_SPOTS_CHANNEL_ID;
    else process.env.LUNCH_SPOTS_CHANNEL_ID = original;
  });
  const data = new Map();
  const ctx = { host: { kv: { get: async (k) => data.get(k), put: async (k, v) => data.set(k, v) } } };
  assert.ok((await seed.execute({}, ctx)).seeded);
  const count = data.get(INDEX_KEY).length;
  for (const [name, slug] of [["미다재", "미담재-양재역점"], ["인덕원국수집", "인덕원비빔국수-양재직영점"]]) {
    const old = data.get(restaurantKey(slug));
    const input = { name, notes: "점심 추천", sourceMessageTs: "1.0" };
    await upsert.execute(input, ctx);
    const result = await upsert.execute(input, ctx);
    assert.equal(result.created, false);
    assert.equal(result.counted, false);
    assert.equal(result.restaurant.mentionCount, old.mentionCount + 1);
    for (const key of ["slug", "name", "naver", "location", "menu", "hours", "walkMeters"]) {
      assert.deepEqual(result.restaurant[key], old[key], key);
    }
  }
  assert.equal(data.get(INDEX_KEY).length, count);
  for (const query of ["신향원양꼬치마라탕", "백년교동짬뽕 강남본점"]) {
    assert.deepEqual((await pick.execute({ query }, ctx)).picks, []);
  }
});

test("a verified spelling still needs the right location, and coordinates alone are insufficient", () => {
  const point = { lat: 37.49, lng: 127.03 };
  const row = { name: "라망드셰프", naver: { verifiedName: "라망드쉐프" }, location: point };
  assert.ok(sameListing(row, { name: "라망드쉐프", point }));
  assert.ok(!sameListing(row, { name: "라망드쉐프", point: { ...point, lng: 127.05 } }));
  assert.ok(!sameListing(row, { name: "다른 가게", point }));
  assert.ok(!sameListing(row, { name: "라망드셰프" }));
});
