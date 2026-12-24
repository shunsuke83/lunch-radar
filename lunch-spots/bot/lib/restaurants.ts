import { createHash } from "node:crypto";

export type RestaurantSource = {
  channelId: string;
  messageTs?: string;
  permalink?: string;
  author?: string;
};

export const CATEGORY_GROUPS = [
  "한식",
  "중식",
  "일식",
  "양식",
  "아시안",
  "분식",
  "샐러드",
  "카페·디저트",
  "주점",
] as const;

export type CategoryGroup = (typeof CATEGORY_GROUPS)[number];

export type MenuItem = {
  name: string;
  /** Won for the listed item. A shared order has no per-person estimate. */
  price?: number;
  priceBasis?: "order";
};

/** "HH:MM" local (Asia/Seoul) times; close may be "24:00" or past midnight. */
export type Weekday = "월" | "화" | "수" | "목" | "금" | "토" | "일";

export type DailyHours = {
  open: string;
  close: string;
  breakStart?: string;
  breakEnd?: string;
};

export type OpeningHours = DailyHours & {
  byDay?: Partial<Record<Weekday, DailyHours>>;
  closedDays?: Weekday[];
};

export type GeoPoint = { lat: number; lng: number };

/** Map place found by the enrich script (Kakao Local keyword search). */
export type MapPlace = {
  kakaoId: string;
  kakaoUrl: string;
  address?: string;
};

/**
 * Added by hand or web research, not from a Slack message. The collector never
 * sees these in Slack, so export keeps them from the existing catalog file.
 */
export type CuratedInfo = {
  by: string;
  url?: string;
};

/** Naver Map place from a naver.me / place link someone shared in the channel. */
export type NaverPlace = {
  placeId: string;
  url: string;
  /** Manually matched transliteration for this exact place ID. */
  verifiedName?: string;
};

/** Public web rating (Kakao Map reviews; older rows Google), refreshed by the enrich script. */
export type PlaceRating = {
  score: number;
  count: number;
  source: "kakao" | "google";
  url?: string;
  fetchedAt: string;
};

export type Restaurant = {
  slug: string;
  name: string;
  legacySlugs?: string[];
  availability?: "inactive" | "unconfirmed";
  area?: string;
  /** One of CATEGORY_GROUPS. */
  category?: string;
  /** Free-form detail, e.g. "돈까스·경양식". */
  subcategory?: string;
  priceRange?: string;
  notes?: string;
  walkMeters?: number;
  /** walkMeters was computed from location (WALK_ORIGIN), not read from notes. */
  walkFromMap?: boolean;
  /** Walking minutes from Kakao walk routing when available. */
  walkMinutes?: number;
  hours?: OpeningHours;
  menu?: MenuItem[];
  /** Street address; the enrich script geocodes it when the name search misses. */
  address?: string;
  location?: GeoPoint;
  place?: MapPlace;
  naver?: NaverPlace;
  curated?: CuratedInfo;
  rating?: PlaceRating;
  /** Last rating lookup, hit or miss. */
  ratingCheckedAt?: string;
  /** Naver visitor review count. */
  naverReviews?: number;
  /** Naver visitor star score, only where the owner publishes it. */
  naverScore?: number;
  /** Last Naver lookup, hit or miss. */
  naverCheckedAt?: string;
  tags: string[];
  source?: RestaurantSource;
  addedAt: string;
  updatedAt: string;
  mentionCount: number;
  /**
   * `channelId:messageTs` of every message already counted in mentionCount.
   * Kept on the record so the dedupe check and the increment are one write.
   */
  countedMessages?: string[];
};

/** A catch-up that has not reached the watermark yet (Slack pages newest-first). */
export type CatchupProgress = {
  /** Watermark the catch-up started from; messages at or below it are done. */
  boundaryTs: string;
  /** next_cursor for the next older page above boundaryTs. */
  cursor?: string;
  /** Newest ts fetched so far; becomes newestTs once the catch-up finishes. */
  maxTs?: string;
};

/** Slack conversations.history pagination / catch-up watermark per channel. */
export type HistoryState = {
  channelId: string;
  /**
   * Every message at or below this ts has been fetched. Only advances when a
   * backfill or catch-up reaches the end without errors.
   */
  newestTs?: string;
  /** Oldest message ts reached during backfill. */
  oldestTs?: string;
  /** Slack response_metadata.next_cursor for older pages; null when done. */
  pageCursor?: string | null;
  backfillComplete: boolean;
  /** Unfinished catch-up; resumed by the next catchup/auto call. */
  catchup?: CatchupProgress | null;
  updatedAt: string;
  lastIngestAt?: string;
  lastFetchedCount?: number;
};

export const INDEX_KEY = "restaurant:index";
export const ALIASES_KEY = "restaurant:aliases";

export function catalogAliases(rows: Restaurant[]): Record<string, string> {
  const current = new Set(rows.map((row) => row.slug));
  const aliases = new Map<string, string>();
  for (const row of rows) {
    for (const old of row.legacySlugs ?? []) {
      if (current.has(old) || aliases.has(old)) throw new Error(`Ambiguous legacy slug: ${old}`);
      aliases.set(old, row.slug);
    }
  }
  return Object.fromEntries(aliases);
}

export function historyStateKey(channelId: string): string {
  return `restaurant:history:${channelId}`;
}

export type KvLike = {
  get(key: string): Promise<unknown>;
};

export async function isRestaurantStoreEmpty(kv: KvLike): Promise<boolean> {
  const index = (await kv.get(INDEX_KEY)) as string[] | null;
  return !Array.isArray(index) || index.length === 0;
}

export function normalizeName(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

export function toSlug(name: string): string {
  const base = normalizeName(name)
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return base || `spot-${Date.now().toString(36)}`;
}

/**
 * The local/hosted kv stores each key as a file whose name is the key
 * percent-encoded twice; a Korean character becomes 15 bytes, so a long slug
 * passes the 255-byte file name limit. Such slugs get a hashed key instead.
 */
const MAX_ENCODED_KEY = 150;

export function restaurantKey(slug: string): string {
  const key = `restaurant:${slug}`;
  if (encodeURIComponent(encodeURIComponent(key)).length <= MAX_ENCODED_KEY) return key;
  return `restaurant:#${createHash("sha256").update(slug).digest("hex").slice(0, 24)}`;
}

export function mentionId(channelId: string, messageTs: string): string {
  return `${channelId}:${messageTs}`;
}

/** True when history has no gaps: backfill finished and no catch-up pending. */
export function isHistoryComplete(state: HistoryState | null | undefined): boolean {
  return Boolean(state?.newestTs && state.backfillComplete && !state.catchup);
}

const SLACK_CHANNEL_ID = /^[CDG][A-Z0-9]{6,}$/;

/**
 * Hand-added rows carry `curated`; older files marked them with a non-Slack
 * `source.channelId` (e.g. "claude-curated"). Returns the row in the current
 * shape, or null for a Slack-collected row.
 */
export function asCurated(r: Restaurant): Restaurant | null {
  if (r.curated) return r;
  const src = r.source;
  if (!src || SLACK_CHANNEL_ID.test(src.channelId)) return null;
  const { source: _source, ...rest } = r;
  return { ...rest, curated: { by: src.author ?? src.channelId, url: src.permalink } };
}

export function mergeTags(a: string[] = [], b: string[] = []): string[] {
  const out = new Set<string>();
  for (const tag of [...a, ...b]) {
    const t = tag.trim();
    if (t) out.add(t);
  }
  return [...out];
}

export function matchesQuery(
  restaurant: Restaurant,
  query?: string,
  tags?: string[],
  category?: string,
  area?: string,
): boolean {
  if (category) {
    const c = category.trim().toLowerCase();
    const group = (restaurant.category ?? "").toLowerCase();
    const detail = (restaurant.subcategory ?? "").toLowerCase();
    if (group !== c && !detail.includes(c)) return false;
  }
  if (area) {
    const a = area.trim().toLowerCase();
    if (!(restaurant.area ?? "").toLowerCase().includes(a)) return false;
  }
  if (tags && tags.length > 0) {
    const have = new Set(restaurant.tags.map((t) => t.toLowerCase()));
    if (!tags.every((t) => have.has(t.trim().toLowerCase()))) return false;
  }
  if (query) {
    const q = query.trim().toLowerCase();
    const hay = [
      restaurant.name,
      ...(restaurant.legacySlugs ?? []),
      restaurant.area,
      restaurant.category,
      restaurant.subcategory,
      restaurant.priceRange,
      restaurant.notes,
      ...restaurant.tags,
      ...(restaurant.menu ?? []).map((m) => m.name),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}
