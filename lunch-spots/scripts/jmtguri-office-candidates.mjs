// Filter JMTguri new-matjip CSV for Gangnam/Seocho and compare to office catalog.
//
//   node lunch-spots/scripts/jmtguri-office-candidates.mjs [csvPath]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webDir = path.resolve(root, "..", "web");
const officeFile = path.join(webDir, "data", "restaurants.json");
const outDir = path.resolve(root, "..", "outputs", "lunch-radar-jmtguri");
const csvPath = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(outDir, "jmtguri-new-matjip-only.csv");

const TARGET_DISTRICTS = new Set(["강남구", "서초구"]);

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

if (!existsSync(csvPath)) {
  console.error("missing csv", csvPath);
  process.exit(1);
}

const office = JSON.parse(readFileSync(officeFile, "utf8"));
const officeKakao = new Map(
  office.restaurants
    .filter((r) => r.place?.kakaoId)
    .map((r) => [String(r.place.kakaoId), r]),
);
const officeByName = office.restaurants.map((r) => ({
  name: normName(r.name),
  lat: r.location?.lat,
  lng: r.location?.lng,
  slug: r.slug,
  row: r,
}));

const csv = parseCsv(readFileSync(csvPath, "utf8"));
const candidates = [];
for (const row of csv) {
  const sido = String(row["시도"] ?? "").trim();
  const district = String(row["시군구"] ?? "").trim();
  if (sido !== "서울" || !TARGET_DISTRICTS.has(district)) continue;
  const kakaoId = String(row["kakao_place_id"] ?? "").trim();
  const name = String(row["이름"] ?? "").trim();
  const lat = Number(row["위도"]);
  const lng = Number(row["경도"]);
  let officeHit;
  let officeMatch = "";
  if (kakaoId && officeKakao.has(kakaoId)) {
    officeHit = officeKakao.get(kakaoId);
    officeMatch = "kakaoId";
  } else if (name && Number.isFinite(lat) && Number.isFinite(lng)) {
    const n = normName(name);
    for (const o of officeByName) {
      if (!o.name || o.lat == null) continue;
      const dist = haversineM({ lat: o.lat, lng: o.lng }, { lat, lng });
      if (o.name === n && dist < 150) {
        officeHit = o.row;
        officeMatch = `name+${Math.round(dist)}m`;
        break;
      }
    }
  }
  candidates.push({
    kakao_place_id: kakaoId,
    이름: name,
    시군구: district,
    주소: String(row["주소"] ?? "").trim(),
    장르: String(row["장르"] ?? "").trim(),
    카테고리: String(row["카테고리"] ?? "").trim(),
    "JMTguri 판정": String(row["JMTguri 판정"] ?? "").trim(),
    "긍정률(보정)": String(row["긍정률(보정)"] ?? "").trim(),
    신뢰도: String(row["신뢰도"] ?? "").trim(),
    "분석 리뷰 수": String(row["분석 리뷰 수"] ?? "").trim(),
    대표메뉴: String(row["대표메뉴"] ?? "").trim(),
    태그: String(row["태그"] ?? "").trim(),
    위도: String(row["위도"] ?? "").trim(),
    경도: String(row["경도"] ?? "").trim(),
    "JMTguri 링크": String(row["JMTguri 링크"] ?? "").trim(),
    카카오맵: String(row["카카오맵"] ?? "").trim(),
    오피스겹침: officeHit ? officeHit.slug || officeHit.name : "",
    오피스매칭: officeMatch,
  });
}

candidates.sort(
  (a, b) =>
    a.시군구.localeCompare(b.시군구, "ko") || a.이름.localeCompare(b.이름, "ko"),
);

mkdirSync(outDir, { recursive: true });
const csvOutPath = path.join(outDir, "office-gangnam-seocho-matjip.csv");
const mdOutPath = path.join(outDir, "office-gangnam-seocho-matjip.md");

const headers = Object.keys(candidates[0] ?? {
  kakao_place_id: "",
  이름: "",
  시군구: "",
  주소: "",
  장르: "",
  카테고리: "",
  "JMTguri 판정": "",
  "긍정률(보정)": "",
  신뢰도: "",
  "분석 리뷰 수": "",
  대표메뉴: "",
  태그: "",
  위도: "",
  경도: "",
  "JMTguri 링크": "",
  카카오맵: "",
  오피스겹침: "",
  오피스매칭: "",
});

const escape = (v) => {
  const s = String(v ?? "");
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
writeFileSync(
  csvOutPath,
  `${headers.join(",")}\n${candidates.map((r) => headers.map((h) => escape(r[h])).join(",")).join("\n")}\n`,
  "utf8",
);

const byDistrict = new Map();
const byGenre = new Map();
let officeOverlap = 0;
for (const c of candidates) {
  byDistrict.set(c.시군구, (byDistrict.get(c.시군구) ?? 0) + 1);
  const g = c.장르 || "기타";
  byGenre.set(g, (byGenre.get(g) ?? 0) + 1);
  if (c.오피스겹침) officeOverlap++;
}
const topGenres = [...byGenre.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);

const tableRows = candidates
  .slice(0, 80)
  .map(
    (c) =>
      `| ${c.이름} | ${c.시군구} | ${c.장르 || c.카테고리} | ${c["JMTguri 판정"]} | ${c["긍정률(보정)"]} | [카카오](${c.카카오맵}) · [JMT](${c["JMTguri 링크"]}) | ${c.오피스겹침 || "—"} |`,
  )
  .join("\n");

const md = `# 회사 근처 후보 — 강남구·서초구 (JMTguri 신규 맛집)

출처: JMTguri(jmtguri.com) 데이터 판정 · \`jmtguri-new-matjip-only.csv\` 중 서울 강남구·서초구.

생성: ${new Date().toISOString()}

## 요약

- 후보 **${candidates.length}**곳 (강남 ${byDistrict.get("강남구") ?? 0} / 서초 ${byDistrict.get("서초구") ?? 0})
- 오피스 카탈로그(\`web/data/restaurants.json\`)와 겹침 **${officeOverlap}**곳
- 상위 장르: ${topGenres.map(([g, n]) => `${g} ${n}`).join(", ")}

## 구별 분포

| 구 | 건수 |
|---|---:|
| 강남구 | ${byDistrict.get("강남구") ?? 0} |
| 서초구 | ${byDistrict.get("서초구") ?? 0} |

## 상위 장르

| 장르 | 건수 |
|---|---:|
${topGenres.map(([g, n]) => `| ${g} | ${n} |`).join("\n")}

## 후보 표 (앞 80곳)

| 이름 | 구 | 장르 | 판정 | 긍정률 | 링크 | 오피스 |
|---|---|---|---|---:|---|---|
${tableRows}

전체 목록: \`office-gangnam-seocho-matjip.csv\`
`;

writeFileSync(mdOutPath, md, "utf8");
console.log(
  JSON.stringify(
    {
      candidates: candidates.length,
      byDistrict: Object.fromEntries(byDistrict),
      officeOverlap,
      csv: csvOutPath,
      md: mdOutPath,
    },
    null,
    2,
  ),
);
