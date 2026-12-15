// Move category "괜찮음" → real food group; keep collections "JMTguri 괜찮음" as theme chip.
//
//   node lunch-spots/scripts/fix-gwaenchaneum-category.mjs [--dry-run]
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { groupOf } from "./category-rules.mjs";

const dryRun = process.argv.includes("--dry-run");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const regionsDir = path.resolve(root, "..", "web", "public", "regions");

const FOOD = new Set([
  "한식",
  "중식",
  "일식",
  "양식",
  "아시안",
  "분식",
  "샐러드",
  "카페·디저트",
  "주점",
]);

const HEURISTICS = [
  ["샐러드", /샐러디|다이어트.?샐러드|포케볼|샐러드바/],
  [
    "카페·디저트",
    /공차|할리스|파스쿠찌|빽다방|설빙|배스킨|던킨|파리크라상|브레댄코|픽베이크|파란만잔|아라비카|고망고|클로리스|다방|로스터리|아메리카노|밀크티|빙수|아이스크림|도넛|꽈배기|젤라또|크레페|스무디|카페|디저트|베이커리|커피/,
  ],
  ["양식", /써브웨이|쉐이크쉑|롯데리아|KFC|돈까스|경양식|햄버거|파스타|피자|스테이크|브런치|양식/],
  ["일식", /규동|라멘|스시|초밥|돈카츠|카츠|타코야끼|우동|소바|일식|일본/],
  ["아시안", /케밥|베트남|태국|쌀국수|타코(?!야끼)|부리또|훠궈|아시안|튀르키예|인도/],
  ["중식", /중식|짜장|짬뽕|마라|딤섬|중국/],
  ["분식", /분식|김밥|떡볶이|핫도그|어묵|간식/],
  ["주점", /술집|호프|이자카야|포차|주점|요리주점/],
  ["한식", /한식|국밥|백반|고기|치킨|통닭|갈비|찌개|구이|코다리|설농탕|대패/],
];

function foodCategory(r) {
  const sub = String(r.subcategory ?? "").trim();
  if (FOOD.has(sub)) return sub;
  const text = [r.name, sub, ...(r.tags ?? []), ...(r.menu ?? []).map((m) => m.name)]
    .filter(Boolean)
    .join(" ");
  for (const [group, re] of HEURISTICS) {
    if (re.test(text)) return group;
  }
  return groupOf(text) || groupOf(sub);
}

const now = new Date().toISOString();
const byGroup = {};
let fixed = 0;
let cleared = 0;

for (const file of readdirSync(regionsDir).filter(
  (f) => f.endsWith(".json") && !f.includes(".summary"),
)) {
  const p = path.join(regionsDir, file);
  const j = JSON.parse(readFileSync(p, "utf8"));
  let changed = false;
  for (const r of j.restaurants ?? []) {
    if (r.category !== "괜찮음") continue;
    const cat = foodCategory(r);
    if (cat) {
      r.category = cat;
      byGroup[cat] = (byGroup[cat] || 0) + 1;
      fixed++;
    } else {
      delete r.category;
      cleared++;
    }
    r.updatedAt = now;
    changed = true;
    if (!Array.isArray(r.collections)) r.collections = [];
    if (!r.collections.includes("JMTguri 괜찮음")) {
      r.collections = [...r.collections, "JMTguri 괜찮음"].sort();
    }
  }
  if (changed && !dryRun) {
    j.updatedAt = now;
    writeFileSync(p, `${JSON.stringify(j)}\n`);
  }
}

console.log(JSON.stringify({ dryRun, fixed, cleared, byGroup }, null, 2));
