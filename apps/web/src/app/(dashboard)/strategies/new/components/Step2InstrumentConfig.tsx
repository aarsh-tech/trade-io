"use client";

import React from "react";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import { StrategyFormState, getLotSize } from "../types";
import { marketApi } from "@/lib/api";
import { Field, NumberField, Section } from "../../_components/form-ui";
import { BrokerPicker } from "../../_components/broker-picker";
import { InstrumentSearch, type InstrumentHit } from "../../_components/instrument-search";
import type { BrokerAccount } from "../types";

interface Step2Props {
  form: StrategyFormState;
  set: (k: keyof StrategyFormState, v: any) => void;
  brokers: BrokerAccount[];
  brokersLoading?: boolean;
  brokersError?: boolean;
  onRetryBrokers?: () => void;
}

export function Step2InstrumentConfig({ form, set, brokers, brokersLoading, brokersError, onRetryBrokers }: Step2Props) {
  const selectInstrument = (item: InstrumentHit) => {
    set("symbol", item.symbol);
    set("exchange", item.exchange);
    set("instrumentType", item.segment === "NFO-OPT" || item.segment === "BFO-OPT" ? "OPTION" : (item.segment === "INDICES" ? "INDEX" : "STOCK"));
    if (item.lotSize && item.lotSize > 0) {
      set("lotSize", item.lotSize);
    }
  };

  React.useEffect(() => {
    if (!form.symbol || form.symbol === "AUTO") return;
    let isMounted = true;
    marketApi.getLotSize(form.symbol, form.brokerAccountId)
      .then((res: any) => {
        if (isMounted && res.data?.lotSize) {
          set("lotSize", res.data.lotSize);
        }
      })
      .catch(() => {});
    return () => {
      isMounted = false;
    };
  }, [form.symbol, form.brokerAccountId]);

  return (
    <div className="space-y-5">
      <Section title="Broker account" description="Used for live prices and lot sizes, and for orders when you trade live.">
        <BrokerPicker
          brokers={brokers}
          loading={brokersLoading}
          error={brokersError}
          value={form.brokerAccountId}
          onChange={(id) => set("brokerAccountId", id)}
          onRetry={onRetryBrokers}
        />
      </Section>

      {/* ── STOCKS-IN-PLAY BREAKOUT: STOCK SELECTION AND TIMING ── */}
      {form.type === "STOCKS_IN_PLAY" && (
        <>
          <Section title="Setup" description="The fade, trend and opening-range setups use the same 09:20 opening-volume scan. The OI setup instead trades yesterday's NSE futures data in the pre-open auction.">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {([
                {
                  value: "TREND",
                  title: "15/40 EMA trend",
                  text: "Watches the stock with the biggest opening volume and takes its first 15/40 EMA crossover on the 5m chart (long above VWAP, short below), only in the direction of the gap. Stop at the day low/high, rides until the EMAs cross back.",
                },
                {
                  value: "FADE",
                  title: "In-play Fade",
                  text: "Stock gapped up on 10x opening volume, then MFI, Stochastic or CMF turns down from overbought by 10:00: short it (if > 4.5% off high, waits for red < VWAP & prior low). Optional long side on gap-down stocks. Volatility-scaled SL, +1R infinite trail.",
                },
                {
                  value: "OI",
                  title: "OI short build-up (pre-open)",
                  text: "Shorts the stock that fell 3% or more yesterday while its futures open interest rose the most (5–80%), in the 09:00–09:07 pre-open auction, so it fills at the 09:15 opening price. 1% stop, 3x target, else 15:05. 1 trade a day. Runs alongside the In-play Fade as a separate strategy.",
                },
                {
                  value: "OI_LIVE",
                  title: "OI build-up (live)",
                  text: "Reads the live OI board every minute from 09:21 to 11:00 and takes the first F&O stock whose price is 1% or more against yesterday's close while its futures open interest is 5% or more above yesterday's: short build-up → short, long build-up → buy. 1.8% stop, no target, held to 15:05. 1 trade a day. Relies on live intraday OI snapshots (not historically backtested). Runs alongside the In-play Fade as a separate strategy.",
                },
                {
                  value: "ORB",
                  title: "Opening-range break",
                  text: "Shorts the break of a red first candle's low. ATR stop, no target: held to 15:05.",
                },
              ] as const).map((o) => (
                <label
                  key={o.value}
                  className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors hover:bg-muted ${form.sipSetup === o.value ? "border-primary bg-muted" : "border-border bg-card"}`}
                >
                  <input
                    type="radio"
                    name="sipSetup"
                    checked={form.sipSetup === o.value}
                    onChange={() => {
                      set("sipSetup", o.value);
                      // Each setup's backtested defaults for the fields they share.
                      set("maxTradesPerDay", o.value === "ORB" ? "2" : "1");
                      set("sipMinAvgValueCr", o.value === "ORB" ? "25" : "10");
                      if (o.value === "OI") { set("sipStopPct", "1"); set("sipTargetR", "3"); }
                      if (o.value === "OI_LIVE") { set("sipStopPct", "1.8"); set("sipTargetR", "2.5"); set("sipBreakevenAtR", "1.2"); set("sipBreakevenLockR", "0.2"); set("sipProfitLock", true); set("sipAllowLongs", true); set("sipRequireVwap", true); set("sipMinAtrPct", "2"); set("sipStopAtrMult", "0.4"); }
                      if (o.value === "FADE" && (form.sipSetup === "OI" || form.sipSetup === "OI_LIVE")) { set("sipStopPct", "1.2"); set("sipTargetR", "0"); set("sipStopAtrMult", "0.4"); }
                      if (o.value === "ORB" && form.sipSetup === "OI_LIVE") set("sipAllowLongs", false);
                    }}
                    className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer"
                  />
                  <span>
                    <span className="block text-xs font-semibold text-foreground">{o.title}</span>
                    <span className="block text-xs text-muted-foreground">{o.text}</span>
                  </span>
                </label>
              ))}
            </div>
          </Section>

          <Section
            title="Which stocks it trades"
            description={
              form.sipSetup === "OI_LIVE"
                ? "No symbol to pick. Every F&O stock on the OI build-up board (cash price vs yesterday's close, total stock-futures OI vs yesterday's from NSE's file). A stock at its price band in the trade's direction is skipped (an order there may not fill), as are NSE surveillance (ASM/GSM) stocks and stocks Zerodha blocks for intraday."
                : form.sipSetup === "OI"
                ? "No symbol to pick. Before the open the strategy reads NSE's end-of-day F&O and cash-market files for the previous trading day and keeps the stocks that fell 3% or more (less than 25%) while their total stock-futures open interest rose 5% to 80% (fresh shorts), skipping expiry days and stocks that traded under ₹25 Cr. It shorts only the one with the biggest OI rise."
                : form.sipSetup === "TREND"
                ? "No symbol to pick. At 09:20 the strategy ranks every NIFTY 500 and F&O stock by its first 5-minute candle volume against its usual opening volume and watches the top one(s) for the rest of the session."
                : form.sipSetup === "FADE"
                ? `No symbol to pick. At 09:20 the strategy checks every NIFTY 500 and F&O stock and keeps the ones that opened above yesterday's close${form.sipFadeLongs ? " (short side) or below it (long side)" : ""} with a first 5-minute candle far above their usual opening volume. Stocks within 2.5% of the circuit they would have to exit into are skipped.`
                : "No symbol to pick. At 09:20 the strategy checks every NIFTY 500 and F&O stock and keeps the ones whose first 5-minute candle traded far above their usual opening volume (news, results, block deals)."
            }
          >
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {form.sipSetup === "TREND" && (
                <NumberField
                  label="Stocks watched"
                  value={form.sipWatchCount}
                  onChange={(v) => set("sipWatchCount", v)}
                  min={1}
                  hint="Highest opening volume first (default: 1 stock)."
                />
              )}
              {form.sipSetup !== "TREND" && form.sipSetup !== "OI" && form.sipSetup !== "OI_LIVE" && (
              <NumberField
                label="Opening volume multiple"
                value={form.sipMinRvol}
                onChange={(v) => set("sipMinRvol", v)}
                min={2}
                decimal
                hint="First 5-minute candle volume vs its 10-day average (default: 10x; lower values trigger more signals)."
              />
              )}
              {form.sipSetup === "OI_LIVE" ? (
              <>
              <div className="rounded-lg border border-border bg-card p-3 text-xs text-muted-foreground sm:col-span-2">
                1 trade a day: the first stock to qualify. If several qualify in the same minute, the biggest OI rise goes first. Every stock that qualifies is written to the console, traded or not, so the rule can be checked after a few weeks.
              </div>
              <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-card p-3 transition-colors hover:bg-muted sm:col-span-2">
                <input
                  type="checkbox"
                  checked={form.sipAllowLongs === true}
                  onChange={(e) => set("sipAllowLongs", e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border"
                />
                <span>
                  <span className="block text-xs font-semibold text-foreground">Also buy long build-ups</span>
                  <span className="block text-xs text-muted-foreground">Price 1% or more above yesterday&apos;s close with futures OI 5% or more up. Off = short build-ups only.</span>
                </span>
              </label>
              </>
              ) : form.sipSetup === "OI" ? (
              <div className="rounded-lg border border-border bg-card p-3 text-xs text-muted-foreground sm:col-span-2">
                1 trade a day: the top pick only. A later pick is used only when the top one cannot be sized with your capital or another strategy already holds it.
              </div>
              ) : (
              <NumberField
                label={form.sipSetup === "FADE" && form.sipFadeLongs ? "Trades per day (short + long together)" : "Max positions (= trades per day)"}
                value={form.maxTradesPerDay}
                onChange={(v) => set("maxTradesPerDay", v)}
                min={1}
                hint={
                  form.sipSetup === "TREND"
                    ? "Default 1: the first crossover that passes the rules takes the day."
                    : form.sipSetup === "FADE"
                    ? "Default 1: takes the earliest qualifying signal of the day."
                    : "Positions can be open together; capital is split between them (default: 2)."
                }
              />
              )}
              {form.sipSetup === "TREND" && (
              <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-card p-3 transition-colors hover:bg-muted sm:col-span-2">
                <input
                  type="checkbox"
                  checked={form.sipWithGapOnly !== false}
                  onChange={(e) => set("sipWithGapOnly", e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border"
                />
                <span>
                  <span className="block text-xs font-semibold text-foreground">Only trade with the gap</span>
                  <span className="block text-xs text-muted-foreground">A stock that opened above yesterday&apos;s close is only bought, one that opened below it only shorted.</span>
                </span>
              </label>
              )}
              {form.sipSetup === "FADE" && (
              <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-card p-3 transition-colors hover:bg-muted sm:col-span-2">
                <input
                  type="checkbox"
                  checked={form.sipFadeLongs === true}
                  onChange={(e) => set("sipFadeLongs", e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border"
                />
                <span>
                  <span className="block text-xs font-semibold text-foreground">Also trade the long side (gap-down stocks)</span>
                  <span className="block text-xs text-muted-foreground">On a gap-down stock in play, an oversold turn-up (MFI, Stochastic or CMF) by 10:00 arms a long, bought only if price then breaks the first 5-minute candle&apos;s high within 30 minutes. Same stop, target and stop ladder. The trades per day cover both sides: the first entry of the day, short or long, takes it (a short wins a tie).</span>
                </span>
              </label>
              )}
              {form.sipSetup === "FADE" && (
              <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-card p-3 transition-colors hover:bg-muted sm:col-span-2">
                <input
                  type="checkbox"
                  checked={form.sipRunShort === true}
                  onChange={(e) => set("sipRunShort", e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border"
                />
                <span>
                  <span className="block text-xs font-semibold text-foreground">Add-on: run-up short (optional, 1 extra trade a day)</span>
                  <span className="block text-xs text-muted-foreground">Any liquid stock that is up 4% or more from today&apos;s open, with at least 2x its usual volume so far, is shorted on the same overbought rollover on a 5-minute close from 09:30 to 10:15. Same stop, target and stop ladder as the fade. It runs as its own extra trade on top of the fade, so a day can have one more trade and one more stop.</span>
                </span>
              </label>
              )}
              {form.sipSetup === "FADE" && (
              <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-card p-3 transition-colors hover:bg-muted sm:col-span-2">
                <input
                  type="checkbox"
                  checked={form.sipRangeFallback === true}
                  onChange={(e) => set("sipRangeFallback", e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border"
                />
                <span>
                  <span className="block text-xs font-semibold text-foreground">Tight 5-day range breakdown fallback (off by default)</span>
                  <span className="block text-xs text-muted-foreground">When Fade finishes with 0 trades today, shorts tight 5-day range breakdowns (&lt;= 4.5% 5D range, ATR &gt;= 1.8%, red close &lt; 5D low, &gt;= 0.5% down &amp; &lt; VWAP, vol &gt;= 1.5x) until 13:00. Keep off for highest PF and monthly consistency (26/27 green).</span>
                </span>
              </label>
              )}
              {form.sipSetup === "ORB" && (
              <>
              <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-card p-3 transition-colors hover:bg-muted sm:col-span-2">
                <input
                  type="checkbox"
                  checked={form.sipAllowLongs === true}
                  onChange={(e) => set("sipAllowLongs", e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border"
                />
                <span>
                  <span className="block text-xs font-semibold text-foreground">Also buy stocks whose first candle is green</span>
                  <span className="block text-xs text-muted-foreground">Off by default; when disabled, only red first-candle breakdowns are traded.</span>
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-card p-3 transition-colors hover:bg-muted sm:col-span-2">
                <input
                  type="checkbox"
                  checked={form.sipRequireVwap === true && form.sipOiBoost === true}
                  onChange={(e) => {
                    const on = e.target.checked;
                    set("sipRequireVwap", on);
                    set("sipOiBoost", on);
                    set("sipMinAtrPct", on ? "2" : "0");
                    if (on) {
                      set("sipStopAtrMult", "0.4");
                      set("sipTargetR", "2.5");
                      set("sipBreakevenAtR", "1.2");
                      set("sipBreakevenLockR", "0.2");
                      set("sipProfitLock", true);
                    } else {
                      set("sipStopAtrMult", "0");
                      set("sipTargetR", "0");
                      set("sipBreakevenAtR", "0");
                      set("sipProfitLock", false);
                    }
                  }}
                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border"
                />
                <span>
                  <span className="block text-xs font-semibold text-foreground">Radar Confluence Mode (VWAP + ATR ≥ 2% + OI boost + 2.5R / +1.2R BE)</span>
                  <span className="block text-xs text-muted-foreground">Mirrors the In-Play Radar ORB Short rules: requires VWAP alignment, ATR ≥ 2%, prioritizes live Futures OI build-up, and uses ATR-scaled SL + 2.5R target + +1.2R breakeven lock (cuts 2y drawdown from ₹19k to ₹5.1k at 55.6% win rate).</span>
                </span>
              </label>
              </>
              )}
            </div>
          </Section>

          <Section
            title="Timing"
            description={
              form.sipSetup === "OI_LIVE"
                ? "Starts at 09:15 with your other strategies. From 09:21 to 11:00 it reads the OI board once a minute; the market order goes in within seconds of the first stock that qualifies, with the stop on the exchange right after. The position is held until its stop (or target, if set) or the 15:05 square-off. Nothing qualifying by 11:00 = no trade that day."
                : form.sipSetup === "OI"
                ? "Starts by itself at 08:50 (log in to Kite before 09:00). The SELL LIMIT, 5% under yesterday's close, goes in at 09:00; the exchange's pre-open auction fills it at the 09:15 opening price. If the stock opens more than 5% lower there is no fill and no trade that day. The exchange stop goes in at 09:15, then the position is held until its target, its stop or the 15:05 square-off."
                : form.sipSetup === "TREND"
                ? "Crossovers are checked on every 5-minute close from 09:25 to 14:30; only each side's first one of the day counts, and the order goes in within seconds of that close. The trade exits on the 5-minute close where the 15-EMA crosses back, at its stop, or at the 15:05 square-off."
                : form.sipSetup === "FADE"
                ? `Signals are checked on the 5-minute closes from 09:20 to 10:00; over-extended shorts (> 4.5% off high) wait up to 10:30 for a red close below VWAP & prior bar's low.${form.sipFadeLongs ? " Longs wait up to 30 minutes for the first-candle high to break (until 10:30 at the latest)." : ""} A position is held until its target, trailing stop or the 15:05 square-off.`
                : "Entries happen the moment price breaks the first candle (shorts: its low). Every position is held until its stop or the 15:05 square-off."
            }
          >
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {form.sipSetup === "ORB" && (
              <Field label="No new entries from" hint="IST. Open positions are still managed until 15:05.">
                {(a11y) => (
                  <Input
                    {...a11y}
                    type="time"
                    value={form.sipEntryCutoffTime}
                    onChange={(e) => set("sipEntryCutoffTime", e.target.value)}
                    className="font-semibold tabular-nums"
                  />
                )}
              </Field>
              )}
              <div className="rounded-lg border border-border bg-card p-3 text-xs text-muted-foreground">
                <span className="block font-semibold text-foreground">Product: MIS (intraday)</span>
                Short selling needs MIS. Stocks where Zerodha blocks MIS are skipped.
              </div>
            </div>
          </Section>
        </>
      )}

      {/* ── STOCK IRON CONDOR (ALWAYS HEDGED, AUTO TOP-2 BLUE CHIPS) ── */}
      {form.type === "STOCK_IRON_CONDOR" && (
        <div className="space-y-4">
          <div className="p-4 rounded-lg border-2 border-profit/30 bg-profit-subtle space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-semibold text-foreground">Top-2 Blue-Chip Stock Iron Condor (AUTO, NRML)</p>
              <Badge variant="outline" className="text-[11px] font-semibold border-profit/40 text-profit">Always Hedged</Badge>
            </div>
            <p className="text-xs text-foreground/85 leading-relaxed">
              Automatically scans NSE F&amp;O blue chips (avg daily turnover ≥ ₹{form.icMinAvgValueCr || "250"} Cr, ATR ≤ {form.icMaxAtrPct || "2.4"}%, RSI {form.icRsiLo || "40"}–{form.icRsiHi || "60"}) and enters up to{" "}
              <strong>{form.icMaxPositions || "2"} concurrent Iron Condors</strong> ({form.icOtmPct || "4"}% OTM shorts + {form.icWingPct || "5"}% protective wings). Buys hedge wings first before selling shorts, books{" "}
              <strong>₹{form.icBookProfitPerLot || "2500"}/lot</strong> and rotates to the next calm stock, and enforces NSE F&amp;O Ban + {form.icPreEvBlockDays || "10"}-day earnings blackouts and T-{form.icExitDte || "5"} expiry cutoffs.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label="Entry scan start (IST)">
              {(a11y) => (
                <Input {...a11y} type="time" value={form.icEntryStartTime ?? "09:30"} onChange={(e) => set("icEntryStartTime", e.target.value)} className="font-semibold tabular-nums" />
              )}
            </Field>
            <Field label="Entry scan cutoff (IST)">
              {(a11y) => (
                <Input {...a11y} type="time" value={form.icEntryCutoffTime ?? "15:15"} onChange={(e) => set("icEntryCutoffTime", e.target.value)} className="font-semibold tabular-nums" />
              )}
            </Field>
          </div>
          <div className="rounded-lg border border-border bg-card p-3 text-xs text-muted-foreground">
            <span className="block font-semibold text-foreground">Product: NRML (Positional)</span>
            Positions are held overnight across days (exempt from the 15:05 MIS square-off) until profit booking, touch SL, T-{form.icExitDte || "5"} expiry cutoff, or 1 day before a scheduled NSE event.
          </div>
        </div>
      )}

      {/* ── STANDARD INSTRUMENT SELECTOR FOR OTHER STRATEGIES OR MANUAL MODE ── */}
      {form.type !== "STOCKS_IN_PLAY" && form.type !== "NIFTY_OPTIONS_SCALPER" && form.type !== "STOCK_IRON_CONDOR" && (
        <>
          <div className="space-y-3">
            <InstrumentSearch onSelect={selectInstrument} label="Search symbol (stock, option or future)" placeholder="e.g. RELIANCE, APOLLOHOSP, NIFTY 22000 CE" />

            <div className="flex items-center justify-between p-4 rounded-lg bg-secondary/40 border border-border">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wider text-foreground/75 font-medium">Current Selection</p>
                <div className="flex items-center gap-2.5 mt-0.5">
                  <p className="text-sm font-semibold text-foreground">{form.symbol} <span className="text-xs font-semibold text-foreground/75 font-medium">({form.exchange})</span></p>
                  {(form.lotSize || getLotSize(form.symbol, form.lotSize)) > 1 && (
                    <span className="text-xs font-semibold text-warn bg-warn-subtle border border-warn/60 px-2.5 py-0.5 rounded-md">
                      1 Lot = {form.lotSize || getLotSize(form.symbol, form.lotSize)} Qty
                    </span>
                  )}
                </div>
              </div>
              <Badge variant="secondary" className="font-semibold text-xs">{form.instrumentType}</Badge>
            </div>
          </div>

          {form.type === "BREAKOUT_15MIN" && (
            <div className="flex items-start gap-3 p-4 rounded-lg border-2 border-primary/30 bg-brand-subtle">
              <Sparkles className="h-5 w-5 text-accent-foreground shrink-0 mt-0.5" />
              <div className="text-xs space-y-1">
                <p className="font-semibold text-foreground">Strict Risk Sizing &amp; Exchange Server SL Active</p>
                <p className="text-xs text-foreground font-medium leading-relaxed font-normal">
                  Automatically queries live Zerodha cash margin. Sizes quantity strictly by your Stop Loss ₹ (never risking more than configured) and caps capital deployment at 25% (5x MIS leverage). Arms a server-side SL-L order at Zerodha on entry fill and monitors Target 1 (+2R) for uncapped momentum trailing.
                </p>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="text-xs sm:text-sm font-semibold text-foreground block">
                  {form.type === "BREAKOUT_15MIN" ? "Minimum / Base Lots" : "Number of Lots"}
                </label>
                <span className="text-xs font-semibold text-warn bg-warn-subtle border border-warn/60 px-2.5 py-0.5 rounded-md">
                  1 Lot = {form.lotSize || getLotSize(form.symbol, form.lotSize)} Qty
                </span>
              </div>
              <Input
                type="number"
                min={1}
                value={form.lots}
                onChange={(e) => set("lots", e.target.value)}
                className="font-semibold text-xs h-10 bg-background border-border text-foreground rounded-lg"
              />
              <p className="text-xs text-foreground/75 font-medium mt-1">
                {form.type === 'BREAKOUT_15MIN'
                  ? 'Dynamic Margin Allocation: Auto-scales lots from Zerodha cash (85% deployed, 15% buffer)'
                  : form.symbol === 'AUTO'
                  ? 'Quantity will be dynamically calculated to achieve target'
                  : `Total Quantity: ${Number(form.lots) * (form.lotSize || getLotSize(form.symbol, form.lotSize))} shares`}
              </p>
            </div>
            <div>
              <Label className="text-xs sm:text-sm font-semibold text-foreground mb-2 block">Product Type</Label>
              <Select value={form.product} onValueChange={(v) => set("product", v)}>
                <SelectTrigger className="h-10 bg-background text-xs font-semibold">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="MIS">MIS (Intraday)</SelectItem>
                  <SelectItem value="NRML">NRML (Overnight)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </>
      )}

      {form.type === "NIFTY_OPTIONS_SCALPER" && (
        <div className="space-y-4">
          <div className="p-4 rounded-lg bg-info-subtle border border-info/30 space-y-1.5">
            <p className="text-xs sm:text-sm font-semibold text-foreground">Live Kite Option-Chain &amp; 5-Level Depth Scalper</p>
            <p className="text-xs text-foreground/80 leading-relaxed">
              Reads near-month Futures price action + VWAP/ADX/ATR alongside live Kite Option Chain ΔOI (ATM±2), ATM straddle expansion, and 5-level bid/ask spread &amp; liquidity depth. Skips flat or noisy days automatically (0 trades/day is normal).
            </p>
          </div>

          <div>
            <label className="text-xs sm:text-sm font-semibold text-foreground mb-2 block">Choose Index</label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[
                { label: "NIFTY 50 (NFO Options)", sym: "NIFTY 50", exch: "NSE", lot: 65, sl: "1200", tgt: "1800", maxPrem: "400", spread: "0.5", autoName: "NIFTY Option Chain Scalper" },
                { label: "SENSEX (BFO Options)", sym: "SENSEX", exch: "BSE", lot: 20, sl: "1500", tgt: "2250", maxPrem: "1200", spread: "1.75", autoName: "SENSEX Option Chain Scalper" },
              ].map((p) => {
                const selected = form.symbol.toUpperCase().includes(p.sym === "SENSEX" ? "SENSEX" : "NIFTY");
                return (
                  <button
                    key={p.sym}
                    type="button"
                    onClick={() => {
                      set("symbol", p.sym);
                      set("exchange", p.exch);
                      set("instrumentType", "INDEX");
                      set("lotSize", p.lot);
                      set("stopLossRs", p.sl);
                      set("targetRs", p.tgt);
                      set("maxPremium", p.maxPrem);
                      set("scalperMaxSpreadPts", p.spread);
                      if (!form.name.trim() || form.name === "NIFTY Option Chain Scalper" || form.name === "SENSEX Option Chain Scalper") {
                        set("name", p.autoName);
                      }
                    }}
                    className={cn(
                      "text-xs p-3.5 rounded-lg border text-left transition-all bg-card",
                      selected ? "border-primary bg-brand-subtle/40 ring-1 ring-primary/30 font-semibold" : "border-border hover:border-primary/50"
                    )}
                  >
                    <p className="font-semibold text-xs sm:text-sm text-foreground">{p.label}</p>
                    <p className="text-xs text-muted-foreground mt-0.5">1 Lot = {p.lot} Qty · Default spread cap {p.spread} pts</p>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <NumberField
              label="Lots"
              value={form.lots}
              onChange={(v) => set("lots", v)}
              min={1}
              hint={`Total Qty = ${Number(form.lots || 1) * (form.lotSize || getLotSize(form.symbol, form.lotSize))}`}
            />
            <div>
              <label className="text-xs sm:text-sm font-semibold text-foreground mb-2 block">Strike Moneyness</label>
              <select
                value={form.b15Moneyness || "ITM"}
                onChange={(e) => set("b15Moneyness", e.target.value)}
                className="flex h-10 w-full rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40 font-semibold"
              >
                <option value="ITM">1-Step ITM (Recommended — higher delta, less theta)</option>
                <option value="ATM">ATM (At-The-Money)</option>
              </select>
            </div>
            <div>
              <label className="text-xs sm:text-sm font-semibold text-foreground mb-2 block">Product</label>
              <select
                value={form.product}
                onChange={(e) => set("product", e.target.value)}
                className="flex h-10 w-full rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40 font-semibold"
              >
                <option value="MIS">MIS (Intraday)</option>
                <option value="NRML">NRML (Overnight)</option>
              </select>
            </div>
          </div>
        </div>
      )}

      {/* ── Strategy-Specific Config Sections ── */}
      {form.type === "BREAKOUT_15MIN" && (
        <div className="space-y-4">
          <div className="p-4 rounded-lg bg-brand-subtle border-2 border-primary/30">
            <p className="text-xs sm:text-sm font-semibold text-accent-foreground font-semibold">🚀 15-Minute Opening Range Breakout Setup</p>
            <p className="text-xs text-foreground font-medium mt-1 leading-relaxed font-normal">
              Monitors the first 15-minute candle (09:15–09:30 AM). Enters when a 5-minute candle closes beyond the high or low with volume &amp; VWAP alignment. If a false breakout occurs, it detects the liquidity trap and reverses immediately!
            </p>
          </div>
          <div>
            <label className="text-xs sm:text-sm font-semibold text-foreground mb-2 block">Quick Instrument Presets</label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {[
                { label: "NIFTY 50 (Index Option)", sym: "NIFTY 50", exch: "NSE", type: "INDEX" as const },
                { label: "BANKNIFTY (Index Option)", sym: "BANKNIFTY", exch: "NSE", type: "INDEX" as const },
                { label: "AUTO Stock Picker", sym: "AUTO", exch: "NSE", type: "STOCK" as const },
              ].map((p) => (
                <button
                  key={p.sym}
                  type="button"
                  onClick={() => {
                    set("symbol", p.sym);
                    set("exchange", p.exch);
                    set("instrumentType", p.type);
                  }}
                  className={cn(
                    "text-xs p-3 rounded-lg border text-left transition-all font-medium bg-card",
                    form.symbol === p.sym
                      ? "border-primary bg-brand-subtle/40  text-foreground font-semibold  ring-1 ring-primary/30"
                      : "border-border hover:border-primary/50 hover:bg-accent/40 text-foreground"
                  )}
                >
                  <p className="font-semibold text-xs sm:text-sm text-foreground">{p.label}</p>
                  <p className="text-xs text-foreground/75 font-medium mt-0.5">{p.exch}:{p.sym}</p>
                </button>
              ))}
            </div>
          </div>

          {/* Lower Timeframe for Traps & Breakout Entries */}
          <div className="p-4 rounded-lg border border-border bg-card space-y-2.5">
            <div className="flex items-center justify-between">
              <div>
                <label className="text-xs sm:text-sm font-semibold text-foreground block">Entry &amp; Trap Timeframe</label>
                <p className="text-xs text-foreground/75 font-medium mt-0.5">
                  Establishes 15m range (09:15–09:30), then monitors this lower timeframe for liquidity sweep traps &amp; reclaim entries.
                </p>
              </div>
              <span className="text-xs font-semibold text-accent-foreground bg-brand-subtle border border-primary/60 px-2.5 py-0.5 rounded-full">
                Multi-Timeframe
              </span>
            </div>
            <select
              value={form.b15EntryTimeframe || "5min"}
              onChange={(e) => set("b15EntryTimeframe", e.target.value)}
              className="flex h-10 w-full rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40 font-semibold"
            >
              <option value="5min">5-Minute Candles (Recommended — Backtest-Verified ORB &amp; Trap Signals)</option>
              <option value="3min">3-Minute Candles (Faster Entry)</option>
              <option value="1min">1-Minute Candles (High Sensitivity)</option>
            </select>
          </div>
        </div>
      )}

      {form.type === "EMA_VWAP_CROSSOVER" && (
        <div className="space-y-4">
          <div>
            <label className="text-xs sm:text-sm font-semibold text-foreground mb-2 block">EMA Period</label>
            <Input type="number" value={form.emaPeriod} onChange={(e) => set("emaPeriod", e.target.value)} className="font-semibold text-xs h-10 bg-background border-border text-foreground rounded-lg" />
          </div>
          <p className="text-xs text-muted-foreground">
            Trades the stock itself (intraday). For NIFTY, BANKNIFTY or SENSEX options, use the EMA-VWAP Index Options strategy.
          </p>
          <div className="p-4 rounded-lg border border-border bg-card space-y-2.5">
            <div>
              <label htmlFor="ema-vwap-entry-tf" className="text-xs sm:text-sm font-semibold text-foreground block">Entry Timeframe</label>
              <p className="text-xs text-foreground/75 font-medium mt-0.5">
                Candles used to find entries. The stop-loss and the 15-EMA trend exit always use 5-minute candles (5-minute entries start at 09:20; 1-minute entries start at 09:16 with more frequent signals).
              </p>
            </div>
            <select
              id="ema-vwap-entry-tf"
              value={form.entryTimeframe || "5min"}
              onChange={(e) => set("entryTimeframe", e.target.value as "1min" | "5min")}
              className="flex h-10 w-full rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40 font-semibold"
            >
              <option value="5min">5-Minute Candles (Standard — trading starts 09:20)</option>
              <option value="1min">1-Minute Candles (Earlier entries — trading starts 09:16, more signals)</option>
            </select>
          </div>
          <NumberField
            label="Stocks checked per scan"
            value={form.scanDepth ?? "20"}
            onChange={(v) => set("scanDepth", v)}
            min={1}
            hint="AUTO stock selection only. The top-ranked momentum stocks checked for a setup on every scan (1 to 25); the best-scoring setup is traded."
          />
          <NumberField
            label="Setups watched at once"
            value={form.maxArmedSetups ?? "1"}
            onChange={(v) => set("maxArmedSetups", v)}
            min={1}
            hint="AUTO stock selection only (1 to 5). The best setups from each scan are all watched; the first to break its trigger is entered (if two break together, the higher score). 1 = only the top-scored setup (default)."
          />
        </div>
      )}

    </div>
  );
}
