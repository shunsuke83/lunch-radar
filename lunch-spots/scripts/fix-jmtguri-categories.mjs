// Re-map category for JMTguri-imported rows using CSV genre/category (fix 기타→한식).
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { groupOf } from "./category-rules.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const regionsDir = path.resolve(root, "..", "web", "public", "regions");
const csvPath = path.resolve(root, "..", "outputs", "lunch-radar-jmtguri", "jmtguri-new-matjip-only.csv");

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

function mapCategory(genre, category, extras = "") {
  const g = String(genre ?? "").trim();
  const c = String(category ?? "").trim();
  if (g && g !== "기타") {
    return groupOf(`${g} ${c}`) || groupOf(g) || groupOf(c);
  }
  return groupOf(c) || groupOf(extras) || groupOf(`${c} ${extras}`) || undefined;
}

const byKakao = new Map();
for (const row of parseCsv(readFileSync(csvPath, "utf8"))) {
  const id = String(row.kakao_place_id ?? "").trim();
  if (id) byKakao.set(id, row);
}

let fixed = 0;
const now = new Date().toISOString();
for (const file of readdirSync(regionsDir).filter(
  (f) => f.endsWith(".json") && !f.includes(".summary"),
)) {
  const p = path.join(regionsDir, file);
  const j = JSON.parse(readFileSync(p, "utf8"));
  let changed = false;
  for (const r of j.restaurants ?? []) {
    if (!r.collections?.includes("JMTguri 맛집")) continue;
    const id = r.place?.kakaoId || (r.slug?.startsWith("kakao-") ? r.slug.slice(6) : "");
    const src = byKakao.get(String(id));
    if (!src) continue;
    const genre = String(src["장르"] ?? "").trim();
    const categoryRaw = String(src["카테고리"] ?? "").trim();
    const extras = [r.name, (r.tags ?? []).join(" "), String(src["대표메뉴"] ?? "")].join(" ");
    const cat = mapCategory(genre, categoryRaw, extras);
    if (cat && r.category !== cat) {
      r.category = cat;
      r.updatedAt = now;
      changed = true;
      fixed++;
    } else if (!cat && r.category === "한식" && genre === "기타") {
      delete r.category;
      r.updatedAt = now;
      changed = true;
      fixed++;
    }
  }
  if (changed) {
    j.updatedAt = now;
    writeFileSync(p, `${JSON.stringify(j)}\n`);
  }
}
console.log(JSON.stringify({ fixed }, null, 2));
