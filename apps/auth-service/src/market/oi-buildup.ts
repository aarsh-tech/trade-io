/**
 * Live futures OI build-up: pure helpers for OiBuildupService (no I/O here, so they are unit tested).
 *
 * For every F&O stock the board compares the stock's cash price with yesterday's close, and its total
 * stock-futures open interest (every live expiry) with yesterday's total from NSE's F&O bhavcopy:
 *   price up   + OI up   = LONG_BUILDUP     (new longs)
 *   price down + OI up   = SHORT_BUILDUP    (new shorts)
 *   price up   + OI down = SHORT_COVERING   (shorts exiting)
 *   price down + OI down = LONG_UNWINDING   (longs exiting)
 * Moves smaller than the thresholds below are NEUTRAL.
 *
 * Study notes (Oct-Nov 2026): yesterday's OI as a filter on the fade was noise; the short build-up shorted at
 * the next 09:15 auction was the one OI edge found. Intraday OI history cannot be bought (Kite keeps minute OI
 * only for live contracts), which is why the service records every minute to disk.
 */

export type Buildup = 'LONG_BUILDUP' | 'SHORT_BUILDUP' | 'SHORT_COVERING' | 'LONG_UNWINDING' | 'NEUTRAL';

/** Below these absolute % moves a side is treated as unchanged. */
export const BUILDUP_MIN_PRICE_PCT = 0.1;
export const BUILDUP_MIN_OI_PCT = 0.5;
/** The short window for the "last 15 minutes" read. */
export const RECENT_MINUTES = 15;
/** Over the short window the bar is lower: 15 minutes rarely move OI by 0.5%. */
export const RECENT_MIN_PRICE_PCT = 0.05;
export const RECENT_MIN_OI_PCT = 0.2;

export function classifyBuildup(
  priceChgPct: number | null,
  oiChgPct: number | null,
  minPrice = BUILDUP_MIN_PRICE_PCT,
  minOi = BUILDUP_MIN_OI_PCT,
): Buildup {
  if (priceChgPct == null || oiChgPct == null || !Number.isFinite(priceChgPct) || !Number.isFinite(oiChgPct)) return 'NEUTRAL';
  if (Math.abs(priceChgPct) < minPrice || Math.abs(oiChgPct) < minOi) return 'NEUTRAL';
  if (oiChgPct > 0) return priceChgPct > 0 ? 'LONG_BUILDUP' : 'SHORT_BUILDUP';
  return priceChgPct > 0 ? 'SHORT_COVERING' : 'LONG_UNWINDING';
}

/** Kite instrument expiry (Date, ISO string or YYYY-MM-DD) as an IST calendar date, '' when missing. */
export function expiryDate(expiry: unknown): string {
  if (!expiry) return '';
  if (typeof expiry === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(expiry)) return expiry;
  const d = new Date(expiry as any);
  if (Number.isNaN(d.getTime())) return '';
  return new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/**
 * Yesterday's total stock-futures OI per stock from the UDiFF F&O bhavcopy, counting only contracts that are
 * still live today (expiry >= `today`). Without that, the day after an expiry would compare today's two live
 * months against yesterday's three and show every stock as long unwinding.
 */
export function parsePrevOi(csv: string, today: string): Map<string, number> {
  const lines = csv.split(/\r?\n/);
  const h = lines[0].split(',').map((s) => s.trim());
  const iT = h.indexOf('FinInstrmTp'), iS = h.indexOf('TckrSymb'), iX = h.indexOf('XpryDt'), iOI = h.indexOf('OpnIntrst');
  if ([iT, iS, iX, iOI].some((i) => i < 0)) throw new Error('unexpected F&O bhavcopy columns');
  const out = new Map<string, number>();
  for (const line of lines.slice(1)) {
    const c = line.split(',');
    if (c.length <= Math.max(iT, iS, iX, iOI) || c[iT].trim() !== 'STF') continue;
    if (c[iX].trim() < today) continue;
    const oi = Number(c[iOI]);
    if (!Number.isFinite(oi)) continue;
    const sym = c[iS].trim();
    out.set(sym, (out.get(sym) ?? 0) + oi);
  }
  return out;
}

/** One minute of one stock, as recorded to disk: cash LTP, near-month futures LTP, total futures OI, cash volume. */
export interface OiPoint {
  minute: number;
  ltp: number;
  futLtp: number;
  oi: number;
  volume: number;
}

export interface OiRow {
  symbol: string;
  /** Near-month futures tradingsymbol and its expiry (YYYY-MM-DD). */
  future: string;
  nearExpiry: string;
  lotSize: number;
  ltp: number;
  prevClose: number;
  changePct: number;
  futLtp: number;
  dayHigh: number;
  dayLow: number;
  vwap: number;
  volume: number;
  /** Total futures OI now and at the base (yesterday's close, or today's first reading when that is missing). */
  oi: number;
  baseOi: number;
  oiChg: number;
  oiChgPct: number | null;
  buildup: Buildup;
  /** Last 15 minutes. Null until there is a reading 15 minutes back. */
  priceChg15mPct: number | null;
  oiChg15mPct: number | null;
  buildup15m: Buildup;
  expiryToday: boolean;
  /** Today's price band from the quote (0 = unknown). Read by the OI_LIVE strategy to skip band-locked stocks. */
  lowerCircuit: number;
  upperCircuit: number;
}

export interface RowInput {
  symbol: string;
  future: string;
  nearExpiry: string;
  lotSize: number;
  today: string;
  quote: { ltp: number; prevClose: number; high: number; low: number; vwap: number; volume: number; futLtp: number; oi: number; lowerCircuit?: number; upperCircuit?: number };
  baseOi: number | null;
  /** This stock's readings so far today, oldest first. */
  history: OiPoint[];
  minute: number;
}

const pct = (now: number, base: number) => (base > 0 ? (now / base - 1) * 100 : null);
const r2 = (n: number | null) => (n == null ? null : Math.round(n * 100) / 100);

/** The reading closest to `minutesBack` ago (at or before it), or null when the history is too short. */
export function pointBefore(history: OiPoint[], minute: number, minutesBack: number): OiPoint | null {
  const target = minute - minutesBack;
  let best: OiPoint | null = null;
  for (const p of history) {
    if (p.minute <= target) best = p;
    else break;
  }
  // A reading far older than asked for (a gap after a restart) is not a 15-minute read.
  if (best && target - best.minute > 5) return null;
  return best;
}

export function buildRow(i: RowInput): OiRow {
  const q = i.quote;
  const changePct = pct(q.ltp, q.prevClose) ?? 0;
  const oiChgPct = i.baseOi && i.baseOi > 0 ? pct(q.oi, i.baseOi) : null;
  const past = pointBefore(i.history, i.minute, RECENT_MINUTES);
  const priceChg15mPct = past ? pct(q.ltp, past.ltp) : null;
  const oiChg15mPct = past ? pct(q.oi, past.oi) : null;
  return {
    symbol: i.symbol,
    future: i.future,
    nearExpiry: i.nearExpiry,
    lotSize: i.lotSize,
    ltp: q.ltp,
    prevClose: q.prevClose,
    changePct: r2(changePct) ?? 0,
    futLtp: q.futLtp,
    dayHigh: q.high,
    dayLow: q.low,
    vwap: Math.round(q.vwap * 100) / 100,
    volume: q.volume,
    oi: q.oi,
    baseOi: i.baseOi ?? 0,
    oiChg: i.baseOi ? q.oi - i.baseOi : 0,
    oiChgPct: r2(oiChgPct),
    buildup: classifyBuildup(changePct, oiChgPct),
    priceChg15mPct: r2(priceChg15mPct),
    oiChg15mPct: r2(oiChg15mPct),
    buildup15m: classifyBuildup(priceChg15mPct, oiChg15mPct, RECENT_MIN_PRICE_PCT, RECENT_MIN_OI_PCT),
    expiryToday: i.nearExpiry === i.today,
    lowerCircuit: q.lowerCircuit ?? 0,
    upperCircuit: q.upperCircuit ?? 0,
  };
}

/**
 * Guards against a unit mismatch between Kite's OI and NSE's file: if the typical stock's OI change is beyond
 * ±40% (a normal day is a few %), yesterday's base is not comparable and today's first reading is used instead.
 */
export function baseLooksWrong(pairs: Array<{ oi: number; base: number }>): boolean {
  const changes = pairs.filter((p) => p.oi > 0 && p.base > 0).map((p) => Math.abs(p.oi / p.base - 1));
  if (changes.length < 20) return false;
  changes.sort((a, b) => a - b);
  return changes[Math.floor(changes.length / 2)] > 0.4;
}

export function countBuildups(rows: OiRow[]): Record<Buildup, number> {
  const out: Record<Buildup, number> = { LONG_BUILDUP: 0, SHORT_BUILDUP: 0, SHORT_COVERING: 0, LONG_UNWINDING: 0, NEUTRAL: 0 };
  for (const r of rows) out[r.buildup]++;
  return out;
}
