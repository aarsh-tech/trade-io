const MAX_LTP_CACHE = 5000;
const cache = new Map<string, { price: number; at: number }>();

/** Records the latest websocket LTP for `EXCH:SYMBOL` (used by OrderGateway to avoid REST LTP round trips). */
export function setCachedLtp(key: string, price: number, now = Date.now()): void {
  if (!(price > 0)) return;
  if (cache.size >= MAX_LTP_CACHE && !cache.has(key)) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(key, { price, at: now });
}

/** Returns a fresh cached LTP if younger than `maxAgeMs`, else null. */
export function getCachedLtp(key: string, maxAgeMs = 5_000): number | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > maxAgeMs) return null;
  return hit.price;
}

export function clearCachedLtp(): void {
  cache.clear();
}
