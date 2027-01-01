import { addressKey, validPermitId } from "./premises.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fromKey, indexRow, inCatalog, InputError, toRestaurant, validate } from "./places.mjs";

// A separate append-only path. Do not relax the regular refresh guard.
// Approval is not a lock. Re-read both catalogs from the checked-out main branch.
export function publish(root, approvals, time = new Date().toISOString()) {
  if (!approvals.length) return { receipts: [], added: 0 };
  const read = (name) => JSON.parse(readFileSync(join(root, name), "utf8"));
  const save = (name, data, spaces) => writeFileSync(join(root, name), JSON.stringify(data, null, spaces) + "\n");
  const office = read("data/restaurants.json");
  const regions = read("data/regions.json");
  const index = {};
  const catalogs = new Map([["office", office]]);
  const slugs = new Set();
  for (const region of regions.regions) {
    if (!/^[a-z]+$/.test(region.id)) throw new Error("Invalid catalog id");
    const full = read("public/regions/" + region.id + ".json");
    if (full.restaurants.length !== region.count) throw new Error("Regional count mismatch: " + region.id);
    catalogs.set(region.id, full);
  }
  for (const file of catalogs.values()) for (const row of file.restaurants) {
    indexRow(index, row);
    slugs.add(row.slug);
    for (const alias of row.legacySlugs ?? []) slugs.add(alias);
  }
  const changed = new Map();
  const receipts = [];
  const alternateKeys = new Set();
  let added = 0;
  for (const request of approvals) {
    const { id, status, key, changed: version } = request;
    if (status !== "approved" || !Number.isSafeInteger(id) || !Number.isSafeInteger(version)) {
      throw new Error("Invalid approval");
    }
    const receipt = { id, changed: version, status: "conflict" };
    receipts.push(receipt);
    let draft, row;
    try {
      draft = validate(request.details);
      row = toRestaurant(key, draft, time);
    } catch (err) {
      if (err instanceof InputError) continue;
      throw err;
    }
    const target = draft.scope === "office" ? "office" : draft.region;
    const file = catalogs.get(target);
    if (!file) continue;
    // A push may have succeeded just before an acknowledgment or dispatch failed.
    const marker = "지도 링크 승인 #" + id;
    const link = fromKey(key).url;
    const other = request.details.advice?.other || request.details.verification?.peer?.key;
    if (file.restaurants.some((r) => r.slug === row.slug && r.curated?.by === marker && r.curated.url === link)) {
      if (other) alternateKeys.add(other);
      receipt.status = "published";
      continue;
    }
    if (slugs.has(row.slug) || inCatalog(index, key, draft) || alternateKeys.has(key) ||
        (other && (alternateKeys.has(other) || inCatalog(index, other)))) continue;
    if (other) alternateKeys.add(other);
    const permit = request.details.discovery?.permit;
    if (target === "office" && validPermitId(permit?.id) && addressKey(draft.address).startsWith(
      permit.id.startsWith("321") ? "서초구 " : "강남구 ")) {
      row.permitId = permit.id;
    }
    row.curated = { by: marker, url: link };
    file.restaurants.push(row);
    file.updatedAt = time;
    indexRow(index, row);
    slugs.add(row.slug);
    if (!changed.has(target)) changed.set(target, []);
    changed.get(target).push(row);
    added++;
    receipt.status = "published";
  }
  if (changed.has("office")) save("data/restaurants.json", office, 2);
  for (const region of regions.regions) {
    const rows = changed.get(region.id);
    if (!rows) continue;
    const prefix = "public/regions/" + region.id;
    const summary = read(prefix + ".summary.json");
    if (summary.restaurants.length !== region.count) throw new Error("Regional summary needs rebuilding");
    for (const row of rows) {
      const { slug, name, area, district, category, location, tags, addedAt, updatedAt, mentionCount, naver, place } = row;
      summary.restaurants.push({ slug, name, area, district, category, location, tags, addedAt, updatedAt,
        mentionCount, naver, place: place && { kakaoId: place.kakaoId, kakaoUrl: place.kakaoUrl } });
      let group = region.districts.find((d) => d.name === district);
      if (!group) {
        group = { name: district, count: 0 };
        region.districts.push(group);
      }
      group.count++;
      region.count++;
    }
    region.districts.sort((a, b) => a.name.localeCompare(b.name, "ko"));
    summary.updatedAt = regions.updatedAt = time;
    save(prefix + ".json", catalogs.get(region.id));
    save(prefix + ".summary.json", summary);
  }
  if ([...changed.keys()].some((k) => k !== "office")) save("data/regions.json", regions, 2);
  return { receipts, added };
}
