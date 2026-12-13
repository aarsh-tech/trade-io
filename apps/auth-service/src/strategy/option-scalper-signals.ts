import { calculateEMA, Candle, getIstDateStr, getIstHhmm } from './emavwap-signals';

export interface IndexScalperSpec {
  id: 'NIFTY' | 'SENSEX';
  spotSymbol: string;
  spotExchange: string;
  spotKey: string;
  optExchange: 'NFO' | 'BFO';
  rootName: string;
  strikeStep: number;
  defaultMaxSpreadPts: number;
}

export const INDEX_SCALPER_SPECS: Record<'NIFTY' | 'SENSEX', IndexScalperSpec> = {
  NIFTY: {
    id: 'NIFTY',
    spotSymbol: 'NIFTY 50',
    spotExchange: 'NSE',
    spotKey: 'NSE:NIFTY 50',
    optExchange: 'NFO',
    rootName: 'NIFTY',
    strikeStep: 50,
    defaultMaxSpreadPts: 0.5,
  },
  SENSEX: {
    id: 'SENSEX',
    spotSymbol: 'SENSEX',
    spotExchange: 'BSE',
    spotKey: 'BSE:SENSEX',
    optExchange: 'BFO',
    rootName: 'SENSEX',
    strikeStep: 100,
    defaultMaxSpreadPts: 1.75,
  },
};

export function resolveIndexScalperSpec(symbol: string): IndexScalperSpec {
  const s = (symbol || '').toUpperCase().trim();
  if (s.includes('SENSEX')) return INDEX_SCALPER_SPECS.SENSEX;
  return INDEX_SCALPER_SPECS.NIFTY;
}

export interface ScalperSignal {
  side: 'CE' | 'PE';
  setup: 'TREND_PULLBACK' | 'TRAP_RECLAIM' | 'EMA_VWAP_XOVER' | 'XOVER_BREAKOUT';
  barTimeMs: number;
  reason: string;
  futuresPrice: number;
  vwap: number;
  ema15: number;
  adx14: number;
  atr14: number;
}

export interface ArmedXoverState {
  side: 'CE' | 'PE';
  level: number;
  crossBarTimeMs: number;
  barsElapsed: number;
}

export interface ChainStrikeQuote {
  symbol: string;
  strike: number;
  optionType: 'CE' | 'PE';
  ltp: number;
  oi: number | null;
  baselineOi: number | null;
  volume: number | null;
  bestBid: number | null;
  bestAsk: number | null;
  spread: number | null;
  askDepth3Qty: number;
  bidDepth3Qty: number;
  imb5: number | null;
  receivedAt: number;
}

export interface ChainGateResult {
  passed: boolean;
  reason: string;
  ceDeltaOiSum: number;
  peDeltaOiSum: number;
  nearLegDeltaOi: number | null;
  atmStraddle: number | null;
  straddleChangePct: number | null;
}

export interface ExecutionGateResult {
  passed: boolean;
  reason: string;
  entryRefPrice: number;
  spread: number | null;
  askDepth3Qty: number;
  imb5: number | null;
}

export { calculateEMA as computeEmaSeries };

/** Wilder's ATR(period) aligned with `bars`. */
export function computeWilderAtr(bars: Candle[], period = 14): (number | null)[] {
  const out: (number | null)[] = new Array(bars.length).fill(null);
  if (bars.length <= period || period < 1) return out;
  const tr: number[] = new Array(bars.length).fill(0);
  for (let i = 1; i < bars.length; i++) {
    const h = bars[i].high;
    const l = bars[i].low;
    const pc = bars[i - 1].close;
    tr[i] = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
  }
  let sum = 0;
  for (let i = 1; i <= period; i++) sum += tr[i];
  let atr = sum / period;
  out[period] = atr;
  for (let i = period + 1; i < bars.length; i++) {
    atr = (atr * (period - 1) + tr[i]) / period;
    out[i] = atr;
  }
  return out;
}

/** Wilder's ADX(period) aligned with `bars` (needs >= 2*period+1 bars). */
export function computeWilderAdx(bars: Candle[], period = 14): (number | null)[] {
  const out: (number | null)[] = new Array(bars.length).fill(null);
  if (bars.length < period * 2 + 1 || period < 2) return out;

  const tr = new Array(bars.length).fill(0);
  const pdm = new Array(bars.length).fill(0);
  const ndm = new Array(bars.length).fill(0);
  for (let i = 1; i < bars.length; i++) {
    const upMove = bars[i].high - bars[i - 1].high;
    const downMove = bars[i - 1].low - bars[i].low;
    pdm[i] = upMove > downMove && upMove > 0 ? upMove : 0;
    ndm[i] = downMove > upMove && downMove > 0 ? downMove : 0;
    const pc = bars[i - 1].close;
    tr[i] = Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - pc), Math.abs(bars[i].low - pc));
  }

  let smTr = 0;
  let smPdm = 0;
  let smNdm = 0;
  for (let i = 1; i <= period; i++) {
    smTr += tr[i];
    smPdm += pdm[i];
    smNdm += ndm[i];
  }

  const dx: number[] = new Array(bars.length).fill(0);
  for (let i = period; i < bars.length; i++) {
    if (i > period) {
      smTr = smTr - smTr / period + tr[i];
      smPdm = smPdm - smPdm / period + pdm[i];
      smNdm = smNdm - smNdm / period + ndm[i];
    }
    const pdi = smTr > 0 ? (100 * smPdm) / smTr : 0;
    const ndi = smTr > 0 ? (100 * smNdm) / smTr : 0;
    const diSum = pdi + ndi;
    dx[i] = diSum > 0 ? (100 * Math.abs(pdi - ndi)) / diSum : 0;
  }

  let dxSum = 0;
  for (let i = period; i < period * 2; i++) dxSum += dx[i];
  let adx = dxSum / period;
  out[period * 2 - 1] = adx;
  for (let i = period * 2; i < bars.length; i++) {
    adx = (adx * (period - 1) + dx[i]) / period;
    out[i] = adx;
  }
  return out;
}

/** Session-reset Futures VWAP (uses typical price (H+L+C)/3 weighted by real futures volume). */
export function computeSessionVwap(bars: Candle[], todayIst: string): (number | null)[] {
  const out: (number | null)[] = new Array(bars.length).fill(null);
  let cumPV = 0;
  let cumV = 0;
  for (let i = 0; i < bars.length; i++) {
    if (getIstDateStr(bars[i].date) !== todayIst) continue;
    const vol = Math.max(0, bars[i].volume || 0);
    const tp = (bars[i].high + bars[i].low + bars[i].close) / 3;
    cumPV += tp * vol;
    cumV += vol;
    out[i] = cumV > 0 ? cumPV / cumV : null;
  }
  return out;
}

/** Opening Range (09:15-09:30 IST, i.e., bars with IST hhmm < 930) and Prior-Day High/Low from 5m futures bars. */
export function computeSessionLevels(bars5m: Candle[], todayIst: string): {
  orHigh: number | null;
  orLow: number | null;
  pdHigh: number | null;
  pdLow: number | null;
} {
  let orHigh = -Infinity;
  let orLow = Infinity;
  let orCount = 0;
  let prevDate = '';
  for (let i = bars5m.length - 1; i >= 0; i--) {
    const d = getIstDateStr(bars5m[i].date);
    if (d < todayIst) {
      prevDate = d;
      break;
    }
  }
  let pdHigh = -Infinity;
  let pdLow = Infinity;

  for (const b of bars5m) {
    const d = getIstDateStr(b.date);
    if (d === todayIst) {
      const mins = getIstHhmm(b.date);
      if (mins >= 9 * 60 + 15 && mins < 9 * 60 + 30) {
        if (b.high > orHigh) orHigh = b.high;
        if (b.low < orLow) orLow = b.low;
        orCount++;
      }
    } else if (prevDate && d === prevDate) {
      if (b.high > pdHigh) pdHigh = b.high;
      if (b.low < pdLow) pdLow = b.low;
    }
  }

  return {
    orHigh: orCount >= 3 && Number.isFinite(orHigh) ? orHigh : null,
    orLow: orCount >= 3 && Number.isFinite(orLow) ? orLow : null,
    pdHigh: Number.isFinite(pdHigh) ? pdHigh : null,
    pdLow: Number.isFinite(pdLow) ? pdLow : null,
  };
}

function avgPriorVolume(bars: Candle[], idx: number, lookback = 10): number {
  const start = Math.max(0, idx - lookback);
  let sum = 0;
  let n = 0;
  for (let i = start; i < idx; i++) {
    sum += Math.max(0, bars[i].volume || 0);
    n++;
  }
  return n > 0 ? sum / n : 0;
}

export interface TrendPullbackParams {
  adxThreshold?: number;
  minRvol?: number;
  emaPullbackAtrMult?: number;
  minVwapSepAtr?: number;
  maxVwapSepAtr?: number;
}

/**
 * Setup A (5m Futures): Trend Pullback with ADX, EMA15/EMA50 alignment, VWAP side, and real Futures RVOL.
 * Evaluated only on completed 5m bars from 09:30 IST onward.
 */
export function detectTrendPullback(
  bars5m: Candle[],
  todayIst: string,
  params: TrendPullbackParams = {},
): ScalperSignal | null {
  if (bars5m.length < 55) return null;
  const adxThreshold = params.adxThreshold ?? 22;
  const minRvol = params.minRvol ?? 0.9;
  const pullMult = params.emaPullbackAtrMult ?? 0.35;
  const minSep = params.minVwapSepAtr ?? 0.15;
  const maxSep = params.maxVwapSepAtr ?? 2.0;

  const ema15 = calculateEMA(bars5m, 15);
  const ema50 = calculateEMA(bars5m, 50);
  const atr14 = computeWilderAtr(bars5m, 14);
  const adx14 = computeWilderAdx(bars5m, 14);
  const vwap = computeSessionVwap(bars5m, todayIst);

  const i = bars5m.length - 1;
  const cur = bars5m[i];
  const prev = bars5m[i - 1];
  if (!prev || getIstDateStr(cur.date) !== todayIst || getIstDateStr(prev.date) !== todayIst) return null;

  const mins = getIstHhmm(cur.date);
  if (mins < 9 * 60 + 30) return null;

  const e15 = ema15[i];
  const e15Prev3 = ema15[i - 3];
  const e50 = ema50[i];
  const atr = atr14[i];
  const adx = adx14[i];
  const vw = vwap[i];
  if (e15 == null || e15Prev3 == null || e50 == null || atr == null || adx == null || vw == null) return null;
  if (atr <= 0) return null;

  const range = cur.high - cur.low;
  if (range < atr * 0.3) return null;

  const avgVol = avgPriorVolume(bars5m, i, 10);
  if (avgVol <= 0) return null;
  const rvol = cur.volume / avgVol;
  // Require strict trend strength (ADX >= threshold) so chop cannot trigger via an isolated volume spike
  const volOk = adx >= adxThreshold && (rvol >= minRvol || cur.volume > prev.volume);
  if (!volOk) return null;

  const pullBuf = Math.max(2, atr * pullMult);
  const closePos = (cur.close - cur.low) / range;
  const bullVwapSep = e15 - vw;
  const bearVwapSep = vw - e15;

  // Bullish Trend Pullback -> CE
  if (
    e15 > e50 &&
    e15 >= e15Prev3 &&
    bullVwapSep >= atr * minSep &&
    bullVwapSep <= atr * maxSep &&
    cur.close > vw &&
    cur.close > e15 &&
    cur.low <= e15 + pullBuf &&
    cur.close > cur.open &&
    closePos >= 0.6 &&
    cur.high > prev.high
  ) {
    return {
      side: 'CE',
      setup: 'TREND_PULLBACK',
      barTimeMs: cur.date.getTime(),
      reason: `5m Futures Trend Pullback: ADX ${adx.toFixed(1)}, EMA15>${e50.toFixed(1)} & VWAP ${vw.toFixed(1)}, RVOL ${rvol.toFixed(2)}x`,
      futuresPrice: cur.close,
      vwap: vw,
      ema15: e15,
      adx14: adx,
      atr14: atr,
    };
  }

  // Bearish Trend Pullback -> PE
  if (
    e15 < e50 &&
    e15 <= e15Prev3 &&
    bearVwapSep >= atr * minSep &&
    bearVwapSep <= atr * maxSep &&
    cur.close < vw &&
    cur.close < e15 &&
    cur.high >= e15 - pullBuf &&
    cur.close < cur.open &&
    closePos <= 0.4 &&
    cur.low < prev.low
  ) {
    return {
      side: 'PE',
      setup: 'TREND_PULLBACK',
      barTimeMs: cur.date.getTime(),
      reason: `5m Futures Trend Pullback: ADX ${adx.toFixed(1)}, EMA15<${e50.toFixed(1)} & VWAP ${vw.toFixed(1)}, RVOL ${rvol.toFixed(2)}x`,
      futuresPrice: cur.close,
      vwap: vw,
      ema15: e15,
      adx14: adx,
      atr14: atr,
    };
  }

  return null;
}

/**
 * Setup C (5m Futures): EMA15 crossing session VWAP with strong volume & directional close.
 * Catches intraday V-reversals before slow EMA50 catches up.
 */
export function detectEmaVwapXover(
  bars5m: Candle[],
  todayIst: string,
  minRvol = 1.15,
  minAdx = 20,
): ScalperSignal | null {
  if (bars5m.length < 30) return null;
  const ema15 = calculateEMA(bars5m, 15);
  const atr14 = computeWilderAtr(bars5m, 14);
  const adx14 = computeWilderAdx(bars5m, 14);
  const vwap = computeSessionVwap(bars5m, todayIst);

  const i = bars5m.length - 1;
  const cur = bars5m[i];
  const prev = bars5m[i - 1];
  if (!prev || getIstDateStr(cur.date) !== todayIst || getIstDateStr(prev.date) !== todayIst) return null;
  if (getIstHhmm(cur.date) < 9 * 60 + 30) return null;

  const e15 = ema15[i];
  const pe15 = ema15[i - 1];
  const vw = vwap[i];
  const pvw = vwap[i - 1];
  const atr = atr14[i];
  const adx = adx14[i] ?? 0;
  if (e15 == null || pe15 == null || vw == null || pvw == null || atr == null || atr <= 0) return null;
  if (adx < minAdx) return null;

  const range = cur.high - cur.low;
  if (range < atr * 0.35) return null;
  const avgVol = avgPriorVolume(bars5m, i, 10);
  if (avgVol <= 0) return null;
  const rvol = cur.volume / avgVol;
  if (rvol < minRvol) return null;

  const closePos = (cur.close - cur.low) / range;
  if (pe15 <= pvw && e15 > vw && cur.close > vw && cur.close > e15 && cur.close > cur.open && closePos >= 0.65) {
    return {
      side: 'CE',
      setup: 'EMA_VWAP_XOVER',
      barTimeMs: cur.date.getTime(),
      reason: `5m EMA15×VWAP Bullish Cross: VWAP ${vw.toFixed(1)}, RVOL ${rvol.toFixed(2)}x`,
      futuresPrice: cur.close,
      vwap: vw,
      ema15: e15,
      adx14: adx,
      atr14: atr,
    };
  }
  if (pe15 >= pvw && e15 < vw && cur.close < vw && cur.close < e15 && cur.close < cur.open && closePos <= 0.35) {
    return {
      side: 'PE',
      setup: 'EMA_VWAP_XOVER',
      barTimeMs: cur.date.getTime(),
      reason: `5m EMA15×VWAP Bearish Cross: VWAP ${vw.toFixed(1)}, RVOL ${rvol.toFixed(2)}x`,
      futuresPrice: cur.close,
      vwap: vw,
      ema15: e15,
      adx14: adx,
      atr14: atr,
    };
  }
  return null;
}

/**
 * Arms a 5m EMA15×VWAP crossover bar's high (CE) or low (PE) for up to `maxWaitBars` completed
 * 5m bars so a coiled consolidation breakout (e.g., Dec 11 11:40 cross -> 12:15 breakout) fires
 * `XOVER_BREAKOUT` with confirmed follow-through volume.
 */
export function evaluateArmedXoverBreakout(
  bars5m: Candle[],
  todayIst: string,
  currentArmed: ArmedXoverState | null,
  maxWaitBars = 6,
  minRvol = 1.15,
  minAdx = 20,
  maxVwapExtAtr = 1.0,
): { armed: ArmedXoverState | null; signal: ScalperSignal | null } {
  if (bars5m.length < 30) return { armed: currentArmed, signal: null };
  const ema15 = calculateEMA(bars5m, 15);
  const atr14 = computeWilderAtr(bars5m, 14);
  const adx14 = computeWilderAdx(bars5m, 14);
  const vwap = computeSessionVwap(bars5m, todayIst);

  const i = bars5m.length - 1;
  const cur = bars5m[i];
  const prev = bars5m[i - 1];
  if (!prev || getIstDateStr(cur.date) !== todayIst || getIstDateStr(prev.date) !== todayIst) {
    return { armed: null, signal: null };
  }
  if (getIstHhmm(cur.date) < 9 * 60 + 30) return { armed: currentArmed, signal: null };

  const e15 = ema15[i];
  const pe15 = ema15[i - 1];
  const vw = vwap[i];
  const pvw = vwap[i - 1];
  const atr = atr14[i];
  const adx = adx14[i] ?? 0;
  if (e15 == null || pe15 == null || vw == null || pvw == null || atr == null || atr <= 0) {
    return { armed: currentArmed, signal: null };
  }

  let armed = currentArmed;
  const curMs = cur.date.getTime();

  if (armed && curMs > armed.crossBarTimeMs) {
    const nextElapsed = armed.barsElapsed + 1;
    const lostVwap =
      armed.side === 'CE' ? cur.close < vw || e15 < vw : cur.close > vw || e15 > vw;

    if (nextElapsed > maxWaitBars || lostVwap) {
      armed = null;
    } else {
      const range = cur.high - cur.low;
      const avgVol = avgPriorVolume(bars5m, i, 10);
      const rvol = avgVol > 0 ? cur.volume / avgVol : 0;
      const closePos = range > 0 ? (cur.close - cur.low) / range : 0.5;
      const validBar = range >= atr * 0.35 && rvol >= minRvol && adx >= minAdx;

      if (
        validBar &&
        armed.side === 'CE' &&
        e15 - vw <= atr * maxVwapExtAtr &&
        cur.close > armed.level &&
        cur.close > vw &&
        cur.close > e15 &&
        cur.close > cur.open &&
        closePos >= 0.6
      ) {
        return {
          armed: null,
          signal: {
            side: 'CE',
            setup: 'XOVER_BREAKOUT',
            barTimeMs: curMs,
            reason: `5m Armed Xover Breakout > ${armed.level.toFixed(1)} (${nextElapsed} bars coil, RVOL ${rvol.toFixed(2)}x)`,
            futuresPrice: cur.close,
            vwap: vw,
            ema15: e15,
            adx14: adx,
            atr14: atr,
          },
        };
      }

      if (
        validBar &&
        armed.side === 'PE' &&
        vw - e15 <= atr * maxVwapExtAtr &&
        cur.close < armed.level &&
        cur.close < vw &&
        cur.close < e15 &&
        cur.close < cur.open &&
        closePos <= 0.4
      ) {
        return {
          armed: null,
          signal: {
            side: 'PE',
            setup: 'XOVER_BREAKOUT',
            barTimeMs: curMs,
            reason: `5m Armed Xover Breakdown < ${armed.level.toFixed(1)} (${nextElapsed} bars coil, RVOL ${rvol.toFixed(2)}x)`,
            futuresPrice: cur.close,
            vwap: vw,
            ema15: e15,
            adx14: adx,
            atr14: atr,
          },
        };
      }

      return { armed: { ...armed, barsElapsed: nextElapsed }, signal: null };
    }
  } else if (armed && curMs === armed.crossBarTimeMs) {
    return { armed, signal: null };
  }

  // No active armed level (or previous expired/invalidated): check if this bar freshly crossed EMA15×VWAP.
  if (pe15 <= pvw && e15 > vw && cur.close > vw) {
    return {
      armed: { side: 'CE', level: cur.high, crossBarTimeMs: curMs, barsElapsed: 0 },
      signal: null,
    };
  }
  if (pe15 >= pvw && e15 < vw && cur.close < vw) {
    return {
      armed: { side: 'PE', level: cur.low, crossBarTimeMs: curMs, barsElapsed: 0 },
      signal: null,
    };
  }

  return { armed: null, signal: null };
}

export interface TrapReclaimParams {
  sweepAtrMult?: number;
  minRvol?: number;
}

/**
 * Setup B (1m Futures): Liquidity Sweep & Reclaim Trap around Opening Range (ORH/ORL) or Prior Day (PDH/PDL).
 * Looks for a sweep candle within the last 1..3 completed 1m bars, followed by a reclaim close and 3-bar structure shift.
 */
export function detectTrapReclaim(
  bars1m: Candle[],
  bars5m: Candle[],
  todayIst: string,
  params: TrapReclaimParams = {},
): ScalperSignal | null {
  if (bars1m.length < 15 || bars5m.length < 20) return null;
  const sweepMult = params.sweepAtrMult ?? 0.08;
  const minRvol = params.minRvol ?? 1.2;

  const { orHigh, orLow, pdHigh, pdLow } = computeSessionLevels(bars5m, todayIst);
  const atrSeries = computeWilderAtr(bars5m, 14);
  const ema15Series = calculateEMA(bars5m, 15);
  const adxSeries = computeWilderAdx(bars5m, 14);
  const vwapSeries = computeSessionVwap(bars5m, todayIst);

  const atr = atrSeries[bars5m.length - 1];
  const ema15 = ema15Series[bars5m.length - 1];
  const adx = adxSeries[bars5m.length - 1] ?? 0;
  const vwap = vwapSeries[bars5m.length - 1];
  if (atr == null || atr <= 0 || ema15 == null || vwap == null) return null;

  const i = bars1m.length - 1;
  const cur = bars1m[i];
  if (getIstDateStr(cur.date) !== todayIst || getIstHhmm(cur.date) < 9 * 60 + 31) return null;

  const avgVol = avgPriorVolume(bars1m, i, 10);
  if (avgVol <= 0 || cur.volume < avgVol * minRvol) return null;

  const minExcursion = Math.max(2, atr * sweepMult);
  const lowLevels = [orLow, pdLow].filter((x): x is number => x !== null);
  const highLevels = [orHigh, pdHigh].filter((x): x is number => x !== null);

  let bullMatched: string | null = null;
  let bearMatched: string | null = null;

  // Check if a sweep happened 1..3 bars before the current confirmation bar.
  for (let offset = 1; offset <= 3; offset++) {
    const sIdx = i - offset;
    if (sIdx < 3) break;
    const sweepBar = bars1m[sIdx];
    if (getIstDateStr(sweepBar.date) !== todayIst) break;

    if (!bullMatched) {
      for (const lvl of lowLevels) {
        if (sweepBar.low <= lvl - minExcursion && sweepBar.close > lvl) {
          const preHigh = Math.max(bars1m[sIdx - 1].high, bars1m[sIdx - 2].high, bars1m[sIdx - 3].high);
          let invalidated = false;
          for (let k = sIdx + 1; k <= i; k++) {
            if (bars1m[k].low < sweepBar.low) {
              invalidated = true;
              break;
            }
          }
          if (!invalidated && cur.close > preHigh && cur.close > cur.open) {
            bullMatched = `1m Trap Reclaim below ${lvl.toFixed(1)} (sweep ${sweepBar.low.toFixed(1)}, shift > ${preHigh.toFixed(1)}, RVOL ${(cur.volume / avgVol).toFixed(2)}x)`;
            break;
          }
        }
      }
    }

    if (!bearMatched) {
      for (const lvl of highLevels) {
        if (sweepBar.high >= lvl + minExcursion && sweepBar.close < lvl) {
          const preLow = Math.min(bars1m[sIdx - 1].low, bars1m[sIdx - 2].low, bars1m[sIdx - 3].low);
          let invalidated = false;
          for (let k = sIdx + 1; k <= i; k++) {
            if (bars1m[k].high > sweepBar.high) {
              invalidated = true;
              break;
            }
          }
          if (!invalidated && cur.close < preLow && cur.close < cur.open) {
            bearMatched = `1m Trap Reclaim above ${lvl.toFixed(1)} (sweep ${sweepBar.high.toFixed(1)}, shift < ${preLow.toFixed(1)}, RVOL ${(cur.volume / avgVol).toFixed(2)}x)`;
            break;
          }
        }
      }
    }
  }

  // Never pick with hindsight if both directions triggered simultaneously.
  if (bullMatched && bearMatched) return null;
  if (bullMatched) {
    return {
      side: 'CE',
      setup: 'TRAP_RECLAIM',
      barTimeMs: cur.date.getTime(),
      reason: bullMatched,
      futuresPrice: cur.close,
      vwap,
      ema15,
      adx14: adx,
      atr14: atr,
    };
  }
  if (bearMatched) {
    return {
      side: 'PE',
      setup: 'TRAP_RECLAIM',
      barTimeMs: cur.date.getTime(),
      reason: bearMatched,
      futuresPrice: cur.close,
      vwap,
      ema15,
      adx14: adx,
      atr14: atr,
    };
  }
  return null;
}

export interface ChainGateParams {
  strikeStep: number;
  maxStraddleCrushPct?: number;
  nowMs?: number;
  staleQuoteMs?: number;
}

/**
 * Layer 2: Live Kite Option-Chain Confirmation (ATM ± 2 strikes OI delta + writer wall + ATM straddle expansion).
 */
export function evaluateOptionChainGate(
  side: 'CE' | 'PE',
  spotPrice: number,
  chainQuotes: ChainStrikeQuote[],
  prevAtmStraddle: number | null,
  params: ChainGateParams,
): ChainGateResult {
  const step = params.strikeStep;
  const atm = Math.round(spotPrice / step) * step;
  const maxCrush = params.maxStraddleCrushPct ?? -2.5;
  const now = params.nowMs ?? Date.now();
  const staleMs = params.staleQuoteMs ?? 5000;

  const band = chainQuotes.filter(
    (q) => Math.abs(q.strike - atm) <= step * 2 && now - q.receivedAt <= staleMs && q.oi !== null && q.baselineOi !== null,
  );
  if (band.length < 4) {
    return {
      passed: false,
      reason: `CHAIN_INCOMPLETE: only ${band.length} fresh ATM±2 option quotes with baseline OI`,
      ceDeltaOiSum: 0,
      peDeltaOiSum: 0,
      nearLegDeltaOi: null,
      atmStraddle: null,
      straddleChangePct: null,
    };
  }

  let ceDeltaOiSum = 0;
  let peDeltaOiSum = 0;
  let maxCeOi = -1;
  let maxCeStrike = -1;
  let maxPeOi = -1;
  let maxPeStrike = -1;

  for (const q of band) {
    const dOi = (q.oi ?? 0) - (q.baselineOi ?? 0);
    if (q.optionType === 'CE') {
      ceDeltaOiSum += dOi;
      if ((q.oi ?? 0) > maxCeOi) {
        maxCeOi = q.oi ?? 0;
        maxCeStrike = q.strike;
      }
    } else {
      peDeltaOiSum += dOi;
      if ((q.oi ?? 0) > maxPeOi) {
        maxPeOi = q.oi ?? 0;
        maxPeStrike = q.strike;
      }
    }
  }

  const atmCe = band.find((q) => q.strike === atm && q.optionType === 'CE');
  const atmPe = band.find((q) => q.strike === atm && q.optionType === 'PE');
  const atmStraddle = atmCe && atmPe && atmCe.ltp > 0 && atmPe.ltp > 0 ? Number((atmCe.ltp + atmPe.ltp).toFixed(2)) : null;
  const straddleChangePct =
    atmStraddle !== null && prevAtmStraddle !== null && prevAtmStraddle > 0
      ? Number((((atmStraddle - prevAtmStraddle) / prevAtmStraddle) * 100).toFixed(2))
      : null;

  if (straddleChangePct !== null && straddleChangePct <= maxCrush) {
    return {
      passed: false,
      reason: `STRADDLE_CRUSH: ATM straddle dropped ${straddleChangePct}% (<= ${maxCrush}%) — IV/theta contraction`,
      ceDeltaOiSum,
      peDeltaOiSum,
      nearLegDeltaOi: null,
      atmStraddle,
      straddleChangePct,
    };
  }

  if (side === 'CE') {
    const overheadCe = band.find((q) => q.optionType === 'CE' && q.strike >= spotPrice && q.strike <= atm + step);
    const nearCeDelta = overheadCe ? (overheadCe.oi ?? 0) - (overheadCe.baselineOi ?? 0) : null;

    // Fresh Call Wall right overhead: highest CE OI in band and adding > 2x puts -> don't buy into resistance.
    if (
      overheadCe &&
      overheadCe.strike === maxCeStrike &&
      nearCeDelta !== null &&
      nearCeDelta > 0 &&
      nearCeDelta > Math.max(1, peDeltaOiSum) * 2
    ) {
      return {
        passed: false,
        reason: `CE_OVERHEAD_WALL: strike ${overheadCe.strike}CE added +${nearCeDelta} OI vs PE ΔOI ${peDeltaOiSum}`,
        ceDeltaOiSum,
        peDeltaOiSum,
        nearLegDeltaOi: nearCeDelta,
        atmStraddle,
        straddleChangePct,
      };
    }

    const writersConfirm = peDeltaOiSum > ceDeltaOiSum || (nearCeDelta !== null && nearCeDelta < 0);
    if (!writersConfirm) {
      return {
        passed: false,
        reason: `CHAIN_NO_CONFIRMATION: CE ΔOI (${ceDeltaOiSum}) >= PE ΔOI (${peDeltaOiSum}) and near CE not unwinding`,
        ceDeltaOiSum,
        peDeltaOiSum,
        nearLegDeltaOi: nearCeDelta,
        atmStraddle,
        straddleChangePct,
      };
    }

    return {
      passed: true,
      reason: `Chain OK (CE): PE ΔOI ${peDeltaOiSum >= 0 ? '+' : ''}${peDeltaOiSum} vs CE ΔOI ${ceDeltaOiSum >= 0 ? '+' : ''}${ceDeltaOiSum}`,
      ceDeltaOiSum,
      peDeltaOiSum,
      nearLegDeltaOi: nearCeDelta,
      atmStraddle,
      straddleChangePct,
    };
  }

  // PE side (mirror)
  const underfootPe = band.find((q) => q.optionType === 'PE' && q.strike <= spotPrice && q.strike >= atm - step);
  const nearPeDelta = underfootPe ? (underfootPe.oi ?? 0) - (underfootPe.baselineOi ?? 0) : null;

  if (
    underfootPe &&
    underfootPe.strike === maxPeStrike &&
    nearPeDelta !== null &&
    nearPeDelta > 0 &&
    nearPeDelta > Math.max(1, ceDeltaOiSum) * 2
  ) {
    return {
      passed: false,
      reason: `PE_SUPPORT_WALL: strike ${underfootPe.strike}PE added +${nearPeDelta} OI vs CE ΔOI ${ceDeltaOiSum}`,
      ceDeltaOiSum,
      peDeltaOiSum,
      nearLegDeltaOi: nearPeDelta,
      atmStraddle,
      straddleChangePct,
    };
  }

  const writersConfirm = ceDeltaOiSum > peDeltaOiSum || (nearPeDelta !== null && nearPeDelta < 0);
  if (!writersConfirm) {
    return {
      passed: false,
      reason: `CHAIN_NO_CONFIRMATION: PE ΔOI (${peDeltaOiSum}) >= CE ΔOI (${ceDeltaOiSum}) and near PE not unwinding`,
      ceDeltaOiSum,
      peDeltaOiSum,
      nearLegDeltaOi: nearPeDelta,
      atmStraddle,
      straddleChangePct,
    };
  }

  return {
    passed: true,
    reason: `Chain OK (PE): CE ΔOI ${ceDeltaOiSum >= 0 ? '+' : ''}${ceDeltaOiSum} vs PE ΔOI ${peDeltaOiSum >= 0 ? '+' : ''}${peDeltaOiSum}`,
    ceDeltaOiSum,
    peDeltaOiSum,
    nearLegDeltaOi: nearPeDelta,
    atmStraddle,
    straddleChangePct,
  };
}

export interface ExecutionGateParams {
  orderQty: number;
  maxSpreadPts: number;
  minImb5?: number;
  minPremium?: number;
  maxPremium?: number;
  staleQuoteMs?: number;
  nowMs?: number;
}

/**
 * Layer 3: 5-Level Option Depth & Quote Freshness Execution Gate before placing an entry order.
 */
export function evaluateOptionExecutionGate(
  quote: ChainStrikeQuote | null | undefined,
  params: ExecutionGateParams,
): ExecutionGateResult {
  const now = params.nowMs ?? Date.now();
  const staleMs = params.staleQuoteMs ?? 5000;
  const minImb5 = params.minImb5 ?? -0.6;

  if (!quote || quote.ltp <= 0) {
    return { passed: false, reason: 'NO_OPTION_QUOTE: option quote unavailable', entryRefPrice: 0, spread: null, askDepth3Qty: 0, imb5: null };
  }
  if (now - quote.receivedAt > staleMs) {
    return {
      passed: false,
      reason: `STALE_OPTION_QUOTE: age ${now - quote.receivedAt}ms > ${staleMs}ms`,
      entryRefPrice: quote.ltp,
      spread: quote.spread,
      askDepth3Qty: quote.askDepth3Qty,
      imb5: quote.imb5,
    };
  }

  const ref = quote.bestAsk && quote.bestAsk > 0 ? quote.bestAsk : quote.ltp;
  if (params.minPremium && params.minPremium > 0 && ref < params.minPremium) {
    return { passed: false, reason: `PREMIUM_TOO_LOW: ₹${ref} < ₹${params.minPremium}`, entryRefPrice: ref, spread: quote.spread, askDepth3Qty: quote.askDepth3Qty, imb5: quote.imb5 };
  }
  if (params.maxPremium && params.maxPremium > 0 && ref > params.maxPremium) {
    return { passed: false, reason: `PREMIUM_TOO_HIGH: ₹${ref} > ₹${params.maxPremium}`, entryRefPrice: ref, spread: quote.spread, askDepth3Qty: quote.askDepth3Qty, imb5: quote.imb5 };
  }
  if (quote.bestBid == null || quote.bestAsk == null || quote.spread == null) {
    return { passed: false, reason: 'NO_DEPTH: missing 5-level bid/ask depth', entryRefPrice: ref, spread: null, askDepth3Qty: quote.askDepth3Qty, imb5: quote.imb5 };
  }
  if (quote.spread > params.maxSpreadPts) {
    return {
      passed: false,
      reason: `WIDE_SPREAD: ${quote.spread.toFixed(2)} pts > max ${params.maxSpreadPts.toFixed(2)} pts`,
      entryRefPrice: ref,
      spread: quote.spread,
      askDepth3Qty: quote.askDepth3Qty,
      imb5: quote.imb5,
    };
  }
  if (quote.askDepth3Qty < params.orderQty) {
    return {
      passed: false,
      reason: `THIN_BOOK: top-3 ask qty ${quote.askDepth3Qty} < order qty ${params.orderQty}`,
      entryRefPrice: ref,
      spread: quote.spread,
      askDepth3Qty: quote.askDepth3Qty,
      imb5: quote.imb5,
    };
  }
  if (quote.imb5 !== null && quote.imb5 < minImb5) {
    return {
      passed: false,
      reason: `HEAVY_ASK_WALL: 5-level imbalance ${quote.imb5.toFixed(2)} < ${minImb5.toFixed(2)}`,
      entryRefPrice: ref,
      spread: quote.spread,
      askDepth3Qty: quote.askDepth3Qty,
      imb5: quote.imb5,
    };
  }

  return {
    passed: true,
    reason: `Depth OK: spread ${quote.spread.toFixed(2)} pts, top-3 ask ${quote.askDepth3Qty}, imb5 ${quote.imb5 !== null ? quote.imb5.toFixed(2) : 'n/a'}`,
    entryRefPrice: ref,
    spread: quote.spread,
    askDepth3Qty: quote.askDepth3Qty,
    imb5: quote.imb5,
  };
}

export interface MarketSrLevels {
  orHigh: number | null;
  orLow: number | null;
  pdHigh: number | null;
  pdLow: number | null;
  maxCeOiStrike: number | null;
  maxPeOiStrike: number | null;
}

export interface SrRoomGateResult {
  passed: boolean;
  reason: string;
  nearestTargetLevel: number | null;
  nearestTargetLabel: string | null;
  nearestTargetSource: 'FUT' | 'SPOT' | null;
  roomPts: number | null;
}

/** Finds the highest-OI Call strike above spot and highest-OI Put strike below spot in the watched chain. */
export function extractChainOiWalls(
  chainQuotes: ChainStrikeQuote[],
  spotPrice: number,
  nowMs = Date.now(),
  staleQuoteMs = 5000,
): { maxCeOiStrike: number | null; maxPeOiStrike: number | null } {
  let maxCeOi = -1;
  let maxCeOiStrike: number | null = null;
  let maxPeOi = -1;
  let maxPeOiStrike: number | null = null;

  for (const q of chainQuotes) {
    if (q.oi === null || q.oi <= 0 || nowMs - q.receivedAt > staleQuoteMs) continue;
    if (q.optionType === 'CE' && q.strike > spotPrice && q.oi > maxCeOi) {
      maxCeOi = q.oi;
      maxCeOiStrike = q.strike;
    } else if (q.optionType === 'PE' && q.strike < spotPrice && q.oi > maxPeOi) {
      maxPeOi = q.oi;
      maxPeOiStrike = q.strike;
    }
  }
  return { maxCeOiStrike, maxPeOiStrike };
}

/**
 * Layer 4 (Pre-entry S/R Room Check): Ensures the trade is not entering right under a nearby Futures S/R level
 * (PDH/ORH/PDL/ORL) or an Option-Chain OI wall (max CE/PE OI strike), comparing each in its own price space
 * (Futures vs Spot) so basis does not distort distances.
 */
export function evaluateSrRoomGate(
  side: 'CE' | 'PE',
  futuresPrice: number,
  spotPrice: number,
  levels: MarketSrLevels,
  minRoomPts: number,
): SrRoomGateResult {
  interface Candidate {
    label: string;
    level: number;
    dist: number;
    source: 'FUT' | 'SPOT';
  }
  const ahead: Candidate[] = [];

  if (side === 'CE') {
    if (levels.orHigh !== null && levels.orHigh > futuresPrice) {
      ahead.push({ label: 'ORH', level: levels.orHigh, dist: levels.orHigh - futuresPrice, source: 'FUT' });
    }
    if (levels.pdHigh !== null && levels.pdHigh > futuresPrice) {
      ahead.push({ label: 'PDH', level: levels.pdHigh, dist: levels.pdHigh - futuresPrice, source: 'FUT' });
    }
    if (levels.maxCeOiStrike !== null && levels.maxCeOiStrike > spotPrice) {
      ahead.push({ label: 'CE_WALL', level: levels.maxCeOiStrike, dist: levels.maxCeOiStrike - spotPrice, source: 'SPOT' });
    }
  } else {
    if (levels.orLow !== null && levels.orLow < futuresPrice) {
      ahead.push({ label: 'ORL', level: levels.orLow, dist: futuresPrice - levels.orLow, source: 'FUT' });
    }
    if (levels.pdLow !== null && levels.pdLow < futuresPrice) {
      ahead.push({ label: 'PDL', level: levels.pdLow, dist: futuresPrice - levels.pdLow, source: 'FUT' });
    }
    if (levels.maxPeOiStrike !== null && levels.maxPeOiStrike < spotPrice) {
      ahead.push({ label: 'PE_WALL', level: levels.maxPeOiStrike, dist: spotPrice - levels.maxPeOiStrike, source: 'SPOT' });
    }
  }

  if (ahead.length === 0) {
    return {
      passed: true,
      reason: 'S/R OK: open sky ahead (no overhead/underfoot PD/OR/OI-wall ceiling)',
      nearestTargetLevel: null,
      nearestTargetLabel: null,
      nearestTargetSource: null,
      roomPts: null,
    };
  }

  ahead.sort((a, b) => a.dist - b.dist);
  const nearest = ahead[0];
  if (nearest.dist < minRoomPts) {
    return {
      passed: false,
      reason: `SR_NO_ROOM: ${nearest.label} @ ${nearest.level.toFixed(1)} is only ${nearest.dist.toFixed(1)} pts ahead (< ${minRoomPts.toFixed(1)} pts)`,
      nearestTargetLevel: nearest.level,
      nearestTargetLabel: nearest.label,
      nearestTargetSource: nearest.source,
      roomPts: Number(nearest.dist.toFixed(2)),
    };
  }

  return {
    passed: true,
    reason: `S/R OK: ${nearest.dist.toFixed(1)} pts room to ${nearest.label} @ ${nearest.level.toFixed(1)}`,
    nearestTargetLevel: nearest.level,
    nearestTargetLabel: nearest.label,
    nearestTargetSource: nearest.source,
    roomPts: Number(nearest.dist.toFixed(2)),
  };
}

/**
 * 5m Trend-Runner exit signal: triggers once an option position is safely in profit (`rNow >= 0.35`)
 * and a completed 5m Futures candle closes back across EMA(15), OR immediately if a 5m candle
 * closes across both EMA(15) and Session VWAP (structural trend invalidation).
 */
export function shouldExitOn5mEma(
  side: 'CE' | 'PE',
  bars5m: Candle[],
  todayIst: string,
  rNow: number,
  entryBarTimeMs: number | null = null,
  unconditionalCross = false,
): { exit: boolean; reason: string | null } {
  if (bars5m.length < 20) return { exit: false, reason: null };
  const cur = bars5m[bars5m.length - 1];
  if (getIstDateStr(cur.date) !== todayIst) return { exit: false, reason: null };
  if (entryBarTimeMs !== null && cur.date.getTime() <= entryBarTimeMs) {
    return { exit: false, reason: null };
  }

  const ema15 = calculateEMA(bars5m, 15);
  const vwap = computeSessionVwap(bars5m, todayIst);
  const e15 = ema15[bars5m.length - 1];
  const vw = vwap[bars5m.length - 1];
  if (e15 == null || vw == null) return { exit: false, reason: null };

  const crossedEma = side === 'CE' ? cur.close < e15 : cur.close > e15;
  if (!crossedEma) return { exit: false, reason: null };

  const crossedVwap = side === 'CE' ? cur.close < vw : cur.close > vw;
  if (unconditionalCross || rNow >= 0.35 || crossedVwap) {
    return {
      exit: true,
      reason: `5m Close ${cur.close.toFixed(1)} crossed EMA15 ${e15.toFixed(1)}${crossedVwap ? ` & VWAP ${vw.toFixed(1)}` : ''}`,
    };
  }
  return { exit: false, reason: null };
}

/**
 * Checks if underlying price has tagged the pre-identified market S/R target while in profit:
 * - If option gain >= 1.1R -> exit at market right at S/R.
 * - If 0.7R <= option gain < 1.1R -> tighten option SL to lock +0.55R against S/R rejection.
 */
export function evaluateSrTargetAction(
  side: 'CE' | 'PE',
  underlyingPrice: number,
  srTargetLevel: number | null,
  touchBufferPts: number,
  rNow: number,
): 'EXIT_AT_SR' | 'TIGHTEN_AT_SR' | 'NONE' {
  if (srTargetLevel === null || underlyingPrice <= 0 || rNow < 0.7) return 'NONE';
  const touched = side === 'CE' ? underlyingPrice >= srTargetLevel - touchBufferPts : underlyingPrice <= srTargetLevel + touchBufferPts;
  if (!touched) return 'NONE';
  return rNow >= 1.1 ? 'EXIT_AT_SR' : 'TIGHTEN_AT_SR';
}

export interface DynamicOptionSlResult {
  passed: boolean;
  slPts: number;
  targetPts: number;
  slRupees: number;
  reason: string;
}

/**
 * Computes a volatility-scaled option SL from Futures 5m ATR(14) (calibrated against live NIFTY/SENSEX
 * 2-bar option pullback distributions: ~0.65 * Futures ATR14_5m), enforcing `stopLossRs` as a hard ceiling.
 * If 1 lot requires wider SL than `stopLossRs` allows, returns `passed: false` (SL_TOO_WIDE) rather than
 * placing a tight fake stop that gets clipped by normal noise.
 */
export function computeDynamicOptionSl(
  specId: 'NIFTY' | 'SENSEX',
  futAtr14_5m: number,
  qty: number,
  stopLossRs: number,
  tickSize: number,
  riskRewardRatio = 1.5,
): DynamicOptionSlResult {
  const floorPts = specId === 'SENSEX' ? 40 : 10;
  const atrMult = specId === 'SENSEX' ? 0.62 : 0.5;
  const maxAllowedPts = stopLossRs / Math.max(1, qty);
  const rawAtrPts = Math.max(floorPts, futAtr14_5m * atrMult);
  const slPts = Math.ceil(rawAtrPts / tickSize) * tickSize;
  const slRupees = slPts * qty;
  const targetPts = Math.ceil((slPts * riskRewardRatio) / tickSize) * tickSize;

  if (slPts > maxAllowedPts + tickSize) {
    return {
      passed: false,
      slPts: Number(slPts.toFixed(2)),
      targetPts: Number(targetPts.toFixed(2)),
      slRupees: Number(slRupees.toFixed(2)),
      reason: `SL_TOO_WIDE: volatility needs ${slPts.toFixed(1)} pts (₹${slRupees.toFixed(0)}) > max loss budget ₹${stopLossRs} (${maxAllowedPts.toFixed(1)} pts)`,
    };
  }

  return {
    passed: true,
    slPts: Number(slPts.toFixed(2)),
    targetPts: Number(targetPts.toFixed(2)),
    slRupees: Number(slRupees.toFixed(2)),
    reason: `Dynamic SL: ${slPts.toFixed(1)} pts (₹${slRupees.toFixed(0)}, ${atrMult}×ATR ${futAtr14_5m.toFixed(1)}) | Target: ${targetPts.toFixed(1)} pts (${riskRewardRatio}R)`,
  };
}
