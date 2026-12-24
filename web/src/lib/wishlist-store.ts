const KEY = "lunch-radar:wishlist:v1";

export function getWishlist(aliases?: ReadonlyMap<string, string>): string[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const data = JSON.parse(raw) as unknown;
    const rows = Array.isArray(data) ? data.filter((x): x is string => typeof x === "string") : [];
    return [...new Set(rows.map((slug) => aliases?.get(slug) ?? slug))];
  } catch {
    return [];
  }
}

export function toggleWishlist(slug: string, aliases?: ReadonlyMap<string, string>): string[] {
  const set = new Set(getWishlist(aliases));
  if (set.has(slug)) set.delete(slug);
  else set.add(slug);
  const next = [...set];
  localStorage.setItem(KEY, JSON.stringify(next));
  return next;
}

export function wishlistShareQuery(slugs: string[]): string {
  if (!slugs.length) return "";
  return `wishlist=${encodeURIComponent(slugs.join(","))}`;
}
