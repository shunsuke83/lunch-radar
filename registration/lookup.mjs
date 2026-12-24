import { lunchMenus } from "../lunch-spots/scripts/lib/lunch-menu.ts";
import { apolloState, parseHome, parseMenu } from "../lunch-spots/scripts/lib/naver-detail.ts";
import { categories } from "./places.mjs";

const agent = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)";
async function text(url, headers, request) {
  const res = await request(url, { headers: { "User-Agent": agent, ...headers },
    redirect: "error", signal: AbortSignal.timeout(7500) });
  if (!res.ok || !res.body) throw new Error("No details");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0, body = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return body + decoder.decode();
    bytes += value.length;
    if (bytes > 2200000) {
      await reader.cancel();
      throw new Error("Oversized response");
    }
    body += decoder.decode(value, { stream: true });
  }
}

// These are suggestions for the reviewer, never an automatic approval.
export async function lookup({ provider, id }, request = fetch) {
  try {
    let name, address, location, category, item;
    if (provider === "naver") {
      const base = "https://m.place.naver.com/restaurant/" + id;
      const headers = { "Accept-Language": "ko-KR,ko;q=0.9", Referer: "https://map.naver.com/" };
      const detail = parseHome(id, apolloState(await text(base + "/home", headers, request)));
      name = detail.name;
      location = detail.point;
      category = detail.category;
      address = detail.roadAddress || detail.address;
      try {
        item = parseMenu(id, apolloState(await text(base + "/menu/list", headers, request)))[0];
      } catch { /* The home page may still be useful. */ }
    } else {
      const data = JSON.parse(await text("https://place-api.map.kakao.com/places/panel3/" + id,
        { Referer: "https://place.map.kakao.com/", pf: "web", appversion: "6.6.0" }, request));
      const info = data.summary;
      if (String(info?.confirm_id) !== id) return {};
      name = info.name;
      address = info.address?.road || info.address?.disp;
      location = { lat: info.point?.lat, lng: info.point?.lon };
      category = info.category?.name2 ?? info.category?.name;
      item = lunchMenus((data.menu?.menus?.items ?? []).map((m) => ({ name: m.name, price: m.price, repr: m.is_recommend })), 1, String(name ?? ""))[0];
    }
    const short = (v, n) => typeof v === "string" && v.length <= n ? v.trim() : "";
    return {
      name: short(name, 80), address: short(address, 160),
      ...(Number.isFinite(location?.lat) && Number.isFinite(location?.lng) ? { location } : {}),
      category: categories.includes(category) ? category : "", hint: short(category, 45),
      ...(short(item?.name, 80) ? { menuName: short(item.name, 80),
        ...(Number.isSafeInteger(item.price) && item.price > 0 ? { price: item.price } : {}) } : {}),
    };
  } catch { return {}; }
}
