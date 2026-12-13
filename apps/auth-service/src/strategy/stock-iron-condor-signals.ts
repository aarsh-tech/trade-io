/**
 * Pure signal, strike-selection, sizing, and exit logic for `StockIronCondorEngine`.
 * Zero I/O here so every rule is unit-tested independently.
 *
 * Strategy rules (`A1. Scale Lots on Top-2`, 20/22 green months in backtest):
 *  - Universe: Top liquid F&O stocks (avgVal20 >= ₹250 Cr/day, ATR% <= 2.4%, RSI14 in [40, 60]).
 *  - Always hedged: Buy OTM CE/PE protection wings FIRST, then sell closer OTM CE/PE shorts (`NRML`).
 *  - Quick rotation: Book profit at `bookProfitPerLot * lots` (default ₹2,500/lot), cool down symbol 2d,
 *    and immediately rotate margin into the next qualifying stock.
 *  - Risk controls: Immediate spot `TOUCH` SL at short strike, `T-5` physical-settlement cutoff,
 *    NSE F&O Ban + 10-day pre-event blackout (exit 1d before scheduled result/action).
 */

import { StockIronCondorConfig } from './dto/strategy.dto';

export interface DailyBar {
  date: string; // YYYY-MM-DD (IST)
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface DailyIndicators {
  close: number;
  hv20: number;
  atr14: number;
  atrPct: number;
  rsi14: number;
  avgVal20Cr: number;
}

export interface OptionContractRef {
  tradingsymbol: string;
  name: string;
  expiry: string; // YYYY-MM-DD
  strike: number;
  instrumentType: 'CE' | 'PE';
  lotSize: number;
  tickSize: number;
}

export interface CondorLegs {
  expiry: string;
  dte: number;
  lotSize: number;
  cShort: OptionContractRef;
  cBuy: OptionContractRef;
  pShort: OptionContractRef;
  pBuy: OptionContractRef;
}

export interface DepthQuote {
  ltp: number;
  bid: number;
  ask: number;
  bidQty: number;
  askQty: number;
  oi: number;
}

export interface OpenCondorPosition {
  id: string;
  symbol: string;
  expiry: string;
  entryDate: string; // YYYY-MM-DD
  entrySpot: number;
  lotSize: number;
  lots: number;
  qty: number;
  cShortSym: string;
  cShortStrike: number;
  cBuySym: string;
  cBuyStrike: number;
  pShortSym: string;
  pShortStrike: number;
  pBuySym: string;
  pBuyStrike: number;
  /** Net entry credit per share after fills (shortCredit - wingDebit). */
  entryNetCreditPerShare: number;
  /** Entry cashflows for charges estimate. */
  entryBuyValueRs: number;
  entrySellValueRs: number;
  marginBlockedRs: number;
  tickSize: number;
  status: 'OPEN' | 'CLOSING';
}

export type CondorExitReason =
  | 'CALL_TOUCH_SL'
  | 'PUT_TOUCH_SL'
  | 'PRE_EVENT'
  | 'EXPIRY_CUTOFF'
  | 'BOOK_PROFIT'
  | 'TARGET_CAPTURE'
  | 'TIME_EXIT';

export const CONDOR_DEFAULTS: Required<Omit<StockIronCondorConfig, 'symbol' | 'exchange' | 'instrumentType' | 'product'>> = {
  maxCapital: 100_000,
  maxPositions: 2,
  scaleLots: false,
  maxLots: 4,
  bookProfitPerLot: 3_000,
  otmPct: 4.0,
  wingPct: 5.0,
  minWingRs: 1.5,
  minCreditRs: 1_500,
  maxMarginPerTrade: 65_000,
  minAvgValueCr: 250,
  maxAtrPct: 2.4,
  rsiLo: 40,
  rsiHi: 60,
  maxHv: 0.30,
  minDte: 8,
  maxDte: 32,
  exitDte: 5,
  maxHoldDays: 10,
  cooldownDays: 2,
  preEvBlockDays: 10,
  preEvExitDays: 1,
  maxSpreadPct: 5.0,
  monthlyLossLimitRs: 5000,
  entryStartTime: '09:30',
  entryCutoffTime: '15:15',
};

export function resolveCondorConfig(cfg: Partial<StockIronCondorConfig>) {
  const n = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  return {
    ...CONDOR_DEFAULTS,
    maxCapital: n(cfg.maxCapital, CONDOR_DEFAULTS.maxCapital),
    maxPositions: Math.max(1, Math.floor(n(cfg.maxPositions, CONDOR_DEFAULTS.maxPositions))),
    scaleLots: typeof cfg.scaleLots === 'boolean' ? cfg.scaleLots : CONDOR_DEFAULTS.scaleLots,
    maxLots: Math.max(1, Math.floor(n(cfg.maxLots, CONDOR_DEFAULTS.maxLots))),
    bookProfitPerLot: n(cfg.bookProfitPerLot, CONDOR_DEFAULTS.bookProfitPerLot),
    otmPct: n(cfg.otmPct, CONDOR_DEFAULTS.otmPct),
    wingPct: n(cfg.wingPct, CONDOR_DEFAULTS.wingPct),
    minWingRs: n(cfg.minWingRs, CONDOR_DEFAULTS.minWingRs),
    minCreditRs: n(cfg.minCreditRs, CONDOR_DEFAULTS.minCreditRs),
    maxMarginPerTrade: n(cfg.maxMarginPerTrade, CONDOR_DEFAULTS.maxMarginPerTrade),
    minAvgValueCr: n(cfg.minAvgValueCr, CONDOR_DEFAULTS.minAvgValueCr),
    maxAtrPct: n(cfg.maxAtrPct, CONDOR_DEFAULTS.maxAtrPct),
    rsiLo: n(cfg.rsiLo, CONDOR_DEFAULTS.rsiLo),
    rsiHi: n(cfg.rsiHi, CONDOR_DEFAULTS.rsiHi),
    maxHv: n(cfg.maxHv, CONDOR_DEFAULTS.maxHv),
    minDte: Math.floor(n(cfg.minDte, CONDOR_DEFAULTS.minDte)),
    maxDte: Math.floor(n(cfg.maxDte, CONDOR_DEFAULTS.maxDte)),
    exitDte: Math.floor(n(cfg.exitDte, CONDOR_DEFAULTS.exitDte)),
    maxHoldDays: Math.floor(n(cfg.maxHoldDays, CONDOR_DEFAULTS.maxHoldDays)),
    cooldownDays: Math.floor(n(cfg.cooldownDays, CONDOR_DEFAULTS.cooldownDays)),
    preEvBlockDays: Math.floor(n(cfg.preEvBlockDays, CONDOR_DEFAULTS.preEvBlockDays)),
    preEvExitDays: Math.floor(n(cfg.preEvExitDays, CONDOR_DEFAULTS.preEvExitDays)),
    maxSpreadPct: n(cfg.maxSpreadPct, CONDOR_DEFAULTS.maxSpreadPct),
    monthlyLossLimitRs: n(cfg.monthlyLossLimitRs, CONDOR_DEFAULTS.monthlyLossLimitRs),
    entryStartTime: cfg.entryStartTime || CONDOR_DEFAULTS.entryStartTime,
    entryCutoffTime: cfg.entryCutoffTime || CONDOR_DEFAULTS.entryCutoffTime,
  };
}

export function calendarDaysBetween(fromYmd: string, toYmd: string): number {
  return Math.round((Date.parse(`${toYmd}T12:00:00+05:30`) - Date.parse(`${fromYmd}T12:00:00+05:30`)) / 86_400_000);
}

/** Computes HV20, ATR14, RSI14, and 20-day average turnover (₹ Cr) from daily bars sorted oldest -> newest. */
export function computeDailyIndicators(bars: DailyBar[]): DailyIndicators | null {
  if (!bars || bars.length < 22) return null;
  const last = bars[bars.length - 1];
  if (!(last.close > 0)) return null;

  // Wilder's RSI(14)
  let avgG = 0;
  let avgL = 0;
  let rsi14 = 50;
  for (let i = 1; i < bars.length; i++) {
    const chg = bars[i].close - bars[i - 1].close;
    const g = chg > 0 ? chg : 0;
    const l = chg < 0 ? -chg : 0;
    if (i <= 14) {
      avgG += g / 14;
      avgL += l / 14;
      if (i === 14) rsi14 = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
    } else {
      avgG = (avgG * 13 + g) / 14;
      avgL = (avgL * 13 + l) / 14;
      rsi14 = avgL === 0 ? 100 : 100 - 100 / (1 + avgG / avgL);
    }
  }

  // ATR(14) over last 14 sessions
  const startAtr = Math.max(1, bars.length - 14);
  let trSum = 0;
  let trCount = 0;
  for (let i = startAtr; i < bars.length; i++) {
    const prevC = bars[i - 1].close;
    const tr = Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - prevC), Math.abs(bars[i].low - prevC));
    trSum += tr;
    trCount++;
  }
  const atr14 = trCount > 0 ? trSum / trCount : 0;
  const atrPct = (atr14 / last.close) * 100;

  // 20-day close-to-close HV and 20-day average daily traded value
  const start20 = Math.max(1, bars.length - 20);
  const rets: number[] = [];
  let valSum = 0;
  let valCount = 0;
  for (let i = start20; i < bars.length; i++) {
    if (bars[i].close > 0 && bars[i - 1].close > 0) {
      rets.push(Math.log(bars[i].close / bars[i - 1].close));
    }
    valSum += bars[i].close * bars[i].volume;
    valCount++;
  }
  if (rets.length < 15 || valCount === 0) return null;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1);
  const hv20 = Math.sqrt(variance * 252);
  const avgVal20Cr = valSum / valCount / 1e7;

  return { close: last.close, hv20, atr14, atrPct, rsi14, avgVal20Cr };
}

export function isCondorCandidate(
  ind: DailyIndicators,
  cfg: ReturnType<typeof resolveCondorConfig>,
): { ok: boolean; reason?: string } {
  if (ind.avgVal20Cr < cfg.minAvgValueCr) {
    return { ok: false, reason: `turnover ₹${ind.avgVal20Cr.toFixed(0)}Cr < ₹${cfg.minAvgValueCr}Cr` };
  }
  if (ind.atrPct > cfg.maxAtrPct) {
    return { ok: false, reason: `ATR ${ind.atrPct.toFixed(2)}% > ${cfg.maxAtrPct}%` };
  }
  if (ind.rsi14 < cfg.rsiLo || ind.rsi14 > cfg.rsiHi) {
    return { ok: false, reason: `RSI ${ind.rsi14.toFixed(1)} outside [${cfg.rsiLo}, ${cfg.rsiHi}]` };
  }
  if (cfg.maxHv > 0 && ind.hv20 > cfg.maxHv) {
    return { ok: false, reason: `HV20 ${(ind.hv20 * 100).toFixed(1)}% > ${(cfg.maxHv * 100).toFixed(1)}%` };
  }
  return { ok: true };
}

/** Selects the nearest monthly expiry within `[minDte, maxDte]`. */
export function selectMonthlyExpiry(
  contracts: OptionContractRef[],
  todayYmd: string,
  minDte: number,
  maxDte: number,
): { expiry: string; dte: number } | null {
  const expiries = [...new Set(contracts.map((c) => c.expiry).filter(Boolean))].sort();
  for (const exp of expiries) {
    const dte = calendarDaysBetween(todayYmd, exp);
    if (dte >= minDte && dte <= maxDte) return { expiry: exp, dte };
  }
  return null;
}

/** Picks `±otmPct%` short strikes and `wingPct%` further OTM hedge strikes. */
export function selectCondorStrikes(
  contracts: OptionContractRef[],
  spot: number,
  todayYmd: string,
  minDte: number,
  maxDte: number,
  otmPct: number,
  wingPct: number,
): CondorLegs | null {
  const chosen = selectMonthlyExpiry(contracts, todayYmd, minDte, maxDte);
  if (!chosen) return null;

  const expContracts = contracts.filter((c) => c.expiry === chosen.expiry);
  const ces = expContracts.filter((c) => c.instrumentType === 'CE').sort((a, b) => a.strike - b.strike);
  const pes = expContracts.filter((c) => c.instrumentType === 'PE').sort((a, b) => a.strike - b.strike);
  if (ces.length < 2 || pes.length < 2) return null;

  const cShort = ces.find((c) => c.strike >= spot * (1 + otmPct / 100));
  if (!cShort) return null;
  const cBuy = ces.find((c) => c.strike >= cShort.strike * (1 + wingPct / 100) && c.strike > cShort.strike);
  if (!cBuy) return null;

  const pShort = [...pes].reverse().find((c) => c.strike <= spot * (1 - otmPct / 100));
  if (!pShort) return null;
  const pBuy = [...pes].reverse().find((c) => c.strike <= pShort.strike * (1 - wingPct / 100) && c.strike < pShort.strike);
  if (!pBuy) return null;

  return {
    expiry: chosen.expiry,
    dte: chosen.dte,
    lotSize: cShort.lotSize,
    cShort,
    cBuy,
    pShort,
    pBuy,
  };
}

export function evaluateLegLiquidity(
  q: DepthQuote | undefined,
  maxSpreadPct: number,
  minPriceRs: number,
): { ok: boolean; mid: number; reason?: string } {
  if (!q || !(q.ltp > 0)) return { ok: false, mid: 0, reason: 'missing quote' };
  const bid = q.bid > 0 ? q.bid : q.ltp;
  const ask = q.ask > 0 ? q.ask : q.ltp;
  if (!(q.bid > 0 && q.ask > 0 && q.bidQty > 0 && q.askQty > 0)) {
    return { ok: false, mid: q.ltp, reason: 'empty bid/ask depth' };
  }
  const mid = (bid + ask) / 2;
  if (mid < minPriceRs) return { ok: false, mid, reason: `price ₹${mid.toFixed(2)} < ₹${minPriceRs}` };
  const spreadPct = ((ask - bid) / mid) * 100;
  if (spreadPct > maxSpreadPct) {
    return { ok: false, mid, reason: `spread ${spreadPct.toFixed(2)}% > ${maxSpreadPct}%` };
  }
  return { ok: true, mid };
}

/** Estimates Iron Condor margin if broker basket margin call isn't used or as a conservative fallback. */
export function estimateCondorMarginPerLot(legs: CondorLegs, netCreditPerShare: number): number {
  const width = Math.max(legs.cBuy.strike - legs.cShort.strike, legs.pShort.strike - legs.pBuy.strike);
  return Math.max(0, (width - netCreditPerShare) * legs.lotSize * 1.25);
}

/**
 * Scales lots on the top-2 blue chips as realized profits grow (`A1. Scale Lots on Top-2`).
 * Each slot receives up to 46% of `effectiveCapital`, capped at `92% - usedMargin`.
 */
export function computeScaledLots(
  effectiveCapitalRs: number,
  usedMarginRs: number,
  marginPerLotRs: number,
  scaleLots: boolean,
  maxLots: number,
): number {
  if (!(marginPerLotRs > 0)) return 0;
  const remainingCap = effectiveCapitalRs * 0.92 - usedMarginRs;
  if (remainingCap < marginPerLotRs) return 0;
  if (!scaleLots) return 1;
  const slotBudget = Math.min(effectiveCapitalRs * 0.46, remainingCap);
  const lots = Math.floor(slotBudget / marginPerLotRs);
  return Math.min(maxLots, Math.max(1, lots));
}

export function estimateCondorRoundTripCharges(buyValRs: number, sellValRs: number): number {
  const brk = 20 * 8; // 4 legs entry + 4 legs exit
  const stt = 0.001 * sellValRs;
  const exch = 0.0003503 * (buyValRs + sellValRs);
  const sebi = 1e-6 * (buyValRs + sellValRs);
  const stamp = 0.00003 * buyValRs;
  return brk + stt + exch + sebi + stamp + 0.18 * (brk + exch + sebi);
}

/** Evaluates exit triggers in strict safety-first order. */
export function evaluateCondorExit(
  pos: OpenCondorPosition,
  spot: number,
  closeCostPerShare: number,
  todayYmd: string,
  daysToEvent: number | null,
  cfg: ReturnType<typeof resolveCondorConfig>,
): { shouldExit: boolean; reason?: CondorExitReason; estNetRs: number } {
  const buyExit = closeCostPerShare * pos.qty;
  // Approximate current net after 8-order Zerodha charges
  const estCharges = estimateCondorRoundTripCharges(
    pos.entryBuyValueRs + Math.max(0, buyExit),
    pos.entrySellValueRs,
  );
  const estNetRs = (pos.entryNetCreditPerShare - closeCostPerShare) * pos.qty - estCharges;

  if (spot >= pos.cShortStrike) return { shouldExit: true, reason: 'CALL_TOUCH_SL', estNetRs };
  if (spot <= pos.pShortStrike) return { shouldExit: true, reason: 'PUT_TOUCH_SL', estNetRs };

  if (cfg.preEvExitDays >= 0 && daysToEvent !== null && daysToEvent <= cfg.preEvExitDays) {
    return { shouldExit: true, reason: 'PRE_EVENT', estNetRs };
  }

  const dte = calendarDaysBetween(todayYmd, pos.expiry);
  if (dte <= cfg.exitDte) return { shouldExit: true, reason: 'EXPIRY_CUTOFF', estNetRs };

  if (cfg.bookProfitPerLot > 0 && estNetRs >= cfg.bookProfitPerLot * pos.lots) {
    return { shouldExit: true, reason: 'BOOK_PROFIT', estNetRs };
  }

  const holdDays = calendarDaysBetween(pos.entryDate, todayYmd);
  if (holdDays >= cfg.maxHoldDays) return { shouldExit: true, reason: 'TIME_EXIT', estNetRs };

  return { shouldExit: false, estNetRs };
}
