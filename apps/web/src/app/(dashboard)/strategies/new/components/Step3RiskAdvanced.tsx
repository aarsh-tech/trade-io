"use client";

import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Shield, Target, Zap, TrendingUp, Info, Activity, Timer } from "lucide-react";
import { StrategyFormState } from "../types";
import { NumberField } from "../../_components/form-ui";

interface Step3Props {
  form: StrategyFormState;
  set: (k: keyof StrategyFormState, v: any) => void;
}

export function Step3RiskAdvanced({ form, set }: Step3Props) {
  return (
    <div className="space-y-6">

      {/* ── 15-MIN BREAKOUT RISK & DYNAMIC TRAILING CONTROLS ── */}
      {form.type === "BREAKOUT_15MIN" && (
        <div className="space-y-4">
          <div className="p-4 rounded-lg bg-brand-subtle border-2 border-primary/30 space-y-2.5">
            <div className="flex items-center gap-2">
              <Zap className="h-4 w-4 text-accent-foreground" />
              <p className="text-xs font-semibold text-accent-foreground font-semibold">
                Systematic Risk &amp; Execution Controls
              </p>
            </div>
            <div className="text-xs text-foreground font-medium mt-2 space-y-1.5 leading-relaxed font-normal">
              <p>• <strong className="text-foreground font-semibold">Live Zerodha CPR Engine</strong>: Real-time settlement Pivot, TC, BC, R1/S1, R2/S2. Blocks breakouts running into immediate CPR walls; Wide CPR days restrict to Trap Reversals only.</p>
              <p>• <strong className="text-foreground font-semibold">1-Loss &amp; Done Capital Shield</strong>: Halts strategy immediately after 1 stop-loss hit per day to cap daily drawdown.</p>
              <p>• <strong className="text-foreground font-semibold">The Banker &amp; The Runner Partial Booking</strong>: Books 50% at +1.8R, moves the remaining stop-loss toward entry cost, and lets the remaining 50% trail on EMA/VWAP.</p>
              <p>• <strong className="text-foreground font-semibold">Midday Dead-Zone Filter (12:00 – 13:00 IST)</strong>: Skips new entries during the low-liquidity midday chop zone, reserving capital for morning &amp; afternoon trends.</p>
              <p>• <strong className="text-foreground font-semibold">Adaptive OR-Midpoint &amp; Trap SL</strong>: Places ORB stops at the 15m Opening Range midpoint (instead of 250+ pt full range) and Trap stops beyond the sweep extreme, sized strictly within your ₹ stop-loss budget.</p>
              <p>• <strong className="text-foreground font-semibold">Profit-Lock Breakeven (+1.2R -&gt; +0.2R)</strong>: Moves SL to +0.2R past entry when unrealized profit reaches +1.2R, letting trades breathe past normal retests while protecting winners.</p>
            </div>
          </div>

          {/* Execution Filters */}
          <div className="p-4 rounded-lg border border-border bg-card space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Execution Filters &amp; Exit Controls
            </p>

            {/* Live Zerodha CPR S/R & Regime Filter */}
            <div className="p-3.5 rounded-lg border-2 border-primary/30 bg-brand-subtle space-y-2">
              <label className="flex items-center justify-between cursor-pointer">
                <div className="flex items-center gap-2.5">
                  <Target className="h-4 w-4 text-accent-foreground shrink-0" />
                  <div>
                    <div className="flex items-center gap-1.5">
                      <p className="text-xs font-semibold text-accent-foreground font-semibold">
                        Live Zerodha CPR Support / Resistance &amp; Regime Gate
                      </p>
                      <Badge variant="outline" className="text-[10px] font-semibold py-0 px-1.5 border-primary/40 text-accent-foreground">
                        Live Kite Data
                      </Badge>
                    </div>
                    <p className="text-xs text-foreground font-medium mt-0.5 leading-relaxed">
                      Computes Pivot, TC, BC, R1, S1, R2, S2 from previous day Zerodha settlement candles. Restricts Wide CPR days to Trap Reversals only and skips breakouts into immediate CPR hurdles (&lt; 0.35% away).
                    </p>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={form.b15EnableCprSupportResistance ?? true}
                  onChange={(e) => set("b15EnableCprSupportResistance", e.target.checked)}
                  className="h-4 w-4 rounded border-primary text-accent-foreground focus:ring-primary cursor-pointer shrink-0 ml-3"
                />
              </label>
            </div>

            {/* Banker & Runner Partial Profit Booking */}
            <div className="p-3.5 rounded-lg border-2 border-warn/30 bg-warn-subtle space-y-3">
              <label className="flex items-center justify-between cursor-pointer">
                <div className="flex items-center gap-2.5">
                  <Shield className="h-4 w-4 text-warn shrink-0" />
                  <div>
                    <div className="flex items-center gap-1.5">
                      <p className="text-xs font-semibold text-warn font-semibold">
                        Multi-Lot Partial Profit Booking (&ldquo;The Banker &amp; The Runner&rdquo;)
                      </p>
                      <Badge variant="outline" className="text-[10px] font-semibold py-0 px-1.5 border-warn/40 text-warn">
                        2-Stage Exit
                      </Badge>
                    </div>
                    <p className="text-xs text-foreground font-medium mt-0.5 leading-relaxed">
                      Books the first batch at the target R-multiple, trails the remaining stop toward entry cost, and lets the runner follow the trailing exit.
                    </p>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={form.b15EnablePartialBooking ?? true}
                  onChange={(e) => set("b15EnablePartialBooking", e.target.checked)}
                  className="h-4 w-4 rounded border-warn text-warn focus:ring-warn cursor-pointer shrink-0 ml-3"
                />
              </label>

              {(form.b15EnablePartialBooking ?? true) && (
                <div className="grid grid-cols-2 gap-3 pt-2 border-t border-warn/30">
                  <div>
                    <label className="text-xs font-semibold block mb-1 text-foreground">The Banker Booking Target (R)</label>
                    <Input
                      type="number"
                      step="0.1"
                      min={1.0}
                      max={4.0}
                      value={form.b15PartialBookingR || "1.8"}
                      onChange={(e) => set("b15PartialBookingR", e.target.value)}
                      className="font-semibold text-xs h-9 bg-background border-border text-foreground rounded-lg"
                    />
                    <p className="text-xs text-foreground/75 font-medium mt-1">
                      Target R-multiple to lock first batch (default: +1.8R)
                    </p>
                  </div>
                  <div>
                    <label className="text-xs font-semibold block mb-1 text-foreground">The Banker Allocation (%)</label>
                    <Input
                      type="number"
                      step="5"
                      min={25}
                      max={75}
                      value={form.b15PartialBookingPct || "50"}
                      onChange={(e) => set("b15PartialBookingPct", e.target.value)}
                      className="font-semibold text-xs h-9 bg-background border-border text-foreground rounded-lg"
                    />
                    <p className="text-xs text-foreground/75 font-medium mt-1">
                      % lots squared off at Target (default: 50% Banker, 50% Runner)
                    </p>
                  </div>
                </div>
              )}
            </div>

            {/* Midday Dead-Zone Filter */}
            <div className="p-3.5 rounded-lg border border-border bg-secondary/40 space-y-3">
              <label className="flex items-center justify-between cursor-pointer">
                <div className="flex items-center gap-2.5">
                  <Activity className="h-4 w-4 text-foreground/75 shrink-0" />
                  <div>
                    <div className="flex items-center gap-1.5">
                      <p className="text-xs font-semibold text-foreground">
                        Midday Dead-Zone Chop Shield (11:45 AM – 13:00 PM)
                      </p>
                      <Badge variant="outline" className="text-[10px] font-semibold py-0 px-1.5 border-border text-foreground/75">
                        Anti-Whipsaw
                      </Badge>
                    </div>
                    <p className="text-xs text-foreground font-medium mt-0.5 leading-relaxed">
                      Blocks new breakout entries during European morning transition chop. Active trailing runners continue without interruption.
                    </p>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={form.b15EnableMiddayChopFilter ?? true}
                  onChange={(e) => set("b15EnableMiddayChopFilter", e.target.checked)}
                  className="h-4 w-4 rounded border-input text-foreground/75 focus:ring-border cursor-pointer shrink-0 ml-3"
                />
              </label>

              {(form.b15EnableMiddayChopFilter ?? true) && (
                <div className="grid grid-cols-2 gap-3 pt-2 border-t border-border">
                  <div>
                    <label className="text-xs font-semibold block mb-1 text-foreground">Dead-Zone Start (IST)</label>
                    <Input
                      type="text"
                      value={form.b15MiddayDeadZoneStart || "12:00"}
                      onChange={(e) => set("b15MiddayDeadZoneStart", e.target.value)}
                      className="font-semibold text-xs h-9 bg-background border-border text-foreground rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold block mb-1 text-foreground">Dead-Zone End (IST)</label>
                    <Input
                      type="text"
                      value={form.b15MiddayDeadZoneEnd || "13:00"}
                      onChange={(e) => set("b15MiddayDeadZoneEnd", e.target.value)}
                      className="font-semibold text-xs h-9 bg-background border-border text-foreground rounded-lg"
                    />
                  </div>
                </div>
              )}
            </div>

            <label className="flex items-center justify-between p-3 rounded-lg bg-card border-2 border-border hover:bg-accent/40 transition-colors cursor-pointer">
              <div className="flex items-center gap-2.5">
                <Shield className="h-4 w-4 text-profit shrink-0" />
                <div>
                  <p className="text-xs font-semibold text-foreground">Structural Candle Stop Loss (Tight Risk)</p>
                  <p className="text-xs text-foreground/75 font-medium mt-0.5">
                    Sets SL to breakout candle extreme (45–80 pts) instead of opposite 15m range (200–350 pts)
                  </p>
                </div>
              </div>
              <input
                type="checkbox"
                checked={form.b15UseStructuralCandleSl ?? true}
                onChange={(e) => set("b15UseStructuralCandleSl", e.target.checked)}
                className="h-4 w-4 rounded border-border text-profit focus:ring-profit cursor-pointer"
              />
            </label>

            <label className="flex items-center justify-between p-3 rounded-lg bg-card border-2 border-border hover:bg-accent/40 transition-colors cursor-pointer">
              <div className="flex items-center gap-2.5">
                <Activity className="h-4 w-4 text-accent-foreground shrink-0" />
                <div>
                  <p className="text-xs font-semibold text-foreground">RSI(14) Momentum Trend Alignment</p>
                  <p className="text-xs text-foreground/75 font-medium mt-0.5">
                    Confirms active momentum expansion (RSI &gt; 55 for Long, &lt; 45 for Short)
                  </p>
                </div>
              </div>
              <input
                type="checkbox"
                checked={form.b15EnableRsiFilter ?? true}
                onChange={(e) => set("b15EnableRsiFilter", e.target.checked)}
                className="h-4 w-4 rounded border-border text-accent-foreground focus:ring-primary cursor-pointer"
              />
            </label>

            <label className="flex items-center justify-between p-3 rounded-lg bg-card border-2 border-border hover:bg-accent/40 transition-colors cursor-pointer">
              <div className="flex items-center gap-2.5">
                <Zap className="h-4 w-4 text-warn shrink-0" />
                <div>
                  <p className="text-xs font-semibold text-foreground">Profit-Lock Breakeven (+1.2R -&gt; +0.2R)</p>
                  <p className="text-xs text-foreground/75 font-medium mt-0.5">
                    Moves SL to +0.2R past entry when unrealized profit reaches the trigger R
                  </p>
                </div>
              </div>
              <input
                type="checkbox"
                checked={form.b15EnableBreakevenTrail ?? true}
                onChange={(e) => set("b15EnableBreakevenTrail", e.target.checked)}
                className="h-4 w-4 rounded border-border text-warn focus:ring-warn cursor-pointer"
              />
            </label>

            {/* 9/15 EMA & VWAP Dynamic Trailing */}
            <div className="p-3.5 rounded-lg border-2 border-profit/30 bg-profit-subtle space-y-3">
              <label className="flex items-center justify-between cursor-pointer">
                <div className="flex items-center gap-2.5">
                  <TrendingUp className="h-4 w-4 text-profit shrink-0" />
                  <div>
                    <div className="flex items-center gap-1.5">
                      <p className="text-xs font-semibold text-profit font-semibold">
                        Dynamic EMA &amp; VWAP Trend Trailing (Uncapped Runner)
                      </p>
                      <Badge variant="outline" className="text-[10px] font-semibold py-0 px-1.5 border-profit/40 text-profit">
                        Trend Trail
                      </Badge>
                    </div>
                    <p className="text-xs text-foreground font-medium mt-0.5 leading-relaxed">
                      Once in profit, trails SL along the selected EMA &amp; VWAP baseline until candle-close reversal.
                    </p>
                  </div>
                </div>
                <Checkbox
                  checked={form.b15EnableEmaVwapTrailing ?? true}
                  onCheckedChange={(val) => set("b15EnableEmaVwapTrailing", !!val)}
                  className="shrink-0 ml-3 border-profit data-[state=checked]:bg-profit data-[state=checked]:border-profit"
                />
              </label>

              {(form.b15EnableEmaVwapTrailing ?? true) && (
                <div className="grid grid-cols-2 gap-3 pt-2 border-t border-profit/30">
                  <div>
                    <Label className="text-xs font-semibold block mb-1 text-foreground">Trailing EMA Period</Label>
                    <Select
                      value={form.b15TrailingEmaPeriod || "15"}
                      onValueChange={(v) => set("b15TrailingEmaPeriod", v)}
                    >
                      <SelectTrigger className="h-9 bg-background text-xs font-semibold">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="9">9 EMA (Fast Dynamic Trailing)</SelectItem>
                        <SelectItem value="15">15 EMA (Smooth Trend Rider — Chart Match)</SelectItem>
                        <SelectItem value="21">21 EMA (Macro Trend Baseline)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label className="text-xs font-semibold block mb-1 text-foreground">Trailing Baseline</Label>
                    <Select
                      value={form.b15TrailingVwapSource || "both"}
                      onValueChange={(v) => set("b15TrailingVwapSource", v)}
                    >
                      <SelectTrigger className="h-9 bg-background text-xs font-semibold">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="both">Both (Max of EMA &amp; VWAP for Longs)</SelectItem>
                        <SelectItem value="ema">EMA Only</SelectItem>
                        <SelectItem value="vwap">VWAP Only</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              )}
            </div>

            {/* Dual-Edge: Liquidity Sweep Trap Trading */}
            <label className="flex items-center justify-between p-3.5 rounded-lg bg-signal-subtle border-2 border-signal/30 cursor-pointer">
              <div className="flex items-center gap-2.5">
                <TrendingUp className="h-4 w-4 text-signal shrink-0" />
                <div>
                  <div className="flex items-center gap-1.5">
                    <p className="text-xs font-semibold text-signal font-semibold">
                      Liquidity Sweep Trap Reversal (Turtle Soup / 2B)
                    </p>
                    <Badge variant="outline" className="text-[10px] font-semibold py-0 px-1.5 border-signal/40 text-signal">
                      Reversal
                    </Badge>
                  </div>
                  <p className="text-xs text-foreground font-medium mt-0.5 leading-relaxed">
                    Fades false breakouts: Buys Bear Traps at range bottom, Sells Bull Traps at range top
                  </p>
                </div>
              </div>
              <input
                type="checkbox"
                checked={form.b15EnableTrapReversal ?? true}
                onChange={(e) => set("b15EnableTrapReversal", e.target.checked)}
                className="h-4 w-4 rounded border-signal text-signal focus:ring-signal cursor-pointer shrink-0 ml-3"
              />
            </label>

            {/* Breakout Retest Confirmation */}
            <label className="flex items-center justify-between p-3 rounded-lg bg-card border-2 border-border hover:bg-accent/40 transition-colors cursor-pointer">
              <div className="flex items-center gap-2.5">
                <Shield className="h-4 w-4 text-accent-foreground shrink-0" />
                <div>
                  <p className="text-xs font-semibold text-foreground">Breakout Retest &amp; Body Conviction Filter</p>
                  <p className="text-xs text-foreground/75 font-medium mt-0.5">
                    Requires candle body &ge; 40% and confirmed retest bounce (eliminates wick traps)
                  </p>
                </div>
              </div>
              <input
                type="checkbox"
                checked={form.b15EnableRetestConfirmation ?? true}
                onChange={(e) => set("b15EnableRetestConfirmation", e.target.checked)}
                className="h-4 w-4 rounded border-border text-accent-foreground focus:ring-primary cursor-pointer"
              />
            </label>

            {/* CPR Trend Day Filter */}
            <label className="flex items-center justify-between p-3 rounded-lg bg-card border-2 border-border hover:bg-accent/40 transition-colors cursor-pointer">
              <div className="flex items-center gap-2.5">
                <Target className="h-4 w-4 text-accent-foreground shrink-0" />
                <div>
                  <p className="text-xs font-semibold text-foreground">Central Pivot Range (CPR) Narrow Trend Filter</p>
                  <p className="text-xs text-foreground/75 font-medium mt-0.5">
                    Identifies high-momentum trending sessions using CPR bandwidth
                  </p>
                </div>
              </div>
              <input
                type="checkbox"
                checked={form.b15EnableCprFilter ?? true}
                onChange={(e) => set("b15EnableCprFilter", e.target.checked)}
                className="h-4 w-4 rounded border-border text-accent-foreground focus:ring-primary cursor-pointer"
              />
            </label>
          </div>

          <div className="grid grid-cols-4 gap-3">
            <div>
              <label className="text-xs font-semibold mb-1.5 block text-foreground">Max Range (pts)</label>
              <Input
                type="number"
                min={50}
                max={1000}
                value={form.b15MaxOpeningRangePts || "300"}
                onChange={(e) => set("b15MaxOpeningRangePts", e.target.value)}
                className="font-semibold text-xs bg-background border-border text-foreground rounded-lg h-9"
              />
              <p className="text-xs text-foreground/75 font-medium mt-1">
                Skip day if 15m bar &gt; limit
              </p>
            </div>
            <div>
              <label className="text-xs font-semibold mb-1.5 block text-foreground">Entry Window Cutoff</label>
              <Input
                type="text"
                value={form.b15PrimeWindowEndTime || "15:00"}
                onChange={(e) => set("b15PrimeWindowEndTime", e.target.value)}
                className="font-semibold text-xs bg-background border-border text-foreground rounded-lg h-9"
              />
              <p className="text-xs text-foreground/75 font-medium mt-1">
                No new entries after (IST)
              </p>
            </div>
            <div>
              <label className="text-xs font-semibold mb-1.5 block text-foreground">Breakeven Trigger (R)</label>
              <Input
                type="number"
                step="0.1"
                min={0.3}
                max={2.0}
                value={form.b15BreakevenTriggerR || "1.2"}
                onChange={(e) => set("b15BreakevenTriggerR", e.target.value)}
                className="font-semibold text-xs bg-background border-border text-foreground rounded-lg h-9"
              />
              <p className="text-xs text-foreground/75 font-medium mt-1">
                R-multiple to trail to COST
              </p>
            </div>
            <div>
              <label className="text-xs font-semibold mb-1.5 block text-foreground">Stagnation Exit (min)</label>
              <Input
                type="number"
                min={0}
                max={180}
                value={form.b15StagnationMinutes ?? "45"}
                onChange={(e) => set("b15StagnationMinutes", e.target.value)}
                className="font-semibold text-xs bg-background border-border text-foreground rounded-lg h-9"
              />
              <p className="text-xs text-foreground/75 font-medium mt-1">
                Exit flat options (0 = off)
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-semibold mb-1.5 block text-foreground">CPR Narrow Threshold (%)</label>
              <Input
                type="number"
                step="0.01"
                min={0.05}
                max={0.50}
                value={form.b15CprNarrowThresholdPct || "0.18"}
                onChange={(e) => set("b15CprNarrowThresholdPct", e.target.value)}
                className="font-semibold text-xs bg-background border-border text-foreground rounded-lg h-9"
              />
              <p className="text-xs text-foreground/75 font-medium mt-1">
                CPR width &lt; threshold = Trend Day Candidate
              </p>
            </div>
            <div>
              <label className="text-xs font-semibold mb-1.5 block text-foreground">Trap SL Buffer (pts)</label>
              <Input
                type="number"
                min={2}
                max={50}
                value={form.b15TrapSlBufferPts || "10"}
                onChange={(e) => set("b15TrapSlBufferPts", e.target.value)}
                className="font-semibold text-xs bg-background border-border text-foreground rounded-lg h-9"
              />
              <p className="text-xs text-foreground/75 font-medium mt-1">
                Buffer beyond sweep extreme for tight trap SL
              </p>
            </div>
          </div>

        </div>
      )}

      {/* ── STOCKS-IN-PLAY BREAKOUT: STOP, LIQUIDITY AND LEVERAGE ── */}
      {form.type === "STOCKS_IN_PLAY" && form.sipSetup === "FADE" && (
        <div className="space-y-4">
          <div className="rounded-lg border border-border bg-muted/40 p-4 space-y-1.5">
            <p className="text-xs font-semibold text-foreground">How a trade is managed</p>
            <ul className="list-disc space-y-1 pl-4 text-xs text-muted-foreground">
              <li>Entry is a market SHORT right after the 5-minute close (or waits up to 10:30 for a red close below VWAP &amp; prior bar low if already &gt; 4.5% off day&apos;s high).</li>
              <li>The stop-loss is placed on the exchange at once: {Number(form.sipStopAtrMult || 0) > 0 ? `max(${form.sipStopAtrMult}x ATR%, 0.2x 1st-bar range) (clamped ${form.sipStopMinPct || 1.0}%–${form.sipStopMaxPct || 2.5}%)` : `${form.sipStopPct || 1.2}%`} from the fill.</li>
              <li>{Number(form.sipTargetR || 0) > 0 ? "The target is watched by the strategy; when price reaches it the trade exits at market." : "Target is off (0): positions ride the infinite +1R trailing profit lock until stopped or 15:05."}</li>
              <li>Once the trade is in profit by the breakeven step, the exchange stop is moved to entry (+{form.sipBreakevenLockR || 0}x).</li>
              {form.sipProfitLock !== false && <li>Profit lock: at +1.5x the exchange stop moves to lock +0.4x; at +2.5x it locks +1.4x{Number(form.sipTargetR || 0) === 0 ? ", then trails +1x every +1x (+2.4x at +3.5x, ...)" : ""}.</li>}
              {Number(form.sipWickStopMaxPct || 0) > 0 && <li>Wider stop: when the day&apos;s high so far (long: low) is beyond the % stop but within {form.sipWickStopMaxPct}% of the price, the stop goes just past it and the quantity is cut to keep the same max loss.</li>}
              {(form.sipFadeReentries || "0") !== "0" && <li>Re-entry: after a stop-out, the same stock is entered again on a 5-minute close back below VWAP (long: above), until the 11:30 close, up to {form.sipFadeReentries} times a day.</li>}
              <li>Otherwise the position is squared off at 15:05.</li>
            </ul>
          </div>
          <div className="mb-4 flex flex-wrap gap-2">
            {([
              { label: "Recommended (26/27): 3.5R Target + 1.2R BE + Lock", stop: "1.8", atr: "0.4", minP: "1.0", maxP: "2.5", gap: "10", tgt: "3.5", at: "1.2", lock: "0.2", pl: true, re: "0", rfb: false, text: "max(0.40x ATR%, 0.2x R1) (1.0%–2.5%), 3.5R target, BE +0.2R at +1.2R, profit lock, no range fallback" },
              { label: "Infinite Trail + max 10% gap + BE", stop: "1.8", atr: "0.4", minP: "1.0", maxP: "2.5", gap: "10", tgt: "0", at: "1", lock: "0.2", pl: true, re: "0", rfb: false, text: "max(0.40x ATR%, 0.2x R1) (1.0%–2.5%), max gap 10%, no target, +1.1R infinite trail" },
              { label: "Fixed 3R target: ATR/R1 SL + max 10% gap + BE", stop: "1.2", atr: "0.4", minP: "1.0", maxP: "2.5", gap: "10", tgt: "3", at: "1", lock: "0.2", pl: true, re: "0", rfb: false, text: "max(0.40x ATR%, 0.2x R1) (1.0%–2.5%), max gap 10%, 3x target, BE +0.2R at +1R" },
              { label: "Fixed 1.2%: ride to 15:05 + re-entry", stop: "1.2", atr: "0", minP: "1.0", maxP: "2.5", gap: "0", tgt: "0", at: "0", lock: "0", pl: false, re: "2", rfb: false, text: "Fixed 1.2% SL, held to 15:05 square-off, up to 2 re-entries" },
            ] as const).map((p) => {
              const active = (form.sipStopAtrMult || "0") === p.atr && form.sipStopPct === p.stop && (form.sipMaxGapPct || "0") === p.gap && form.sipTargetR === p.tgt && form.sipBreakevenAtR === p.at && (form.sipBreakevenLockR || "0") === p.lock && (form.sipProfitLock !== false) === p.pl && (form.sipFadeReentries || "0") === p.re && form.sipRangeFallback === p.rfb && (p.atr === "0" || ((form.sipStopMinPct || "1.0") === p.minP && (form.sipStopMaxPct || "2.5") === p.maxP));
              return (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => { set("sipStopPct", p.stop); set("sipStopAtrMult", p.atr); set("sipStopMinPct", p.minP); set("sipStopMaxPct", p.maxP); set("sipMaxGapPct", p.gap); set("sipTargetR", p.tgt); set("sipBreakevenAtR", p.at); set("sipBreakevenLockR", p.lock); set("sipProfitLock", p.pl); set("sipFadeReentries", p.re); set("sipRangeFallback", p.rfb); }}
                  className={`rounded-lg border px-3 py-2 text-left text-xs transition-colors hover:bg-muted ${active ? "border-primary bg-muted" : "border-border bg-card"}`}
                >
                  <span className="block font-semibold text-foreground">{p.label}</span>
                  <span className="block text-muted-foreground">{p.text}</span>
                </button>
              );
            })}
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <NumberField
              label="ATR stop multiplier"
              suffix="x ATR%"
              decimal
              min={0}
              value={form.sipStopAtrMult}
              onChange={(v) => set("sipStopAtrMult", v)}
              hint="0.40 = max(0.40x 14-day ATR%, 0.20x 1st-bar range) (clamped below). Set 0 for fixed % stop."
            />
            <NumberField
              label="Min ATR stop"
              suffix="% of entry"
              decimal
              min={0.3}
              value={form.sipStopMinPct}
              onChange={(v) => set("sipStopMinPct", v)}
              hint="Floor when ATR multiplier > 0 (default: 1.0%)."
            />
            <NumberField
              label="Max ATR stop"
              suffix="% of entry"
              decimal
              min={0.3}
              value={form.sipStopMaxPct}
              onChange={(v) => set("sipStopMaxPct", v)}
              hint="Cap when ATR multiplier > 0 (default: 2.5%)."
            />
            <NumberField
              label="Max opening gap"
              suffix="% (0 = off)"
              decimal
              min={0}
              value={form.sipMaxGapPct}
              onChange={(v) => set("sipMaxGapPct", v)}
              hint="Skips extreme gap spikes above this % (default: 10%)."
            />
            <NumberField
              label={Number(form.sipStopAtrMult || 0) > 0 ? "Fallback fixed stop" : "Stop distance"}
              suffix="% of entry"
              decimal
              min={0.3}
              value={form.sipStopPct}
              onChange={(v) => set("sipStopPct", v)}
              hint={Number(form.sipStopAtrMult || 0) > 0 ? "Used only if ATR mult is 0 or a stock has no ATR baseline." : "Fixed % stop-loss from entry (default: 1.2%)."}
            />
            <NumberField
              label="Target"
              suffix="x stop"
              decimal
              min={0}
              value={form.sipTargetR}
              onChange={(v) => set("sipTargetR", v)}
              hint={Number(form.sipStopAtrMult || 0) > 0 ? "0 = no target (enables infinite +1R trail with profit lock). 3 = 3x stop." : `0 = no target (infinite +1R trail). 3 = ${((Number(form.sipStopPct) || 1.2) * 3).toFixed(1)}% move.`}
            />
            <NumberField
              label="Stop to entry at"
              suffix="x stop"
              decimal
              min={0}
              value={form.sipBreakevenAtR}
              onChange={(v) => set("sipBreakevenAtR", v)}
              hint="1 = moves stop toward entry once unrealized gain reaches 1x stop distance. 0 = off."
            />
            <NumberField
              label="Profit locked at that step"
              suffix="x stop"
              decimal
              min={0}
              value={form.sipBreakevenLockR}
              onChange={(v) => set("sipBreakevenLockR", v)}
              hint="0.2 = locks +0.2x stop distance once the breakeven step triggers. 0 = moves stop to exact entry price."
            />
            <NumberField
              label="Stop past the day's high when within"
              suffix="% of price"
              decimal
              min={0}
              value={form.sipWickStopMaxPct}
              onChange={(v) => set("sipWickStopMaxPct", v)}
              hint="0 = off (always use the % stop). 3 = when the day's high so far (long: low) is further than the % stop but within 3%, place stop past it and scale down quantity to keep max loss fixed."
            />
            <NumberField
              label="Re-entries after a stop-out"
              suffix="max 2"
              min={0}
              value={form.sipFadeReentries}
              onChange={(v) => set("sipFadeReentries", v)}
              hint="After a stop-out, re-enter the same stock on a 5-minute close back below VWAP (long: above) until 11:30, with a fresh stop. 0 = off."
            />
            <NumberField
              label="Skip if yesterday's low is closer than"
              suffix="x stop"
              decimal
              min={0}
              value={form.sipSkipNearPdlR}
              onChange={(v) => set("sipSkipNearPdlR", v)}
              hint="0 = off (default). 2 = skip shorts when yesterday's low is within 2x stop distance (longs: yesterday's high); later setups can still trade."
            />
            <NumberField
              label="Min avg daily value"
              prefix={"₹"}
              suffix="Cr"
              decimal
              min={0}
              value={form.sipMinAvgValueCr}
              onChange={(v) => set("sipMinAvgValueCr", v)}
              hint="Skips thinly traded stocks below this 10-day average daily traded value (default: ₹10 Cr)."
            />
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-card p-3 transition-colors hover:bg-muted sm:col-span-2">
              <input
                type="checkbox"
                checked={form.sipProfitLock !== false}
                onChange={(e) => set("sipProfitLock", e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border"
              />
              <span>
                <span className="block text-xs font-semibold text-foreground">Profit lock (after breakeven)</span>
                <span className="block text-xs text-muted-foreground">At +1.5x moves the exchange stop to +0.4x; at +2.5x moves it to +1.4x (and +1x trail every +1x when target is 0).</span>
              </span>
            </label>
            <NumberField
              label="Fallback leverage"
              suffix="x"
              decimal
              min={1}
              value={form.sipLeverage}
              onChange={(v) => set("sipLeverage", v)}
              hint="Sizing uses Zerodha's own intraday leverage for each stock, asked at 09:20. This is used only when Zerodha cannot say (up to 5x)."
            />
          </div>
        </div>
      )}

      {form.type === "STOCKS_IN_PLAY" && form.sipSetup === "OI" && (
        <div className="space-y-4">
          <div className="rounded-lg border border-border bg-muted/40 p-4 space-y-1.5">
            <p className="text-xs font-semibold text-foreground">How a trade is managed</p>
            <ul className="list-disc space-y-1 pl-4 text-xs text-muted-foreground">
              <li>Entry is a SELL LIMIT sent at 09:00, 5% under yesterday&apos;s close; the pre-open auction fills it at the 09:15 opening price.</li>
              <li>Shares are sized on yesterday&apos;s close so the stop loses at most your max loss; the stop and target are then set from the real fill.</li>
              <li>The exchange takes no stop orders before 09:15, so the stop-loss is placed on the exchange at 09:15.</li>
              <li>The target is watched by the strategy; when price reaches it the short is covered at market. Otherwise 15:05.</li>
            </ul>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <NumberField
              label="Stop distance"
              suffix="% of entry"
              decimal
              min={0.3}
              value={form.sipStopPct}
              onChange={(v) => set("sipStopPct", v)}
              hint="Default: 1%."
            />
            <NumberField
              label="Target"
              suffix="x stop"
              decimal
              min={0}
              value={form.sipTargetR}
              onChange={(v) => set("sipTargetR", v)}
              hint="Default: 3x. 0 = no target (held to the stop or 15:05)."
            />
          </div>
        </div>
      )}

      {form.type === "STOCKS_IN_PLAY" && form.sipSetup === "OI_LIVE" && (
        <div className="space-y-4">
          <div className="rounded-lg border border-border bg-muted/40 p-4 space-y-1.5">
            <p className="text-xs font-semibold text-foreground">How a trade is managed</p>
            <ul className="list-disc space-y-1 pl-4 text-xs text-muted-foreground">
              <li>Market order within seconds of the OI board minute where the stock qualifies (VWAP-aligned, pace &gt;= 1.3x, and min ATR% when enabled); skipped if the price is back inside 1% of yesterday&apos;s close.</li>
              <li>Shares are sized so the stop loses at most your max loss, within your free Zerodha funds; the stop-loss order goes on the exchange right after the fill.</li>
              <li>Target defaults to 2.5R with +0.2R breakeven lock at +1.2R and profit lock after breakeven (set Target to 0 to hold until the stop or 15:05).</li>
              <li>Relies on live intraday OI snapshots. Start with conservative risk limits.</li>
            </ul>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <NumberField
              label={Number(form.sipStopAtrMult || 0) > 0 ? "Fallback fixed stop" : "Stop distance"}
              suffix="% of entry"
              decimal
              min={0.3}
              value={form.sipStopPct}
              onChange={(v) => set("sipStopPct", v)}
              hint="Fixed % stop-loss (or fallback when ATR% stop mult is 0)."
            />
            <NumberField
              label="ATR% stop mult"
              suffix="x 14D ATR%"
              decimal
              min={0}
              value={form.sipStopAtrMult}
              onChange={(v) => set("sipStopAtrMult", v)}
              hint="0.4 = 40% of the stock's 14-day ATR%. 0 = fixed % stop."
            />
            <NumberField
              label="Target"
              suffix="x stop"
              decimal
              min={0}
              value={form.sipTargetR}
              onChange={(v) => set("sipTargetR", v)}
              hint="2.5 = 2.5x stop distance. 0 = no target (held to the stop or 15:05)."
            />
            <NumberField
              label="Min 14D ATR"
              suffix="%"
              decimal
              min={0}
              value={form.sipMinAtrPct}
              onChange={(v) => set("sipMinAtrPct", v)}
              hint="2 = skip low-volatility stocks below 2% daily ATR. 0 = off."
            />
            <NumberField
              label="Stop to entry at"
              suffix="x stop"
              decimal
              min={0}
              value={form.sipBreakevenAtR}
              onChange={(v) => set("sipBreakevenAtR", v)}
              hint="1.2 = move stop toward entry once unrealized gain reaches 1.2R. 0 = off."
            />
            <NumberField
              label="Profit locked at that step"
              suffix="x stop"
              decimal
              min={0}
              value={form.sipBreakevenLockR}
              onChange={(v) => set("sipBreakevenLockR", v)}
              hint="0.2 = lock +0.2R once breakeven triggers. 0 = exact entry."
            />
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-card p-3 transition-colors hover:bg-muted">
              <input
                type="checkbox"
                checked={form.sipRequireVwap !== false}
                onChange={(e) => set("sipRequireVwap", e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border"
              />
              <span>
                <span className="block text-xs font-semibold text-foreground">Radar Confluence gate</span>
                <span className="block text-xs text-muted-foreground">Require price on the VWAP side and intraday volume pace &gt;= 1.3x.</span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-card p-3 transition-colors hover:bg-muted">
              <input
                type="checkbox"
                checked={form.sipProfitLock !== false}
                onChange={(e) => set("sipProfitLock", e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border"
              />
              <span>
                <span className="block text-xs font-semibold text-foreground">Profit lock (after breakeven)</span>
                <span className="block text-xs text-muted-foreground">At +1.5R moves stop to +0.4R; at +1.8R to +0.7R; at +2.5R to +1.4R.</span>
              </span>
            </label>
          </div>
        </div>
      )}

      {form.type === "STOCKS_IN_PLAY" && form.sipSetup === "ORB" && (
        <div className="space-y-4">
          <div className="rounded-lg border border-border bg-muted/40 p-4 space-y-1.5">
            <p className="text-xs font-semibold text-foreground">How a trade is managed</p>
            <ul className="list-disc space-y-1 pl-4 text-xs text-muted-foreground">
              <li>Entry is a market order the moment price breaks the first candle&apos;s low (or high, for longs), filtered by VWAP/ATR/OI if Radar Confluence Mode is enabled.</li>
              <li>The stop-loss sits the configured ATR distance away from the fill and is placed on the exchange at once.</li>
              <li>{Number(form.sipTargetR || 0) > 0 ? `Target is ${form.sipTargetR}x stop; breakeven & profit lock trail winning moves before the 15:05 square-off.` : "There is no target. A position exits at its stop or at the 15:05 square-off."}</li>
            </ul>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <NumberField
              label="Stop distance (legacy)"
              suffix="x daily ATR"
              decimal
              min={0.05}
              value={form.sipStopAtr}
              onChange={(v) => set("sipStopAtr", v)}
              hint="Used when ATR% stop mult is 0 (0.2 = a fifth of 14D ATR)."
            />
            <NumberField
              label="ATR% stop mult"
              suffix="x 14D ATR%"
              decimal
              min={0}
              value={form.sipStopAtrMult}
              onChange={(v) => set("sipStopAtrMult", v)}
              hint="0.4 = Radar ORB mode (40% of 14D ATR%). 0 = legacy stop."
            />
            <NumberField
              label="Target"
              suffix="x stop"
              decimal
              min={0}
              value={form.sipTargetR}
              onChange={(v) => set("sipTargetR", v)}
              hint="2.5 = 2.5x stop distance (Radar ORB). 0 = no target cap."
            />
            <NumberField
              label="Min 14D ATR"
              suffix="%"
              decimal
              min={0}
              value={form.sipMinAtrPct}
              onChange={(v) => set("sipMinAtrPct", v)}
              hint="2 = skip stocks below 2% 14D ATR. 0 = off."
            />
            <NumberField
              label="Stop to entry at"
              suffix="x stop"
              decimal
              min={0}
              value={form.sipBreakevenAtR}
              onChange={(v) => set("sipBreakevenAtR", v)}
              hint="1.2 = lock profit once gain hits 1.2R. 0 = off."
            />
            <NumberField
              label="Profit locked at step"
              suffix="x stop"
              decimal
              min={0}
              value={form.sipBreakevenLockR}
              onChange={(v) => set("sipBreakevenLockR", v)}
              hint="0.2 = locks +0.2R at the breakeven trigger."
            />
            <NumberField
              label="Min avg daily value"
              prefix={"₹"}
              suffix="Cr"
              decimal
              min={0}
              value={form.sipMinAvgValueCr}
              onChange={(v) => set("sipMinAvgValueCr", v)}
              hint="Skips thinly traded stocks, where fills slip more."
            />
            <NumberField
              label="Fallback leverage"
              suffix="x"
              decimal
              min={1}
              value={form.sipLeverage}
              onChange={(v) => set("sipLeverage", v)}
              hint="Sizing uses Zerodha's own intraday leverage for each stock, asked at 09:20. This is used only when Zerodha cannot say (up to 5x)."
            />
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-card p-3 transition-colors hover:bg-muted">
              <input
                type="checkbox"
                checked={!!form.sipProfitLock}
                onChange={(e) => set("sipProfitLock", e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border"
              />
              <span>
                <span className="block text-xs font-semibold text-foreground">Profit lock</span>
                <span className="block text-xs text-muted-foreground">Trail stop to +0.4R at +1.5R, +0.7R at +1.8R, and +1.4R at +2.5R.</span>
              </span>
            </label>
          </div>
        </div>
      )}

      {/* ── INDEX OPTION CHAIN SCALPER CONTROLS ── */}
      {form.type === "NIFTY_OPTIONS_SCALPER" && (
        <div className="space-y-4">
          <div className="p-4 rounded-lg border border-border bg-card space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              Exit Mode
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[
                {
                  id: "RUNNER" as const,
                  title: "Trend Runner (5m EMA15 + Futures 1×ATR SL)",
                  desc: "Recommended: Hard ₹ option cap + Futures 1.0×ATR stop (BE at +1.5R); rides full trends without 1m wick/BE shakeouts until 5m closes across EMA15 or Market S/R.",
                },
                {
                  id: "SCALP" as const,
                  title: "Quick Scalp (Fixed 1.5R Target)",
                  desc: "Books profits quickly at 1.5R (or S/R) with tighter +0.7R BE and 0.75R 1m peak trailing.",
                },
              ].map((m) => {
                const selected = (form.scalperExitMode ?? "RUNNER") === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => set("scalperExitMode", m.id)}
                    className={`text-left p-3 rounded-lg border transition-colors ${
                      selected
                        ? "border-primary bg-primary/10"
                        : "border-border bg-secondary/30 hover:bg-secondary/50"
                    }`}
                  >
                    <p className="text-xs font-semibold text-foreground">{m.title}</p>
                    <p className="text-[11px] text-muted-foreground mt-0.5 leading-relaxed">{m.desc}</p>
                  </button>
                );
              })}
            </div>

            <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground pt-1">
              Live Kite Signal &amp; Microstructure Gates
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[
                { key: "scalperEnableTrendPullback" as const, title: "5m Futures Trend + Direct EMA×VWAP Cross", desc: "Strict ADX >= 22 pullback (0.15–2.0×ATR from VWAP) + Direct EMA15×VWAP cross (ADX >= 20).", def: true },
                { key: "scalperEnableArmedXover" as const, title: "Armed 5m Xover Coiled Breakout (Opt-in)", desc: "Off by default for NIFTY lower drawdown (avoids late breakout traps); optional for high-beta indices.", def: false },
                { key: "scalperEnableTrapReclaim" as const, title: "1m Trap Sweep & Reclaim (Opt-in)", desc: "Off by default (counter-trend 1m liquidity sweeps cut winrate in backtesting); enable only for mean-reversion scalping.", def: false },
                { key: "scalperEnableChainFilter" as const, title: "Option Chain ΔOI & Straddle Gate", desc: "Requires writer support/short-covering across ATM±2 and blocks IV straddle crush.", def: true },
                { key: "scalperEnableDepthGate" as const, title: "5-Level Depth & Spread Gate", desc: "Blocks wide spreads, thin top-3 ask liquidity, stale feeds (>5s), or ask walls.", def: true },
                { key: "scalperEnableSrTargetGate" as const, title: "Market S/R Room & Target Tightening", desc: "Skips entries right into PDH/PDL/ORH/ORL or Max-OI walls; exits or tightens SL when tagged in profit.", def: true },
                { key: "scalperEnableDynamicSl" as const, title: "Dynamic ATR SL (Scalp Mode only)", desc: "Used in Quick Scalp mode; Trend Runner anchors SL on Futures 1.0×ATR with stopLossRs as hard safety cap.", def: true },
              ].map((item) => (
                <label key={item.key} className="flex items-start justify-between gap-3 p-3 rounded-lg border border-border bg-secondary/30 cursor-pointer">
                  <div>
                    <p className="text-xs font-semibold text-foreground">{item.title}</p>
                    <p className="text-[11px] text-muted-foreground mt-0.5 leading-relaxed">{item.desc}</p>
                  </div>
                  <input
                    type="checkbox"
                    checked={form[item.key] ?? item.def}
                    onChange={(e) => set(item.key, e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border"
                  />
                </label>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
              <NumberField
                label="Max Bid-Ask Spread (pts)"
                value={form.scalperMaxSpreadPts ?? "0.5"}
                onChange={(v) => set("scalperMaxSpreadPts", v)}
                min={0.05}
                decimal
                hint="0.50 NIFTY / 1.75 SENSEX"
              />
              <NumberField
                label="Min 5m ADX(14)"
                value={form.scalperAdxThreshold ?? "22"}
                onChange={(v) => set("scalperAdxThreshold", v)}
                min={10}
                decimal
                hint="Strict trend filter (default 22)"
              />
              <NumberField
                label="Stagnation Exit (min)"
                value={form.scalperStagnationMin ?? "20"}
                onChange={(v) => set("scalperStagnationMin", v)}
                min={0}
                hint="Scalp mode only (Runner ignores)"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-medium text-foreground block mb-1">Entry Start Time (IST)</label>
                <input
                  type="time"
                  value={form.scalperStartTime ?? "09:45"}
                  onChange={(e) => set("scalperStartTime", e.target.value)}
                  className="flex h-9 w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground"
                />
              </div>
              <div>
                <label className="text-xs font-medium text-foreground block mb-1">Entry Cutoff Time (IST)</label>
                <input
                  type="time"
                  value={form.scalperEntryCutoffTime ?? "13:45"}
                  onChange={(e) => set("scalperEntryCutoffTime", e.target.value)}
                  className="flex h-9 w-full rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <label className="flex items-start justify-between gap-3 p-3 rounded-lg border border-border bg-secondary/30 cursor-pointer">
                <div>
                  <p className="text-xs font-semibold text-foreground">Midday Dead-Zone Filter (12:15–13:15 IST)</p>
                  <p className="text-[11px] text-muted-foreground mt-0.5">Off by default so midday reversals/breakouts are caught.</p>
                </div>
                <input
                  type="checkbox"
                  checked={form.scalperEnableMiddayChop === true}
                  onChange={(e) => set("scalperEnableMiddayChop", e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border"
                />
              </label>
              <label className="flex items-start justify-between gap-3 p-3 rounded-lg border border-border bg-secondary/30 cursor-pointer">
                <div>
                  <p className="text-xs font-semibold text-foreground">Allow Expiry-Day Contracts</p>
                  <p className="text-[11px] text-muted-foreground mt-0.5">Off = automatically rolls to next expiry on expiry day.</p>
                </div>
                <input
                  type="checkbox"
                  checked={form.scalperAllowExpiryDay === true}
                  onChange={(e) => set("scalperAllowExpiryDay", e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border"
                />
              </label>
            </div>
          </div>
        </div>
      )}

      {/* ── STOCK IRON CONDOR RISK & ROTATION CONTROLS ── */}
      {form.type === "STOCK_IRON_CONDOR" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <NumberField label="Short OTM (%)" value={form.icOtmPct ?? "4"} onChange={(v) => set("icOtmPct", v)} min={1} decimal hint="Distance of short CE/PE from spot" />
            <NumberField label="Protective wing (%)" value={form.icWingPct ?? "5"} onChange={(v) => set("icWingPct", v)} min={1} decimal hint="Further OTM distance of BUY hedge legs" />
            <NumberField label="Max lots per condor" value={form.icMaxLots ?? "4"} onChange={(v) => set("icMaxLots", v)} min={1} hint="Compounding lot ceiling" />
            <NumberField label="Pre-event blackout (days)" value={form.icPreEvBlockDays ?? "10"} onChange={(v) => set("icPreEvBlockDays", v)} min={0} hint="Skip stocks with NSE results/actions soon" />
            <NumberField label="Expiry cutoff (DTE)" value={form.icExitDte ?? "5"} onChange={(v) => set("icExitDte", v)} min={1} hint="Auto-exit before physical settlement window" />
            <NumberField label="Max hold (days)" value={form.icMaxHoldDays ?? "10"} onChange={(v) => set("icMaxHoldDays", v)} min={1} hint="Rotate even if neither TP nor SL hit" />
            <NumberField label="Min turnover (₹ Cr)" value={form.icMinAvgValueCr ?? "250"} onChange={(v) => set("icMinAvgValueCr", v)} min={10} hint="20-day average daily traded value" />
            <NumberField label="Max ATR (%)" value={form.icMaxAtrPct ?? "2.4"} onChange={(v) => set("icMaxAtrPct", v)} min={0.5} decimal hint="Skip volatile high-ATR stocks" />
            <NumberField label="Max 20d HV (decimal)" value={form.icMaxHv ?? "0.30"} onChange={(v) => set("icMaxHv", v)} min={0} decimal hint="0.30 = 30% annualised vol cap (0 = off)" />
            <NumberField label="Monthly loss limit (₹)" value={form.icMonthlyLossLimitRs ?? "5000"} onChange={(v) => set("icMonthlyLossLimitRs", v)} min={0} hint="Recommended ₹5,000 for ₹1L capital (0 = off)" />
          </div>
          <label className="flex items-start justify-between gap-3 p-3 rounded-lg border border-border bg-secondary/30 cursor-pointer">
            <div>
              <p className="text-xs font-semibold text-foreground">Scale Lots as Equity Compounds</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">Keep off (1 lot) at ₹1L capital; turn on at ₹2L+ to scale 2–3 lots automatically.</p>
            </div>
            <input
              type="checkbox"
              checked={form.icScaleLots === true}
              onChange={(e) => set("icScaleLots", e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-border"
            />
          </label>
        </div>
      )}

      {/* ── STANDARD RISK FOR EMA-VWAP & OPTIONS ── */}
      {(form.type === "EMA_VWAP_CROSSOVER" || form.type === "EMA_RSI_OPTIONS") && (
        <div className="space-y-4">
          {form.type === "EMA_VWAP_CROSSOVER" ? (
            <div className="p-4 rounded-lg bg-profit-subtle border-2 border-profit/30 space-y-2">
              <div className="flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-profit shrink-0" />
                <p className="text-xs font-semibold text-profit">Default Strategy Rules</p>
              </div>
              <ul className="text-xs text-foreground font-medium leading-relaxed list-disc pl-4 space-y-1">
                <li>Entries: opening-drive, inside-candle, crossover and pullback setups on 5-minute candles from 09:20 to {form.entryCutoffTime || "09:45"} IST, with volume confirmation against the stock&apos;s last 10 sessions (Balanced). Stocks must meet liquidity/price filters (price &ge; ₹{form.minStockPrice || "50"}, 10-day avg daily value &ge; ₹{form.minAvgValueCr || "10"} Cr, excluding NSE ASM/GSM and 1x MIS) and have already moved at least {form.minDayMovePct ?? "1.5"}% past yesterday&apos;s close.</li>
                <li>Stop: beyond the setup&apos;s swing, 0.85% to {form.maxStopPct || "1.2"}% from the entry. Shares = your max loss per trade ÷ the stop distance.</li>
                <li>Exit: Ride the 15-EMA, no fixed target, stagnation exit off. At +1.5R the stop moves to +0.5R and the exit switches to the 40-EMA; at +3R the stop moves to +2R. All positions square off at 15:05.</li>
              </ul>
              <p className="text-xs text-foreground/75 font-medium leading-relaxed">
                These are the defaults pre-filled below. You can adjust any parameter; execution follows your saved configuration without performance guarantees.
              </p>
            </div>
          ) : (
            <div className="p-4 rounded-lg bg-secondary/40 border border-border flex gap-3">
              <Info className="h-4 w-4 text-primary mt-0.5 shrink-0" />
              <p className="text-xs text-foreground font-medium leading-relaxed font-normal">
                Orders are placed as <strong className="text-foreground font-semibold">Limit</strong> orders for Entry, Stop-Loss (SL-Limit), and Target.
                Fixed amounts are per trade. Position size is calculated dynamically to adhere to your risk limit.
              </p>
            </div>
          )}

          {/* Volume confirmation (EMA-VWAP stocks) */}
          {form.type === "EMA_VWAP_CROSSOVER" && (
            <div className="p-4 rounded-lg bg-card border-2 border-border space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Activity className="h-4 w-4 text-primary shrink-0" />
                  <span className="text-sm font-semibold text-foreground">Volume Confirmation</span>
                </div>
                <label className="relative inline-flex items-center cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.volumeFilter !== false}
                    onChange={(e) => set("volumeFilter", e.target.checked)}
                    className="sr-only peer"
                    aria-label="Require volume confirmation on every entry"
                  />
                  <div className="w-9 h-5 bg-input peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-on-profit after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-card after:border-input after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-profit"></div>
                </label>
              </div>
              <p className="text-xs text-foreground/75 font-medium leading-relaxed">
                Every long and short entry needs a volume spike on its signal candle, compared with that stock&apos;s own volume at the same time of day over the last 10 sessions. Checked on every new 5-minute candle after 09:20, so a calm stock needs a smaller spike than a noisy one.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2" role="radiogroup" aria-label="Volume strictness">
                {([
                  { value: "RELAXED", title: "Relaxed", body: "More trades. Volume clearly above normal." },
                  { value: "BALANCED", title: "Balanced", body: "Recommended. Volume well above the stock's normal." },
                  { value: "STRICT", title: "Strict", body: "Fewest trades. Only exceptional volume spikes." },
                ] as const).map((opt) => {
                  const selected = (form.volumeStrictness || "BALANCED") === opt.value && form.volumeFilter !== false;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={form.volumeFilter === false}
                      onClick={() => set("volumeStrictness", opt.value)}
                      className={`text-left p-3 rounded-lg border-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${selected ? "border-primary bg-secondary/40" : "border-border bg-background hover:border-primary/50"}`}
                    >
                      <p className="text-xs font-semibold text-foreground">{opt.title}</p>
                      <p className="text-[11px] text-foreground/75 font-medium leading-relaxed mt-1">{opt.body}</p>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Target mode (EMA-VWAP stocks): how profits are taken */}
          {form.type === "EMA_VWAP_CROSSOVER" && (
            <div className="p-4 rounded-lg bg-card border-2 border-border space-y-3">
              <div className="flex items-center gap-2">
                <Target className="h-4 w-4 text-profit shrink-0" />
                <span className="text-sm font-semibold text-foreground">Profit Target Mode</span>
              </div>
              <p className="text-xs text-foreground/75 font-medium leading-relaxed">
                Targets are sized from each stock&apos;s own daily volatility (ATR), not a fixed number. The stop-loss stays at the structural swing level in every mode.
                {form.exitExactAtTarget && " Turned off while the Fixed Rupee Target below is on."}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2" role="radiogroup" aria-label="Profit target mode">
                {([
                  { value: "FULL", title: "Full exit", body: "One target at 0.5x the stock's daily range, whole position exits there. No trailing." },
                  { value: "PARTIAL", title: "Partial booking", body: "Book half at that target, the other half rides until a 5m candle closes across the 15-EMA. Runner stop moves to break-even." },
                  { value: "QUICK", title: "Quick wins", body: "Book half at a small 0.5R target, the rest rides the 15-EMA candle-close exit." },
                  { value: "EMA", title: "Ride the 15-EMA", body: "No fixed target and no partial booking. Whole position stays open until a 5m candle closes across the trailing EMA, the stop is hit, or 15:05." },
                ] as const).map((opt) => {
                  const selected = (form.targetMode || "FULL") === opt.value && !form.exitExactAtTarget;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      disabled={!!form.exitExactAtTarget}
                      onClick={() => set("targetMode", opt.value)}
                      className={`text-left p-3 rounded-lg border-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${selected ? "border-profit bg-profit-subtle/50" : "border-border bg-background hover:border-profit/50"}`}
                    >
                      <p className="text-xs font-semibold text-foreground">{opt.title}</p>
                      <p className="text-[11px] text-foreground/75 font-medium leading-relaxed mt-1">{opt.body}</p>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Profit lock (EMA-VWAP stocks, ride-the-15-EMA mode): steps the stop into profit */}
          {form.type === "EMA_VWAP_CROSSOVER" && form.targetMode === "EMA" && !form.exitExactAtTarget && (
            <div className="p-4 rounded-lg bg-card border-2 border-border space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Shield className="h-4 w-4 text-profit shrink-0" />
                  <span className="text-sm font-semibold text-foreground">Profit Lock</span>
                </div>
                <label className="relative inline-flex items-center cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.profitLock !== false}
                    onChange={(e) => set("profitLock", e.target.checked)}
                    className="sr-only peer"
                    aria-label="Profit lock"
                  />
                  <div className="w-9 h-5 bg-input peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-on-profit after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-card after:border-input after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-profit"></div>
                </label>
              </div>
              <p className="text-xs text-foreground/75 font-medium leading-relaxed">
                R is the entry&apos;s stop distance (your max loss). Once the trade is +1.5R the stop moves to +0.5R, and at +3R to +2R, so open gains are progressively protected while the EMA candle-close exit continues to trail.
              </p>
            </div>
          )}

          {/* Slow Trail (EMA-VWAP stocks, ride-the-15-EMA mode) */}
          {form.type === "EMA_VWAP_CROSSOVER" && form.targetMode === "EMA" && !form.exitExactAtTarget && (
            <div className="p-4 rounded-lg bg-card border-2 border-border space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <TrendingUp className="h-4 w-4 text-profit shrink-0" />
                  <span className="text-sm font-semibold text-foreground">Slow Trail</span>
                </div>
                <label className="relative inline-flex items-center cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.slowTrail !== false}
                    onChange={(e) => set("slowTrail", e.target.checked)}
                    className="sr-only peer"
                    aria-label="Slow Trail"
                  />
                  <div className="w-9 h-5 bg-input peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-on-profit after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-card after:border-input after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-profit"></div>
                </label>
              </div>
              <p className="text-xs text-foreground/75 font-medium leading-relaxed">
                Once the trade reaches +1.5R, the trailing exit switches from the 15-EMA to the 40-EMA on 5m closes to allow wider trend swings; the stop-loss and profit lock rules still apply.
              </p>
            </div>
          )}

          {/* Stagnation exit (EMA-VWAP stocks): time-stop for trades that go nowhere */}
          {form.type === "EMA_VWAP_CROSSOVER" && (
            <div className="p-4 rounded-lg bg-card border-2 border-border space-y-3">
              <div className="flex items-center gap-2">
                <Timer className="h-4 w-4 text-primary shrink-0" />
                <span className="text-sm font-semibold text-foreground">Stagnation Exit</span>
              </div>
              <p className="text-xs text-foreground/75 font-medium leading-relaxed">
                Closes the trade if price stays within 0.25% of the entry price after the selected duration (0 = disabled).
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" role="radiogroup" aria-label="Stagnation exit">
                {([
                  { value: "0", title: "Off" },
                  { value: "35", title: "35 min" },
                  { value: "60", title: "60 min" },
                  { value: "120", title: "120 min" },
                ] as const).map((opt) => {
                  const selected = (form.stagnationMinutes || "0") === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => set("stagnationMinutes", opt.value)}
                      className={`p-2.5 rounded-lg border-2 text-xs font-semibold text-foreground transition-colors ${selected ? "border-primary bg-secondary/40" : "border-border bg-background hover:border-primary/50"}`}
                    >
                      {opt.title}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Min day move (EMA-VWAP stocks): skip entries in stocks that have barely moved from the previous close */}
          {form.type === "EMA_VWAP_CROSSOVER" && (
            <div className="p-4 rounded-lg bg-card border-2 border-border space-y-3">
              <div className="flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-primary shrink-0" />
                <span className="text-sm font-semibold text-foreground">Min Day Move</span>
              </div>
              <p className="text-xs text-foreground/75 font-medium leading-relaxed">
                Skips a setup unless the stock has already moved at least this % past yesterday&apos;s close in the trade&apos;s direction (e.g. a buy requires price above previous close by this percentage).
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" role="radiogroup" aria-label="Min day move">
                {([
                  { value: "0", title: "Off" },
                  { value: "1", title: "1%" },
                  { value: "1.5", title: "1.5%" },
                  { value: "2", title: "2%" },
                ] as const).map((opt) => {
                  const selected = Number(form.minDayMovePct ?? "1.5") === Number(opt.value);
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => set("minDayMovePct", opt.value)}
                      className={`p-2.5 rounded-lg border-2 text-xs font-semibold text-foreground transition-colors ${selected ? "border-primary bg-secondary/40" : "border-border bg-background hover:border-primary/50"}`}
                    >
                      {opt.title}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Max stop distance (EMA-VWAP stocks): caps how far the structural stop may sit from the entry */}
          {form.type === "EMA_VWAP_CROSSOVER" && (
            <div className="p-4 rounded-lg bg-card border-2 border-border space-y-3">
              <div className="flex items-center gap-2">
                <Shield className="h-4 w-4 text-primary shrink-0" />
                <span className="text-sm font-semibold text-foreground">Max Stop Distance</span>
              </div>
              <p className="text-xs text-foreground/75 font-medium leading-relaxed">
                The stop sits beyond the day&apos;s swing low/high, capped at this % from entry. A tighter max stop increases share count for the same rupee risk limit, with a higher chance of normal noise stop-outs.
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" role="radiogroup" aria-label="Max stop distance">
                {([
                  { value: "1", title: "1.0%" },
                  { value: "1.2", title: "1.2%" },
                  { value: "1.5", title: "1.5%" },
                  { value: "2.2", title: "2.2% (old)" },
                ] as const).map((opt) => {
                  const selected = Number(form.maxStopPct || "1.2") === Number(opt.value);
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => set("maxStopPct", opt.value)}
                      className={`p-2.5 rounded-lg border-2 text-xs font-semibold text-foreground transition-colors ${selected ? "border-primary bg-secondary/40" : "border-border bg-background hover:border-primary/50"}`}
                    >
                      {opt.title}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Exit Exact at Target Toggle */}
          <div className="p-4 rounded-lg bg-card border-2 border-border space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Target className="h-4 w-4 text-profit shrink-0" />
                <span className="text-sm font-semibold text-foreground">Exit Exact at Target (Fixed Profit Target)</span>
              </div>
              <label className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.exitExactAtTarget || false}
                  onChange={(e) => set("exitExactAtTarget", e.target.checked)}
                  className="sr-only peer"
                />
                <div className="w-9 h-5 bg-input peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-on-profit after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-card after:border-input after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-profit"></div>
              </label>
            </div>
            <p className="text-xs text-foreground font-medium leading-relaxed font-normal">
              When enabled, exits the position once unrealized P&amp;L reaches your configured target (e.g. <strong className="text-foreground font-semibold">₹{form.targetRs || "500"}</strong>) or stop-loss (e.g. <strong className="text-foreground font-semibold">₹{form.stopLossRs || "500"}</strong>), subject to market execution slippage.
            </p>
            {form.type === "EMA_VWAP_CROSSOVER" && (
              <p className="text-xs text-foreground/75 font-medium leading-relaxed">
                Overrides the Profit Target Mode above; the stop-loss still respects the setup&apos;s structural stop limit.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
