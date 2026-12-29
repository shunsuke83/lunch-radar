import { isDeepStrictEqual } from "node:util";
import type { GeoPoint, Restaurant } from "./restaurants.ts";
import { distanceM } from "./place-sources.ts";

type Office = GeoPoint & { name: string; address: string };
export type Catalog = { office?: Office; restaurants: Restaurant[] } & Record<string, unknown>;

// The list itself, manual corrections, aliases, tags and history are immutable.
// Keep the allowlist narrow so new fields are protected by default.
const refreshable: (keyof Restaurant)[] = [
  "rating", "ratingCheckedAt", "naverReviews", "naverScore", "naverCheckedAt",
  "location", "walkMeters", "walkMinutes", "walkFromMap", "walkValidation",
];

function stableFields(row: Restaurant, original: Restaurant) {
  const result = { ...row };
  if (original.availability) return result;
  for (const key of refreshable) delete result[key];
  // Fill missing details, but never replace a confirmed listing or manually reviewed data.
  if (!original.place) delete result.place;
  if (!original.naver) delete result.naver;
  if (!original.hours) delete result.hours;
  if (!original.menu?.length) delete result.menu;
  return result;
}

function header({ office, restaurants, updatedAt, ...metadata }: Catalog) {
  return metadata;
}

export function assertRefreshOnly(before: Catalog, after: Catalog) {
  const rows = before.restaurants;
  if (!Array.isArray(rows) || !rows.length || !Array.isArray(after.restaurants)
      || rows.length !== after.restaurants.length || !isDeepStrictEqual(header(before), header(after))) {
    throw new Error("Refresh cannot change the catalog or restaurant count");
  }
  const keys = new Set<string>();
  for (const [i, original] of rows.entries()) {
    const row = after.restaurants[i];
    if (!row?.slug?.trim() || !row.name?.trim()
        || (row.place && !/^\d+$/.test(row.place.kakaoId))
        || (row.naver && !/^\d+$/.test(row.naver.placeId))
        || !isDeepStrictEqual(stableFields(original, original), stableFields(row, original))) {
      throw new Error("Refresh changed a protected field or replaced restaurant " + original.slug);
    }
    if (!original.walkFromMap && (original.walkMeters != null || original.walkMinutes != null) &&
        (row.walkMeters !== original.walkMeters || row.walkMinutes !== original.walkMinutes ||
         row.walkFromMap !== original.walkFromMap || !isDeepStrictEqual(row.walkValidation, original.walkValidation))) {
      throw new Error("Refresh changed a manual route for " + original.slug);
    }
    if (original.location && (!row.location || !(distanceM(original.location, row.location) <= 100))) {
      throw new Error("Missing or distant coordinates for " + original.slug);
    }
    for (const [kind, id] of [["slug", row.slug], ["kakao", row.place?.kakaoId], ["naver", row.naver?.placeId]]) {
      if (id === undefined) continue;
      const key = kind + ":" + id;
      if (!id || keys.has(key)) throw new Error("Duplicate or empty restaurant identifier " + key);
      keys.add(key);
    }
  }
}
