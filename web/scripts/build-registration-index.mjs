import { mkdirSync, writeFileSync } from "node:fs";
import { catalogIndex } from "../../registration/catalog-index.mjs";
const out = new URL("../public/registration-index/", import.meta.url);
const { office, index, rows, count } = catalogIndex();
mkdirSync(out, { recursive: true });
writeFileSync(new URL("nearby.json", out), JSON.stringify({ office, rows }));
for (let id = 0; id < 256; id++) {
  writeFileSync(new URL(id + ".json", out), JSON.stringify(index[id] ?? {}));
}
console.log("Registration index built for", count, "catalog records");
