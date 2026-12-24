// Count distinct restaurants with lookups. A normal search miss is not an API error.
export function enrichmentHealth(attempted: number, failures: number) {
  const rate = attempted ? failures / attempted : 0;
  const level = rate > 0.05 ? "error" : failures > 0 ? "warning" : "ok";
  return { level, percent: (rate * 100).toFixed(1) };
}

type Place = { naver?: { placeId: string; url: string } };

/** Reserve existing IDs before matching any new links, regardless of catalog order. */
export function naverAssignments(rows: Place[]) {
  const reserved = new Set<string>();
  for (const row of rows) {
    const id = row.naver?.placeId;
    if (!id) continue;
    if (reserved.has(id)) throw new Error(`Duplicate office Naver ID ${id}. Review the catalog before enrichment.`);
    reserved.add(id);
  }
  return (row: Place, id: string): boolean => {
    if (row.naver) return row.naver.placeId === id;
    if (!/^\d+$/.test(id) || reserved.has(id)) return false;
    row.naver = { placeId: id, url: `https://map.naver.com/p/entry/place/${id}` };
    reserved.add(id);
    return true;
  };
}
