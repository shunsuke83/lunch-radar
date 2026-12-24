import type { DailyHours, GeoPoint, MenuItem, OpeningHours, Weekday } from "../../bot/lib/restaurants.js";

type Apollo = Record<string, Record<string, unknown>>;

export function apolloState(html: string): Apollo {
  const m = html.match(/window\.__APOLLO_STATE__\s*=\s*(\{.*?\});\s*window\./s);
  return m ? (JSON.parse(m[1]) as Apollo) : {};
}

export type NaverPlaceDetail = {
  name?: string;
  category?: string;
  roadAddress?: string;
  address?: string;
  point?: GeoPoint;
  reviews?: number;
  score?: number;
  hours?: OpeningHours;
  closedDays?: Weekday[];
  menu?: MenuItem[];
  fetchedAt: string;
};

type Span = { start: string; end: string };
type WorkingDay = {
  day: string;
  businessHours?: Span | null;
  breakHours?: Span[] | null;
  description?: string | null;
};

const days: Weekday[] = ["월", "화", "수", "목", "금", "토", "일"];
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function span(row: WorkingDay): DailyHours | undefined {
  const time = row.businessHours;
  if (!time || !clock.test(time.start) || !(clock.test(time.end) || time.end === "24:00")) return;
  if ((row.breakHours?.length ?? 0) > 1) return;
  const pause = row.breakHours?.[0];
  if (pause && (!clock.test(pause.start) || !clock.test(pause.end) || pause.start === pause.end)) return;
  return {
    open: time.start,
    close: time.end,
    ...(pause ? { breakStart: pause.start, breakEnd: pause.end } : {}),
  };
}

/** Never extrapolate one weekday, a holiday, or a temporary closure to the whole week. */
export function weeklyHours(rows: WorkingDay[]): OpeningHours | undefined {
  if (rows.length === 1 && rows[0].day === "매일" && !rows[0].description) return span(rows[0]);
  if (rows.length !== days.length) return;
  const open = new Map<Weekday, DailyHours>();
  const closedDays: Weekday[] = [];
  for (const day of days) {
    const row = rows.find((r) => r.day === day);
    if (!row) return;
    if (!row.businessHours && /정기휴무.*매주/.test(row.description ?? "")) {
      closedDays.push(day);
      continue;
    }
    const value = span(row);
    if (!value || row.description) return;
    open.set(day, value);
  }
  const first = open.values().next().value;
  if (!first) return;
  const byDay = Object.fromEntries([...open].filter(([, v]) => JSON.stringify(v) !== JSON.stringify(first)));
  return {
    ...first,
    ...(closedDays.length ? { closedDays } : {}),
    ...(Object.keys(byDay).length ? { byDay } : {}),
  };
}

export function sameWeek(a: OpeningHours, b: OpeningHours): boolean {
  return days.every((day) => {
    const closed = a.closedDays?.includes(day) ?? false;
    if (closed !== (b.closedDays?.includes(day) ?? false)) return false;
    const x = a.byDay?.[day] ?? a;
    const y = b.byDay?.[day] ?? b;
    return closed || (x.open === y.open && x.close === y.close &&
      x.breakStart === y.breakStart && x.breakEnd === y.breakEnd);
  });
}

export function fixedWon(price?: { priceType?: string; displayText?: string }): number | undefined {
  if (price?.priceType !== "fixed") return;
  const match = price.displayText?.trim().match(/^([1-9]\d{0,2}(?:,\d{3})+|[1-9]\d*)\s*원?$/);
  if (!match) return;
  const value = Number(match[1].replaceAll(",", ""));
  return Number.isSafeInteger(value) ? value : undefined;
}

export function parseHome(sid: string, home: Apollo): NaverPlaceDetail {
  const base = home["PlaceDetailBase:" + sid];
  if (!base?.name || String(base.id) !== sid) throw new Error("Naver listing unavailable or ID mismatch");
  const root = home.ROOT_QUERY ?? {};
  const key = Object.keys(root).find((k) => k.startsWith("placeDetail"));
  const detail = (key ? root[key] : {}) as Record<string, unknown>;
  const hoursKey = Object.keys(detail).find((k) => k.startsWith("newBusinessHours"));
  const groups = hoursKey ? detail[hoursKey] as { businessHours?: WorkingDay[] }[] | null : null;
  const hours = groups?.length === 1 ? weeklyHours(groups[0].businessHours ?? []) : undefined;
  const coord = base.coordinate as { x?: string; y?: string } | undefined;
  const lat = Number(coord?.y);
  const lng = Number(coord?.x);
  return {
    name: String(base.name),
    category: base.category as string | undefined,
    roadAddress: base.roadAddress as string | undefined,
    address: base.address as string | undefined,
    point: Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : undefined,
    reviews: base.visitorReviewsTotal as number | undefined,
    score: typeof base.visitorReviewsScore === "number" ? base.visitorReviewsScore : undefined,
    hours,
    closedDays: hours?.closedDays,
    fetchedAt: new Date().toISOString(),
  };
}

export function parseMenu(sid: string, state: Apollo): MenuItem[] {
  if (String(state["PlaceDetailBase:" + sid]?.id) !== sid) return [];
  const items = Object.entries(state)
    .filter(([k]) => k.startsWith("PlaceMenuItem:"))
    .map(([, v]) => ({
      name: String(v.name ?? "").trim(),
      price: fixedWon(v.price as Parameters<typeof fixedWon>[0]),
      repr: ((v.badges as string[] | undefined) ?? []).includes("repr"),
    }))
    .filter((m) => m.name);
  return [...items.filter((m) => m.repr), ...items.filter((m) => !m.repr)]
    .slice(0, 4)
    .map(({ name, price }) => (price ? { name, price } : { name }));
}
