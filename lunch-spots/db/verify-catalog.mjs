// Value-level compare of exported JSON vs current repo catalogs (Stage 0 parity).
import { readFileSync, readdirSync, existsSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { exportCatalog } from "./export-catalog.mjs";
import { importCatalog, mergeOfficeRegion } from "./import-catalog.mjs";
import { stableStringify } from "./hash.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const webDir = path.resolve(root, "..", "web");

function loadPlaces(file) {
  if (!existsSync(file)) return [];
  const j = JSON.parse(readFileSync(file, "utf8"));
  return j.restaurants ?? [];
}

function normPlace(r) {
  // Drop volatile / ordering-only noise for value compare
  const copy = structuredClone(r);
  // Source JSON uses both null and omission for unavailable postal addresses.
  if (copy.address === null) delete copy.address;
  if (Array.isArray(copy.tags)) copy.tags = [...copy.tags].sort();
  if (Array.isArray(copy.collections)) copy.collections = [...copy.collections].sort();
  return copy;
}

function bySlug(list) {
  const rows = new Map(list.map((r) => [r.slug, normPlace(r)]));
  if (rows.size !== list.length) throw new Error("Duplicate slug during parity check");
  return rows;
}

export function diffMaps(label, a, b, limit = 20) {
  const onlyA = [];
  const onlyB = [];
  const changed = [];
  for (const [slug, ra] of a) {
    if (!b.has(slug)) onlyA.push(slug);
    else if (stableStringify(ra) !== stableStringify(b.get(slug))) {
      changed.push(slug);
    }
  }
  for (const slug of b.keys()) {
    if (!a.has(slug)) onlyB.push(slug);
  }
  return {
    label,
    onlyA: onlyA.slice(0, limit),
    onlyB: onlyB.slice(0, limit),
    changed: changed.slice(0, limit),
    counts: {
      onlyA: onlyA.length,
      onlyB: onlyB.length,
      changed: changed.length,
      a: a.size,
      b: b.size,
    },
  };
}

// Project the two original scopes using only the documented overlap rules.
// This reference side never invokes the DB mapper, serializer or SQL importer.
export function canonicalCatalog(sourceOffice, regions) {
  const office = bySlug(sourceOffice);
  const ids = new Map(sourceOffice.filter((r) => r.naver?.placeId).map((r) => [r.naver.placeId, r.slug]));
  const projected = new Map();
  const officeRows = [];
  for (const [file, rows] of regions) {
    const regional = [];
    for (const row of rows) {
      const original = office.get(row.slug) ?? office.get(ids.get(row.naver?.placeId));
      const expected = mergeOfficeRegion(original, row, file.slice(0, -5)).restaurant;
      regional.push(expected);
      if (original) {
        officeRows.push(expected);
        office.delete(original.slug);
      }
    }
    projected.set(file, regional);
  }
  for (const row of office.values()) officeRows.push(mergeOfficeRegion(row, null, "seoul").restaurant);
  projected.set("office", officeRows);
  return projected;
}

export async function verifyParity({ reload = true } = {}) {
  if (reload) await importCatalog({ backend: "local" });
  const work = path.join(root, ".cache");
  mkdirSync(work, { recursive: true });
  const tmp = mkdtempSync(path.join(work, "verify-"));
  try {
    exportCatalog({ outRoot: tmp, backend: "local" });
    const diffs = [], structural = [];
    const dir = path.join(webDir, "public", "regions");
    const source = new Map(readdirSync(dir).filter((f) => f.endsWith(".json") && !f.includes(".summary"))
      .map((f) => [f, loadPlaces(path.join(dir, f))]));
    const fileFor = (key) => key === "office" ? "data/restaurants.json" : "public/regions/" + key;
    const original = loadPlaces(path.join(webDir, fileFor("office")));
    const expected = canonicalCatalog(original, source);
    source.set("office", original);
    for (const [key, rows] of expected) {
      const exported = bySlug(loadPlaces(path.join(tmp, fileFor(key))));
      const canonical = bySlug(rows);
      structural.push({ label: key, counts: diffMaps(key, bySlug(source.get(key)), canonical).counts });
      diffs.push(diffMaps(key, canonical, exported));
    }

    // Index counts
    const idxA = JSON.parse(readFileSync(path.join(webDir, "data", "regions.json"), "utf8"));
    const idxB = JSON.parse(readFileSync(path.join(tmp, "data", "regions.json"), "utf8"));
    const indexMismatch = [];
    const officeMeta = (dir) => JSON.parse(readFileSync(path.join(dir, fileFor("office")), "utf8")).office;
    if (stableStringify(officeMeta(webDir)) !== stableStringify(officeMeta(tmp))) indexMismatch.push({ id: "office" });
    for (const rb of idxB.regions) {
      if (!idxA.regions.some((ra) => ra.id === rb.id)) indexMismatch.push({ id: rb.id, b: rb.count });
    }
    for (const ra of idxA.regions) {
      const rb = idxB.regions.find((x) => x.id === ra.id);
      if (!rb || rb.count !== ra.count) indexMismatch.push({ id: ra.id, a: ra.count, b: rb?.count });
    }

    const problematic = diffs.filter(
      (d) => d.counts.onlyA || d.counts.onlyB || d.counts.changed,
    );
    const report = {
      generatedAt: new Date().toISOString(),
      ok: problematic.length === 0 && indexMismatch.length === 0,
      problematic: problematic.map((d) => ({ label: d.label, counts: d.counts, sampleChanged: d.changed.slice(0, 5), onlyA: d.onlyA.slice(0, 5), onlyB: d.onlyB.slice(0, 5) })),
      indexMismatch,
      structural,
      compared: diffs.reduce((sum, d) => sum + d.counts.a, 0),
      note: "Only documented ID and overlap transformations are applied before comparing all fields.",
    };
    writeFileSync(path.join(here, "verify-report.json"), `${JSON.stringify(report, null, 2)}\n`);
    return report;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const isCli = process.argv[1] && path.resolve(process.argv[1]).includes("verify-catalog");
if (isCli) {
  verifyParity()
    .then((r) => {
      console.log(JSON.stringify(r, null, 2));
      if (!r.ok) process.exitCode = 1;
    })
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
