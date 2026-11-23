/**
 * OI build-up (live), Stocks-in-Play setup 'OI_LIVE': pure rules (no I/O, unit tested in test/oi-live-signals.spec.ts).
 *
 * Built on the user's request on 23 Nov 2026 after APLAPOLLO (−21%) and TATASTEEL (−8.4%) fell all day while the fade
 * lost ₹156 on CANFINHOME. The live OI board (market/oi-buildup.service.ts) reads every F&O stock once a minute:
 * cash price vs yesterday's close and total stock-futures OI vs yesterday's (NSE bhavcopy).
 *
 * - SHORT: price >= OI_LIVE_MIN_PRICE_PCT below yesterday's close AND futures OI >= OI_LIVE_MIN_OI_PCT above yesterday's
 *   (fresh short build-up). LONG is the mirror (price up, OI up = long build-up).
 * - The first board minute from 09:21 to 11:00 with a qualifying stock takes the day's one trade; several in that
 *   minute -> the biggest OI rise first.
 * - Skipped: a stock within OI_LIVE_MIN_BAND_ROOM_PCT of its price band in the trade's direction (a short at the lower
 *   band cannot fill: APLAPOLLO sat at its lower band 09:16-09:30 with 1M+ shares to sell and no buyers).
 * - Exits (engine): the % stop at Zerodha (default 1.8%), no target, 15:05 square-off.
 *
 * Evidence: ONE day (23 Nov 2026, a crash day and a stock-futures expiry day). With OI >= 5% the first signal was
 * APLAPOLLO short at 09:32 (+10.5% to 15:05); with OI >= 3% it was CUB at 09:25 (stopped out). The 5% threshold is
 * the one from the 3 Nov end-of-day OI study, not fitted to that day. Kite keeps no intraday OI history, so it cannot be
 * backtested; every qualifying stock is logged (logSignal 'OI_LIVE_QUALIFIED') for the study after ~20 recorded days.
 */

export type OiLiveSide = 'LONG' | 'SHORT';

export const OI_LIVE_MIN_PRICE_PCT = 1;
export const OI_LIVE_MIN_OI_PCT = 5;
/** IST minutes: the OI board's first reading after the fade's 09:19-09:20 pause, and the last minute a signal is taken. */
export const OI_LIVE_FIRST_HHMM = 9 * 60 + 21;
export const OI_LIVE_LAST_HHMM = 11 * 60;
/** Room to the price band (in the trade's direction) below which the stock is skipped. */
export const OI_LIVE_MIN_BAND_ROOM_PCT = 1;

/** The fields of an OI board row the rules read. */
export interface OiLiveRow {
  symbol: string;
  ltp: number;
  prevClose: number;
  changePct: number;
  oiChgPct: number | null;
  /** Today's price band from the quote (0 = unknown). */
  lowerCircuit?: number;
  upperCircuit?: number;
}

export interface OiLiveSignal {
  symbol: string;
  side: OiLiveSide;
  ltp: number;
  priceChgPct: number;
  oiChgPct: number;
  /** Room to the price band in the trade's direction, % of the price (null = band unknown). */
  bandRoomPct: number | null;
}

export interface OiLiveOptions {
  allowShorts: boolean;
  allowLongs: boolean;
  minPricePct?: number;
  minOiPct?: number;
  minBandRoomPct?: number;
  /** Minimum share price (₹). */
  minPrice?: number;
  /** Stocks not to trade (already traded today, on NSE's surveillance list, ...). */
  exclude?: Set<string>;
}

/** The side a row qualifies for, or null. */
export function oiLiveSide(row: OiLiveRow, o: OiLiveOptions): OiLiveSide | null {
  const minPrice = o.minPricePct ?? OI_LIVE_MIN_PRICE_PCT;
  const minOi = o.minOiPct ?? OI_LIVE_MIN_OI_PCT;
  const px = row.changePct, oi = row.oiChgPct;
  if (!(row.ltp > 0) || !(row.prevClose > 0) || oi == null || !Number.isFinite(oi) || !Number.isFinite(px)) return null;
  if (oi < minOi) return null;
  if (px <= -minPrice && o.allowShorts) return 'SHORT';
  if (px >= minPrice && o.allowLongs) return 'LONG';
  return null;
}

/** Room from the price to the band the trade runs into (short: lower band, long: upper band), % of the price. */
export function bandRoomPct(row: OiLiveRow, side: OiLiveSide): number | null {
  const band = side === 'SHORT' ? row.lowerCircuit ?? 0 : row.upperCircuit ?? 0;
  if (!(band > 0) || !(row.ltp > 0)) return null;
  return ((side === 'SHORT' ? row.ltp - band : band - row.ltp) / row.ltp) * 100;
}

/**
 * Qualifying stocks of one board minute, biggest OI rise first, plus the ones that qualified but cannot be traded
 * (with the reason). Pure: the caller decides what to enter.
 */
export function pickOiLiveSignals(rows: OiLiveRow[], o: OiLiveOptions): { picks: OiLiveSignal[]; skipped: Array<OiLiveSignal & { reason: string }> } {
  const minRoom = o.minBandRoomPct ?? OI_LIVE_MIN_BAND_ROOM_PCT;
  const picks: OiLiveSignal[] = [];
  const skipped: Array<OiLiveSignal & { reason: string }> = [];
  for (const row of rows) {
    const side = oiLiveSide(row, o);
    if (!side) continue;
    const s: OiLiveSignal = { symbol: row.symbol, side, ltp: row.ltp, priceChgPct: row.changePct, oiChgPct: row.oiChgPct!, bandRoomPct: bandRoomPct(row, side) };
    if (o.exclude?.has(row.symbol)) continue;
    if (o.minPrice && row.ltp < o.minPrice) skipped.push({ ...s, reason: `price ₹${row.ltp} below ₹${o.minPrice}` });
    else if (s.bandRoomPct !== null && s.bandRoomPct < minRoom) {
      skipped.push({ ...s, reason: `${side === 'SHORT' ? 'at its lower' : 'at its upper'} price band (${s.bandRoomPct.toFixed(2)}% room; an order there may not fill or exit)` });
    } else picks.push(s);
  }
  picks.sort((a, b) => b.oiChgPct - a.oiChgPct);
  return { picks, skipped };
}
