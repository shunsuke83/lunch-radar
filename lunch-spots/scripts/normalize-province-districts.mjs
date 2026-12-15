// Collapse 도-unit "시 + 구" districts to 시 (metros keep 구).
//
//   node lunch-spots/scripts/normalize-province-districts.mjs [--dry-run]
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { METRO_PROVINCES, PROVINCES, normalizeDistrict } from "./lib/region-parse.mjs";

const dryRun = process.argv.includes("--dry-run");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const regionsDir = path.resolve(root, "..", "web", "public", "regions");

const ID_TO_LABEL = Object.fromEntries(
  Object.entries(PROVINCES).map(([, v]) => [v.id, v.label]),
);

const now = new Date().toISOString();
const byProvince = {};
let changedRows = 0;

for (const file of readdirSync(regionsDir).filter(
  (f) => f.endsWith(".json") && !f.includes(".summary"),
)) {
  const id = file.replace(/\.json$/, "");
  const province = ID_TO_LABEL[id];
  if (!province) continue;
  if (METRO_PROVINCES.has(province) || province === "세종") {
    byProvince[province] = { skippedMetro: true };
    continue;
  }

  const p = path.join(regionsDir, file);
  const j = JSON.parse(readFileSync(p, "utf8"));
  let fileChanged = 0;
  const examples = [];
  for (const r of j.restaurants ?? []) {
    const before = r.district || r.area || "";
    const after = normalizeDistrict(province, before, r.address || r.place?.address);
    if (!after || after === before) continue;
    r.district = after;
    if (r.area) r.area = after;
    r.updatedAt = now;
    fileChanged++;
    if (examples.length < 5) examples.push({ before, after, name: r.name });
  }
  byProvince[province] = { changed: fileChanged, examples };
  changedRows += fileChanged;
  if (fileChanged && !dryRun) {
    j.updatedAt = now;
    writeFileSync(p, `${JSON.stringify(j)}\n`);
  }
}

console.log(JSON.stringify({ dryRun, changedRows, byProvince }, null, 2));
