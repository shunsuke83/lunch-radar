// Import JMTguri 맛집 within office radius into web/data/restaurants.json.
//
//   node lunch-spots/scripts/import-jmtguri-office.mjs [--dry-run] [--radius=600] [csvPath]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { groupOf } from "./category-rules.mjs";
import { normalizeDistrict } from "./lib/region-parse.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webDir = path.resolve(root, "..", "web");
const officeFile = path.join(webDir, "data", "restaurants.json");
const reportDir = path.resolve(root, "..", "outputs", "lunch-radar-jmtguri");

const dryRun = process.argv.includes("--dry-run");
const radiusFlag = process.argv.find((a) => a.startsWith("--radius="));
const RADIUS_M = radiusFlag ? Number(radiusFlag.slice("--radius=".length)) : 600;
const csvArg = process.argv.find((a, i) => i >= 2 && !a.startsWith("-"));
const csvPath = csvArg
  ? path.resolve(csvArg)
  : path.join(reportDir, "jmtguri-new-matjip-only.csv");

const THEME = "JMTguri 맛집";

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
if (!Number.isFinite(RADIUS_M) || RADIUS_M <= 0) {
  console.error("invalid --radius", RADIUS_M);
  process.exit(1);
}

const catalog = JSON.parse(readFileSync(officeFile, "utf8"));
const office = catalog.office;
if (!office?.lat || !office?.lng) {
  console.error("restaurants.json missing office lat/lng");
  process.exit(1);
}

const existingKakao = new Set(
  catalog.restaurants.map((r) => r.place?.kakaoId).filter(Boolean).map(String),
);
const existingSlug = new Set(catalog.restaurants.map((r) => r.slug).filter(Boolean));

const csv = parseCsv(readFileSync(csvPath, "utf8"));
const now = new Date().toISOString();
let inRadius = 0;
let added = 0;
let skippedDup = 0;
let skippedBad = 0;
let skippedFar = 0;
let skippedVerdict = 0;
const addedNames = [];

for (const row of csv) {
  const verdict = String(row["JMTguri 판정"] ?? "").trim();
  if (verdict && verdict !== "맛집") {
    skippedVerdict++;
    continue;
  }
  const kakaoId = String(row["kakao_place_id"] ?? "").trim();
  const name = String(row["이름"] ?? "").trim();
  const lat = Number(row["위도"]);
  const lng = Number(row["경도"]);
  if (!name || !kakaoId || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    skippedBad++;
    continue;
  }
  const dist = haversineM(office, { lat, lng });
  if (dist > RADIUS_M) {
    skippedFar++;
    continue;
  }
  inRadius++;
  const slug = `kakao-${kakaoId}`;
  if (existingKakao.has(kakaoId) || existingSlug.has(slug)) {
    skippedDup++;
    continue;
  }

  const address = String(row["주소"] ?? "").trim();
  const district = normalizeDistrict(
    "서울",
    String(row["시군구"] ?? "").trim(),
    address,
  );
  const genre = String(row["장르"] ?? "").trim();
  const categoryRaw = String(row["카테고리"] ?? "").trim();
  const positive = String(row["긍정률(보정)"] ?? "").trim();
  const kakaoUrl =
    String(row["카카오맵"] ?? "").trim() || `https://place.map.kakao.com/${kakaoId}`;
  const jmtUrl = String(row["JMTguri 링크"] ?? "").trim();
  const tags = parseTags(row["태그"]);
  const menu = parseMenu(row["대표메뉴"]);
  const extras = [name, tags.join(" "), String(row["대표메뉴"] ?? "")].join(" ");
  const category = mapCategory(genre, categoryRaw, extras);
  const subcategory =
    categoryRaw && categoryRaw !== "기타"
      ? categoryRaw
      : genre && genre !== "기타"
        ? genre
        : categoryRaw || undefined;
  const noteParts = ["JMTguri 데이터 판정", "맛집"];
  if (positive) noteParts.push(`긍정률 ${positive}`);
  if (jmtUrl) noteParts.push(jmtUrl);

  const rec = {
    slug,
    name,
    area: district || undefined,
    ...(category ? { category } : {}),
    ...(subcategory ? { subcategory } : {}),
    tags,
    addedAt: now,
    updatedAt: now,
    mentionCount: 0,
    notes: noteParts.join(" · "),
    location: { lat, lng },
    walkMeters: Math.round(dist),
    place: {
      kakaoId: String(kakaoId),
      kakaoUrl,
      ...(address ? { address } : {}),
    },
    collections: [THEME],
    curated: { by: "jmtguri" },
    ...(menu ? { menu } : {}),
  };

  if (!dryRun) {
    catalog.restaurants.push(rec);
    existingKakao.add(kakaoId);
    existingSlug.add(slug);
  }
  added++;
  if (addedNames.length < 30) addedNames.push({ name, dist: Math.round(dist), category });
}

const summary = {
  dryRun,
  radiusM: RADIUS_M,
  office: { name: office.name, lat: office.lat, lng: office.lng },
  csvRows: csv.length,
  inRadius,
  added,
  skippedDup,
  skippedFar,
  skippedBad,
  skippedVerdict,
  beforeCount: catalog.restaurants.length - (dryRun ? 0 : added),
  afterCount: dryRun ? catalog.restaurants.length + added : catalog.restaurants.length,
  addedSample: addedNames,
};

mkdirSync(reportDir, { recursive: true });
writeFileSync(
  path.join(reportDir, "import-jmtguri-office-summary.json"),
  `${JSON.stringify(summary, null, 2)}\n`,
);

if (dryRun) {
  console.log(JSON.stringify(summary, null, 2));
  console.log("dry-run: restaurants.json not written");
  process.exit(0);
}

catalog.updatedAt = now;
catalog.restaurants.sort((a, b) => String(a.name).localeCompare(String(b.name), "ko"));
writeFileSync(officeFile, `${JSON.stringify(catalog, null, 2)}\n`);
console.log(JSON.stringify(summary, null, 2));
