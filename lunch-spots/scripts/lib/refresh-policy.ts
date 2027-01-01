import type { Restaurant, GeoPoint } from "./restaurants.ts";
import { isDeepStrictEqual } from "node:util";

export const WALK_ORIGIN: GeoPoint = { lat: 37.48487, lng: 127.03472 };
export const WALK_ORIGIN_VERSION = "historic-v1";
const DAY = 86_400_000;
const pointKey = (p: GeoPoint) => [p.lat, p.lng].join(",");
export const routeKey = (to: GeoPoint, from = WALK_ORIGIN, version = WALK_ORIGIN_VERSION) =>
  [version, pointKey(from), pointKey(to)].join("|");

export function needsRoute(row: Restaurant, force = false, now = Date.now()) {
  if (!row.location || row.availability) return false;
  if (!row.walkFromMap && (row.walkMeters != null || row.walkMinutes != null)) return false;
  const checked = Date.parse(row.walkValidation?.checkedAt ?? "");
  return force || row.walkMinutes == null || row.walkMeters == null ||
    row.walkValidation?.key !== routeKey(row.location) || !Number.isFinite(checked) ||
    checked > now || now - checked >= 90 * DAY;
}

// Rotate a stable ID order twice daily. Repeated unmatchable rows cannot block the tail.
export function reviewWindow(due: Restaurant[], now = Date.now(), size = 25) {
  const sorted = [...due].sort((a, b) => a.slug.localeCompare(b.slug, "ko"));
  if (sorted.length <= size) return sorted;
  const offset = Math.floor((now + 9 * 3600_000) / (DAY / 2)) * size % sorted.length;
  return sorted.slice(offset).concat(sorted.slice(0, offset)).slice(0, size);
}

export function businessValues(row: Restaurant) {
  const { addedAt, updatedAt, naverCheckedAt, ratingCheckedAt, walkValidation, ...value } = structuredClone(row);
  if (value.rating) Reflect.deleteProperty(value.rating, "fetchedAt");
  return value;
}

export function compareChanges(before: Restaurant[], after: Restaurant[]) {
  const byId = new Map(before.map((r) => [r.slug, r]));
  const counts = { added: 0, removed: 0, timestampOnly: 0, information: 0, unchanged: 0 };
  for (const row of after) {
    const old = byId.get(row.slug);
    if (!old) counts.added++;
    else if (isDeepStrictEqual(old, row)) counts.unchanged++;
    else if (isDeepStrictEqual(businessValues(old), businessValues(row))) counts.timestampOnly++;
    else counts.information++;
    byId.delete(row.slug);
  }
  counts.removed = byId.size;
  return counts;
}

export function slotKey(date: number, slot: string) {
  if (!["morning", "afternoon", "manual"].includes(slot)) throw new Error("Invalid refresh slot");
  return new Date(date + 9 * 3600_000).toISOString().slice(0, 10) + "-" + slot;
}
