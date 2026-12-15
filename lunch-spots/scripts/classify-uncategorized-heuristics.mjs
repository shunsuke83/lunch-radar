// Fill null categories from brand / name / menu / subcategory heuristics.
//
//   node lunch-spots/scripts/classify-uncategorized-heuristics.mjs [--dry-run]
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { groupOf } from "./category-rules.mjs";

const dryRun = process.argv.includes("--dry-run");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const regionsDir = path.resolve(root, "..", "web", "public", "regions");

/** First match wins. Brand / strong name cues before generic groupOf. */
const HEURISTICS = [
  ["샐러드", /샐러디|다이어트.?샐러드|포케볼|샐러드바/],
  [
    "카페·디저트",
    /공차|할리스|파스쿠찌|빽다방|설빙|배스킨|던킨|파리크라상|파리바게뜨|뚜레쥬르|탐앤탐스|브레덴코|브레댄코|픽베이크|파란만잔|%아라비카|아라비카|고망고|클로리스|트웰브원더|사과당|젤라또|크레페|웰크레페|텍사스파파|다방|로스터리|아메리카노|밀크티|빙수|아이스크림|도넛|꽈배기|꽈백|에그타르트|생과일|스무디|망고\s*주스|고디바|차백도|블루샥|로띠번|라운지|더노벰버/,
  ],
  ["주점", /노군꼬치/],
  ["양식", /써브웨이|서브웨이|쉐이크쉑|롯데리아|KFC|맥도날드|버거킹|맘스터치|무공돈까스|금화왕돈까스|엠브로돈까스|라라코스트|서가앤쿡|프레퍼스|미태리|매드포갈릭|리미니|샌드위치|통영샌드|핫도그|곰핫도그|명랑핫도그|바닷가재|랍스터|랍스타|패스트푸드|브뤼셀프라이/],
  ["일식", /동경규동|규동|코코이찌방야|니뽕내뽕|타코야끼|호시타코|규니왕타코|타코볼스|타코타코|분홍트럭인생타코|가네끼|탄탄면/],
  ["아시안", /생어거스틴|메콩타이|도스타코스|케밥|아미르|메르신|탁심|트로이|스타케밥|봄담아|훠궈|미분당|슬로우캘리/],
  ["중식", /차뽕|크뽕/],
  [
    "한식",
    /고반식당|제줏간|소미담|무봤나촌닭|숯불에닭|맛닭꼬|구도로통닭|계림원|종로계림|닭도리|신마포갈매기|신선설농탕|설농탕|전주현대옥|교동면옥|황금코다리|코다리|북극해고등어|속초뚝배기|섭국|일품대패|엉터리생고기|을지로연탄|동래정|철뚝집|읍천리|오발탄|부엉이산장|뭉텅|삼진어묵|어묵|찰옥수수|원당가마솥|삼바리|해탄|정희|사노이가든|테판정|철판요리|무봤나|촌닭|통닭|대패삼겹|갈매기살|구내식당|푸드스케치|미진축산|박가부대|팔각도|경복궁|제주옥탑|정직유부|후라이드참잘하는집|연타발|수백당|돈수백|뜨돈|해산물/,
  ],
  ["분식", /청년다방|떡볶이|간식/],
];

function classify(r) {
  const text = [
    r.name,
    r.subcategory,
    ...(r.tags ?? []),
    ...(r.menu ?? []).map((m) => m.name),
  ]
    .filter(Boolean)
    .join(" ");
  for (const [group, re] of HEURISTICS) {
    if (re.test(text)) return group;
  }
  return groupOf(text);
}

const now = new Date().toISOString();
const byGroup = {};
const samples = {};
let fixed = 0;
let still = 0;
const stillNames = [];

for (const file of readdirSync(regionsDir).filter(
  (f) => f.endsWith(".json") && !f.includes(".summary"),
)) {
  const p = path.join(regionsDir, file);
  const j = JSON.parse(readFileSync(p, "utf8"));
  let changed = false;
  for (const r of j.restaurants ?? []) {
    if (r.category) continue;
    const cat = classify(r);
    if (!cat) {
      still++;
      if (stillNames.length < 40) stillNames.push(`${r.name} (${r.subcategory || "—"})`);
      continue;
    }
    r.category = cat;
    r.updatedAt = now;
    changed = true;
    fixed++;
    byGroup[cat] = (byGroup[cat] || 0) + 1;
    if (!samples[cat]) samples[cat] = [];
    if (samples[cat].length < 5) samples[cat].push(r.name);
  }
  if (changed && !dryRun) {
    j.updatedAt = now;
    writeFileSync(p, `${JSON.stringify(j)}\n`);
  }
}

console.log(
  JSON.stringify(
    { dryRun, fixed, still, byGroup, samples, stillNames },
    null,
    2,
  ),
);
