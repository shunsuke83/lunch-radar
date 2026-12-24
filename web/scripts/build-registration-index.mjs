import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { indexRow } from "../../registration/places.mjs";
const read = (name) => JSON.parse(readFileSync(new URL("../" + name, import.meta.url), "utf8"));
const out = new URL("../public/registration-index/", import.meta.url);
const index = {};
let count = 0;
for (const file of ["data/restaurants.json", ...read("data/regions.json").regions.map((r) => "public/regions/" + r.id + ".json")]) {
  for (const row of read(file).restaurants) {
    indexRow(index, row);
    count++;
  }
}
mkdirSync(out, { recursive: true });
for (let id = 0; id < 256; id++) {
  writeFileSync(new URL(id + ".json", out), JSON.stringify(index[id] ?? {}));
}
console.log("Registration index built for", count, "catalog records");
