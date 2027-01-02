"use client";

import { Button } from "@/components/ui/button";
import { LogOut, Pencil, Shield, SlidersHorizontal, Zap } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import type { DetailCtx } from "./useStrategyDetail";
import { SectionCard, typeLabel } from "./shared";

type Row = { label: string; value: ReactNode | null | undefined; tone?: "profit" | "loss" | "muted" };

const TONE = { profit: "text-profit", loss: "text-loss", muted: "text-muted-foreground" } as const;

/** "Active (detail)" when the flag is on (default on), otherwise "Off". */
function toggle(flag: unknown, detail?: string): { value: string; tone?: Row["tone"] } {
  return flag !== false ? { value: detail ? `On · ${detail}` : "On" } : { value: "Off", tone: "muted" };
}

const rs = (v: unknown) => (v === undefined || v === null || v === "" ? undefined : `₹${Number(v).toLocaleString("en-IN")}`);

function Rows({ rows }: { rows: Row[] }) {
  const shown = rows.filter((r) => r.value !== undefined && r.value !== null && r.value !== "");
  if (shown.length === 0) return <p className="px-4 py-6 text-center text-xs text-muted-foreground">Nothing configured here.</p>;
  return (
    <dl className="grid grid-cols-1 md:grid-cols-2 md:gap-x-8 px-4">
      {shown.map((r) => (
        <div key={r.label} className="flex min-h-11 items-center justify-between gap-4 border-b border-border/60 py-2 last:border-b-0 md:[&:nth-last-child(2):nth-child(odd)]:border-b-0">
          <dt className="text-[13px] text-muted-foreground">{r.label}</dt>
          <dd className={`text-right text-[13px] font-semibold text-foreground ${r.tone ? TONE[r.tone] : ""}`}>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function sizing(ctx: DetailCtx): string {
  const { cfg, is15Min, isEmaVwap } = ctx;
  if (ctx.strategy.type === "STOCKS_IN_PLAY") return `Risk based, within the free Zerodha funds at Zerodha's leverage per stock (fallback ${cfg.leverage ?? 4}x), up to ${cfg.setup === "OI" || cfg.setup === "OI_LIVE" ? 1 : cfg.maxPositions ?? (cfg.setup === "TREND" || cfg.setup === "FADE" ? 1 : 2)} position${Number(cfg.maxPositions ?? 1) > 1 ? "s" : ""}`;
  if (is15Min || (isEmaVwap && cfg.symbol === "AUTO")) return "Risk-based (5x MIS)";
  if (cfg.symbol === "AUTO") return "Auto (5x MIS)";
  return cfg.qty ? `${cfg.qty} qty` : cfg.lots ? `${cfg.lots} lot(s)` : "Dynamic";
}

function stopLoss(ctx: DetailCtx): string {
  const { cfg, is15Min, isEmaVwap } = ctx;
  if (ctx.strategy.type === "STOCKS_IN_PLAY") {
    if (cfg.setup === "TREND") return "The day low (long) / day high (short) at the signal, at least 0.3% away, on the exchange";
    if (cfg.setup === "OI") return `${cfg.stopPct ?? 1}% above the auction fill, on the exchange from 09:15`;
    if (cfg.setup === "OI_LIVE") {
      const stopDesc = Number(cfg.stopAtrMult ?? 0) > 0
        ? `max(${cfg.stopAtrMult}x ATR%, 0.2x 1st-bar range) (${cfg.stopMinPct ?? 1.0}%–${cfg.stopMaxPct ?? 2.5}%)`
        : `${cfg.stopPct ?? 1.8}%`;
      return `${stopDesc} beyond the fill, on the exchange${Number(cfg.breakevenAtR ?? 0) > 0 ? `; +${cfg.breakevenLockR ?? 0.2}x at +${cfg.breakevenAtR}x` : ""}${cfg.profitLock === true ? "; +0.4x/+0.7x/+1.4x profit lock" : ""}`;
    }
    if (cfg.setup === "FADE") {
      const stopDesc = Number(cfg.stopAtrMult ?? 0) > 0
        ? `max(${cfg.stopAtrMult}x 14-day ATR%, 0.2x 1st-bar range) (${cfg.stopMinPct ?? 1.0}%–${cfg.stopMaxPct ?? 2.5}%)`
        : `${cfg.stopPct ?? 1.2}%`;
      const profitLockText = cfg.profitLock === false
        ? ""
        : Number(cfg.targetR ?? 3) === 0
          ? "; locks +0.4x at +1.5x, +0.7x at +1.8x, +1.4x at +2.5x, then +1x trail each +1x"
          : "; locks +0.4x at +1.5x, +0.7x at +1.8x, +1.4x at +2.5x";
      return `${stopDesc} ${cfg.fadeLongs === true ? "beyond" : "above"} the fill, on the exchange${Number(cfg.breakevenAtR ?? 1) > 0 ? `; moved to ${Number(cfg.breakevenLockR ?? 0.2) > 0 ? `entry +${cfg.breakevenLockR ?? 0.2}x` : "the entry"} at +${cfg.breakevenAtR ?? 1}x the stop` : ""}${profitLockText}`;
    }
    if (Number(cfg.stopAtrMult ?? 0) > 0) {
      return `max(${cfg.stopAtrMult}x 14-day ATR%, 0.2x 1st-bar range) (${cfg.stopMinPct ?? 1.0}%–${cfg.stopMaxPct ?? 2.5}%) from the fill, on the exchange${Number(cfg.breakevenAtR ?? 0) > 0 ? `; +${cfg.breakevenLockR ?? 0.2}x at +${cfg.breakevenAtR}x` : ""}${cfg.profitLock === true ? "; +0.4x/+0.7x/+1.4x profit lock" : ""}`;
    }
    return `${cfg.stopAtrFraction ?? 0.2} x 14-day ATR from the fill, on the exchange`;
  }
  if (cfg.exitExactAtTarget) return `Fixed ${rs(cfg.stopLossRs ?? 500)}`;
  if (is15Min) return "Candle SL";
  if (isEmaVwap) return `Beyond the setup's swing, 0.85% to ${Number(cfg.maxStopPct) > 0 ? Number(cfg.maxStopPct) : 1.2}% from entry (broker-side)`;
  return rs(cfg.stopLossRs ?? cfg.dailyMaxLossRs ?? 500) ?? "Dynamic";
}

/** EMA-VWAP stocks stagnation time-stop: unset = off (the engine fills the backtested 0), 0 = off. */
function stagnationText(v: unknown): string {
  const min = v === undefined || v === null || v === "" ? 0 : Number(v);
  return min === 0 ? "Off" : `Closes if within 0.25% of entry after ${Number.isFinite(min) && min > 0 ? min : 35} min`;
}

function targetText(ctx: DetailCtx): string {
  const { cfg, is15Min, isEmaVwap } = ctx;
  if (ctx.strategy.type === "STOCKS_IN_PLAY") {
    if (cfg.setup === "TREND") return "None: exits at market on the 5m close where the 15-EMA crosses back over the 40-EMA, else the stop or 15:05";
    if (cfg.setup === "OI_LIVE" && Number(cfg.targetR ?? 0) > 0) return `${cfg.targetR}x the stop, closed at market`;
    if (cfg.setup !== "FADE" && cfg.setup !== "TREND" && cfg.setup !== "OI" && cfg.setup !== "OI_LIVE" && Number(cfg.targetR ?? 0) > 0) return `${cfg.targetR}x the stop, closed at market`;
    if (cfg.setup === "OI" && Number(cfg.targetR ?? 3) > 0) return `${cfg.targetR ?? 3}x the stop (${(Number(cfg.stopPct ?? 1) * Number(cfg.targetR ?? 3)).toFixed(1)}% below the entry), closed at market`;
    if (cfg.setup === "FADE" && Number(cfg.targetR ?? 3) > 0) return Number(cfg.stopAtrMult ?? 0) > 0 ? `${cfg.targetR ?? 3}x the stop, closed at market` : `${cfg.targetR ?? 3}x the stop (${(Number(cfg.stopPct ?? 1.2) * Number(cfg.targetR ?? 3)).toFixed(1)}% ${cfg.fadeLongs === true ? "from" : "below"} the entry), closed at market`;
    if (cfg.setup === "FADE" && cfg.profitLock !== false) return "None: infinite +1x trailing stop (+0.4x at +1.5x, +0.7x at +1.8x, +1.4x at +2.5x, ...), else 15:05";
    return "None: held until the stop or 15:05";
  }
  if (cfg.exitExactAtTarget) return `Fixed ${rs(cfg.targetRs ?? 500)}`;
  if (is15Min) return `1:${Number(cfg.riskRewardRatio ?? 2).toFixed(1)} RR, then trail`;
  if (isEmaVwap) return cfg.targetMode === "PARTIAL" ? "Half at 0.5x daily ATR, rest trails 15-EMA candle close" : cfg.targetMode === "QUICK" ? "Half at 0.5R, rest trails 15-EMA candle close" : cfg.targetMode === "FULL" ? "One target at 0.5x daily ATR (no trailing)" : "None: whole position trails 15-EMA candle close";
  return rs(cfg.targetRs ?? cfg.dailyTargetRs ?? 500) ?? "Dynamic";
}

export function ConfigTab({ ctx }: { ctx: DetailCtx }) {
  const { id, strategy, activeTab, cfg, is15Min, isEmaVwap } = ctx;
  if (activeTab !== "CONFIG") return null;
  if (strategy.type === "CUSTOM") {
    return (
      <div className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
        The custom strategy builder has been removed. You can delete this strategy from the header menu.
      </div>
    );
  }

  const instrument: Row[] = [
    { label: "Strategy type", value: typeLabel(strategy.type) },
    { label: "Symbol", value: cfg.symbol || "Auto" },
    { label: "Exchange", value: cfg.exchange || (cfg.symbol === "SENSEX" ? "BFO" : "NSE") },
    { label: "Product", value: cfg.product || "MIS" },
    { label: "Timeframe", value: cfg.timeframe },
    { label: "Broker", value: strategy.brokerAccount ? `${strategy.brokerAccount.broker} (${strategy.brokerAccount.clientId})` : "Virtual paper broker" },
  ];

  const entry: Row[] = [];
  if (isEmaVwap) entry.push({ label: "EMA period", value: String(cfg.emaPeriod ?? 15) });
  if (isEmaVwap && !cfg.isOptionBuyingOnly) {
    entry.push({ label: "Entry timeframe", value: cfg.entryTimeframe === "1min" ? "1-minute (from 09:16), SL & exit on 5m" : "5-minute (from 09:20)" });
  }
  if (is15Min) {
    entry.push(
      { label: "Opening range", value: "9:15 to 9:30 breakout" },
      { label: "Max opening range", value: `${cfg.maxOpeningRangePts ?? 300} pts` },
      { label: "Entry window cutoff", value: `${cfg.primeWindowEndTime ?? "15:00"} IST` },
      { label: "RSI(14) filter", ...toggle(cfg.enableRsiFilter, ">55 long, <45 short") },
      { label: "Liquidity-sweep reversal", ...toggle(cfg.enableTrapReversal) },
      { label: "Breakout retest", ...toggle(cfg.enableRetestConfirmation, "body >= 40%") },
      { label: "CPR trend-day filter", ...toggle(cfg.enableCprFilter, `narrow CPR < ${cfg.cprNarrowThresholdPct ?? 0.18}%`) },
      { label: "CPR support / resistance", ...toggle(cfg.enableCprSupportResistance) },
      { label: "Midday chop filter", ...toggle(cfg.enableMiddayChopFilter, `${cfg.middayDeadZoneStart ?? "12:00"} to ${cfg.middayDeadZoneEnd ?? "13:00"}`) },
    );
  }
  if (isEmaVwap) {
    entry.push(
      { label: "Entry signal", value: "Opening drive, inside candle, 15-EMA/VWAP crossover or pullback" },
      { label: "Stocks checked per scan", value: cfg.symbol === "AUTO" ? `Top ${cfg.scanDepth ?? 20}, best setup traded (price >= ₹${cfg.minStockPrice ?? 50}, avg daily value >= ₹${cfg.minAvgValueCr ?? 10} Cr; excludes NSE ASM/GSM & 1x MIS)` : undefined },
      { label: "Entry window", value: cfg.symbol === "AUTO" ? `09:20 to ${cfg.entryCutoffTime ?? "09:45"} IST` : cfg.entryCutoffTime ? `Until ${cfg.entryCutoffTime} IST` : undefined },
      { label: "Setups watched at once", value: cfg.symbol === "AUTO" ? (Number(cfg.maxArmedSetups ?? 1) > 1 ? `${Number(cfg.maxArmedSetups)}, first to trigger is entered` : "1 (top-scored only)") : undefined },
      { label: "Volume confirmation", ...toggle(cfg.enableRvolVolumeFilter !== false, cfg.enableDynamicVolume === false ? `>= ${cfg.minRvol ?? 2.5}x average` : `z >= ${cfg.minVolumeZ ?? 1.5} vs the stock's own 10-session history`) },
    );
  }

  if (strategy.type === "STOCKS_IN_PLAY" && cfg.setup === "FADE") {
    entry.push(
      { label: "Setup", value: cfg.fadeLongs === true ? "In-play Fade (short + long)" : "In-play Fade (short only)" },
      { label: "Stocks scanned", value: `NIFTY 500 + F&O, price >= ₹${cfg.minPrice ?? 50}, avg daily value >= ₹${cfg.minAvgValueCr ?? 10} Cr` },
      { label: "In play when", value: `Opened ${cfg.fadeLongs === true ? "above (short) or below (long)" : "above"} yesterday's close${Number(cfg.maxGapPct ?? 0) > 0 ? ` (gap <= ${cfg.maxGapPct}%)` : ""} and the first 5m candle traded >= ${cfg.minRvol ?? 10}x its 10-day average, >= ₹5 Cr & >= 1.2% range; not within 2.5% of the circuit it would exit into` },
      { label: "Short signal", value: "MFI back below 80 on a red candle, Stochastic %K under %D from above 80, or CMF below -0.15 (Bollinger disabled)" },
      { label: "Short entry", value: "Market short right after the 5m close; if > 4.5% off day's high, waits up to 10:30 for a red close below VWAP & prior bar low; earliest wins, ties by volume" },
      ...(cfg.fadeLongs === true
        ? [
            { label: "Long signal", value: "MFI back above 20 on a green candle, Stochastic %K over %D from below 20, or CMF above +0.15" },
            { label: "Long entry", value: "Market buy only when price then breaks the first 5m candle's high, within 30 min of the signal" },
            { label: "Trades a day", value: `${cfg.maxPositions ?? 1} over both sides: the first entry, short or long, takes it` },
          ]
        : []),
      { label: "Entry window", value: cfg.fadeLongs === true ? "Signals on 5m closes 09:20 to 10:00 IST; delayed shorts / long breaks until 10:30" : "5m closes 09:20 to 10:00 IST (delayed shorts until 10:30)" },
      { label: "Stop past the day's high", value: Number(cfg.wickStopMaxPct ?? 0) > 0 ? `When the day's high${cfg.fadeLongs === true ? " (long: low)" : ""} is beyond the % stop but within ${cfg.wickStopMaxPct}% of the price: stop just past it, fewer shares, same max loss` : "Off" },
      { label: "Re-entry after a stop-out", value: Number(cfg.fadeReentries ?? 0) > 0 ? `Up to ${cfg.fadeReentries}x a day: the same stock again on a 5m close back below VWAP${cfg.fadeLongs === true ? " (long: above)" : ""}, until 11:30` : "Off" },
      { label: "Room to yesterday's low", value: Number(cfg.skipNearPdlR ?? 0) > 0 ? `Skip when yesterday's low${cfg.fadeLongs === true ? " (long: high)" : ""} is less than ${cfg.skipNearPdlR}x the stop away` : "Off" },
      { label: "When Fade finds 0 trades", value: cfg.rangeFallback !== false && cfg.pickerFallback !== false ? "Shorts tight 5-day range breakdowns (5D range <= 4.5%, ATR >= 1.8%, red close < 5D low, >= 0.5% down & < VWAP, vol >= 1.5x, Fade ATR SL, +0.2R @ 1R) until 13:00" : cfg.pickerFallback === false ? "Nothing to trade: the day ends" : "Your Intraday Stock Picker (same account, paper/live) is started for the rest of the day" },
      { label: "Run-up short add-on", value: cfg.runShort === true ? "On: any liquid stock up >= 4% from its open with >= 2x usual volume is shorted on the same rollover (5m closes 09:30 to 10:15); 1 extra trade a day, same stop and exits" : "Off" },
    );
  } else if (strategy.type === "STOCKS_IN_PLAY" && cfg.setup === "OI") {
    entry.push(
      { label: "Setup", value: "OI short build-up (pre-open)" },
      { label: "Signal", value: "From NSE's end-of-day files: yesterday the stock fell >= 3% (under 25%) while its total stock-futures OI rose 5% to 80%; not an expiry day, >= ₹25 Cr traded. Biggest OI rise first" },
      { label: "Entry", value: "SELL LIMIT 5% under yesterday's close, sent at 09:00 in the pre-open auction; fills at the 09:15 opening price, no fill (no trade) on a bigger gap down" },
      { label: "Trades a day", value: "1 (the top pick)" },
      { label: "Starts", value: "By itself at 08:50; needs a Kite login before 09:00" },
    );
  } else if (strategy.type === "STOCKS_IN_PLAY" && cfg.setup === "OI_LIVE") {
    const vwapOn = cfg.requireVwap !== false;
    const minAtr = Number(cfg.minAtrPct ?? (vwapOn ? 2 : 0));
    const gates = [
      vwapOn ? "on VWAP side" : null,
      vwapOn ? "volume pace >= 1.3x" : null,
      minAtr > 0 ? `14D ATR >= ${minAtr}%` : null,
    ].filter(Boolean).join(", ");
    entry.push(
      { label: "Setup", value: "OI build-up (live)" },
      { label: "Stocks scanned", value: `Every F&O stock on the live OI board (futures OI vs yesterday's NSE file)${gates ? ` — ${gates}` : ""}` },
      { label: "Signal", value: cfg.allowLongs === false ? "Price >= 1% below yesterday's close with futures OI >= 5% up (short build-up): SHORT" : "Price >= 1% below yesterday's close with futures OI >= 5% up: SHORT; price >= 1% above with OI >= 5% up: BUY" },
      { label: "Entry", value: "Market order on the first board minute a stock qualifies (biggest OI rise first); stocks at their price band are skipped" },
      { label: "Entry window", value: "09:21 to 11:00 IST" },
      { label: "Trades a day", value: "1" },
    );
  } else if (strategy.type === "STOCKS_IN_PLAY" && cfg.setup === "TREND") {
    entry.push(
      { label: "Setup", value: "15/40 EMA trend" },
      { label: "Stocks scanned", value: `NIFTY 500 + F&O, price >= ₹${cfg.minPrice ?? 50}, avg daily value >= ₹${cfg.minAvgValueCr ?? 10} Cr` },
      { label: "Watched", value: `The ${cfg.watchCount ?? 1} stock${Number(cfg.watchCount ?? 1) > 1 ? "s" : ""} with the highest first 5m candle volume vs its 10-day average` },
      { label: "Signal", value: "Each side's first 15/40 EMA crossover of the day on the 5m chart, with the close above VWAP (long) or below it (short)" },
      { label: "With the gap only", ...toggle(cfg.withGapOnly !== false, "A gap-up stock is never shorted, a gap-down stock never bought") },
      { label: "Entry", value: "Market order right after the 5m close with the crossover" },
      { label: "Entry window", value: "5m closes 09:25 to 14:30 IST" },
    );
  } else if (strategy.type === "STOCKS_IN_PLAY") {
    const minAtr = Number(cfg.minAtrPct ?? 0);
    const orbFilters = [
      `First 5m candle volume >= ${cfg.minRvol ?? 10}x its 10-day average`,
      cfg.requireVwap ? "on VWAP side at entry" : null,
      minAtr > 0 ? `14D ATR >= ${minAtr}%` : null,
      cfg.oiBoost ? "futures OI buildup prioritised" : null,
    ].filter(Boolean).join(" · ");
    entry.push(
      { label: "Setup", value: cfg.requireVwap || cfg.oiBoost || minAtr > 0 ? "Opening-range break (Radar Confluence)" : "Opening-range break" },
      { label: "Stocks scanned", value: `NIFTY 500 + F&O, price >= ₹${cfg.minPrice ?? 50}, avg daily value >= ₹${cfg.minAvgValueCr ?? 25} Cr` },
      { label: "In play when", value: orbFilters },
      { label: "Direction", value: cfg.allowLongs === true ? "Short red first candles, buy green ones" : "Short red first candles only" },
      { label: "Entry", value: "Market order on the break of the first candle" },
      { label: "Entry window", value: `09:20 to ${cfg.entryCutoffTime ?? "15:00"} IST` },
    );
  }

  const risk: Row[] = [
    { label: "Position sizing", value: sizing(ctx) },
    {
      label: "Max loss per trade",
      value: strategy.type === "STOCKS_IN_PLAY"
        ? Number(cfg.riskPct ?? 0) > 0
          ? `${cfg.riskPct}% of free funds (fallback ${rs(cfg.stopLossRs)}${Number(cfg.maxRiskRs ?? 0) > 0 ? `, cap ${rs(cfg.maxRiskRs)}` : ""})`
          : rs(cfg.stopLossRs)
        : undefined,
      tone: "loss",
    },
    { label: "Stop-loss", value: stopLoss(ctx), tone: "loss" },
    { label: "Max trades per day", value: String(cfg.maxTradesPerDay ?? 1) },
    { label: "Max losses per day", value: cfg.maxLossesPerDay !== undefined || is15Min ? String(cfg.maxLossesPerDay ?? 1) : undefined },
    { label: "Daily loss limit", value: rs(cfg.dailyMaxLossRs), tone: "loss" },
    { label: "Max capital", value: strategy.type === "STOCKS_IN_PLAY" ? undefined : rs(cfg.maxCapital) },
  ];

  const exits: Row[] = [
    { label: "Target", value: targetText(ctx), tone: "profit" },
    { label: "Daily profit target", value: rs(cfg.dailyTargetRs), tone: "profit" },
    {
      label: "Partial booking",
      ...(is15Min
        ? toggle(cfg.enablePartialBooking, `${cfg.partialBookingPct ?? 50}% at +${cfg.partialBookingR ?? 1.8}R, runner trails`)
        : isEmaVwap && !cfg.exitExactAtTarget && (cfg.targetMode === "PARTIAL" || cfg.targetMode === "QUICK")
          ? { value: "Half at the first target, runner exits on a 15-EMA candle close" }
          : { value: undefined }),
    },
    { label: "Breakeven lock", value: is15Min ? `At +${cfg.breakevenTriggerR ?? 1.2}R` : undefined },
    { label: "Structural candle SL", ...(is15Min ? toggle(cfg.useStructuralCandleSl, "OR-midpoint / sweep SL") : { value: undefined }) },
    { label: "Stagnation exit", value: isEmaVwap ? stagnationText(cfg.stagnationMinutes) : is15Min ? (Number(cfg.stagnationMinutes ?? 45) === 0 ? "Off" : `Closes flat options (±0.35R) after ${cfg.stagnationMinutes ?? 45} min`) : undefined },
    { label: "Profit lock", ...(isEmaVwap && !cfg.exitExactAtTarget && (cfg.targetMode ?? "EMA") === "EMA" ? toggle(cfg.profitLock, "+1.5R → stop +0.5R, +3R → stop +2R") : { value: undefined }) },
    { label: "Slow trail", ...(isEmaVwap && !cfg.exitExactAtTarget && (cfg.targetMode ?? "EMA") === "EMA" ? toggle(cfg.slowTrail, "after +1.5R, exit on the 40-EMA") : { value: undefined }) },
    { label: "Min day move", value: isEmaVwap ? (cfg.minDayMovePct === undefined || cfg.minDayMovePct === null ? "1.5% past prev close" : Number(cfg.minDayMovePct) > 0 ? `${Number(cfg.minDayMovePct)}% past prev close` : "Off") : undefined },
    { label: "Max stop distance", value: isEmaVwap ? `${Number(cfg.maxStopPct) > 0 ? Number(cfg.maxStopPct) : 1.2}% of entry` : undefined },
    {
      label: "Entry cutoff",
      value: strategy.type === "STOCK_IRON_CONDOR"
        ? (cfg.entryCutoffTime ? `${cfg.entryCutoffTime} IST` : undefined)
        : `${cfg.entryCutoffTime || cfg.primeWindowEndTime || (isEmaVwap ? "09:45" : strategy.type === "NIFTY_OPTIONS_SCALPER" ? "13:45" : "15:00")} IST`,
    },
    {
      label: "Auto square-off",
      value: strategy.type === "STOCK_IRON_CONDOR"
        ? "Positional (NRML · T-5 DTE exit)"
        : `${cfg.squareOffTime || "15:05"} IST`,
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">Read-only summary of how this strategy trades.</p>
        <Button asChild size="default" className="shrink-0">
          <Link href={`/strategies/${id}/edit`}>
            <Pencil className="h-4 w-4" aria-hidden /> Edit
          </Link>
        </Button>
      </div>
      <SectionCard title="Instrument" icon={<SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />}>
        <Rows rows={instrument} />
      </SectionCard>
      <SectionCard title="Entry rules" icon={<Zap className="h-3.5 w-3.5" aria-hidden />}>
        <Rows rows={entry} />
      </SectionCard>
      <SectionCard title="Risk" icon={<Shield className="h-3.5 w-3.5" aria-hidden />}>
        <Rows rows={risk} />
      </SectionCard>
      <SectionCard title="Exits" icon={<LogOut className="h-3.5 w-3.5" aria-hidden />}>
        <Rows rows={exits} />
      </SectionCard>
    </div>
  );
}
