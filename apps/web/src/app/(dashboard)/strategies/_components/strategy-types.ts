import { BarChart2, Flame, Layers, Sparkles, TrendingUp, type LucideIcon } from "lucide-react";
import type { StrategyFormState } from "../new/types";

export type StrategyType = Exclude<StrategyFormState["type"], "">;
export type RiskLevel = "Low" | "Medium" | "High";

export interface StrategyTypeMeta {
  type: StrategyType;
  label: string;
  /** One plain-English sentence: what it does. */
  tagline: string;
  risk: RiskLevel;
  /** Why this risk level. */
  riskNote: string;
  instrument: string;
  bestFor: string;
  timing: string;
  icon: LucideIcon;
  /** Semantic token classes for the icon tile. */
  tile: string;
  /** Name suggested when the user has not typed one. */
  defaultName: string;
  /** Form values applied when the type is picked on the create page. */
  defaults: Partial<StrategyFormState>;
}

export const STRATEGY_TYPES: StrategyTypeMeta[] = [
  {
    type: "EMA_VWAP_CROSSOVER",
    label: "Intraday Stock Picker",
    tagline: "Picks the day's strongest F&O stock and trades it on EMA + VWAP confirmation with a fixed rupee stop-loss and target.",
    risk: "Medium",
    riskNote: "Loss per trade is capped at your stop-loss amount.",
    instrument: "Stocks (intraday, MIS)",
    bestFor: "Simple, fixed-risk daily trades",
    timing: "From 09:15",
    icon: TrendingUp,
    tile: "bg-profit-subtle text-profit border-profit/30",
    defaultName: "Intraday Stock Picker",
    defaults: {
      symbol: "AUTO",
      exchange: "NSE",
      instrumentType: "STOCK",
      product: "MIS",
      targetRs: "500",
      stopLossRs: "500",
      maxTradesPerDay: "2",
    },
  },
  {
    type: "STOCKS_IN_PLAY",
    label: "Stocks-in-Play",
    tagline: "At 09:20 finds stocks >= 10x opening volume (>= ₹5 Cr 1st bar, ATR >= 1.8%, gap <= 8%). In-play Fade shorts overbought rollovers and buys >= 12x gap-down turn-ups above VWAP by 11:00, with ORB Short fallback on empty days until 11:45.",
    risk: "High",
    riskNote: "Intraday short selling involves sharp upside risk and losing streaks; losing days and weeks are normal.",
    instrument: "Stocks (intraday, MIS, short selling)",
    bestFor: "News and results days, with fixed rupee risk per trade",
    timing: "Fade: 09:20–11:00 (delay/long until 11:15), ORB Short fallback: until 11:45. Square-off 15:05",
    icon: Flame,
    tile: "bg-loss-subtle text-loss border-loss/30",
    defaultName: "In-play Fade",
    defaults: {
      symbol: "AUTO",
      exchange: "NSE",
      instrumentType: "STOCK",
      product: "MIS",
      stopLossRs: "600",
      sipRiskPct: "2",
      sipMaxRiskRs: "0",
      maxTradesPerDay: "1",
    },
  },
  {
    type: "BREAKOUT_15MIN",
    label: "15-Min Breakout",
    tagline: "Trades the break of the first 15-minute range, and reverses when a breakout turns out to be a trap.",
    risk: "Medium",
    riskNote: "Stops for the day after the loss limit you set (1 by default).",
    instrument: "Index options (NIFTY, BANKNIFTY)",
    bestFor: "Trending mornings, disciplined loss limits",
    timing: "From 09:30",
    icon: BarChart2,
    tile: "bg-brand-subtle text-accent-foreground border-primary/30",
    defaultName: "15-Min Breakout",
    defaults: {
      symbol: "NIFTY 50",
      exchange: "NSE",
      instrumentType: "INDEX",
      product: "MIS",
      lots: "1",
      targetRs: "2000",
      stopLossRs: "1000",
      maxTradesPerDay: "2",
    },
  },
  {
    type: "NIFTY_OPTIONS_SCALPER",
    label: "Index Option Chain Scalper",
    tagline: "Ultra-selective NIFTY/SENSEX option buyer combining Futures price action with live Kite Option Chain ΔOI, ATM straddle check, and 5-level depth spread filter. Takes 0 trades on unclear days.",
    risk: "Medium",
    riskNote: "Selective entries with fixed ₹ stop-loss, stagnation exit, and 1-loss-and-done protection. Forward-test in Paper mode first.",
    instrument: "Index options (NIFTY / SENSEX)",
    bestFor: "High-selectivity scalps using live Kite chain + depth",
    timing: "09:45 to 13:45 IST (Variant B high-conviction trend runner); 15:05 square-off",
    icon: Layers,
    tile: "bg-info-subtle text-info border-info/30",
    defaultName: "NIFTY Option Chain Scalper",
    defaults: {
      symbol: "NIFTY 50",
      exchange: "NSE",
      instrumentType: "INDEX",
      product: "MIS",
      lots: "1",
      targetRs: "1800",
      stopLossRs: "1200",
      maxTradesPerDay: "1",
      minPremium: "80",
      maxPremium: "400",
      b15Moneyness: "ITM",
      b15MaxLossesPerDay: "1",
      scalperMaxSpreadPts: "0.5",
      scalperAdxThreshold: "22",
      scalperEnableArmedXover: false,
      scalperEnableTrapReclaim: false,
      scalperStartTime: "09:45",
      scalperEntryCutoffTime: "13:45",
      scalperExitMode: "RUNNER",
    },
  },
  {
    type: "STOCK_IRON_CONDOR",
    label: "Stock Iron Condor (Hedged)",
    tagline: "Always-hedged 4% OTM + 5% Wing Iron Condors on calm (HV ≤ 30%) top-2 liquid F&O blue chips. Books ₹3,000/lot and rotates, with NSE earnings/ban, ₹5,000 monthly limit, and T-5 cutoffs.",
    risk: "Medium",
    riskNote: "Protection wings are always bought first (never naked). Touch of short strike, pre-event 1d, and T-5 expiry cutoffs limit drawdowns.",
    instrument: "Stock options (NFO, NRML)",
    bestFor: "Consistent monthly option selling & compounding on ₹1L+",
    timing: "09:30 to 15:15 IST entries; positional NRML held across days",
    icon: Sparkles,
    tile: "bg-profit-subtle text-profit border-profit/30",
    defaultName: "Stock Iron Condor",
    defaults: {
      symbol: "AUTO",
      exchange: "NFO",
      instrumentType: "OPTION",
      product: "NRML",
      icMaxCapital: "100000",
      icMaxPositions: "2",
      icScaleLots: false,
      icBookProfitPerLot: "3000",
      icMaxHv: "0.30",
      icMonthlyLossLimitRs: "5000",
      icOtmPct: "4",
      icWingPct: "5",
    },
  },
];

const FALLBACK_META: Omit<StrategyTypeMeta, "type" | "label"> = {
  tagline: "Custom strategy configuration.",
  risk: "Medium",
  riskNote: "",
  instrument: "Varies",
  bestFor: "",
  timing: "",
  icon: Sparkles,
  tile: "bg-secondary text-foreground border-border",
  defaultName: "",
  defaults: {},
};

export function getTypeMeta(type: string): StrategyTypeMeta {
  const found = STRATEGY_TYPES.find((t) => t.type === type);
  if (found) return found;
  return { ...FALLBACK_META, type: (type || "EMA_VWAP_CROSSOVER") as StrategyType, label: type ? type.replace(/_/g, " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase()) : "Strategy" };
}

export const RISK_STYLE: Record<RiskLevel, string> = {
  Low: "bg-profit-subtle text-profit border-profit/30",
  Medium: "bg-warn-subtle text-warn border-warn/30",
  High: "bg-loss-subtle text-loss border-loss/30",
};

// ─── Risk presets ─────────────────────────────────────────────────────────────

export type PresetLevel = "Conservative" | "Balanced" | "Aggressive";
export const PRESET_LEVELS: PresetLevel[] = ["Conservative", "Balanced", "Aggressive"];

type P = Partial<StrategyFormState>;
const PRESETS: Record<string, Record<PresetLevel, P>> = {
  BREAKOUT_15MIN: {
    Conservative: { stopLossRs: "650", targetRs: "1300", maxTradesPerDay: "1", b15MaxLossesPerDay: "1" },
    Balanced: { stopLossRs: "1000", targetRs: "2000", maxTradesPerDay: "2", b15MaxLossesPerDay: "1" },
    Aggressive: { stopLossRs: "1500", targetRs: "3000", maxTradesPerDay: "3", b15MaxLossesPerDay: "2" },
  },
  EMA_VWAP_CROSSOVER: {
    Conservative: { stopLossRs: "300", targetRs: "300", maxTradesPerDay: "1" },
    Balanced: { stopLossRs: "500", targetRs: "500", maxTradesPerDay: "2" },
    Aggressive: { stopLossRs: "800", targetRs: "1200", maxTradesPerDay: "3" },
  },
  STOCKS_IN_PLAY: {
    Conservative: { stopLossRs: "250", maxTradesPerDay: "1" },
    Balanced: { stopLossRs: "400", maxTradesPerDay: "2" },
    Aggressive: { stopLossRs: "600", maxTradesPerDay: "3" },
  },
  NIFTY_OPTIONS_SCALPER: {
    Conservative: { stopLossRs: "1000", targetRs: "1500", maxTradesPerDay: "1", b15MaxLossesPerDay: "1" },
    Balanced: { stopLossRs: "1200", targetRs: "1800", maxTradesPerDay: "1", b15MaxLossesPerDay: "1" },
    Aggressive: { stopLossRs: "1500", targetRs: "2250", maxTradesPerDay: "2", b15MaxLossesPerDay: "2" },
  },
  STOCK_IRON_CONDOR: {
    Conservative: { icBookProfitPerLot: "2000", icMaxHv: "0.30", icMonthlyLossLimitRs: "5000", icScaleLots: false },
    Balanced: { icBookProfitPerLot: "3000", icMaxHv: "0.30", icMonthlyLossLimitRs: "5000", icScaleLots: false },
    Aggressive: { icBookProfitPerLot: "2500", icMaxHv: "0", icMonthlyLossLimitRs: "0", icScaleLots: true },
  },
};
PRESETS.EMA_RSI_OPTIONS = PRESETS.EMA_VWAP_CROSSOVER;

export function getPresets(type: string): Record<PresetLevel, P> | null {
  return PRESETS[type] ?? null;
}

/** Which preset the form currently matches exactly, or null when the user has customised it. */
export function activePreset(form: StrategyFormState): PresetLevel | null {
  const presets = getPresets(form.type);
  if (!presets) return null;
  for (const level of PRESET_LEVELS) {
    const p = presets[level];
    if ((Object.keys(p) as (keyof StrategyFormState)[]).every((k) => String(form[k]) === String(p[k]))) return level;
  }
  return null;
}

// ─── Live risk estimate ───────────────────────────────────────────────────────

export interface RiskEstimate {
  perTrade: number | null;
  perDay: number | null;
  perTradeLabel?: string;
  perTradeText?: string;
  perDayLabel?: string;
  perDayText?: string;
  targetPerTrade: number | null;
  /** How the numbers were derived, shown under the summary. */
  basis: string;
}

const n = (v: unknown) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};

export function estimateRisk(form: StrategyFormState): RiskEstimate {
  const trades = Math.max(0, Math.floor(n(form.maxTradesPerDay)));

  switch (form.type) {
    case "STOCKS_IN_PLAY": {
      const perTrade = n(form.stopLossRs);
      const riskPct = n(form.sipRiskPct);
      const maxRisk = n(form.sipMaxRiskRs);
      const riskText = riskPct > 0
        ? `${riskPct}% of free funds (fallback ₹${perTrade || 600}${maxRisk > 0 ? `, cap ₹${maxRisk}` : ""})`
        : undefined;
      if (form.sipSetup === "FADE") {
        const tr = n(form.sipTargetR);
        const atrMult = n(form.sipStopAtrMult);
        const stopDesc = atrMult > 0
          ? `max(${atrMult}x ATR%, 0.2x 1st-bar range) (${form.sipStopMinPct || 1.0}%–${form.sipStopMaxPct || 2.5}%) from the entry`
          : `${form.sipStopPct || 1.2}% from the entry`;
        return {
          perTrade: perTrade || null,
          ...(riskText ? { perTradeText: riskText } : {}),
          perDay: perTrade ? perTrade * trades : null,
          targetPerTrade: perTrade && tr > 0 ? perTrade * tr : null,
          basis: `Shares are sized so the stop (${stopDesc}) loses at most ${riskPct > 0 ? `${riskPct}% of free Zerodha funds${maxRisk > 0 ? ` (capped at ₹${maxRisk})` : ""}` : "your max loss"}, and your free Zerodha funds allow at Zerodha's leverage for the stock (fallback ${form.sipLeverage || 4}x). A jump through the stop can lose a little more. Target ${tr > 0 ? `${tr}x the stop` : "off"}${n(form.sipBreakevenAtR) > 0 ? `; the stop moves to ${n(form.sipBreakevenLockR) > 0 ? `entry +${form.sipBreakevenLockR}x` : "the entry"} at +${form.sipBreakevenAtR}x` : ""}${form.sipProfitLock !== false ? (tr === 0 ? ", then locks +0.4x at +1.5x, +0.7x at +1.8x, +1.4x at +2.5x, +2.1x at +3.2x and +1x trail each +1x" : ", then locks +0.4x at +1.5x, +0.7x at +1.8x, +1.4x at +2.5x and +2.1x at +3.2x") : ""}; otherwise 15:05.`,
        };
      }
      if (form.sipSetup === "OI") {
        const tr = n(form.sipTargetR);
        return {
          perTrade: perTrade || null,
          perDay: perTrade || null,
          targetPerTrade: perTrade && tr > 0 ? perTrade * tr : null,
          basis: `Shares are sized on yesterday's close so the stop (${form.sipStopPct || 1}% from the auction fill) loses at most your max loss, and your free Zerodha funds allow at Zerodha's leverage for the stock (fallback ${form.sipLeverage || 4}x). A jump through the stop can lose a little more. Target ${tr > 0 ? `${tr}x the stop` : "off"}; otherwise 15:05. 1 trade a day.`,
        };
      }
      if (form.sipSetup === "OI_LIVE") {
        const tr = n(form.sipTargetR);
        return {
          perTrade: perTrade || null,
          perDay: perTrade || null,
          targetPerTrade: perTrade && tr > 0 ? perTrade * tr : null,
          basis: `Shares are sized so the stop (${form.sipStopPct || 1.8}% from the entry) loses at most your max loss, and your free Zerodha funds allow at Zerodha's leverage for the stock (fallback ${form.sipLeverage || 4}x). A jump through the stop can lose a little more. Target ${tr > 0 ? `${tr}x the stop` : "off"}; otherwise 15:05. 1 trade a day.`,
        };
      }
      if (form.sipSetup === "TREND") {
        return {
          perTrade: perTrade || null,
          perDay: perTrade ? perTrade * trades : null,
          targetPerTrade: null,
          basis: `Shares are sized so the stop at the day low (long) or high (short) loses at most your max loss, and your free Zerodha funds allow at Zerodha's leverage for the stock (fallback ${form.sipLeverage || 4}x); a far stop means fewer shares. A jump through the stop can lose a little more. No target: the trade rides until the 15-EMA crosses back over the 40-EMA, else 15:05.`,
        };
      }
      return {
        perTrade: perTrade || null,
        perDay: perTrade ? perTrade * trades : null,
        targetPerTrade: null,
        basis: `Shares are sized so the stop (${form.sipStopAtr || 0.2} x the stock's daily ATR) loses at most your max loss, and your free Zerodha funds allow at Zerodha's leverage for the stock (fallback ${form.sipLeverage || 4}x, split over ${trades || 2} positions), so most trades risk less. A gap through the stop can lose a little more. No target: winners run to 15:05.`,
      };
    }
    case "STOCK_IRON_CONDOR": {
      const pos = Math.max(1, Math.floor(n(form.icMaxPositions) || 2));
      const book = n(form.icBookProfitPerLot) || 3000;
      const otm = n(form.icOtmPct) || 4;
      const wing = n(form.icWingPct) || 5;
      const monthlyRaw = form.icMonthlyLossLimitRs ?? "5000";
      const monthlyLimit = n(monthlyRaw);
      return {
        perTrade: null,
        perDay: monthlyLimit > 0 ? monthlyLimit : null,
        perTradeLabel: "Stop-loss trigger",
        perTradeText: `Spot ±${otm}% touch`,
        perDayLabel: "Monthly loss limit",
        perDayText: monthlyLimit > 0 ? inr(monthlyLimit) : "Off",
        targetPerTrade: book,
        basis: `Hedged ${otm}% OTM + ${wing}% BUY wings across up to ${pos} F&O stock${pos === 1 ? "" : "s"} (NRML). Spot-touch SL exits if price touches ±${otm}%; NSE event blackout (${form.icPreEvBlockDays || 10}d) and T-${form.icExitDte || 5} expiry cutoff stay active while booking ${inr(book)}/lot and rotating.`,
      };
    }
    case "NIFTY_OPTIONS_SCALPER":
    case "BREAKOUT_15MIN": {
      const perTrade = n(form.stopLossRs);
      const cap = Math.max(0, Math.floor(n(form.b15MaxLossesPerDay) || 1));
      return {
        perTrade: perTrade || null,
        perDay: perTrade ? perTrade * Math.min(trades, cap) : null,
        targetPerTrade: n(form.targetRs) || null,
        basis: "Stop-loss per trade, times the trades allowed before the daily loss limit.",
      };
    }
    default: {
      const perTrade = n(form.stopLossRs);
      return {
        perTrade: perTrade || null,
        perDay: perTrade ? perTrade * trades : null,
        targetPerTrade: n(form.targetRs) || null,
        basis: "Stop-loss per trade, times the maximum trades per day.",
      };
    }
  }
}

export const inr = (v: number | null | undefined) =>
  v === null || v === undefined ? "n/a" : `₹${Math.round(v).toLocaleString("en-IN")}`;
