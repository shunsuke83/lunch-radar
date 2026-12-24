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
