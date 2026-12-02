"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Plus, Trash2, FlaskConical, ArrowLeft } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { brokerApi, strategyApi } from "@/lib/api";
import { apiErrorMessage } from "@/lib/api-error";

const indicators = [
  "CLOSE",
  "OPEN",
  "HIGH",
  "LOW",
  "EMA",
  "SMA",
  "RSI",
  "VWAP",
  "VOLUME",
  "VOLUME_SMA",
  "NUMBER",
];
const operators = {
  GT: "is above",
  LT: "is below",
  GTE: "is at least",
  LTE: "is at most",
  CROSS_ABOVE: "crosses above",
  CROSS_BELOW: "crosses below",
};
type Operand = {
  indicator: string;
  period?: number;
  value?: number;
  offset?: number;
  multiplier?: number;
};
type Rule = { left: Operand; operator: keyof typeof operators; right: Operand };
const initial = {
  version: 1,
  symbols: ["APOLLOTYRE"],
  timeframe: 5,
  side: "SHORT",
  match: "ALL",
  conditions: [
    {
      left: { indicator: "CLOSE" },
      operator: "LT",
      right: { indicator: "VWAP" },
    },
    {
      left: { indicator: "EMA", period: 15 },
      operator: "LT",
      right: { indicator: "EMA", period: 40 },
    },
    {
      left: { indicator: "CLOSE" },
      operator: "CROSS_BELOW",
      right: { indicator: "LOW", offset: 1 },
    },
  ] as Rule[],
  startTime: "09:30",
  endTime: "14:00",
  squareOffTime: "15:05",
  riskPerTrade: 250,
  maxCapital: 25000,
  stopPct: 1,
  targetR: 2,
  maxTradesPerDay: 2,
  dailyMaxLossRs: 500,
};
type Config = typeof initial;
const selectClass =
  "h-11 w-full rounded-lg border border-input bg-card px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring";
function describe(o: Operand): string {
  return `${o.indicator === "NUMBER" ? o.value : o.indicator.replaceAll("_", " ")}${["EMA", "SMA", "RSI", "VOLUME_SMA"].includes(o.indicator) ? `(${o.period})` : ""}${o.offset ? `, ${o.offset} candle(s) ago` : ""}${o.multiplier && o.multiplier !== 1 ? ` × ${o.multiplier}` : ""}`;
}
function OperandEditor({
  value,
  onChange,
  label,
}: {
  value: Operand;
  onChange: (o: Operand) => void;
  label: string;
}) {
  return (
    <fieldset className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      <legend className="mb-2 text-xs font-medium text-muted-foreground">
        {label}
      </legend>
      <label className="col-span-2 space-y-1 text-xs">
        Indicator
        <select
          aria-label={`${label} indicator`}
          className={selectClass}
          value={value.indicator}
          onChange={(e) =>
            onChange({
              indicator: e.target.value,
              period: 14,
              offset: 0,
              multiplier: 1,
              ...(e.target.value === "NUMBER" ? { value: 50 } : {}),
            })
          }
        >
          {indicators.map((i) => (
            <option key={i}>{i}</option>
          ))}
        </select>
      </label>
      {value.indicator === "NUMBER" ? (
        <label className="space-y-1 text-xs">
          Value
          <Input
            type="number"
            step="any"
            required
            value={value.value ?? ""}
            onChange={(e) =>
              onChange({ ...value, value: Number(e.target.value) })
            }
            className="md:h-11"
          />
        </label>
      ) : (
        <label className="space-y-1 text-xs">
          Candles ago
          <Input
            type="number"
            min={0}
            max={5}
            value={value.offset ?? 0}
            onChange={(e) =>
              onChange({ ...value, offset: Number(e.target.value) })
            }
            className="md:h-11"
          />
        </label>
      )}
      {["EMA", "SMA", "RSI", "VOLUME_SMA"].includes(value.indicator) && (
        <label className="space-y-1 text-xs">
          Period
          <Input
            type="number"
            min={2}
            max={100}
            required
            value={value.period ?? 14}
            onChange={(e) =>
              onChange({ ...value, period: Number(e.target.value) })
            }
            className="md:h-11"
          />
        </label>
      )}
      {value.indicator !== "NUMBER" && (
        <label className="space-y-1 text-xs">
          Multiplier
          <Input
            type="number"
            min={0.01}
            max={100}
            step="any"
            value={value.multiplier ?? 1}
            onChange={(e) =>
              onChange({ ...value, multiplier: Number(e.target.value) })
            }
            className="md:h-11"
          />
        </label>
      )}
    </fieldset>
  );
}

function Builder() {
  const router = useRouter(),
    params = useSearchParams(),
    editId = params.get("edit");
  const [config, setConfig] = useState<Config>(initial);
  const [symbols, setSymbols] = useState("APOLLOTYRE");
  const [name, setName] = useState("My bearish continuation");
  const [brokerId, setBrokerId] = useState("");
  const [brokers, setBrokers] = useState<
    { id: string; broker: string; clientId?: string }[]
  >([]);
  const [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const [busy, setBusy] = useState(false),
    [running, setRunning] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    Promise.all([
      brokerApi.list(),
      editId ? strategyApi.get(editId) : Promise.resolve(null),
    ])
      .then(([b, s]) => {
        if (!active) return;
        setBrokers(b.data.data ?? []);
        if (s) {
          const strategy = s.data.data;
          if (strategy.type === "CUSTOM" && strategy.config?.version === 2) { router.replace(`/custom-strategy/advanced?edit=${editId}`); return; }
          if (strategy.type !== "CUSTOM" || strategy.config?.version !== 1)
            throw new Error("This is not a V1 custom strategy.");
          setConfig(strategy.config);
          setSymbols(strategy.config.symbols.join(", "));
          setName(strategy.name);
          setBrokerId(strategy.brokerAccountId ?? "");
          setRunning(strategy.isActive);
        }
      })
      .catch((e) => {
        if (active)
          setError(apiErrorMessage(e, "Could not load strategy or brokers"));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [editId, revision, router]);
  const update = <K extends keyof Config>(key: K, value: Config[K]) =>
    setConfig((c) => ({ ...c, [key]: value }));
  const updateRule = (index: number, rule: Rule) =>
    update(
      "conditions",
      config.conditions.map((r, i) => (i === index ? rule : r)),
    );
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const chosen = symbols
      .split(/[\s,]+/)
      .filter(Boolean)
      .map((s) => s.toUpperCase());
    if (
      !name.trim() ||
      !brokerId ||
      chosen.length < 1 ||
      chosen.length > 10 ||
      new Set(chosen).size !== chosen.length ||
      chosen.some((s) => !/^[A-Z0-9&-]{1,30}$/.test(s))
    ) {
      setError(
        "Enter a name, select your market-data broker, and choose 1–10 unique equity symbols.",
      );
      return;
    }
    if (
      !(
        config.startTime >= "09:15" &&
        config.startTime < config.endTime &&
        config.endTime < config.squareOffTime &&
        config.squareOffTime <= "15:05"
      )
    ) {
      setError("Use 09:15 ≤ start < entry cutoff < square-off ≤ 15:05 IST.");
      return;
    }
    setBusy(true);
    try {
      const payload = {
        name: name.trim(),
        type: "CUSTOM",
        brokerAccountId: brokerId,
        isPaperTrade: true,
        config: JSON.stringify({ ...config, symbols: chosen }),
      };
      if (editId) await strategyApi.update(editId, payload);
      else await strategyApi.create(payload);
      toast.success(
        editId ? "Custom strategy updated" : "Custom paper strategy created",
      );
      router.push("/strategies");
    } catch (e) {
      setError(apiErrorMessage(e, "Could not save strategy"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mx-auto max-w-6xl space-y-6 pb-10">
      <Link
        href="/strategies"
        className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        Strategies
      </Link>
      <Card className="flex flex-wrap items-center justify-between gap-4 border-primary/20 bg-brand-subtle/30 p-5">
        <div><h2 className="text-base font-semibold">Need nested conditions or separate long/short rules?</h2><p className="mt-1 text-sm text-muted-foreground">V2 adds nested groups, indicator exits and a read-only candle preview.</p></div>
        <Button asChild variant="outline"><Link href={editId ? `/custom-strategy/advanced?edit=${editId}` : "/custom-strategy/advanced"}>Open advanced builder</Link></Button>
      </Card>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">
            {editId ? "Edit custom strategy" : "Build your own strategy"}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Choose the indicators. Define the conditions. Test your idea in
            paper mode.
          </p>
        </div>
        <span className="inline-flex items-center gap-2 rounded-full bg-brand-subtle px-4 py-2 text-sm text-primary">
          <FlaskConical className="h-4 w-4" />
          V1 · Paper only
        </span>
      </div>
      <Card className="border-primary/20 bg-brand-subtle/40 text-sm leading-relaxed">
        NSE equity intraday · 5 or 15 minute completed candles · One simulated
        position at a time. A connected broker supplies market data; no real
        orders are placed. Stops and targets are checked every 15 seconds using
        fresh quotes, so simulated fills can differ from the threshold.
        Backtesting and live mode are not included in V1.
      </Card>
      {error && (
        <div
          role="alert"
          className="rounded-xl border border-loss/30 bg-loss-subtle p-4 text-sm text-loss"
        >
          {error}
          <Button
            type="button"
            variant="ghost"
            onClick={() => setRevision((n) => n + 1)}
          >
            Reload
          </Button>
        </div>
      )}
      {running && (
        <p role="status" className="text-warn">
          Stop this strategy before editing its rules.
        </p>
      )}
      {loading ? (
        <p role="status">Loading builder…</p>
      ) : (
        <form onSubmit={save}>
          <fieldset
            disabled={busy || running || (!!error && brokers.length === 0)}
            className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px] disabled:opacity-60"
          >
            <div className="space-y-6">
              <Card className="space-y-5 p-6">
                <h2 className="text-lg font-semibold">1. Market & direction</h2>
                <label className="block space-y-2 text-sm">
                  Strategy name
                  <Input
                    required
                    maxLength={100}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="md:h-11"
                  />
                </label>
                <label className="block space-y-2 text-sm">
                  NSE symbols
                  <Input
                    required
                    value={symbols}
                    onChange={(e) => setSymbols(e.target.value)}
                    className="md:h-11"
                  />
                  <span className="block text-xs text-muted-foreground">
                    Separate up to 10 symbols with commas. Example: APOLLOTYRE,
                    RELIANCE
                  </span>
                </label>
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="space-y-2 text-sm">
                    Timeframe
                    <select
                      className={selectClass}
                      value={config.timeframe}
                      onChange={(e) =>
                        update("timeframe", Number(e.target.value))
                      }
                    >
                      <option value={5}>5 minutes</option>
                      <option value={15}>15 minutes</option>
                    </select>
                  </label>
                  <label className="space-y-2 text-sm">
                    Direction
                    <select
                      className={selectClass}
                      value={config.side}
                      onChange={(e) => update("side", e.target.value)}
                    >
                      <option value="SHORT">Short</option>
                      <option value="LONG">Long</option>
                    </select>
                  </label>
                </div>
                <label className="block space-y-2 text-sm">
                  Broker for market data
                  <select
                    required
                    className={selectClass}
                    value={brokerId}
                    onChange={(e) => setBrokerId(e.target.value)}
                  >
                    <option value="">Select broker</option>
                    {brokers.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.broker} · {b.clientId}
                      </option>
                    ))}
                  </select>
                </label>
                {!brokers.length && (
                  <Link
                    href="/brokers"
                    className="text-sm text-primary underline"
                  >
                    Connect a broker to use market data
                  </Link>
                )}
              </Card>
              <Card className="space-y-5 p-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="text-lg font-semibold">2. Entry conditions</h2>
                  <label className="flex items-center gap-2 text-sm">
                    Match
                    <select
                      className={selectClass}
                      value={config.match}
                      onChange={(e) => update("match", e.target.value)}
                    >
                      <option value="ALL">All conditions</option>
                      <option value="ANY">Any condition</option>
                    </select>
                  </label>
                </div>
                <p className="text-sm text-muted-foreground">
                  “Below” checks the current state. “Crosses below” requires a
                  transition from the previous completed candle. Candles ago = 0
                  means the latest completed candle. Missing indicator history
                  blocks entry.
                </p>
                {config.conditions.map((rule, i) => (
                  <div
                    key={i}
                    className="space-y-4 rounded-xl border border-border bg-background/50 p-4"
                  >
                    <div className="flex justify-between">
                      <h3 className="text-sm font-semibold">
                        Condition {i + 1}
                      </h3>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={`Remove condition ${i + 1}`}
                        disabled={config.conditions.length === 1}
                        onClick={() =>
                          update(
                            "conditions",
                            config.conditions.filter((_, j) => i !== j),
                          )
                        }
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                    <OperandEditor
                      label={`Condition ${i + 1} left`}
                      value={rule.left}
                      onChange={(left) => updateRule(i, { ...rule, left })}
                    />
                    <label className="block space-y-1 text-xs">
                      Comparison
                      <select
                        className={selectClass}
                        value={rule.operator}
                        onChange={(e) =>
                          updateRule(i, {
                            ...rule,
                            operator: e.target.value as Rule["operator"],
                          })
                        }
                      >
                        {Object.entries(operators).map(([key, label]) => (
                          <option key={key} value={key}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <OperandEditor
                      label={`Condition ${i + 1} right`}
                      value={rule.right}
                      onChange={(right) => updateRule(i, { ...rule, right })}
                    />
                  </div>
                ))}
                <Button
                  type="button"
                  variant="outline"
                  disabled={config.conditions.length >= 10}
                  onClick={() =>
                    update("conditions", [
                      ...config.conditions,
                      {
                        left: { indicator: "RSI", period: 14 },
                        operator: "LT",
                        right: { indicator: "NUMBER", value: 50 },
                      },
                    ])
                  }
                >
                  <Plus className="h-4 w-4" />
                  Add condition
                </Button>
              </Card>
              <Card className="space-y-5 p-6">
                <h2 className="text-lg font-semibold">3. Session & risk</h2>
                <div className="grid gap-4 sm:grid-cols-3">
                  {(
                    [
                      ["startTime", "Entry start"],
                      ["endTime", "Entry cutoff"],
                      ["squareOffTime", "Square off"],
                    ] as const
                  ).map(([key, label]) => (
                    <label key={key} className="space-y-2 text-sm">
                      {label} (IST)
                      <Input
                        type="time"
                        required
                        value={config[key]}
                        onChange={(e) => update(key, e.target.value)}
                        className="md:h-11"
                      />
                    </label>
                  ))}
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  {(
                    [
                      ["riskPerTrade", "Risk per trade (₹)", 1, 100000],
                      [
                        "maxCapital",
                        "Capital cap (₹, no leverage)",
                        100,
                        10000000,
                      ],
                      ["stopPct", "Stop distance (%)", 0.1, 10],
                      ["targetR", "Target (× stop distance)", 0.1, 20],
                      ["maxTradesPerDay", "Max trades per day", 1, 20],
                      ["dailyMaxLossRs", "Daily loss limit (₹)", 1, 100000],
                    ] as const
                  ).map(([key, label, min, max]) => (
                    <label key={key} className="space-y-2 text-sm">
                      {label}
                      <Input
                        type="number"
                        required
                        min={min}
                        max={max}
                        step={key === "maxTradesPerDay" ? 1 : "any"}
                        value={config[key]}
                        onChange={(e) => update(key, Number(e.target.value))}
                        className="md:h-11"
                      />
                    </label>
                  ))}
                </div>
              </Card>
            </div>
            <aside className="space-y-4 self-start lg:sticky lg:top-6">
              <Card className="space-y-4 p-6">
                <h2 className="text-lg font-semibold">Your strategy</h2>
                <p className="text-sm leading-relaxed">
                  After each completed {config.timeframe}-minute candle, enter{" "}
                  <strong>{config.side.toLowerCase()}</strong> when{" "}
                  {config.match.toLowerCase()} of these conditions match:
                </p>
                <ol className="list-decimal space-y-3 pl-4 text-sm text-muted-foreground">
                  {config.conditions.map((r, i) => (
                    <li key={i}>
                      {describe(r.left)} {operators[r.operator]}{" "}
                      {describe(r.right)}
                    </li>
                  ))}
                </ol>
                <div className="space-y-2 border-t border-border pt-4 text-sm">
                  <p>
                    Entry window: {config.startTime}–{config.endTime} IST
                  </p>
                  <p>
                    Stop: {config.stopPct}% · Target: {config.targetR}R
                  </p>
                  <p>Up to {config.maxTradesPerDay} trades per day</p>
                  <p>Square off: {config.squareOffTime} IST</p>
                </div>
                <Button
                  type="submit"
                  loading={busy}
                  className="h-12 w-full md:h-12"
                >
                  {editId ? "Save changes" : "Create paper strategy"}
                </Button>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Saving does not start execution. Start it from Strategies and
                  follow condition results in the strategy console. Account risk
                  limits also apply.
                </p>
              </Card>
            </aside>
          </fieldset>
        </form>
      )}
    </div>
  );
}
export default function CustomStrategyPage() {
  return (
    <Suspense fallback={<p>Loading builder…</p>}>
      <Builder />
    </Suspense>
  );
}
