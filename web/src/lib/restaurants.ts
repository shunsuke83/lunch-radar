import { readFile } from "node:fs/promises";
import path from "node:path";
import type { RegionIndex, RestaurantCatalog } from "./catalog";

export * from "./catalog";

const DATA_PATH = path.join(process.cwd(), "data", "restaurants.json");
const REGIONS_PATH = path.join(process.cwd(), "data", "regions.json");

/** Index of the province files in public/regions. */
export async function loadRegions(): Promise<RegionIndex> {
  try {
    return JSON.parse(await readFile(REGIONS_PATH, "utf8")) as RegionIndex;
  } catch {
    return { updatedAt: "", regions: [] };
  }
}

/** The page embeds the catalog; Slack ids must not reach it even if the file has them. */
export async function loadCatalog(): Promise<RestaurantCatalog> {
  const raw = await readFile(DATA_PATH, "utf8");
  const catalog = JSON.parse(raw) as RestaurantCatalog;
  return {
    updatedAt: catalog.updatedAt,
    source: catalog.source,
    office: catalog.office,
    restaurants: catalog.restaurants.map((r) => ({
      ...r,
      source: undefined,
      countedMessages: undefined,
      author: undefined,
      messageTs: undefined,
      channelId: undefined,
      permalink: undefined,
    })),
  };
}
