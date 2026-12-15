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
  ["샐러드", /샐러디|샐러리아|다이어트.?샐러드|포케볼|샐러드바|그리너|헬키푸키/],
  [
    "카페·디저트",
    /공차|할리스|파스쿠찌|빽다방|설빙|배스킨|던킨|파리크라상|파리바게뜨|뚜레쥬르|탐앤탐스|브레덴코|브레댄코|픽베이크|파란만잔|%아라비카|아라비카|고망고|클로리스|트웰브원더|사과당|젤라또|크레페|웰크레페|텍사스파파|다방|로스터리|아메리카노|밀크티|빙수|아이스크림|도넛|꽈배기|꽈백|에그타르트|생과일|스무디|망고\s*주스|고디바|차백도|블루샥|로띠번|라운지|더노벰버|그레이핍플|요거트월드|테라로사|바나프레소|노티드|엔제리너스|팀홀튼|TWG\s*Tea|롤링핀|버터풀앤크리멀러스|앤티앤스|프레즐|국민우유집|뵈르뵈르|그릭요거트|요거트|79파운야드|크로플|올선데이|히스피|다다하다|보끔당|동양찻집|찻집|애프터눈/,
  ],
  [
    "주점",
    /노군꼬치|79대포|호맥|생마차|안주가|청담이상|우이락|시선|막걸리|생맥|테라생맥|대포$|호프|이자카야|포차|요리주점/,
  ],
  [
    "양식",
    /써브웨이|서브웨이|쉐이크쉑|롯데리아|KFC|맥도날드|버거킹|맘스터치|무공돈까스|금화왕돈까스|엠브로돈까스|최고당돈가스|에바돈가츠|돈카춘|라라코스트|서가앤쿡|프레퍼스|미태리|매드포갈릭|리미니|닐리|리나스|빨라쪼|빕스|온더보더|이케아|파파존스|쏘시지요|샌드위치|통영샌드|핫도그|곰핫도그|명랑핫도그|바닷가재|랍스터|랍스타|패스트푸드|브뤼셀프라이|씨네드쉐프|잠봉|퀘사디아|파히타|피자|파스타|스테이크|돈가스|돈까스|경양식/,
  ],
  [
    "일식",
    /동경규동|규동|코코이찌방야|니뽕내뽕|타코야끼|호시타코|규니왕타코|타코볼스|타코타코|분홍트럭인생타코|가네끼|탄탄면|후토루|후토마키|미소야|아비꼬|큐슈울트라아멘|아멘|라멘|스시|초밥|사시미|사이카이|돈카츠|카츠/,
  ],
  [
    "아시안",
    /생어거스틴|메콩타이|도스타코스|케밥|아미르|메르신|탁심|트로이|스타케밥|봄담아|훠궈|미분당|슬로우캘리|포메인|타이키|월남쌈|베트남|태국|인도|아시아/,
  ],
  [
    "중식",
    /차뽕|크뽕|홍콩반점|라화쿵부|도원반점|리춘시장|차이797|중식|짜장|짬뽕|마라|딤섬|탕수육|유린기|난자완스/,
  ],
  [
    "한식",
    /고반식당|제줏간|소미담|무봤나촌닭|숯불에닭|맛닭꼬|구도로통닭|계림원|종로계림|닭도리|신마포갈매기|신선설농탕|설농탕|전주현대옥|교동면옥|황금코다리|코다리|북극해고등어|속초뚝배기|섭국|일품대패|엉터리생고기|을지로연탄|동래정|철뚝집|읍천리|오발탄|부엉이산장|뭉텅|삼진어묵|어묵|찰옥수수|원당가마솥|삼바리|해탄|정희|사노이가든|테판정|철판요리|무봤나|촌닭|통닭|대패삼겹|갈매기살|구내식당|푸드스케치|미진축산|박가부대|팔각도|경복궁|제주옥탑|정직유부|후라이드참잘하는집|연타발|수백당|돈수백|뜨돈|해산물|기름7|오겹살|온담|페리카나|핵밥|김영희|동태찜|수작|대동집|육대장|지지고|강다짐|누구나홀딱반한닭|두찜|본가장수촌|본가|솔솥|식껍|어사출또|완산골|원조부안집|이차돌|천복집|흑염소|콩불|틈새라면|더진국|서래갈매기|서창식|황해수육|투다리|오원집|고향집|게장|갓튀긴|냅다청양|뽕잎사랑|오븐에빠진닭|청록미나리|채선당|면식당|숯토리|스지명당|활어|대방어|남도미락|구식당|육칼|육즙|목살|차돌|양대창|세광|염소탕|수육|갈매기|야식|홍게|테바나카|미나리|후라이드|냉삼|솥밥|광어|어시장|종합어시장/,
  ],
  ["분식", /청년다방|떡볶이|간식|라면|김밥/],
  // Weak leftovers: generic 음식점 / 푸드코트 with meat cues already covered;
  // treat remaining 푸드코트 / 패스트푸드-ish as 양식, plain 음식점+korean menu via groupOf.
  ["양식", /푸드코트|그램그램|고메이|고메스퀘어|까몬|라몬타냐|오티티|다프트하우스|리파인|에바|최고당/],
  ["한식", /바로방|온담|은주|넙딱|루나|합정\s*로타리|이로이로|유람선/],
  ["카페·디저트", /에그2000|테그42/],
];

/** Explicit non-food — leave uncategorized (do not guess). */
const NONFOOD = /미술|공예|반지대학|(?<!학원가)학원(?!가)|헬스|피트니스|CGV(?!씨네드쉐프)/;

function classify(r) {
  const text = [
    r.name,
    r.subcategory,
    ...(r.tags ?? []),
    ...(r.menu ?? []).map((m) => m.name),
  ]
    .filter(Boolean)
    .join(" ");
  if (NONFOOD.test(text) && !/씨네드쉐프|애프터눈|Tea/.test(text)) {
    return undefined;
  }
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
      stillNames.push(`${r.name} (${r.subcategory || "—"})`);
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
