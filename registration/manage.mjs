// Executed only by manage-submissions.yml on main. No long-lived admin credential.
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { publish } from "./publish.mjs";
const endpoint = "https://lunch-radar.pages.dev/api/submissions";

async function call(body) {
  const url = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
  url.searchParams.set("audience", endpoint);
  const auth = await fetch(url, {
    headers: { Authorization: "bearer " + process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN },
    redirect: "error", signal: AbortSignal.timeout(15000),
  });
  if (!auth.ok) throw new Error("Runner identity unavailable");
  const token = (await auth.json()).value;
  if (!token) throw new Error("Missing runner identity");
  const res = await fetch(endpoint, { method: "POST", redirect: "error", signal: AbortSignal.timeout(30000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(body) });
  if (!res.ok) throw new Error("Registration service HTTP " + res.status);
  return res.json();
}

const receipts = join(process.env.RUNNER_TEMP, "registration-receipts.json");
const task = process.argv[2];
if (task === "probe") {
  // Check the real runner assertion, production D1 and both map indexes. No session is created.
  const catalog = JSON.parse(readFileSync("web/data/restaurants.json", "utf8"));
  const links = [catalog.restaurants.find((r) => r.naver?.placeId).naver.placeId,
    catalog.restaurants.find((r) => r.place?.kakaoId).place.kakaoId];
  for (let attempt = 1; ; attempt++) {
    try {
      if (!(await call({ action: "probe" })).ok) throw new Error("Runner verification failed");
      for (const link of ["https://map.naver.com/p/entry/place/" + links[0], "https://place.map.kakao.com/" + links[1]]) {
        const res = await fetch(endpoint, { method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
          headers: { "Content-Type": "application/json", Origin: "https://shunsuke83.github.io" },
          body: JSON.stringify({ action: "inspect", link }) });
        if (res.headers.get("access-control-allow-origin") !== "https://shunsuke83.github.io" ||
            (await res.json()).status !== "exists") throw new Error("Duplicate check failed");
      }
      console.log("Verified GitHub identity, registration D1, GitHub Pages origin and both map providers.");
      break;
    } catch (error) {
      if (attempt >= 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 8000));
    }
  }
} else if (task === "ack") {
  const result = await call({ action: "ack", receipts: JSON.parse(readFileSync(receipts, "utf8")) });
  if (!result.ok) throw new Error("Missing acknowledgment");
} else if (task === "pair") {
  const code = process.env.PAIRING_CODE?.trim();
  if (!/^[0-9a-f]{64}$/.test(code)) throw new Error("Invalid pairing code");
  const result = await call({ action: "pair", code });
  if (!result.paired) throw new Error("Pairing failed");
  console.log("승인 화면에서 연결 확인을 눌러 주세요.");
} else if (task === "publish") {
  const { rows } = await call({ action: "export" });
  if (!Array.isArray(rows) || rows.length > 50) throw new Error("Invalid queue");
  const result = publish("web", rows);
  const ready = result.receipts.filter((x) => x.status === "published").length;
  writeFileSync(receipts, JSON.stringify(result.receipts));
  appendFileSync(process.env.GITHUB_OUTPUT, "added=" + result.added + "\nready=" + ready + "\ncount=" + rows.length + "\n");
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, "승인 " + rows.length + "건 · 신규 " + result.added +
    "건 · 재검토 " + (rows.length - ready) + "건\n");
} else throw new Error("Unknown command");
