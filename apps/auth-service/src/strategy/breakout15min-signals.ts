import { calculateEMA, Candle, filterClosedCandles, getIstDateStr, getIstHhmm } from './emavwap-signals';
import { computeSessionVwap, computeWilderAdx, computeWilderAtr } from './option-scalper-signals';
import { roundToInstrumentTick } from './smart-stock-picker';

export { Candle, filterClosedCandles, getIstDateStr, getIstHhmm };

export interface OpeningRange {
  high: number;
  low: number;
  mid: number;
  range: number;
}

export interface CprData {
  pivot: number;
  bc: number;
  tc: number;
  width: number;
  widthPct: number;
  topCpr: number;
  bottomCpr: number;
  r1: number;
  s1: number;
  r2: number;
  s2: number;
  isNarrow: boolean;
  isWide: boolean;
}

export interface BreakoutSignal {
  side: 'BUY' | 'SELL';
  setup: 'ORB_2BAR' | 'ORB_BREAKOUT' | 'TRAP_RECLAIM';
  barTimeMs: number;
  entryPrice: number;
  slPrice: number;
  riskPts: number;
  atr14: number;
  adx14: number;
  emaTrailing: number | null;
  vwap: number | null;
  reason: string;
}

export interface BreakoutIndicators {
  atr14: (number | null)[];
  adx14: (number | null)[];
  ema15: (number | null)[];
  ema50: (number | null)[];
  emaTrailing: (number | null)[];
  rsi14: (number | null)[];
  vwap: (number | null)[];
}

export interface DetectBreakoutParams {
  candles: Candle[];
  todayIst: string;
  openingRange: OpeningRange;
  dailyAtr: number | null;
  cpr: CprData | null;
  isIndex: boolean;
  trailingEmaPeriod?: number;
  enableOrb?: boolean;
  enableTrapReversal?: boolean;
  enableRetestConfirmation?: boolean;
  enableVwapFilter?: boolean;
  enableRsiFilter?: boolean;
  enableCprFilter?: boolean;
  enableCprSupportResistance?: boolean;
  enableVolumeFilter?: boolean;
  minRvol?: number;
  adxMinTrend?: number;
  adxMaxTrap?: number;
  maxOrAtrRatio?: number;
  maxOpeningRangePts?: number;
  trapSlBufferPts?: number;
  orbCutoffHhmm?: number;
  trapCutoffHhmm?: number;
  deadZoneStartHhmm?: number | null;
  deadZoneEndHhmm?: number | null;
}

/**
 * Computes the 09:15–09:30 IST opening range from intraday candles (1m/3m/5m or 15m).
 * Uses strictly today's bars with `09:15 <= hhmm < 09:30`.
 */
export function computeOpeningRange(candles: Candle[], todayIst: string, barMinutes = 5): OpeningRange | null {
  const orBars = candles.filter((c) => {
    if (getIstDateStr(c.date) !== todayIst) return false;
    const m = getIstHhmm(c.date);
    return m >= 9 * 60 + 15 && m < 9 * 60 + 30;
  });
  const expectedBars = barMinutes === 15 ? 1 : barMinutes === 5 ? 3 : barMinutes === 3 ? 5 : 15;
  if (orBars.length === 0 || (orBars.length < expectedBars && barMinutes <= 5)) {
    // Allow partial match only if we already passed 09:30 on sparse feeds; caller guards hhmm >= 9:30
    if (orBars.length === 0) return null;
  }
  let high = -Infinity;
  let low = Infinity;
  for (const b of orBars) {
    if (b.high > high) high = b.high;
    if (b.low < low) low = b.low;
  }
  if (!Number.isFinite(high) || !Number.isFinite(low) || high <= low) return null;
  return { high, low, mid: (high + low) / 2, range: high - low };
}

/** Computes 14-session Daily ATR from prior days' intraday candles (excludes today). */
export function computeDailyAtrFromBars(candles: Candle[], todayIst: string, sessions = 14): number | null {
  const byDay = new Map<string, { hi: number; lo: number; cl: number }>();
  for (const c of candles) {
    const d = getIstDateStr(c.date);
    if (d >= todayIst) continue;
    const cur = byDay.get(d);
    if (!cur) byDay.set(d, { hi: c.high, lo: c.low, cl: c.close });
    else {
      if (c.high > cur.hi) cur.hi = c.high;
      if (c.low < cur.lo) cur.lo = c.low;
      cur.cl = c.close;
    }
  }
  const days = Array.from(byDay.keys()).sort();
  if (days.length < 2) return null;
  const start = Math.max(1, days.length - sessions);
  let sum = 0;
  let n = 0;
  for (let i = start; i < days.length; i++) {
    const cur = byDay.get(days[i])!;
    const prev = byDay.get(days[i - 1])!;
    sum += Math.max(cur.hi - cur.lo, Math.abs(cur.hi - prev.cl), Math.abs(cur.lo - prev.cl));
    n++;
  }
  return n > 0 ? sum / n : null;
}

/** Computes CPR pivot levels from previous session OHLC. */
export function computeCprLevels(
  prevDay: { high: number; low: number; close: number } | Candle[] | null,
  narrowPct = 0.18,
): CprData | null {
  if (!prevDay) return null;
  let high = 0;
  let low = 0;
  let close = 0;
  if (Array.isArray(prevDay)) {
    if (prevDay.length === 0) return null;
    high = Math.max(...prevDay.map((c) => c.high));
    low = Math.min(...prevDay.map((c) => c.low));
    close = prevDay[prevDay.length - 1].close;
  } else {
    high = prevDay.high;
    low = prevDay.low;
    close = prevDay.close;
  }
  if (!(high > 0) || !(low > 0) || !(close > 0)) return null;

  const pivot = (high + low + close) / 3;
  const bc = (high + low) / 2;
  const tc = 2 * pivot - bc;
  const width = Math.abs(tc - bc);
  const widthPct = (width / pivot) * 100;
  return {
    pivot,
    bc,
    tc,
    width,
    widthPct,
    topCpr: Math.max(tc, bc),
    bottomCpr: Math.min(tc, bc),
    r1: 2 * pivot - low,
    s1: 2 * pivot - high,
    r2: pivot + (high - low),
    s2: pivot - (high - low),
    isNarrow: widthPct <= narrowPct,
    isWide: widthPct > Math.max(narrowPct + 0.04, 0.22),
  };
}

/** Computes Wilder RSI(period) aligned with `candles`. */
export function computeWilderRsi(candles: Candle[], period = 14): (number | null)[] {
  const rsi: (number | null)[] = new Array(candles.length).fill(null);
  if (candles.length <= period || period < 2) return rsi;

  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  rsi[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < candles.length; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    avgGain = (avgGain * (period - 1) + (diff > 0 ? diff : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (diff < 0 ? -diff : 0)) / period;
    rsi[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return rsi;
}

/** Computes all technical indicators needed by Breakout 15m evaluation. */
export function computeBreakoutIndicators(
  candles: Candle[],
  todayIst: string,
  trailingEmaPeriod = 15,
): BreakoutIndicators {
  return {
    atr14: computeWilderAtr(candles, 14),
    adx14: computeWilderAdx(candles, 14),
    ema15: calculateEMA(candles, 15),
    ema50: calculateEMA(candles, 50),
    emaTrailing: calculateEMA(candles, trailingEmaPeriod),
    rsi14: computeWilderRsi(candles, 14),
    vwap: computeSessionVwap(candles, todayIst),
  };
}

/** Price-proportional underlying risk bounds (avoids noise stops smaller than friction and runaway wide stops). */
export function underlyingRiskBounds(price: number, isIndex: boolean): { minRisk: number; maxRisk: number } {
  if (isIndex) {
    // ~0.11% min (~28 pts NIFTY, ~90 pts SENSEX), ~0.42% max (~105 pts NIFTY, ~340 pts SENSEX)
    return {
      minRisk: Math.max(15, price * 0.0011),
      maxRisk: Math.max(45, price * 0.0042),
    };
  }
  return {
    minRisk: Math.max(0.5, price * 0.003),
    maxRisk: Math.max(2.0, price * 0.015),
  };
}

/**
 * Evaluates the latest completed bar for either:
 *  - Mode A (Trend Continuation): 2-bar confirmed ORB breakout on narrow/normal OR with ADX + EMA15/EMA50 alignment
 *  - Mode B (Liquidity Trap Reversal): 1-3 bar sweep beyond ORH/ORL + reclaim + 2-bar structure shift when ADX <= adxMaxTrap
 */
export function detectBreakout15MinSignal(params: DetectBreakoutParams): BreakoutSignal | null {
  const { candles, todayIst, openingRange, dailyAtr, cpr, isIndex } = params;
  if (candles.length < 20) return null;

  const i = candles.length - 1;
  const cur = candles[i];
  const prev = candles[i - 1];
  const prev2 = candles[i - 2];
  if (!prev || !prev2 || getIstDateStr(cur.date) !== todayIst || getIstDateStr(prev.date) !== todayIst) return null;

  const hhmm = getIstHhmm(cur.date);
  if (hhmm < 9 * 60 + 30) return null;

  if (params.deadZoneStartHhmm != null && params.deadZoneEndHhmm != null) {
    if (hhmm >= params.deadZoneStartHhmm && hhmm < params.deadZoneEndHhmm) return null;
  }

  const ind = computeBreakoutIndicators(candles, todayIst, params.trailingEmaPeriod ?? 15);
  const atr = ind.atr14[i] ?? openingRange.range * 0.3;
  const adx = ind.adx14[i] ?? 20;
  const e15 = ind.ema15[i];
  const e50 = ind.ema50[i];
  const eTrail = ind.emaTrailing[i];
  const vw = ind.vwap[i];
  const rsi = ind.rsi14[i];
  if (atr <= 0) return null;

  const { minRisk, maxRisk } = underlyingRiskBounds(cur.close, isIndex);
  const buf = Math.max(2, cur.close * 0.00012);

  // 1) Mode A: 15m Opening Range Trend Continuation (09:30 .. orbCutoffHhmm)
  const orbCutoff = params.orbCutoffHhmm ?? 12 * 60;
  const maxOrAtr = params.maxOrAtrRatio ?? 0.55;
  const orExhaustedByAtr = dailyAtr !== null && dailyAtr > 0 && openingRange.range / dailyAtr > maxOrAtr;
  const orExhaustedByPts = params.maxOpeningRangePts !== undefined && openingRange.range > params.maxOpeningRangePts;
  const cprAllowsOrb =
    params.enableCprFilter === false || !cpr || !cpr.isWide;

  if (params.enableOrb !== false && hhmm < orbCutoff && !orExhaustedByAtr && !orExhaustedByPts && cprAllowsOrb) {
    const adxMin = params.adxMinTrend ?? 22;
    const requireTwoBar = params.enableRetestConfirmation !== false;
    const vwapOkL = params.enableVwapFilter === false || vw === null || cur.close > vw;
    const vwapOkS = params.enableVwapFilter === false || vw === null || cur.close < vw;
    const emaOkL = e15 === null || e50 === null || e15 > e50;
    const emaOkS = e15 === null || e50 === null || e15 < e50;
    const rsiOkL = params.enableRsiFilter === false || rsi === null || rsi >= 52;
    const rsiOkS = params.enableRsiFilter === false || rsi === null || rsi <= 48;

    let volOk = true;
    if (params.enableVolumeFilter && cur.volume > 0) {
      let vSum = 0;
      let vCnt = 0;
      for (let j = Math.max(0, i - 10); j < i; j++) {
        if (candles[j].volume > 0) {
          vSum += candles[j].volume;
          vCnt++;
        }
      }
      if (vCnt >= 3) volOk = cur.volume >= (vSum / vCnt) * (params.minRvol ?? 1.1);
    }

    const hurdlePct = 0.0012; // 0.12% overhead/underfoot CPR hurdle check
    const nearCprRes =
      params.enableCprSupportResistance !== false &&
      cpr !== null &&
      ((cpr.pivot > cur.close && (cpr.pivot - cur.close) / cur.close < hurdlePct) ||
        (cpr.topCpr > cur.close && (cpr.topCpr - cur.close) / cur.close < hurdlePct));
    const nearCprSup =
      params.enableCprSupportResistance !== false &&
      cpr !== null &&
      ((cur.close > cpr.pivot && (cur.close - cpr.pivot) / cur.close < hurdlePct) ||
        (cur.close > cpr.bottomCpr && (cur.close - cpr.bottomCpr) / cur.close < hurdlePct));

    if (adx >= adxMin && volOk) {
      const twoBarLong = prev2.close <= openingRange.high && prev.close > openingRange.high && cur.close > prev.high && cur.close > cur.open;
      const oneBarLong =
        !requireTwoBar &&
        prev.close <= openingRange.high &&
        cur.close > openingRange.high + atr * 0.1 &&
        cur.close > cur.open &&
        Math.abs(cur.close - cur.open) / Math.max(0.01, cur.high - cur.low) >= 0.45;

      if ((twoBarLong || oneBarLong) && emaOkL && vwapOkL && rsiOkL && !nearCprRes) {
        const risk = cur.close - openingRange.mid;
        if (risk >= minRisk && risk <= maxRisk) {
          return {
            side: 'BUY',
            setup: twoBarLong ? 'ORB_2BAR' : 'ORB_BREAKOUT',
            barTimeMs: cur.date.getTime(),
            entryPrice: cur.close,
            slPrice: openingRange.mid,
            riskPts: risk,
            atr14: atr,
            adx14: adx,
            emaTrailing: eTrail,
            vwap: vw,
            reason: `${twoBarLong ? '2-Bar Confirmed' : 'Confirmed'} ORB Long > ₹${openingRange.high.toFixed(1)} (ADX ${adx.toFixed(1)}, SL OR-Mid ₹${openingRange.mid.toFixed(1)})`,
          };
        }
      }

      const twoBarShort = prev2.close >= openingRange.low && prev.close < openingRange.low && cur.close < prev.low && cur.close < cur.open;
      const oneBarShort =
        !requireTwoBar &&
        prev.close >= openingRange.low &&
        cur.close < openingRange.low - atr * 0.1 &&
        cur.close < cur.open &&
        Math.abs(cur.close - cur.open) / Math.max(0.01, cur.high - cur.low) >= 0.45;

      if ((twoBarShort || oneBarShort) && emaOkS && vwapOkS && rsiOkS && !nearCprSup) {
        const risk = openingRange.mid - cur.close;
        if (risk >= minRisk && risk <= maxRisk) {
          return {
            side: 'SELL',
            setup: twoBarShort ? 'ORB_2BAR' : 'ORB_BREAKOUT',
            barTimeMs: cur.date.getTime(),
            entryPrice: cur.close,
            slPrice: openingRange.mid,
            riskPts: risk,
            atr14: atr,
            adx14: adx,
            emaTrailing: eTrail,
            vwap: vw,
            reason: `${twoBarShort ? '2-Bar Confirmed' : 'Confirmed'} ORB Short < ₹${openingRange.low.toFixed(1)} (ADX ${adx.toFixed(1)}, SL OR-Mid ₹${openingRange.mid.toFixed(1)})`,
          };
        }
      }
    }
  }

  // 2) Mode B: Failed-Breakout Liquidity Sweep Trap Reversal (09:30 .. trapCutoffHhmm)
  const trapCutoff = params.trapCutoffHhmm ?? 13 * 60 + 30;
  const adxMax = params.adxMaxTrap ?? 25;
  if (params.enableTrapReversal !== false && hhmm < trapCutoff && adx <= adxMax) {
    const minSweep = Math.max(2, atr * 0.08);
    const maxSweep = atr * 2.0;
    const slBuf = params.trapSlBufferPts ?? Math.max(3, cur.close * 0.00012);

    for (let back = 1; back <= 3; back++) {
      const sIdx = i - back;
      if (sIdx < 3) break;
      const sb = candles[sIdx];
      if (getIstDateStr(sb.date) !== todayIst || getIstHhmm(sb.date) < 9 * 60 + 30) break;

      // Bull trap (swept above ORH, closed back below ORH, now cur breaks 2-bar pre-sweep low)
      if (sb.high >= openingRange.high + minSweep && sb.high - openingRange.high <= maxSweep && sb.close < openingRange.high) {
        const preLow = Math.min(candles[sIdx - 1].low, candles[sIdx - 2].low);
        let invalidated = false;
        for (let k = sIdx + 1; k <= i; k++) {
          if (candles[k].high > sb.high) {
            invalidated = true;
            break;
          }
        }
        const vwapOk = params.enableVwapFilter === false || vw === null || cur.close < vw;
        if (!invalidated && cur.close < preLow && cur.close < cur.open && vwapOk) {
          const sl = Math.max(sb.high, cur.high) + slBuf;
          const risk = sl - cur.close;
          if (risk >= minRisk && risk <= maxRisk) {
            return {
              side: 'SELL',
              setup: 'TRAP_RECLAIM',
              barTimeMs: cur.date.getTime(),
              entryPrice: cur.close,
              slPrice: sl,
              riskPts: risk,
              atr14: atr,
              adx14: adx,
              emaTrailing: eTrail,
              vwap: vw,
              reason: `Bull Trap Reversal: swept ORH ₹${openingRange.high.toFixed(1)} (peak ₹${sb.high.toFixed(1)}), reclaimed & broke structure < ₹${preLow.toFixed(1)}`,
            };
          }
        }
      }

      // Bear trap (swept below ORL, closed back above ORL, now cur breaks 2-bar pre-sweep high)
      if (sb.low <= openingRange.low - minSweep && openingRange.low - sb.low <= maxSweep && sb.close > openingRange.low) {
        const preHigh = Math.max(candles[sIdx - 1].high, candles[sIdx - 2].high);
        let invalidated = false;
        for (let k = sIdx + 1; k <= i; k++) {
          if (candles[k].low < sb.low) {
            invalidated = true;
            break;
          }
        }
        const vwapOk = params.enableVwapFilter === false || vw === null || cur.close > vw;
        if (!invalidated && cur.close > preHigh && cur.close > cur.open && vwapOk) {
          const sl = Math.min(sb.low, cur.low) - slBuf;
          const risk = cur.close - sl;
          if (risk >= minRisk && risk <= maxRisk) {
            return {
              side: 'BUY',
              setup: 'TRAP_RECLAIM',
              barTimeMs: cur.date.getTime(),
              entryPrice: cur.close,
              slPrice: sl,
              riskPts: risk,
              atr14: atr,
              adx14: adx,
              emaTrailing: eTrail,
              vwap: vw,
              reason: `Bear Trap Reversal: swept ORL ₹${openingRange.low.toFixed(1)} (trough ₹${sb.low.toFixed(1)}), reclaimed & broke structure > ₹${preHigh.toFixed(1)}`,
            };
          }
        }
      }
    }
  }

  // unused `buf` safeguard for strict no-unused-locals
  void buf;
  return null;
}

export interface OptionRiskSizingResult {
  passed: boolean;
  lots: number;
  qty: number;
  slPts: number;
  slPrice: number;
  targetPrice: number;
  maxLossRs: number;
  reason: string;
}

/**
 * Sizes an index option trade strictly within BOTH the user's `stopLossRs` loss budget AND
 * deployable capital (with 15% buffer). Never silently deploys 85% of capital when `stopLossRs` is small.
 */
export function computeOptionRiskAndSizing(opts: {
  optionEntry: number;
  underlyingRiskPts: number;
  moneyness: 'ATM' | 'ITM';
  lotSize: number;
  tickSize: number;
  requestedLots: number;
  stopLossRs: number;
  riskRewardRatio: number;
  capital: number;
}): OptionRiskSizingResult {
  const tick = opts.tickSize > 0 ? opts.tickSize : 0.05;
  const lotSize = Math.max(1, opts.lotSize);
  const entry = roundToInstrumentTick(opts.optionEntry, tick);
  const estDelta = opts.moneyness === 'ITM' ? 0.58 : 0.50;
  const minSlPts = Math.max(tick * 20, entry * 0.08);
  const maxSlPts = Math.max(minSlPts, entry * 0.25);

  let slPts = roundToInstrumentTick(Math.max(minSlPts, Math.min(maxSlPts, opts.underlyingRiskPts * estDelta)), tick);
  const budgetRs = opts.stopLossRs > 0 ? opts.stopLossRs : 1000;
  const maxAllowedPtsForOneLot = budgetRs / lotSize;

  // If structural delta SL exceeds 1-lot rupee budget, tighten down to budget floor if viable (>= 6% of premium), else skip.
  if (slPts > maxAllowedPtsForOneLot) {
    const floorViablePts = Math.max(5.0, entry * 0.06);
    if (maxAllowedPtsForOneLot < floorViablePts) {
      return {
        passed: false,
        lots: 0,
        qty: 0,
        slPts,
        slPrice: 0,
        targetPrice: 0,
        maxLossRs: slPts * lotSize,
        reason: `SL_TOO_WIDE: 1 lot needs ₹${(slPts * lotSize).toFixed(0)} risk (${slPts.toFixed(1)} pts) > stopLossRs ₹${budgetRs}`,
      };
    }
    slPts = roundToInstrumentTick(maxAllowedPtsForOneLot, tick);
  }

  const perLotCost = entry * lotSize;
  const capitalBuffer = Math.max(1000, opts.capital * 0.15);
  const tradeableCapital = Math.max(0, opts.capital - capitalBuffer);
  const capLots = Math.floor(tradeableCapital / Math.max(1, perLotCost));
  const riskLots = Math.floor(budgetRs / Math.max(1, slPts * lotSize));
  const targetLots = Math.max(1, opts.requestedLots || 1);

  const lots = Math.min(targetLots, Math.max(1, capLots), Math.max(1, riskLots));
  if (capLots < 1 && opts.capital < perLotCost) {
    return {
      passed: false,
      lots: 0,
      qty: 0,
      slPts,
      slPrice: 0,
      targetPrice: 0,
      maxLossRs: slPts * lotSize,
      reason: `INSUFFICIENT_CAPITAL: 1 lot costs ₹${perLotCost.toFixed(0)} > capital ₹${opts.capital.toFixed(0)}`,
    };
  }
  if (lots * lotSize * slPts > budgetRs * 1.1) {
    return {
      passed: false,
      lots: 0,
      qty: 0,
      slPts,
      slPrice: 0,
      targetPrice: 0,
      maxLossRs: lots * lotSize * slPts,
      reason: `RISK_CAP_EXCEEDED: ₹${(lots * lotSize * slPts).toFixed(0)} > stopLossRs ₹${budgetRs}`,
    };
  }

  const qty = lots * lotSize;
  const slPrice = Math.max(tick, roundToInstrumentTick(entry - slPts, tick));
  const actualRisk = Math.max(tick, entry - slPrice);
  const targetPrice = roundToInstrumentTick(entry + actualRisk * Math.max(0.5, opts.riskRewardRatio), tick);

  return {
    passed: true,
    lots,
    qty,
    slPts: actualRisk,
    slPrice,
    targetPrice,
    maxLossRs: actualRisk * qty,
    reason: `Risk-sized ${lots} lot (${qty} qty): SL -${actualRisk.toFixed(2)} pts (₹${(actualRisk * qty).toFixed(0)} <= ₹${budgetRs}) | Tgt +${(targetPrice - entry).toFixed(2)} pts`,
  };
}

/** Bid/ask spread guard + marketable LIMIT collar for fast, bounded-slippage entries. */
export function computeBreakoutLimitEntry(
  quote: { bid: number; ask: number } | null | undefined,
  side: 'BUY' | 'SELL',
  tick: number,
  maxSpreadPct = 1.5,
  collarPct = 0.25,
): { spreadPct: number; tooWide: boolean; limitPrice: number } | null {
  if (!quote || !(quote.bid > 0) || !(quote.ask > 0) || quote.ask < quote.bid) return null;
  const spreadPct = ((quote.ask - quote.bid) * 200) / (quote.ask + quote.bid);
  const touch = side === 'BUY' ? quote.ask : quote.bid;
  const raw = side === 'BUY' ? touch * (1 + collarPct / 100) : touch * (1 - collarPct / 100);
  const safeTick = tick > 0 ? tick : 0.05;
  const units = raw / safeTick;
  const rounded = side === 'BUY' ? Math.ceil(units - 1e-9) * safeTick : Math.floor(units + 1e-9) * safeTick;
  const limitPrice = Number(rounded.toFixed(2));
  if (!(limitPrice > 0)) return null;
  return { spreadPct, tooWide: spreadPct > maxSpreadPct, limitPrice };
}
