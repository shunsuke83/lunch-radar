// A building number alone does not identify a business, especially inside malls.
const street = /(?:^|\s)(서초구|강남구)\s+([가-힣0-9·.]+(?:로|길))\s+(\d+(?:-\d+)?)(?![\d-])/;
export function addressKey(value) {
  const m = String(value ?? "").match(street);
  return m ? m.slice(1).join(" ") : "";
}

export function premises(value) {
  const raw = String(value ?? "").normalize("NFKC").toUpperCase();
  const road = addressKey(raw);
  if (!road) return {};
  const tail = raw.split(street).at(-1);
  const levels = [...tail.matchAll(/(지하|지상|B)?\s*(\d{1,2})\s*(?:층|F\b)/g)];
  const floor = levels.length === 1 ? Number(levels[0][2]) * (/지하|B/.test(levels[0][1]) ? -1 : 1) : undefined;
  const units = new Set();
  // 101, 112호 and 101호,112호 are equivalent. Preserve 101-A vs 101-B.
  for (const m of tail.matchAll(/(?:^|[\s,·(층])((?:[A-Z]?\d{1,5}(?:-[A-Z0-9]+|[A-Z]+)?\s*[,·]\s*)*[A-Z]?\d{1,5}(?:-[A-Z0-9]+|[A-Z]+)?)\s*호(?!점)/g)) {
    for (const part of m[1].split(/[,·]/)) units.add(part.trim());
  }
  return { road, floor, units: [...units].sort() };
}

export function compareSite(a, b) {
  if (!a?.road || a.road !== b?.road) return "other";
  if (a.floor && b.floor && a.floor !== b.floor) return "different";
  if (a.units?.length && b.units?.length) {
    return a.units.some((n) => b.units.includes(n)) ? "unit" : "different";
  }
  return a.floor && a.floor === b.floor ? "floor" : "building";
}

export const validPermitId = (id) => typeof id === "string" && /^(?:321|322)0000-101-\d{4}-\d{5}$/.test(id);
const idOf = (row) => row.permitId ?? row.discovery?.permit?.id ?? row.permit?.id;
const siteOf = (row) => premises(row.address || row.place?.address);

// A signal for review, never an automatic closure, rename or merge. A shared floor
// by itself is weak evidence and is only shown when unambiguous.
export function previousOccupant(row, others) {
  const id = idOf(row);
  const site = siteOf(row);
  const hits = new Map();
  for (const other of others) {
    if (!other?.name || other.name === row.name) continue;
    const kind = validPermitId(id) && idOf(other) === id ? "permit" : compareSite(site, siteOf(other));
    if (!["permit", "unit", "floor"].includes(kind)) continue;
    const key = kind + "|" + other.name;
    const closed = other.availability === "inactive";
    if (!hits.has(key) || closed) hits.set(key, { kind, name: other.name, closed });
  }
  for (const kind of ["permit", "unit", "floor"]) {
    const records = [...hits.values()].filter((r) => r.kind === kind);
    if (records.length === 1) return records[0];
    if (records.length > 1 && kind !== "floor") return { kind, count: records.length, closed: records.every((r) => r.closed) };
  }
}
