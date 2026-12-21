import { FadeCandle, fadeLongTrigger, fadeShortTrigger } from '../strategy/inplay-fade-signals';
import { fadeStopPct } from '../strategy/stocks-in-play.engine';
import { Buildup } from './oi-buildup';
import { Candle, istDate } from './order-blocks';

export type RadarSetupKind =
  | 'ORB_SHORT'
  | 'OI_CONFLUENCE_SHORT'
  | 'OI_CONFLUENCE_LONG'
  | 'FADE_NEAR_MISS'
  | 'FADE_LONG'
  | 'FADE_REENTRY'
  | 'WATCH';

export interface RadarBaseline {
  prevClose: number;
  atr: number;
  atrPct: number;
  avgValueCr: number;
  avgDayVol: number;
  avgFirstVol: number;
  range5Pct: number;
  priorC5: Candle[];
}

export interface RadarQuoteSnap {
  symbol: string;
  ltp: number;
  open: number;
  high: number;
  low: number;
  vwap: number;
  volume: number;
  prevClose?: number;
  firstBar?: { o: number; h: number; l: number; c: number; v: number } | null;
  todayC5?: Candle[];
  oi?: {
    buildup: Buildup;
    oiChangePct: number;
    oiChange15mPct: number | null;
    lotSize?: number;
  } | null;
}

export interface RadarRow {
  id: string;
  symbol: string;
  setupKind: RadarSetupKind;
  category: 'CONFLUENCE' | 'MISSED_SETUP';
  side: 'BUY' | 'SELL';
  ltp: number;
  open: number;
  high: number;
  low: number;
  prevClose: number;
  changePct: number;
  fromOpenPct: number;
  gapPct: number;
  vwap: number;
  vwapDistPct: number;
  rvol: number;
  rvolIsPace: boolean;
  volumePace: number;
  atrPct: number;
  avgValueCr: number;
  range5Pct: number;
  buildup: Buildup | null;
  oiChangePct: number | null;
  oiChange15mPct: number | null;
  lotSize: number;
  triggerTag: string | null;
  stopPct: number;
  stopPrice: number;
  target25Price: number;
  target35Price: number;
  suggestedQtyFor600: number;
  score: number;
  headline: string;
  warnings: string[];
  detectedAt: string;
}

export interface RadarBoard {
  day: string;
  status: string;
  updatedAt: string;
  stale: boolean;
  universe: number;
  counts: {
    confluence: number;
    missed: number;
    orbShort: number;
    oiConfluence: number;
  };
  confluenceRows: RadarRow[];
  missedRows: RadarRow[];
}

const IST_MINUTE_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function istMinOf(epochSec: number): number {
  const [h, m] = IST_MINUTE_FMT.format(new Date(epochSec * 1000)).split(':').map(Number);
  return h * 60 + m;
}

function hhmmStr(epochSec: number): string {
  return IST_MINUTE_FMT.format(new Date(epochSec * 1000));
}

export const roundTick = (px: number, tick = 0.05) => Number((Math.round(px / tick) * tick).toFixed(2));

/** Extracts past-only ATR14, avg daily value, 5D range %, and 09:15 first-bar average volume from OrderBlock candles. */
export function computeRadarBaseline(c5: Candle[], dayBars: Candle[], todayDate: string): RadarBaseline | null {
  const priorDaily = dayBars.filter((b) => istDate(b.t) < todayDate);
  const priorC5 = c5.filter((b) => istDate(b.t) < todayDate);
  if (priorDaily.length < 15) return null;

  const win15 = priorDaily.slice(-15);
  let trSum = 0;
  let valSum = 0;
  for (let i = 1; i < win15.length; i++) {
    const cur = win15[i];
    const pc = win15[i - 1].c;
    trSum += Math.max(cur.h, pc) - Math.min(cur.l, pc);
    valSum += cur.c * cur.v;
  }
  const prevClose = win15[win15.length - 1].c;
  if (!(prevClose > 0)) return null;

  const atr = trSum / 14;
  const atrPct = (atr / prevClose) * 100;
  const avgValueCr = valSum / 14 / 1e7;

  const win10 = priorDaily.slice(-10);
  const avgDayVol = win10.reduce((s, x) => s + x.v, 0) / win10.length;

  const win5 = priorDaily.slice(-5);
  const lo5 = Math.min(...win5.map((x) => x.l));
  const hi5 = Math.max(...win5.map((x) => x.h));
  const range5Pct = lo5 > 0 ? ((hi5 - lo5) / lo5) * 100 : 0;

  const firstBars = priorC5.filter((b) => istMinOf(b.t) === 9 * 60 + 15 && b.v > 0);
  const avgFirstVol = firstBars.length > 0
    ? firstBars.reduce((s, b) => s + b.v, 0) / firstBars.length
    : avgDayVol * 0.08;

  return { prevClose, atr, atrPct, avgValueCr, avgDayVol, avgFirstVol, range5Pct, priorC5 };
}

function toFadeCandles(bars: Candle[]): FadeCandle[] {
  return bars.map((b) => ({
    t: b.t * 1000,
    o: b.o,
    h: b.h,
    l: b.l,
    c: b.c,
    v: b.v,
  }));
}

function buildWarnings(side: 'BUY' | 'SELL', base: RadarBaseline, q: RadarQuoteSnap, vwapDistPct: number): string[] {
  const warnings: string[] = [];
  if (side === 'SELL' && q.oi?.buildup === 'LONG_BUILDUP') {
    warnings.push(`LONG_BUILDUP OI (${q.oi.oiChangePct >= 0 ? '+' : ''}${q.oi.oiChangePct.toFixed(1)}%) — buyers adding longs`);
  }
  if (side === 'BUY' && q.oi?.buildup === 'SHORT_BUILDUP') {
    warnings.push(`SHORT_BUILDUP OI (${q.oi.oiChangePct >= 0 ? '+' : ''}${q.oi.oiChangePct.toFixed(1)}%) — bears adding shorts`);
  }
  if (base.atrPct < 2.0) warnings.push(`Low ATR (${base.atrPct.toFixed(2)}% < 2.0%)`);
  if (side === 'SELL' && q.vwap > 0 && vwapDistPct > 0.1) warnings.push(`Price above VWAP (+${vwapDistPct.toFixed(2)}%)`);
  if (side === 'BUY' && q.vwap > 0 && vwapDistPct < -0.1) warnings.push(`Price below VWAP (${vwapDistPct.toFixed(2)}%)`);
  return warnings;
}

function makeTradePlan(
  symbol: string,
  setupKind: RadarSetupKind,
  category: 'CONFLUENCE' | 'MISSED_SETUP',
  side: 'BUY' | 'SELL',
  base: RadarBaseline,
  q: RadarQuoteSnap,
  rvol: number,
  rvolIsPace: boolean,
  volumePace: number,
  triggerTag: string | null,
  score: number,
  headline: string,
  detectedAt: string,
): RadarRow | null {
  const prevClose = base.prevClose;
  if (!(q.ltp > 0) || !(prevClose > 0) || !(q.open > 0)) return null;

  const stopPct = fadeStopPct(
    { stopPct: 1.8, stopAtrMult: 0.4, stopMinPct: 1.0, stopMaxPct: 2.5 },
    { atr: base.atr, prevClose },
    q.firstBar ?? { o: q.open, h: q.high, l: q.low },
  );
  const sign = side === 'BUY' ? 1 : -1;
  const stopDist = q.ltp * (stopPct / 100);
  const stopPrice = roundTick(q.ltp - sign * stopDist);
  const actualDist = Math.abs(q.ltp - stopPrice);
  const target25Price = roundTick(q.ltp + sign * 2.5 * actualDist);
  const target35Price = roundTick(q.ltp + sign * 3.5 * actualDist);
  const suggestedQtyFor600 = actualDist > 0 ? Math.max(0, Math.floor(600 / actualDist)) : 0;

  const changePct = ((q.ltp - prevClose) / prevClose) * 100;
  const fromOpenPct = ((q.ltp - q.open) / q.open) * 100;
  const gapPct = ((q.open - prevClose) / prevClose) * 100;
  const vwapDistPct = q.vwap > 0 ? ((q.ltp - q.vwap) / q.vwap) * 100 : 0;

  return {
    id: `${symbol}:${setupKind}`,
    symbol,
    setupKind,
    category,
    side,
    ltp: Number(q.ltp.toFixed(2)),
    open: Number(q.open.toFixed(2)),
    high: Number(q.high.toFixed(2)),
    low: Number(q.low.toFixed(2)),
    prevClose: Number(prevClose.toFixed(2)),
    changePct: Number(changePct.toFixed(2)),
    fromOpenPct: Number(fromOpenPct.toFixed(2)),
    gapPct: Number(gapPct.toFixed(2)),
    vwap: Number((q.vwap || 0).toFixed(2)),
    vwapDistPct: Number(vwapDistPct.toFixed(2)),
    rvol: Number(rvol.toFixed(1)),
    rvolIsPace,
    volumePace: Number(volumePace.toFixed(1)),
    atrPct: Number(base.atrPct.toFixed(2)),
    avgValueCr: Number(base.avgValueCr.toFixed(1)),
    range5Pct: Number(base.range5Pct.toFixed(2)),
    buildup: q.oi?.buildup ?? null,
    oiChangePct: q.oi ? Number(q.oi.oiChangePct.toFixed(2)) : null,
    oiChange15mPct: q.oi?.oiChange15mPct != null ? Number(q.oi.oiChange15mPct.toFixed(2)) : null,
    lotSize: q.oi?.lotSize ?? 1,
    triggerTag,
    stopPct: Number(stopPct.toFixed(2)),
    stopPrice,
    target25Price,
    target35Price,
    suggestedQtyFor600,
    score: Number(score.toFixed(1)),
    headline,
    warnings: buildWarnings(side, base, q, vwapDistPct),
    detectedAt,
  };
}

/** Evaluates one stock into Confluence Watchlist & Missed/Secondary FADE setups. Pure & stateless. */
export function evaluateRadarStock(
  base: RadarBaseline,
  q: RadarQuoteSnap,
  minuteIst: number,
): { confluence: RadarRow | null; missed: RadarRow[] } {
  if (base.avgValueCr < 10 || base.prevClose < 50 || !(q.ltp > 0) || !(q.open > 0)) {
    return { confluence: null, missed: [] };
  }

  const elapsedMin = Math.max(5, Math.min(375, minuteIst - (9 * 60 + 15)));
  const volumePace = base.avgDayVol > 0 ? (q.volume / (elapsedMin / 375)) / base.avgDayVol : 0;
  const rvolIsPace = !q.firstBar;
  const rvol = q.firstBar && base.avgFirstVol > 0 ? q.firstBar.v / base.avgFirstVol : volumePace;

  const changePct = ((q.ltp - base.prevClose) / base.prevClose) * 100;
  const fromOpenPct = ((q.ltp - q.open) / q.open) * 100;
  const gapPct = ((q.open - base.prevClose) / base.prevClose) * 100;
  const belowVwap = q.vwap > 0 && q.ltp < q.vwap;
  const aboveVwap = q.vwap > 0 && q.ltp > q.vwap;
  const oiPct = q.oi?.oiChangePct ?? 0;
  const nowLabel = `${String(Math.floor(minuteIst / 60)).padStart(2, '0')}:${String(minuteIst % 60).padStart(2, '0')}`;

  // ── 1. Confluence Board (ORB Short + Live OI Short/Long Confluence + Top Watch) ──
  let confluence: RadarRow | null = null;
  const oiBoost = q.oi?.buildup === 'SHORT_BUILDUP' && oiPct >= 3 ? 25 + Math.min(25, oiPct) : 0;
  const orbRed = q.firstBar ? q.firstBar.c < q.firstBar.o : fromOpenPct < -0.25;

  if (rvol >= 6 && orbRed && fromOpenPct <= -0.3 && (!q.vwap || belowVwap) && Math.abs(gapPct) <= 10) {
    const sc = 40 + Math.min(40, rvol * 2.5) + oiBoost + Math.min(20, Math.abs(fromOpenPct) * 3);
    const parts = [`${rvol.toFixed(1)}x ${rvolIsPace ? 'pace' : 'RVOL'}`, `red open ${fromOpenPct.toFixed(1)}%`];
    if (belowVwap) parts.push('< VWAP');
    if (q.oi?.buildup === 'SHORT_BUILDUP') parts.push(`SHORT BUILDUP +${oiPct.toFixed(1)}% OI`);
    confluence = makeTradePlan(q.symbol, 'ORB_SHORT', 'CONFLUENCE', 'SELL', base, q, rvol, rvolIsPace, volumePace, 'ORB', sc, parts.join(' · '), nowLabel);
  } else if (changePct <= -1.0 && q.oi?.buildup === 'SHORT_BUILDUP' && oiPct >= 3.0 && (!q.vwap || belowVwap) && volumePace >= 1.3) {
    const sc = 35 + Math.min(35, oiPct * 2.2) + Math.min(20, volumePace * 4) + Math.min(20, Math.abs(changePct) * 3);
    const headline = `SHORT BUILDUP +${oiPct.toFixed(1)}% OI · ${changePct.toFixed(1)}% px · ${volumePace.toFixed(1)}x vol`;
    confluence = makeTradePlan(q.symbol, 'OI_CONFLUENCE_SHORT', 'CONFLUENCE', 'SELL', base, q, rvol, rvolIsPace, volumePace, 'OI_SHORT', sc, headline, nowLabel);
  } else if (changePct >= 1.0 && q.oi?.buildup === 'LONG_BUILDUP' && oiPct >= 3.0 && (!q.vwap || aboveVwap) && volumePace >= 1.3) {
    const sc = 35 + Math.min(35, oiPct * 2.2) + Math.min(20, volumePace * 4) + Math.min(20, changePct * 3);
    const headline = `LONG BUILDUP +${oiPct.toFixed(1)}% OI · +${changePct.toFixed(1)}% px · ${volumePace.toFixed(1)}x vol`;
    confluence = makeTradePlan(q.symbol, 'OI_CONFLUENCE_LONG', 'CONFLUENCE', 'BUY', base, q, rvol, rvolIsPace, volumePace, 'OI_LONG', sc, headline, nowLabel);
  } else if (rvol >= 4 || volumePace >= 2.0 || (Math.abs(oiPct) >= 5.0 && Math.abs(changePct) >= 1.2)) {
    const side: 'BUY' | 'SELL' = changePct >= 0 ? 'BUY' : 'SELL';
    const sc = Math.min(30, rvol * 1.5) + Math.min(20, volumePace * 3) + Math.min(15, Math.abs(oiPct));
    const headline = `${rvol.toFixed(1)}x ${rvolIsPace ? 'pace' : 'RVOL'} · ${changePct >= 0 ? '+' : ''}${changePct.toFixed(1)}% · ${q.oi ? `${q.oi.buildup.replace('_', ' ')} ${oiPct >= 0 ? '+' : ''}${oiPct.toFixed(1)}%` : 'cash only'}`;
    confluence = makeTradePlan(q.symbol, 'WATCH', 'CONFLUENCE', side, base, q, rvol, rvolIsPace, volumePace, null, sc, headline, nowLabel);
  }

  // ── 2. Missed & Secondary FADE Feed (8–13x near-miss, FADE longs, wick-out re-entries) ──
  const missed: RadarRow[] = [];
  const todayBars = q.todayC5 ?? [];
  if (todayBars.length > 0 && Math.abs(gapPct) <= 10) {
    const combined = toFadeCandles([...base.priorC5, ...todayBars]);
    const startIdx = base.priorC5.length;

    // 2a. FADE near-miss shorts (8x..13x) on 09:20..10:15 closes
    if (q.open > base.prevClose && rvol >= 8 && rvol < 13) {
      let trig: string | null = null;
      let trigTime = nowLabel;
      for (let idx = startIdx; idx < combined.length; idx++) {
        const m = istMinOf(Math.floor(combined[idx].t / 1000));
        if (m < 9 * 60 + 15 || m > 10 * 60 + 10) continue;
        const t = fadeShortTrigger(combined, idx);
        if (t) { trig = t; trigTime = hhmmStr(Math.floor(combined[idx].t / 1000) + 300); break; }
      }
      if (trig) {
        const sc = 35 + rvol * 2 + oiBoost;
        const headline = `${rvol.toFixed(1)}x near-miss FADE (${trig} @ ${trigTime}) · gap +${gapPct.toFixed(1)}%`;
        const row = makeTradePlan(q.symbol, 'FADE_NEAR_MISS', 'MISSED_SETUP', 'SELL', base, q, rvol, rvolIsPace, volumePace, trig, sc, headline, trigTime);
        if (row) missed.push(row);
      }
    }

    // 2b. FADE Long mirror (gap-down + rvol >= 8 + oversold turn-up)
    if (q.open < base.prevClose && rvol >= 8) {
      let trig: string | null = null;
      let trigTime = nowLabel;
      for (let idx = startIdx; idx < combined.length; idx++) {
        const m = istMinOf(Math.floor(combined[idx].t / 1000));
        if (m < 9 * 60 + 15 || m > 10 * 60 + 10) continue;
        const t = fadeLongTrigger(combined, idx);
        if (t) { trig = t; trigTime = hhmmStr(Math.floor(combined[idx].t / 1000) + 300); break; }
      }
      if (trig) {
        const firstHi = q.firstBar?.h ?? q.high;
        const broke = q.ltp >= firstHi;
        const sc = 40 + rvol * 1.8 + (broke ? 15 : 0);
        const headline = `${rvol.toFixed(1)}x gap-down LONG (${trig} @ ${trigTime}) · ${broke ? `above 1st-bar ₹${firstHi.toFixed(1)}` : `break > ₹${firstHi.toFixed(1)}`}`;
        const row = makeTradePlan(q.symbol, 'FADE_LONG', 'MISSED_SETUP', 'BUY', base, q, rvol, rvolIsPace, volumePace, trig, sc, headline, trigTime);
        if (row) missed.push(row);
      }
    }

    // 2c. Re-entry alert on >=13x gap-up stocks that bounced >=1% off open/1st-close then closed red < VWAP before 12:00
    if (q.open > base.prevClose && rvol >= 13 && minuteIst <= 12 * 60 && todayBars.length >= 2) {
      const last = todayBars[todayBars.length - 1];
      const priorRef = q.firstBar?.c ?? q.open;
      const hadSpike = q.high >= priorRef * 1.01;
      if (hadSpike && last.c < last.o && q.vwap > 0 && last.c < q.vwap) {
        const sc = 45 + Math.min(35, rvol * 1.5) + oiBoost;
        const headline = `${rvol.toFixed(1)}x FADE re-entry · red close ₹${last.c.toFixed(1)} < VWAP ₹${q.vwap.toFixed(1)}`;
        const row = makeTradePlan(q.symbol, 'FADE_REENTRY', 'MISSED_SETUP', 'SELL', base, q, rvol, rvolIsPace, volumePace, 'VWAP_RECLAIM', sc, headline, hhmmStr(last.t + 300));
        if (row) missed.push(row);
      }
    }
  }

  return { confluence, missed };
}

/** Preserve the earliest IST HH:MM detection time per setup row ID within a trading day. */
export function stampFirstDetected(rows: RadarRow[], seen: Map<string, string>): RadarRow[] {
  for (const r of rows) {
    const first = seen.get(r.id);
    if (first) r.detectedAt = first;
    else seen.set(r.id, r.detectedAt);
  }
  return rows;
}
