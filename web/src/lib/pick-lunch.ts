import type { Restaurant } from "@/lib/catalog";

/** Fisher–Yates sample of up to `n` places. */
export function sampleRestaurants(list: Restaurant[], n: number): Restaurant[] {
  const pool = [...list];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, Math.min(n, pool.length));
}

/** Unknown hours are a separate opt-in. A held or closed listing is never sampled. */
export function pickable<T extends { availability?: unknown; hours?: unknown }>(
  rows: T[], isOpen: (row: T) => boolean, unknownOnly = false,
): T[] {
  return rows.filter((row) => !row.availability && (unknownOnly ? !row.hours : !!row.hours && isOpen(row)));
}
