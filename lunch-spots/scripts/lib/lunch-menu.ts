// Both map providers must supply a fixed, single-order price. Rank before truncating.
type Option = { name?: unknown; price?: unknown; repr?: boolean };
type Meal = { name: string; price: number };

const promotion = /무료|증정|서비스제공|이벤트|홍보|쿠폰|공지|할인|체험단|리뷰작성|사용합니다|안내문|국내산만|재료만|매장안내|예약금|기프티콘|원산지|혜택|원부터|가격문의|시가$|변동가격|^\d+%/i;
const multiple = /(?:[2-9]|\d{2,})(?:명|인|人)|[두세네]명|[이삼사]인분|커플|단체|가족세트|한판|모[둠듬]구이|[1-9]\d{2,}(?:g|그램)|\d+kg/i;
const extra = /추가|사리|토핑|안주|공기밥|공깃밥|곱빼기|곱배기|계란찜|계란후라이|사이드|탄산|소주|맥주|막걸리|콜라|사이다|음료|하이볼|와인|아메리카노|주류|단품반찬|포장비|배달비/;
const dinner = /디너|저녁|야식|심야|(?:1[4-9]|2[0-3])(?:시|:\d\d)(?:부터|이후)|(?:dinner|night)/i;
const meal = /정식|백반|국밥|덮밥|비빔밥|도시락|찌개|순두부|쌀국수|해장국|곰탕|설렁탕|육개장|갈비탕|냉면|돈[까가]스|돈카츠|샐러드|포케|라멘|우동|샤브|짜장면|짬뽕/;

export function lunchMenus(items: Option[], limit = 4, restaurant = ""): Meal[] {
  const ranked = new Map<string, Meal & { score: number }>();
  for (const item of items) {
    const name = typeof item?.name === "string" ? item.name.trim().replace(/\s+/g, " ") : "";
    const price = item?.price;
    if (!name || name.length > 80 || /[<>\x00-\x1f]|https?:\/\//i.test(name) ||
        typeof price !== "number" || !Number.isSafeInteger(price) || price <= 0 || price > 10000000) continue;
    const label = name.normalize("NFKC").replace(/\s/g, "");
    if (promotion.test(label) || multiple.test(label) || extra.test(label) || dinner.test(label)) continue;
    const lunch = /런치|점심|중식특선|lunch/i.test(label);
    const solo = /1인|1人|혼밥|혼자|싱글|한그릇/.test(label);
    const main = meal.test(label);
    if (!lunch && !solo && !main && /전골|구이|갈비살|대창|모둠|한우|세트|[ (【\[](?:소|중|대)[)】\]]?$/.test(name)) continue;
    const signature = label.length >= 3 && restaurant.replace(/\s/g, "").includes(label);
    const score = (lunch ? 16 : 0) + (solo ? 8 : 0) + (main ? 4 : 0) + (signature ? 2 : 0) + (item.repr ? 1 : 0);
    const prior = ranked.get(label);
    if (!prior || prior.score < score) ranked.set(label, { name, price, score });
  }
  return [...ranked.values()].sort((a, b) => b.score - a.score || a.price - b.price)
    .slice(0, limit).map(({ name, price }) => ({ name, price }));
}
