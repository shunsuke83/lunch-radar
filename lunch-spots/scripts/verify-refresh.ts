import { readFile } from "node:fs/promises";
import { assertRefreshOnly, type Catalog } from "./lib/refresh-guard.ts";

const [before, after] = process.argv.slice(2);
if (!before || !after) throw new Error("Expected original and refreshed catalog paths");
const read = async (file: string) => JSON.parse(await readFile(file, "utf8")) as Catalog;
const original = await read(before);
assertRefreshOnly(original, await read(after));
console.log("Verified existing listings: " + original.restaurants.length);
