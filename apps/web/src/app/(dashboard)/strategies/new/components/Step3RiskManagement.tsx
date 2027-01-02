"use client";

import { Check, ShieldAlert } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { StrategyFormState } from "../types";
import { Advanced, Field, NumberField, Section } from "../../_components/form-ui";
import { PRESET_LEVELS, activePreset, estimateRisk, getPresets, inr, type PresetLevel } from "../../_components/strategy-types";
import { Step3RiskAdvanced } from "./Step3RiskAdvanced";

interface Step3Props {
  form: StrategyFormState;
  set: (k: keyof StrategyFormState, v: any) => void;
  /** Validation messages from the shared config validator. */
  errors: string[];
}

const PRESET_HINT: Record<PresetLevel, string> = {
  Conservative: "Smaller losses, fewer trades",
  Balanced: "Recommended starting point",
  Aggressive: "Bigger swings, more trades",
};

const ENTRY_CUTOFF_OPTIONS: { value: string; label: string }[] = [
  { value: "09:45", label: "09:45 IST (Opening momentum only)" },
  { value: "10:30", label: "10:30 IST (Morning session)" },
  { value: "11:30", label: "11:30 IST (Pre-midday)" },
  { value: "12:30", label: "12:30 IST (Midday)" },
  { value: "13:30", label: "13:30 IST (Early afternoon)" },
  { value: "13:45", label: "13:45 IST (Scalper default)" },
  { value: "14:00", label: "14:00 IST (Last 75 min excluded)" },
  { value: "14:30", label: "14:30 IST (Stop 30 min early)" },
  { value: "14:45", label: "14:45 IST (No trades after 2:45 PM)" },
  { value: "15:00", label: "15:00 IST (No trades after 3:00 PM)" },
  { value: "15:05", label: "15:05 IST (Only if square-off is 15:10+)" },
];

const SQUARE_OFF_OPTIONS: { value: string; label: string }[] = [
  { value: "14:45", label: "14:45 IST (Early conservative exit)" },
  { value: "15:00", label: "15:00 IST (3:00 PM candle close)" },
  { value: "15:05", label: "15:05 IST (Standard safe buffer)" },
  { value: "15:10", label: "15:10 IST (3:10 candle close — 10m before Kite RMS)" },
  { value: "15:15", label: "15:15 IST (3:15 candle close — latest safe MIS)" },
];

/** First validator message that starts with any of the given labels. */
const errorFor = (errors: string[], labels: string[]) => errors.find((e) => labels.some((l) => e.startsWith(l))) ?? null;

export function Step3RiskManagement({ form, set, errors }: Step3Props) {
  const presets = getPresets(form.type);
  const current = activePreset(form);
  const risk = estimateRisk(form);
  const t = form.type;

  const cutoffKey: keyof StrategyFormState =
    t === "BREAKOUT_15MIN"
      ? "b15PrimeWindowEndTime"
      : t === "STOCKS_IN_PLAY"
      ? "sipEntryCutoffTime"
      : t === "NIFTY_OPTIONS_SCALPER"
      ? "scalperEntryCutoffTime"
      : "entryCutoffTime";
  const cutoffDefault =
    t === "EMA_VWAP_CROSSOVER" ? "09:45" : t === "NIFTY_OPTIONS_SCALPER" ? "13:45" : "15:00";
  const cutoffValue = String(form[cutoffKey] || cutoffDefault);
  const cutoffOptions = ENTRY_CUTOFF_OPTIONS.some((o) => o.value === cutoffValue)
    ? ENTRY_CUTOFF_OPTIONS
    : [{ value: cutoffValue, label: `${cutoffValue} IST (Custom)` }, ...ENTRY_CUTOFF_OPTIONS];

  const squareOffValue = form.squareOffTime || "15:05";
  const squareOffOptions = SQUARE_OFF_OPTIONS.some((o) => o.value === squareOffValue)
    ? SQUARE_OFF_OPTIONS
    : [...SQUARE_OFF_OPTIONS, { value: squareOffValue, label: `${squareOffValue} IST (Custom)` }];

  const applyPreset = (level: PresetLevel) => {
    if (!presets) return;
    (Object.entries(presets[level]) as [keyof StrategyFormState, unknown][]).forEach(([k, v]) => set(k, v));
  };

  const tradesField = (
    <NumberField
      label="Max trades per day"
      value={form.maxTradesPerDay}
      onChange={(v) => set("maxTradesPerDay", v)}
      min={1}
      hint="The strategy stops opening new trades after this many."
      error={errorFor(errors, ["Max trades per day"])}
    />
  );

  return (
    <div className="space-y-4">
      {presets && (
        <Section title="Risk preset" description="Pick a starting point. It fills the fields below, and you can still edit any of them.">
          <div role="radiogroup" aria-label="Risk preset" className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {PRESET_LEVELS.map((level) => {
              const selected = current === level;
              return (
                <button
                  key={level}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => applyPreset(level)}
                  className={cn(
                    "flex min-h-14 items-center justify-between gap-2 rounded-lg border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    selected ? "border-primary bg-brand-subtle ring-1 ring-primary/40" : "border-border bg-card hover:border-primary/50 hover:bg-muted",
                  )}
                >
                  <span>
                    <span className="block text-sm font-semibold text-foreground">{level}</span>
                    <span className="block text-xs text-muted-foreground">{PRESET_HINT[level]}</span>
                  </span>
                  {selected && <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden />}
                </button>
              );
            })}
          </div>
          {!current && <p className="text-xs text-muted-foreground">Custom values: you have changed the preset.</p>}
        </Section>
      )}

      <Section title="Risk and sizing" description="The limits that protect your capital. Every trade follows these.">
        {t === "STOCK_IRON_CONDOR" ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <NumberField
              label="Base capital"
              prefix={"₹"}
              value={form.icMaxCapital ?? "100000"}
              onChange={(v) => set("icMaxCapital", v)}
              min={25000}
              required
              hint="Starting margin budget (e.g. ₹1,00,000 for 2 concurrent condors)."
              error={errorFor(errors, ["Max capital"])}
            />
            <NumberField
              label="Book profit per lot"
              prefix={"₹"}
              value={form.icBookProfitPerLot ?? "3000"}
              onChange={(v) => set("icBookProfitPerLot", v)}
              min={500}
              required
              hint="Books profit at this ₹/lot (after charges) and rotates into the next stock."
              error={errorFor(errors, ["Book profit"])}
            />
            <NumberField
              label="Max concurrent condors"
              value={form.icMaxPositions ?? "2"}
              onChange={(v) => set("icMaxPositions", v)}
              min={1}
              hint="Keep at 2 to stay strictly inside top liquid blue chips."
              error={errorFor(errors, ["Max positions"])}
            />
          </div>
        ) : t === "STOCKS_IN_PLAY" ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <NumberField
              label="Max loss per trade (fallback)"
              prefix={"₹"}
              value={form.stopLossRs}
              onChange={(v) => set("stopLossRs", v)}
              min={1}
              decimal
              required
              hint="Used directly when Dynamic risk % is 0, or as fallback if free funds cannot be read."
              error={errorFor(errors, ["Stop-loss"]) ?? (Number(form.stopLossRs) > 0 ? null : "Enter an amount above 0.")}
            />
            <NumberField
              label="Dynamic risk (% of free funds)"
              suffix="% (0 = fixed)"
              value={form.sipRiskPct}
              onChange={(v) => set("sipRiskPct", v)}
              min={0}
              decimal
              hint="2 = risk 2% of free Zerodha funds per trade (e.g. ₹600 on ₹30k, ₹750 on ₹37.5k). 0 = always use fixed ₹."
              error={errorFor(errors, ["Risk per trade"])}
            />
            <NumberField
              label="Max risk cap (optional)"
              prefix={"₹"}
              suffix="0 = no cap"
              value={form.sipMaxRiskRs}
              onChange={(v) => set("sipMaxRiskRs", v)}
              min={0}
              decimal
              hint="Upper rupee limit when Dynamic risk % is active (e.g. 1000 caps risk even if you deposit extra funds)."
              error={errorFor(errors, ["Max risk cap"])}
            />
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <NumberField
              label="Stop-loss per trade"
              prefix={"₹"}
              value={form.stopLossRs}
              onChange={(v) => set("stopLossRs", v)}
              min={1}
              decimal
              required
              hint="Position exits if the loss reaches this amount."
              error={errorFor(errors, ["Stop-loss"])}
            />
            <NumberField
              label="Profit target per trade"
              prefix={"₹"}
              value={form.targetRs}
              onChange={(v) => set("targetRs", v)}
              min={1}
              decimal
              required
              hint="Position exits, or starts trailing, at this profit."
              error={errorFor(errors, ["Target ("])}
            />
            {tradesField}
            {(t === "BREAKOUT_15MIN" || t === "NIFTY_OPTIONS_SCALPER") && (
              <NumberField
                label="Stop for the day after losses"
                value={form.b15MaxLossesPerDay || ""}
                onChange={(v) => set("b15MaxLossesPerDay", v)}
                min={1}
                hint="1 means: after one stop-loss hit, no more trades today."
                error={errorFor(errors, ["Max losses per day"])}
              />
            )}
          </div>
        )}
      </Section>

      {/* Session & Exit Timing */}
      {t !== "STOCK_IRON_CONDOR" && (
        <Section
          title="Session & exit timing"
          description="Control when new trades stop and when open intraday positions force-exit before Zerodha Kite's 15:20 MIS auto-square-off."
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field
              label="No new entries after"
              hint="Stops opening fresh trades after this time; already-open positions keep trailing."
              error={errorFor(errors, ["Entry cutoff", "Prime window"])}
            >
              {({ id }) => (
                <Select value={cutoffValue} onValueChange={(v) => set(cutoffKey, v)}>
                  <SelectTrigger id={id} className="h-11 md:h-9 bg-background text-xs font-medium">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {cutoffOptions.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </Field>

            <Field
              label="Intraday square-off time"
              hint="Hard-capped at 15:15 IST so positions close cleanly without Kite RMS penalty charges."
              error={errorFor(errors, ["Square-off time"])}
            >
              {({ id }) => (
                <Select value={squareOffValue} onValueChange={(v) => set("squareOffTime", v)}>
                  <SelectTrigger id={id} className="h-11 md:h-9 bg-background text-xs font-medium">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {squareOffOptions.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </Field>
          </div>
        </Section>
      )}

      {/* Live worst-case summary */}
      <section aria-live="polite" className="rounded-lg border border-loss/30 bg-loss-subtle p-4 sm:p-5">
        <div className="mb-3 flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 text-loss" aria-hidden />
          <h2 className="text-sm font-semibold text-foreground">What you can lose</h2>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-md border border-border bg-card p-3">
            <p className="text-xs text-muted-foreground">{risk.perTradeLabel ?? "Max loss per trade"}</p>
            <p className="mt-0.5 text-lg font-semibold tabular-nums text-loss">{risk.perTradeText ?? inr(risk.perTrade)}</p>
          </div>
          <div className="rounded-md border border-border bg-card p-3">
            <p className="text-xs text-muted-foreground">{risk.perDayLabel ?? "Max loss per day"}</p>
            <p className="mt-0.5 text-lg font-semibold tabular-nums text-loss">{risk.perDayText ?? inr(risk.perDay)}</p>
          </div>
        </div>
        {risk.targetPerTrade ? (
          <p className="mt-3 text-xs text-foreground">
            Target per trade: <span className="font-semibold text-profit">{inr(risk.targetPerTrade)}{t === "STOCK_IRON_CONDOR" ? "/lot" : ""}</span>
          </p>
        ) : null}
        <p className="mt-1 text-xs text-muted-foreground">{risk.basis}</p>
      </section>

      <Advanced title="Advanced risk options" description="Trailing, partial booking, filters and time windows. Defaults are already set.">
        <Step3RiskAdvanced form={form} set={set} />
      </Advanced>
    </div>
  );
}
