// Import JMTguri CSV into web/public/regions/*.json (nationwide).
// Dedup by kakaoId / slug kakao-*, else name+80m. Does NOT wipe existing rows.
//
//   node lunch-spots/scripts/import-jmtguri-regions.mjs [--dry-run] [--verdict=맛집|괜찮음] [csvPath]
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { groupOf } from "./category-rules.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webDir = path.resolve(root, "..", "web");
const outDir = path.join(webDir, "public", "regions");
const indexFile = path.join(webDir, "data", "regions.json");
const officeFile = path.join(webDir, "data", "restaurants.json");
const reportDir = path.resolve(root, "..", "outputs", "lunch-radar-jmtguri");

const dryRun = process.argv.includes("--dry-run");
const verdictFlag = process.argv.find((a) => a.startsWith("--verdict="));
const verdictFilter = verdictFlag ? verdictFlag.slice("--verdict=".length).trim() : "";
const csvArg = process.argv.find((a, i) => i >= 2 && !a.startsWith("-"));
const csvPath = csvArg
  ? path.resolve(csvArg)
  : verdictFilter === "괜찮음"
    ? path.join(reportDir, "jmtguri-new-places.csv")
    : path.join(reportDir, "jmtguri-new-matjip-only.csv");

const THEME =
  verdictFilter === "괜찮음" ? "JMTguri 괜찮음" : verdictFilter === "맛집" ? "JMTguri 맛집" : "JMTguri 맛집";
const FORCE_CATEGORY = verdictFilter === "괜찮음" ? "괜찮음" : undefined;

const PROVINCES = {
  서울: { id: "seoul", label: "서울" },
  부산: { id: "busan", label: "부산" },
  대구: { id: "daegu", label: "대구" },
  인천: { id: "incheon", label: "인천" },
  광주: { id: "gwangju", label: "광주" },
  대전: { id: "daejeon", label: "대전" },
  울산: { id: "ulsan", label: "울산" },
  세종: { id: "sejong", label: "세종" },
  경기: { id: "gyeonggi", label: "경기" },
  강원: { id: "gangwon", label: "강원" },
  충북: { id: "chungbuk", label: "충북" },
  충남: { id: "chungnam", label: "충남" },
  전북: { id: "jeonbuk", label: "전북" },
  전남: { id: "jeonnam", label: "전남" },
  경북: { id: "gyeongbuk", label: "경북" },
  경남: { id: "gyeongnam", label: "경남" },
  제주: { id: "jeju", label: "제주" },
};

const PROVINCE_ALIASES = {
  서울특별시: "서울",
  부산광역시: "부산",
  대구광역시: "대구",
  인천광역시: "인천",
  광주광역시: "광주",
  대전광역시: "대전",
  울산광역시: "울산",
  세종특별자치시: "세종",
  경기도: "경기",
  강원도: "강원",
  강원특별자치도: "강원",
  충청북도: "충북",
  충청남도: "충남",
  전라북도: "전북",
  전북특별자치도: "전북",
  전라남도: "전남",
  경상북도: "경북",
  경상남도: "경남",
  제주특별자치도: "제주",
};

function parseCsv(raw) {
  const text = raw.replace(/^\uFEFF/, "");
  const rows = [];
  let i = 0;
  const len = text.length;
  const readCell = () => {
    if (text[i] === '"') {
      i++;
      let s = "";
      while (i < len) {
        if (text[i] === '"' && text[i + 1] === '"') {
          s += '"';
          i += 2;
          continue;
        }
        if (text[i] === '"') {
          i++;
          break;
        }
        s += text[i++];
      }
      if (text[i] === ",") i++;
      return s;
    }
    let s = "";
    while (i < len && text[i] !== "," && text[i] !== "\n" && text[i] !== "\r") s += text[i++];
    if (text[i] === "\r") i++;
    if (text[i] === "\n") i++;
    else if (text[i] === ",") i++;
    return s;
  };
  const header = [];
  while (i < len && text[i] !== "\n" && text[i] !== "\r") {
    header.push(readCell());
    if (text[i - 1] === "\n" || text[i - 1] === "\r") break;
  }
  if (text[i] === "\r") i++;
  if (text[i] === "\n") i++;
  while (i < len) {
    if (text[i] === "\r" || text[i] === "\n") {
      i++;
      continue;
    }
    const row = {};
    for (let c = 0; c < header.length; c++) row[header[c]] = readCell();
    rows.push(row);
  }
  return rows;
}

const normName = (s) =>
  String(s ?? "")
    .normalize("NFC")
    .replace(/\s+/g, "")
    .replace(/[()（）\[\]【】·・.,，、'’"“”\-]/g, "")
    .toLowerCase();

function haversineM(a, b) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

function resolveProvince(sido) {
  const raw = String(sido ?? "").trim();
  if (!raw) return undefined;
  if (PROVINCES[raw]) return raw;
  if (PROVINCE_ALIASES[raw]) return PROVINCE_ALIASES[raw];
  for (const key of Object.keys(PROVINCES)) {
    if (raw.startsWith(key)) return key;
  }
  return undefined;
}

function parseTags(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return [];
  return s
    .split(/[,，]/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 12);
}

function parseMenu(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return undefined;
  const items = s
    .split(/[,，]/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 3)
    .map((name) => ({ name }));
  return items.length ? items : undefined;
}

function mapCategory(genre, category, extras = "") {
  const g = String(genre ?? "").trim();
  const c = String(category ?? "").trim();
  if (g && g !== "기타") {
    return groupOf(`${g} ${c}`) || groupOf(g) || groupOf(c);
  }
  return groupOf(c) || groupOf(extras) || groupOf(`${c} ${extras}`) || undefined;
}

if (!existsSync(csvPath)) {
  console.error("missing csv", csvPath);
  process.exit(1);
}

const byProvince = new Map();
const existingAdded = new Map();
const kakaoIndex = new Map(); // kakaoId -> row
const slugIndex = new Map();
const nameIndex = new Map(); // normName -> rows[]

function indexRow(r) {
  if (r.slug && r.addedAt) existingAdded.set(r.slug, r.addedAt);
  if (r.place?.kakaoId) kakaoIndex.set(String(r.place.kakaoId), r);
  if (r.slug?.startsWith("kakao-")) kakaoIndex.set(r.slug.slice(6), r);
  if (r.slug) slugIndex.set(r.slug, r);
  const n = normName(r.name);
  if (n) {
    const list = nameIndex.get(n) ?? [];
    list.push(r);
    nameIndex.set(n, list);
  }
}

for (const file of readdirSync(outDir).filter(
  (f) => f.endsWith(".json") && !f.includes(".summary"),
)) {
  const id = file.replace(/\.json$/, "");
  const meta = Object.values(PROVINCES).find((p) => p.id === id);
  if (!meta) continue;
  const rows = JSON.parse(readFileSync(path.join(outDir, file), "utf8")).restaurants ?? [];
  byProvince.set(meta.label, rows);
  for (const r of rows) indexRow(r);
}

const office = JSON.parse(readFileSync(officeFile, "utf8"));
const officeKakao = new Set(
  office.restaurants.map((r) => r.place?.kakaoId).filter(Boolean).map(String),
);
for (const r of office.restaurants) indexRow(r);

function findDup(name, lat, lng, kakaoId) {
  if (kakaoId) {
    const hit = kakaoIndex.get(String(kakaoId));
    if (hit) return hit;
    const slugHit = slugIndex.get(`kakao-${kakaoId}`);
    if (slugHit) return slugHit;
  }
  const n = normName(name);
  const sameName = n ? nameIndex.get(n) ?? [] : [];
  for (const r of sameName) {
    if (r.location?.lat != null && lat != null) {
      if (haversineM(r.location, { lat, lng }) < 80) return r;
    } else {
      return r;
    }
  }
  // Very near same coords without name match — skip full scan; CSV already
  // deduped against catalog by kakaoId. Keep name+80m only for safety.
  return undefined;
}

function addTheme(row) {
  const set = new Set(row.collections ?? []);
  set.add(THEME);
  row.collections = [...set].sort();
  row.updatedAt = new Date().toISOString();
  if (!Array.isArray(row.tags)) row.tags = [];
}

const csv = parseCsv(readFileSync(csvPath, "utf8"));
const now = new Date().toISOString();
let added = 0;
let themed = 0;
let skippedDup = 0;
let skippedOffice = 0;
let skippedBad = 0;
let skippedUnmapped = 0;
const perProvince = new Map();
const unmapped = [];

let skippedVerdict = 0;

for (const row of csv) {
  const kakaoId = String(row["kakao_place_id"] ?? "").trim();
  const name = String(row["이름"] ?? "").trim();
  const sidoRaw = String(row["시도"] ?? "").trim();
  const province = resolveProvince(sidoRaw);
  const district = String(row["시군구"] ?? "").trim();
  const address = String(row["주소"] ?? "").trim();
  const genre = String(row["장르"] ?? "").trim();
  const categoryRaw = String(row["카테고리"] ?? "").trim();
  const verdict = String(row["JMTguri 판정"] ?? "").trim();
  const positive = String(row["긍정률(보정)"] ?? "").trim();
  const lat = Number(row["위도"]);
  const lng = Number(row["경도"]);
  const kakaoUrl =
    String(row["카카오맵"] ?? "").trim() ||
    (kakaoId ? `https://place.map.kakao.com/${kakaoId}` : "");
  const jmtUrl = String(row["JMTguri 링크"] ?? "").trim();

  if (verdictFilter && verdict !== verdictFilter) {
    skippedVerdict++;
    continue;
  }

  if (!name || !kakaoId || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    skippedBad++;
    continue;
  }
  if (!province || !PROVINCES[province]) {
    skippedUnmapped++;
    unmapped.push({ name, sido: sidoRaw, kakaoId });
    continue;
  }
  if (officeKakao.has(kakaoId)) {
    skippedOffice++;
    skippedDup++;
    continue;
  }

  const existing = findDup(name, lat, lng, kakaoId);
  if (existing) {
    addTheme(existing);
    themed++;
    const bucket = perProvince.get(province) ?? { added: 0, themed: 0, skipped: 0 };
    bucket.themed++;
    perProvince.set(province, bucket);
    continue;
  }

  const slug = `kakao-${kakaoId}`;
  if (slugIndex.has(slug)) {
    addTheme(slugIndex.get(slug));
    themed++;
    const bucket = perProvince.get(province) ?? { added: 0, themed: 0, skipped: 0 };
    bucket.themed++;
    perProvince.set(province, bucket);
    continue;
  }

  const tags = parseTags(row["태그"]);
  const menu = parseMenu(row["대표메뉴"]);
  const extras = [name, tags.join(" "), String(row["대표메뉴"] ?? "")].join(" ");
  const cuisine = mapCategory(genre, categoryRaw, extras);
  // 괜찮음: category chip is "괜찮음"; keep cuisine in subcategory.
  const category = FORCE_CATEGORY ?? cuisine;
  const subcategory = FORCE_CATEGORY
    ? cuisine ||
      (categoryRaw && categoryRaw !== "기타" ? categoryRaw : undefined) ||
      (genre && genre !== "기타" ? genre : undefined) ||
      categoryRaw ||
      undefined
    : categoryRaw && categoryRaw !== "기타"
      ? categoryRaw
      : genre && genre !== "기타"
        ? genre
        : categoryRaw || undefined;
  const noteParts = ["JMTguri 데이터 판정"];
  if (verdict) noteParts.push(verdict);
  if (positive) noteParts.push(`긍정률 ${positive}`);
  if (jmtUrl) noteParts.push(jmtUrl);

  const rec = {
    slug,
    name,
    area: district || undefined,
    district: district || undefined,
    ...(category ? { category } : {}),
    ...(subcategory ? { subcategory } : {}),
    tags,
    addedAt: existingAdded.get(slug) ?? now,
    updatedAt: now,
    mentionCount: 0,
    address: address || undefined,
    location: { lat, lng },
    collections: [THEME],
    curated: { by: "jmtguri" },
    place: { kakaoId: String(kakaoId), kakaoUrl },
    notes: noteParts.join(" · "),
    ...(menu ? { menu } : {}),
  };

  const list = byProvince.get(province) ?? [];
  list.push(rec);
  byProvince.set(province, list);
  indexRow(rec);
  added++;
  const bucket = perProvince.get(province) ?? { added: 0, themed: 0, skipped: 0 };
  bucket.added++;
  perProvince.set(province, bucket);
}

const summary = {
  dryRun,
  verdictFilter: verdictFilter || null,
  theme: THEME,
  forceCategory: FORCE_CATEGORY || null,
  csvRows: csv.length,
  added,
  themed,
  skippedVerdict,
  skippedDup: skippedDup + skippedOffice,
  skippedOffice,
  skippedBad,
  skippedUnmapped,
  unmappedSample: unmapped.slice(0, 20),
  perProvince: Object.fromEntries(
    [...perProvince.entries()]
      .sort((a, b) => a[0].localeCompare(b[0], "ko"))
      .map(([k, v]) => [k, v]),
  ),
};

mkdirSync(reportDir, { recursive: true });
const summaryName =
  verdictFilter === "괜찮음" ? "import-jmtguri-gwaenchaneum-summary.json" : "import-jmtguri-summary.json";
writeFileSync(path.join(reportDir, summaryName), `${JSON.stringify(summary, null, 2)}\n`);

if (dryRun) {
  console.log(JSON.stringify(summary, null, 2));
  console.log("dry-run: no region files written");
  process.exit(0);
}

const index = [];
for (const [province, rows] of [...byProvince.entries()].sort(
  (a, b) => b[1].length - a[1].length,
)) {
  const { id, label } = PROVINCES[province];
  rows.sort((a, b) => String(a.name).localeCompare(String(b.name), "ko"));
  writeFileSync(
    path.join(outDir, `${id}.json`),
    `${JSON.stringify({ updatedAt: now, restaurants: rows })}\n`,
  );
  const districts = new Map();
  for (const r of rows) {
    const d = r.district || r.area || "기타";
    districts.set(d, (districts.get(d) ?? 0) + 1);
  }
  index.push({
    id,
    label,
    count: rows.length,
    districts: [...districts.entries()]
      .sort((a, b) => a[0].localeCompare(b[0], "ko"))
      .map(([name, count]) => ({ name, count })),
  });
}
writeFileSync(indexFile, `${JSON.stringify({ updatedAt: now, regions: index }, null, 2)}\n`);

summary.totalAfter = index.reduce((s, r) => s + r.count, 0);
summary.regions = index.map((r) => ({ id: r.id, count: r.count }));
writeFileSync(path.join(reportDir, summaryName), `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify(summary, null, 2));
