import { apolloState, parseHome, parseMenu } from "../lunch-spots/scripts/lib/naver-detail.ts";
import { lunchMenus } from "../lunch-spots/scripts/lib/lunch-menu.ts";
import { fromKey } from "./places.mjs";
import { dateKST, recent } from "./discovery-rules.mjs";

const weekdays = [..."월화수목금"];
const minute = (value) => {
  if (value === "24:00") return 1440;
  if (!/^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(value)) return NaN;
  const [h, m] = value.split(":").map(Number);
  return h * 60 + m;
};

// Intersect [11:30, 13:30) with the opening interval after subtracting every break.
// Unrecognized exceptions must not turn missing information into "closed".
function lunchOnDay(row, fullNoon = false) {
  if (!row || row.uncertain) return "unknown";
  if (row.closed) return "no";
  const start = minute(row.businessHours?.start);
  let end = minute(row.businessHours?.end);
  if (!Number.isFinite(start + end) || start === end) return "unknown";
  if (end < start) end += 1440;
  let intervals = [[start, end]];
  for (const br of row.breakHours ?? []) {
    let left = minute(br.start), right = minute(br.end);
    if (!Number.isFinite(left + right) || left === right) return "unknown";
    if (end > 1440 && left < start) left += 1440;
    if (right < left) right += 1440;
    if (left < start || right > end) return "unknown";
    intervals = intervals.flatMap(([a, b]) => [[a, Math.min(b, left)], [Math.max(a, right), b]])
      .filter(([a, b]) => a < b);
  }
  if (intervals.some(([a, b]) => fullNoon ? a <= 720 && b >= 750 : a < 810 && b > 690)) return "yes";
  // An overnight interval reaching the following day's lunch needs manual verification.
  return end > 1440 + 690 ? "unknown" : "no";
}

export function weekdayLunch(rows) {
  const daily = rows.length === 1 && rows[0].day === "매일";
  const states = weekdays.map((day) => {
    const matched = daily ? rows : rows.filter((r) => r.day === day);
    return matched.length === 1 ? lunchOnDay(matched[0]) : "unknown";
  });
  if (states.includes("yes")) return "yes";
  return states.every((s) => s === "no") ? "no" : "unknown";
}

// A positive result at different times or on different days is not corroboration.
export function noonDays(rows) {
  return weekdays.filter(day => {
    const matching = rows.length === 1 && rows[0].day === "매일" ? rows : rows.filter(r => r.day === day);
    return matching.length === 1 && lunchOnDay(matching[0], true) === "yes";
  }).join("");
}

// A calendar week can include a public holiday. Keep that distinct from
// the regular timetable and never infer a closed day from missing data.
export function hourSummary(rows) {
  const week = [..."월화수목금토일"];
  const display = span => {
    const a = minute(span?.start), b = minute(span?.end);
    if (!Number.isFinite(a+b) || a === b || a === 1440) return;
    return span.start.padStart(5,"0") + "~" + (a>b ? "익일 " : "") + span.end.padStart(5,"0");
  };
  const periods = [];
  for (const day of week) {
    const matches = rows.length === 1 && rows[0].day === "매일" ? rows : rows.filter(r=>r.day === day);
    const row = matches.length === 1 ? matches[0] : undefined;
    let value = "미확인";
    if (row && !row.uncertain) {
      const open = display(row.businessHours);
      const breaks = (row.breakHours ?? []).map(display);
      if (row.closed) value = "휴무";
      else if (open && breaks.every(Boolean) && lunchOnDay(row) !== "unknown") {
        value = open + (breaks.length ? " (휴게 " + breaks.join(", ") + ")" : "");
      }
    }
    if (periods.at(-1)?.value === value) periods.at(-1).days += day;
    else periods.push({days: day, value});
  }
  if (periods.every(p=>p.value === "미확인")) return;
  return periods.map(({days, value}) => {
    const group = days.length === 7 ? "매일" : days.length > 2 ? days[0]+"~"+days.at(-1) : days;
    return group+" "+value;
  }).join(" · ");
}

function announcedDate(text, posted) {
  const dates = new Set();
  for (const match of text.matchAll(/(?<!\d)(?:(20\d\d)\s*년\s*)?(\d{1,2})\s*월\s*(\d{1,2})\s*일|(?<!\d)(20\d\d)[.-](\d\d?)[.-](\d\d?)(?!\d)/g)) {
    const [, y, m, d, isoY, isoM, isoD] = match;
    const year = Number(y || isoY || posted.slice(0, 4));
    for (const n of (y || isoY ? [year] : [year - 1, year, year + 1])) {
      const date = n + "-" + (m || isoM).padStart(2, "0") + "-" + (d || isoD).padStart(2, "0");
      const delta = (Date.parse(date) - Date.parse(posted)) / 86400000;
      if (delta >= -31 && delta <= 60 && new Date(date).toISOString().startsWith(date)) dates.add(date);
    }
  }
  return dates.size === 1 ? [...dates][0] : undefined;
}

// Only place-scoped owner feeds. Never use visitor reviews or the post date as opening dates.
export function ownerOpening(state, id, now) {
  const candidates = [];
  for (const feed of Object.values(state)) {
    if (feed?.__typename !== "Feed" || feed.isDeleted !== false || !/^\d{1,20}$/.test(feed.feedId) ||
        feed.id !== id + "_" + feed.feedId || !/^\d{8}$/.test(feed.createdString)) continue;
    const posted = feed.createdString.replace(/^(\d{4})(\d\d)(\d\d)$/, "$1-$2-$3");
    const age = (Date.parse(dateKST(now)) - Date.parse(posted)) / 86400000;
    if (!(age >= 0 && age <= 149) || !new Date(posted).toISOString().startsWith(posted)) continue;
    const title = String(feed.title ?? "").slice(0, 180);
    const text = title + "\n" + String(feed.desc ?? "").slice(0, 1200);
    if (!/새(?:롭|로)|신규|그랜드|가오픈|정식\s*오픈|grand\s*open|개업|오픈(?:합니다|했습니다|했어요|예정|일은|해요)|오픈\s*[!🎉]/iu.test(text) ||
        !/오픈|개업|grand\s*open/i.test(text) ||
        /예약\s*오픈|신메뉴|주문\s*오픈|오픈\s*(?:시간|런|기념|이벤트|1주년)|리뉴얼|재오픈|재개장|휴무|오픈\s*연기|취소/.test(text)) continue;
    const date = announcedDate(text, posted);
    if (date ? !recent(date, now) : !recent(posted, now)) continue;
    candidates.push({ posted, feedId: String(feed.feedId), ...(date ? { date } : {}) });
  }
  const dates = new Set(candidates.map((r) => r.date).filter(Boolean));
  const best = candidates.sort((a, b) => Number(!!b.date) - Number(!!a.date) || b.posted.localeCompare(a.posted))[0];
  if (dates.size > 1) return { posted: best.posted, feedId: best.feedId };
  return best;
}

export function naverDetails(state, id, now) {
  const info = parseHome(id, state); // verifies the returned listing before using any detail
  const root = state.ROOT_QUERY ?? {};
  const detail = root[Object.keys(root).find((k) => k.startsWith("placeDetail"))] ?? {};
  const groups = detail[Object.keys(detail).find((k) => k.startsWith("newBusinessHours"))];
  const rows = (groups?.length === 1 ? groups[0]?.businessHours ?? [] : []).map((r) => ({
    ...r, closed: !r.businessHours && /정기휴무.*매주/.test(r.description ?? ""),
    uncertain: !!r.description && !/정기휴무.*매주/.test(r.description),
  }));
  const meals = parseMenu(id, state);
  return { name: info.name, address: info.roadAddress || info.address, location: info.point,
    lunch: weekdayLunch(rows), days: noonDays(rows), hours: hourSummary(rows), meal: meals[0], meals, announcement: ownerOpening(state, id, now) };
}

function kakaoSpan(value) {
  const m = /^(\d\d?:\d\d)\s*~\s*(?:다음날\s*)?(\d\d?:\d\d)(?:\s*브레이크타임)?$/.exec(value ?? "");
  if (m) return { start: m[1], end: m[2] };
  return {};
}
export function kakaoDetails(data, id) {
  if (String(data.summary?.confirm_id) !== id) throw new Error("Kakao listing mismatch");
  const periods = data.open_hours?.week_from_today?.week_periods ?? [];
  const dayRow = r => ({
    day: /^([월화수목금토일])(?:\(\d+\/\d+\))?$/.exec(r.day_of_the_week_desc ?? r.day_of_the_week)?.[1],
    closed: /정기휴무|휴무일/.test(r.off_days_desc ?? ""),
    businessHours: kakaoSpan(r.on_days?.start_end_time_desc),
    breakHours: (r.on_days?.break_times_desc ?? []).map(kakaoSpan),
  });
  const rows = periods.flatMap((p) => p.days ?? []).map(dayRow);
  const regular = data.open_hours?.all?.periods?.find(p=>p.period_title === "기본 영업시간");
  const hours = regular?.days?.length ? hourSummary(regular.days.map(dayRow)) : hourSummary(rows);
  const items = (data.menu?.menus?.items ?? []).map((r) => ({ name: r.name, price: r.price, repr: r.is_recommend === true }));
  const meals = lunchMenus(items, 4, String(data.summary.name ?? ""));
  const regularDays = regular?.days?.length ? noonDays(regular.days.map(dayRow)) : noonDays(rows);
  return { name: data.summary.name, address: data.summary.address?.road || data.summary.address?.disp,
    location: { lat: data.summary.point?.lat, lng: data.summary.point?.lon },
    lunch: weekdayLunch(rows), hours: hours && (regular?.days?.length ? "기본 " : "조회 주간 ") + hours,
    days: [...noonDays(rows)].filter(day => regularDays.includes(day)).join(""), meal: meals[0], meals };
}

export async function inspectPlace(http, row, now) {
  const { provider, id } = fromKey(row.key);
  if (provider === "naver") {
    const html = await http.get("home", "https://m.place.naver.com/restaurant/" + id + "/feed", {
      "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)",
      "Accept-Language": "ko-KR,ko;q=0.9", Referer: "https://map.naver.com/",
    });
    return naverDetails(apolloState(html), id, now);
  }
  const body = await http.get("rating", "https://place-api.map.kakao.com/places/panel3/" + id,
    { Referer: "https://place.map.kakao.com/", pf: "web", appversion: "6.6.0" });
  return kakaoDetails(JSON.parse(body), id);
}
