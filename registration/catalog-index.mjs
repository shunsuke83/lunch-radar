import { readFileSync } from "node:fs";
import { meters, radius } from "./discovery-rules.mjs";
import { indexRow } from "./places.mjs";

const read = (name) => JSON.parse(readFileSync(new URL("../web/" + name, import.meta.url), "utf8"));

// Keep CI discovery and the deployed API on the same index, including held records.
export function catalogIndex() {
  const primary = read("data/restaurants.json");
  const { lat, lng } = primary.office;
  const office = { lat, lng };
  const index = {}, rows = [];
  let count = 0;
  function add(list) {
    for (const row of list) {
      indexRow(index, row);
      if (meters(office, row.location) <= radius + 100) rows.push({
        name: row.name, location: row.location, address: row.address || row.place?.address,
        availability: row.availability, permitId: row.permitId,
      });
      count++;
    }
  }
  add(primary.restaurants);
  for (const { id } of read("data/regions.json").regions) add(read("public/regions/" + id + ".json").restaurants);
  return { office, index, rows, count };
}
