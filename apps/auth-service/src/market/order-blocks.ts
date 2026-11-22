/**
 * Order block detector: pure functions, shared by OrderBlockService and the backtests (no I/O here).
 *
 * Rules (mechanical, so a backtest can reproduce exactly what the board shows):
 *  - Swing high/low: a bar whose high (low) beats the SWING_LEFT bars before it and is not beaten by the SWING_RIGHT
 *    bars after it. It becomes known only SWING_RIGHT bars later (no look-ahead).
 *  - Break of structure (BOS): a bar CLOSES above the latest unbroken swing high (bullish) or below the latest
 *    unbroken swing low (bearish).
 *  - Bullish order block: the last bearish candle (close < open) at or up to OB_SEARCH bars before the lowest low of
 *    the leg that broke the swing high. The leg from that candle's low to the breaking close must be at least
 *    MIN_DISPLACEMENT_ATR x ATR(14), within MAX_LEG_BARS bars. Zone = that candle's low..high. Bearish is the mirror.
 *  - After the breaking bar: FRESH until price trades back into the zone (bullish: low <= top), then TESTED (each
 *    new visit after price left the zone counts as a touch). BROKEN once a bar closes beyond the far side
 *    (bullish: close < bottom). A broken zone is never revived.
 *  - hasFvg: the leg left a fair value gap (bullish: some bar's low above the high two bars earlier).
 */

export interface Candle {
  /** Bar start, epoch seconds. */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export type ObSide = 'BULL' | 'BEAR';
export type ObState = 'FRESH' | 'TESTED' | 'BROKEN';
export type ObTimeframe = '5m' | '15m' | 'day';

export interface OrderBlock {
  side: ObSide;
  /** Start time of the order block candle. */
  formedAt: number;
  /** Start time of the bar that broke structure (the zone exists from the end of this bar). */
  confirmedAt: number;
  top: number;
  bottom: number;
  /** The swing level that was broken. */
  brokenLevel: number;
  /** Leg size / ATR at the breaking bar. */
  displacementAtr: number;
  hasFvg: boolean;
  state: ObState;
  touches: number;
  testedAt: number | null;
  brokenAt: number | null;
}

export const OB_RULES = {
  SWING_LEFT: 2,
  SWING_RIGHT: 2,
  ATR_PERIOD: 14,
  MIN_DISPLACEMENT_ATR: 1.5,
  MAX_LEG_BARS: 10,
  OB_SEARCH: 5,
};

/** Wilder ATR; null until `period` bars exist. */
export function atr(c: Candle[], period = OB_RULES.ATR_PERIOD): Array<number | null> {
  const out: Array<number | null> = new Array(c.length).fill(null);
  let prev: number | null = null;
  let sum = 0;
  for (let i = 0; i < c.length; i++) {
    const tr = i === 0 ? c[i].h - c[i].l : Math.max(c[i].h - c[i].l, Math.abs(c[i].h - c[i - 1].c), Math.abs(c[i].l - c[i - 1].c));
    if (i < period) {
      sum += tr;
      if (i === period - 1) prev = sum / period;
    } else {
      prev = ((prev as number) * (period - 1) + tr) / period;
    }
    out[i] = prev;
  }
  return out;
}

/**
 * 15-minute bars from 5-minute bars, in NSE session buckets from 09:15 IST (09:15, 09:30, ...).
 * Callers pass completed 5-minute bars, so a trailing bucket may hold fewer than 3 of them.
 */
export function to15m(c5: Candle[]): Candle[] {
  const out: Candle[] = [];
  let key = '';
  for (const b of c5) {
    const ist = new Date((b.t + 19_800) * 1000);
    const minute = ist.getUTCHours() * 60 + ist.getUTCMinutes();
    const slot = Math.floor((minute - 555) / 15);
    const k = `${ist.toISOString().slice(0, 10)}|${slot}`;
    const last = out[out.length - 1];
    if (k === key && last) {
      last.h = Math.max(last.h, b.h);
      last.l = Math.min(last.l, b.l);
      last.c = b.c;
      last.v += b.v;
    } else {
      key = k;
      const start = b.t - (minute - (555 + slot * 15)) * 60;
      out.push({ t: start, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
    }
  }
  return out;
}

/** Bars whose interval has fully elapsed at `nowSec`. */
export function completedOnly(c: Candle[], intervalSec: number, nowSec: number): Candle[] {
  let n = c.length;
  while (n > 0 && c[n - 1].t + intervalSec > nowSec) n--;
  return n === c.length ? c : c.slice(0, n);
}

interface Swing { i: number; price: number; used: boolean }

/** Every order block found in `c` (oldest first), with its state as of the last bar. */
export function detectOrderBlocks(c: Candle[], rules = OB_RULES): OrderBlock[] {
  const { SWING_LEFT: L, SWING_RIGHT: R } = rules;
  const a = atr(c, rules.ATR_PERIOD);
  const obs: OrderBlock[] = [];
  /** Per block: whether the last bar was inside the zone (a new touch needs price to leave first). */
  const inside: boolean[] = [];
  let swingHigh: Swing | null = null;
  let swingLow: Swing | null = null;
  const seen = new Set<string>();

  for (let j = 0; j < c.length; j++) {
    const b = c[j];
    // 1. Mitigation of blocks confirmed on earlier bars.
    for (let k = 0; k < obs.length; k++) {
      const ob = obs[k];
      if (ob.state === 'BROKEN' || ob.confirmedAt >= b.t) continue;
      const broken = ob.side === 'BULL' ? b.c < ob.bottom : b.c > ob.top;
      if (broken) {
        ob.state = 'BROKEN';
        ob.brokenAt = b.t;
        continue;
      }
      const touching = ob.side === 'BULL' ? b.l <= ob.top : b.h >= ob.bottom;
      if (touching && !inside[k]) {
        ob.touches++;
        ob.state = 'TESTED';
        if (ob.testedAt === null) ob.testedAt = b.t;
      }
      inside[k] = touching;
    }

    // 2. Swings confirmed by this bar (pivot at p = j - R).
    const p = j - R;
    if (p >= L) {
      let isHigh = true, isLow = true;
      for (let q = p - L; q <= p + R; q++) {
        if (q === p) continue;
        if (q < p ? c[q].h >= c[p].h : c[q].h > c[p].h) isHigh = false;
        if (q < p ? c[q].l <= c[p].l : c[q].l < c[p].l) isLow = false;
      }
      if (isHigh) swingHigh = { i: p, price: c[p].h, used: false };
      if (isLow) swingLow = { i: p, price: c[p].l, used: false };
    }

    // 3. Break of structure on this bar's close.
    const atrJ = a[j];
    if (atrJ === null || !(atrJ > 0)) continue;
    if (swingHigh && !swingHigh.used && b.c > swingHigh.price) {
      swingHigh.used = true;
      const ob = findBlock(c, swingHigh.i, j, 'BULL', atrJ, swingHigh.price, rules);
      if (ob && !seen.has(`B${ob.formedAt}`)) { seen.add(`B${ob.formedAt}`); obs.push(ob); inside.push(false); }
    }
    if (swingLow && !swingLow.used && b.c < swingLow.price) {
      swingLow.used = true;
      const ob = findBlock(c, swingLow.i, j, 'BEAR', atrJ, swingLow.price, rules);
      if (ob && !seen.has(`S${ob.formedAt}`)) { seen.add(`S${ob.formedAt}`); obs.push(ob); inside.push(false); }
    }
  }
  return obs;
}

function findBlock(c: Candle[], swingIdx: number, j: number, side: ObSide, atrJ: number, level: number, rules: typeof OB_RULES): OrderBlock | null {
  // The leg's extreme between the swing and the breaking bar.
  let m = swingIdx;
  for (let q = swingIdx; q <= j; q++) {
    if (side === 'BULL' ? c[q].l < c[m].l : c[q].h > c[m].h) m = q;
  }
  let k = -1;
  for (let q = m; q >= Math.max(0, m - rules.OB_SEARCH); q--) {
    if (side === 'BULL' ? c[q].c < c[q].o : c[q].c > c[q].o) { k = q; break; }
  }
  if (k < 0 || j - k > rules.MAX_LEG_BARS || k === j) return null;
  const leg = side === 'BULL' ? c[j].c - c[k].l : c[k].h - c[j].c;
  const disp = leg / atrJ;
  if (!(disp >= rules.MIN_DISPLACEMENT_ATR)) return null;
  let hasFvg = false;
  for (let n = k + 1; n < j; n++) {
    if (side === 'BULL' ? c[n + 1].l > c[n - 1].h : c[n + 1].h < c[n - 1].l) { hasFvg = true; break; }
  }
  return {
    side, formedAt: c[k].t, confirmedAt: c[j].t, top: c[k].h, bottom: c[k].l, brokenLevel: level,
    displacementAtr: Math.round(disp * 100) / 100, hasFvg, state: 'FRESH', touches: 0, testedAt: null, brokenAt: null,
  };
}

/**
 * Distance from price to the zone in % of price: 0 inside, positive when price is on the zone's "right" side
 * (above a bullish zone / below a bearish zone, i.e. still approaching), negative when beyond it.
 */
export function zoneDistancePct(ob: Pick<OrderBlock, 'side' | 'top' | 'bottom'>, price: number): number {
  if (!(price > 0)) return Number.NaN;
  if (price >= ob.bottom && price <= ob.top) return 0;
  if (ob.side === 'BULL') return price > ob.top ? ((price - ob.top) / price) * 100 : -((ob.bottom - price) / price) * 100;
  return price < ob.bottom ? ((ob.bottom - price) / price) * 100 : -((price - ob.top) / price) * 100;
}

/** Unbroken blocks, nearest first: the bullish ones at or below price and the bearish ones at or above it. */
export function liveBlocks(obs: OrderBlock[], price: number): OrderBlock[] {
  return obs
    .filter((o) => o.state !== 'BROKEN' && zoneDistancePct(o, price) >= 0)
    .sort((x, y) => zoneDistancePct(x, price) - zoneDistancePct(y, price));
}

// ---- Board helpers (used by OrderBlockService) ----

export interface ObZone extends OrderBlock {
  tf: ObTimeframe;
}

export interface ObRow {
  symbol: string;
  ltp: number;
  changePct: number;
  tf: ObTimeframe;
  side: ObSide;
  state: 'FRESH' | 'TESTED';
  top: number;
  bottom: number;
  /** 0 inside the zone, > 0 approaching it, < 0 traded through it (not yet closed through). */
  distancePct: number;
  where: 'IN_ZONE' | 'NEAR' | 'PIERCED';
  touches: number;
  formedAt: number;
  confirmedAt: number;
  hasFvg: boolean;
  displacementAtr: number;
  /** Far side of the zone: below it for a long, above it for a short. */
  stopRef: number;
  /** Price to stopRef, % of price. */
  riskPct: number;
}

export interface ObBoard {
  day: string;
  status: string;
  scannedAt: string;
  priceAt: string;
  stale: boolean;
  universe: number;
  nearPct: number;
  counts: { bullInZone: number; bearInZone: number; bullNear: number; bearNear: number };
  rows: ObRow[];
}

export interface ObChart {
  symbol: string;
  tf: ObTimeframe;
  /** Column form; t = bar start, epoch seconds. */
  t: number[]; o: number[]; h: number[]; l: number[]; c: number[]; v: number[];
  zones: ObZone[];
}

/** Rows within NEAR_PCT (% of price) are on the board; zones within KEEP_PCT are kept for the minute updates. */
export const NEAR_PCT = 0.6;
export const PIERCED_PCT = -0.3;
export const KEEP_PCT = 3;
/** 5m zones only from the last 2 sessions, 15m from all loaded (5 sessions), daily from the last 120 bars. */
export const MAX_SESSIONS_5M = 2;
export const MAX_DAILY_AGE_BARS = 120;

const r2 = (n: number) => Math.round(n * 100) / 100;
export const istDate = (sec: number) => new Date((sec + 19_800) * 1000).toISOString().slice(0, 10);

export function toCandles(raw: any[]): Candle[] {
  const out: Candle[] = [];
  for (const r of raw || []) {
    const t = Math.floor(new Date(r.date).getTime() / 1000);
    const c: Candle = { t, o: Number(r.open), h: Number(r.high), l: Number(r.low), c: Number(r.close), v: Number(r.volume) || 0 };
    if (Number.isFinite(t) && c.o > 0 && c.h > 0 && c.l > 0 && c.c > 0) out.push(c);
  }
  return out.sort((a, b) => a.t - b.t);
}

/** Unbroken zones of one stock on the three timeframes, within KEEP_PCT of `price`. */
export function zonesFor(c5: Candle[], day: Candle[], price: number): ObZone[] {
  const out: ObZone[] = [];
  const sessions = Array.from(new Set(c5.map((b) => istDate(b.t))));
  const from5m = sessions[Math.max(0, sessions.length - MAX_SESSIONS_5M)] ?? '';
  const add = (tf: ObTimeframe, obs: OrderBlock[], keep: (o: OrderBlock) => boolean) => {
    for (const o of liveBlocks(obs, price)) {
      if (!keep(o) || zoneDistancePct(o, price) > KEEP_PCT) continue;
      out.push({ ...o, tf });
    }
  };
  add('5m', detectOrderBlocks(c5), (o) => istDate(o.confirmedAt) >= from5m);
  add('15m', detectOrderBlocks(to15m(c5)), () => true);
  const dayStart = day.length > MAX_DAILY_AGE_BARS ? day[day.length - MAX_DAILY_AGE_BARS].t : 0;
  add('day', detectOrderBlocks(day), (o) => o.confirmedAt >= dayStart);
  return out;
}

/** Board rows of one stock at `price`: the nearest bullish and bearish zone per timeframe, if close enough. */
export function rowsFor(symbol: string, zones: ObZone[], price: number, prevClose: number): ObRow[] {
  const best = new Map<string, { z: ObZone; d: number }>();
  for (const z of zones) {
    const d = zoneDistancePct(z, price);
    if (!Number.isFinite(d) || d > NEAR_PCT || d < PIERCED_PCT) continue;
    const key = `${z.tf}|${z.side}`;
    const cur = best.get(key);
    if (!cur || Math.abs(d) < Math.abs(cur.d)) best.set(key, { z, d });
  }
  const rows: ObRow[] = [];
  for (const { z, d } of best.values()) {
    const stopRef = z.side === 'BULL' ? z.bottom : z.top;
    rows.push({
      symbol, ltp: price, changePct: prevClose > 0 ? r2((price / prevClose - 1) * 100) : 0,
      tf: z.tf, side: z.side, state: z.state === 'FRESH' ? 'FRESH' : 'TESTED', top: z.top, bottom: z.bottom,
      distancePct: r2(d), where: d === 0 ? 'IN_ZONE' : d > 0 ? 'NEAR' : 'PIERCED', touches: z.touches,
      formedAt: z.formedAt, confirmedAt: z.confirmedAt, hasFvg: z.hasFvg, displacementAtr: z.displacementAtr,
      stopRef, riskPct: r2((Math.abs(price - stopRef) / price) * 100),
    });
  }
  return rows;
}

const TF_RANK: Record<ObTimeframe, number> = { day: 0, '15m': 1, '5m': 2 };
const WHERE_RANK = { IN_ZONE: 0, PIERCED: 1, NEAR: 2 } as const;

/** In-zone first, then nearest, then the higher timeframe. */
export function sortRows(rows: ObRow[]): ObRow[] {
  return rows.sort((a, b) =>
    WHERE_RANK[a.where] - WHERE_RANK[b.where]
    || Math.abs(a.distancePct) - Math.abs(b.distancePct)
    || TF_RANK[a.tf] - TF_RANK[b.tf]
    || a.symbol.localeCompare(b.symbol));
}
