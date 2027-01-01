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

export type CuratedInfo = {
  by: string;
  url?: string;
};

/** Verified Naver Map listing for an existing restaurant. */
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
  permitId?: string;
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
  walkValidation?: { key: string; checkedAt: string };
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
  addedAt: string;
  updatedAt: string;
  mentionCount: number;
};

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
