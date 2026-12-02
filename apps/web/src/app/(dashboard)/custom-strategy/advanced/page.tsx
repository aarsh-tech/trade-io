"use client";
import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, FlaskConical, Play } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { brokerApi, strategyApi } from "@/lib/api";
import { apiErrorMessage } from "@/lib/api-error";
import {
  defaultGroup,
  describeGroup,
  Group,
  GroupEditor,
  nodeCount,
  selectClass,
} from "../_components/advanced-rules";

type Config = {
  version: 2;
  symbols: string[];
  timeframe: number;
  side: "LONG" | "SHORT" | "BOTH";
  match: "ALL";
  conditions: never[];
  longEntry?: Group;
  shortEntry?: Group;
  longExit?: Group;
  shortExit?: Group;
  startTime: string;
  endTime: string;
  squareOffTime: string;
  riskPerTrade: number;
  maxCapital: number;
  stopPct: number;
  targetR: number;
  maxTradesPerDay: number;
  dailyMaxLossRs: number;
};
const initial: Config = {
  version: 2,
  symbols: ["APOLLOTYRE"],
  timeframe: 5,
  side: "SHORT",
  match: "ALL",
  conditions: [],
  shortEntry: {
    match: "ALL",
    rules: [
      {
        left: { indicator: "CLOSE" },
        operator: "LT",
        right: { indicator: "VWAP" },
      },
      {
        match: "ANY",
        rules: [
          {
            left: { indicator: "CLOSE" },
            operator: "CROSS_BELOW",
            right: { indicator: "LOW", offset: 1 },
          },
          {
            left: { indicator: "EMA", period: 15 },
            operator: "CROSS_BELOW",
            right: { indicator: "EMA", period: 40 },
          },
        ],
      },
    ],
  },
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
type Check = {
  matched: boolean;
  conditions: {
    ready: boolean;
    passed: boolean;
    left: number | null;
    right: number | null;
  }[];
};
type Preview = Check & {
  candle: string;
  checkedAt: string;
  symbol: string;
  side: string | null;
  conflict: boolean;
  long?: Check;
  short?: Check;
  exits: { long: Check | null; short: Check | null };
  recentMatches: { candle: string; side: string | null; conflict: boolean }[];
  evaluatedCandles: number;
  note: string;
};
function Results({ result, label }: { result?: Check | null; label: string }) {
  return !result ? null : (
    <div className="space-y-2 rounded-lg border border-border p-3">
      <h3 className="text-sm font-semibold">
        {label} · {result.matched ? "Matched" : "Not matched"}
      </h3>
      {result.conditions.map((c, i) => (
        <p key={i} className="flex flex-wrap justify-between gap-2 text-xs">
          <span>
            Condition {i + 1}:{" "}
            {c.ready
              ? `${c.left?.toFixed(2)} vs ${c.right?.toFixed(2)}`
              : "Insufficient history"}
          </span>
          <span className={c.passed ? "text-profit" : "text-muted-foreground"}>
            {c.ready ? (c.passed ? "Passed" : "Not met") : "Warming up"}
          </span>
        </p>
      ))}
    </div>
  );
}
function AdvancedBuilder() {
  const router = useRouter(),
    params = useSearchParams(),
    editId = params.get("edit");
  const [config, setConfig] = useState<Config>(initial),
    [name, setName] = useState("My advanced custom strategy"),
    [symbols, setSymbols] = useState("APOLLOTYRE"),
    [brokerId, setBrokerId] = useState("");
  const [brokers, setBrokers] = useState<
    { id: string; broker: string; clientId?: string }[]
  >([]);
  const [loading, setLoading] = useState(true),
    [saving, setSaving] = useState(false),
    [running, setRunning] = useState(false),
    [error, setError] = useState(""),
    [loadError, setLoadError] = useState(false),
    [revision, setRevision] = useState(0);
  const [preview, setPreview] = useState<Preview | null>(null),
    [previewError, setPreviewError] = useState(""),
    [testing, setTesting] = useState(false),
    [previewSymbol, setPreviewSymbol] = useState("APOLLOTYRE"),
    [upgrading, setUpgrading] = useState(false);
  const request = useRef(0),
    mounted = useRef(true);
  useEffect(() => {
    const options = symbols
      .split(/[\s,]+/)
      .filter(Boolean)
      .map((s) => s.toUpperCase());
    setPreviewSymbol((current) =>
      options.includes(current) ? current : (options[0] ?? ""),
    );
  }, [symbols]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    request.current++;
    setPreview(null);
    setPreviewError("");
    setTesting(false);
  }, [config, symbols, brokerId, previewSymbol]);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setLoadError(false);
    setError("");
    Promise.all([
      brokerApi.list(),
      editId ? strategyApi.get(editId) : Promise.resolve(null),
    ])
      .then(([b, s]) => {
        if (!alive) return;
        setBrokers(b.data.data ?? []);
        if (s) {
          const strategy = s.data.data,
            cfg = strategy.config;
          if (strategy.type !== "CUSTOM" || ![1, 2].includes(cfg?.version))
            throw new Error("Unsupported custom strategy");
          setConfig(
            cfg.version === 1
              ? {
                  ...cfg,
                  version: 2,
                  conditions: [],
                  longEntry:
                    cfg.side === "LONG"
                      ? { match: cfg.match, rules: cfg.conditions }
                      : undefined,
                  shortEntry:
                    cfg.side === "SHORT"
                      ? { match: cfg.match, rules: cfg.conditions }
                      : undefined,
                }
              : cfg,
          );
          setUpgrading(cfg.version === 1);
          setName(strategy.name);
          setSymbols(cfg.symbols.join(", "));
          setPreviewSymbol(cfg.symbols[0]);
          setBrokerId(strategy.brokerAccountId ?? "");
          setRunning(strategy.isActive);
        }
      })
      .catch((e) => {
        if (alive) {
          setError(apiErrorMessage(e, "Could not load builder"));
          setLoadError(true);
        }
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [editId, revision]);
  const chosen = symbols
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((s) => s.toUpperCase());
  const nodes =
    nodeCount(config.longEntry) +
    nodeCount(config.shortEntry) +
    nodeCount(config.longExit) +
    nodeCount(config.shortExit);
  function payload() {
    if (
      !name.trim() ||
      !brokerId ||
      chosen.length < 1 ||
      chosen.length > 10 ||
      new Set(chosen).size !== chosen.length ||
      chosen.some((s) => !/^[A-Z0-9&-]{1,30}$/.test(s))
    )
      throw new Error(
        "Enter a name, your market-data broker and 1–10 unique NSE equity symbols.",
      );
    if (
      !(
        config.startTime >= "09:15" &&
        config.startTime < config.endTime &&
        config.endTime < config.squareOffTime &&
        config.squareOffTime <= "15:05"
      )
    )
      throw new Error(
        "Use 09:15 ≤ start < entry cutoff < square-off ≤ 15:05 IST.",
      );
    return {
      name: name.trim(),
      type: "CUSTOM",
      isPaperTrade: true,
      brokerAccountId: brokerId,
      config: JSON.stringify({ ...config, symbols: chosen }),
    };
  }
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const body = payload();
      setSaving(true);
      if (editId) await strategyApi.update(editId, body);
      else await strategyApi.create(body);
      toast.success("Advanced paper strategy saved");
      router.push("/strategies");
    } catch (e) {
      setError(
        e instanceof Error && !("response" in e)
          ? e.message
          : apiErrorMessage(e, "Could not save custom strategy"),
      );
    } finally {
      setSaving(false);
    }
  }
  async function testRules() {
    const id = ++request.current;
    setPreviewError("");
    setPreview(null);
    try {
      const body = payload();
      if (!chosen.includes(previewSymbol))
        throw new Error("Choose a preview symbol from your strategy.");
      setTesting(true);
      const response = await strategyApi.customPreview({
        ...body,
        symbol: previewSymbol,
      });
      if (mounted.current && request.current === id)
        setPreview(response.data.data);
    } catch (e) {
      if (mounted.current && request.current === id)
        setPreviewError(
          e instanceof Error && !("response" in e)
            ? e.message
            : apiErrorMessage(e, "Could not preview rules"),
        );
    } finally {
      if (mounted.current && request.current === id) setTesting(false);
    }
  }
  const update = <K extends keyof Config>(key: K, value: Config[K]) =>
    setConfig((c) => ({ ...c, [key]: value }));
  return (
    <div className="mx-auto max-w-7xl space-y-6 pb-12">
      <Link
        href="/custom-strategy"
        className="inline-flex items-center gap-2 text-sm text-muted-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        Simple builder
      </Link>
      <header className="flex flex-wrap justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">
            Advanced custom strategy
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Group conditions, define each direction, and check your rules
            against broker candles.
          </p>
        </div>
        <span className="inline-flex h-fit items-center gap-2 rounded-full bg-brand-subtle px-4 py-2 text-sm text-primary">
          <FlaskConical className="h-4 w-4" />
          V2 · Paper only
        </span>
      </header>
      <Card className="border-primary/20 bg-brand-subtle/30 text-sm leading-relaxed">
        Nested AND/OR groups · Independent long/short entries · Optional
        indicator exits. Stops, targets and account limits still apply. If both
        entry directions match, the engine skips that signal. This version uses
        one timeframe and one paper position at a time.
      </Card>
      {error && (
        <div
          role="alert"
          className="rounded-lg bg-loss-subtle p-4 text-sm text-loss"
        >
          {error}
          {loadError && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => setRevision((n) => n + 1)}
            >
              Retry loading
            </Button>
          )}
        </div>
      )}
      {upgrading && (
        <p className="text-sm text-muted-foreground">
          This V1 strategy will be upgraded only when you save. Its original
          entry conditions have been preserved.
        </p>
      )}
      {running && (
        <p className="text-sm text-warn">
          Stop this strategy before saving edits. Preview remains read-only.
        </p>
      )}
      {loading ? (
        <p role="status">Loading advanced builder…</p>
      ) : (
        <form
          onSubmit={save}
          className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]"
        >
          <fieldset
            disabled={saving || running || loadError}
            className="min-w-0 space-y-6 disabled:opacity-60"
          >
            <legend className="sr-only">Strategy configuration</legend>
            <Card className="space-y-4 p-6">
              <h2 className="text-lg font-semibold">Market & session</h2>
              <label className="block space-y-2 text-sm">
                Name
                <Input
                  required
                  maxLength={100}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="md:h-11"
                />
              </label>
              <label className="block space-y-2 text-sm">
                NSE symbols (up to 10, comma separated)
                <Input
                  required
                  value={symbols}
                  onChange={(e) => setSymbols(e.target.value)}
                  className="md:h-11"
                />
              </label>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="space-y-2 text-sm">
                  Direction
                  <select
                    className={selectClass}
                    value={config.side}
                    onChange={(e) => {
                      const side = e.target.value as Config["side"];
                      setConfig((c) => ({
                        ...c,
                        side,
                        longEntry:
                          side !== "SHORT"
                            ? (c.longEntry ?? defaultGroup())
                            : undefined,
                        shortEntry:
                          side !== "LONG"
                            ? (c.shortEntry ?? defaultGroup())
                            : undefined,
                        longExit: side !== "SHORT" ? c.longExit : undefined,
                        shortExit: side !== "LONG" ? c.shortExit : undefined,
                      }));
                    }}
                  >
                    <option value="SHORT">Short only</option>
                    <option value="LONG">Long only</option>
                    <option value="BOTH">Long and short</option>
                  </select>
                </label>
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
                  Connect a market-data broker
                </Link>
              )}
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
                      required
                      type="time"
                      value={config[key]}
                      onChange={(e) => update(key, e.target.value)}
                      className="md:h-11"
                    />
                  </label>
                ))}
              </div>
            </Card>
            <Card className="space-y-5 p-6">
              <h2 className="text-lg font-semibold">Entry & exit rules</h2>
              <p className="text-sm text-muted-foreground">
                Up to 3 group levels, 10 children per group, and 50 total nodes.
                Missing required history blocks a group. Exit conditions are
                checked only on candles completed after entry.
              </p>
              <p className="text-xs text-muted-foreground">
                {nodes}/50 nodes used · Candles ago 0 = latest completed candle
              </p>
              {(
                [
                  ["LONG", "longEntry", "longExit"],
                  ["SHORT", "shortEntry", "shortExit"],
                ] as const
              )
                .filter(
                  ([side]) => config.side === side || config.side === "BOTH",
                )
                .map(([side, entryKey, exitKey]) => (
                  <section key={side} className="space-y-4">
                    <h3 className="text-base font-semibold">
                      {side === "LONG" ? "Long" : "Short"} direction
                    </h3>
                    <GroupEditor
                      group={config[entryKey]!}
                      label={`${side} entry`}
                      onChange={(g) => update(entryKey, g)}
                      budget={50 - nodes}
                    />
                    <label className="flex items-center gap-3 text-sm">
                      <input
                        type="checkbox"
                        checked={!!config[exitKey]}
                        onChange={(e) =>
                          update(
                            exitKey,
                            e.target.checked ? defaultGroup() : undefined,
                          )
                        }
                        className="h-4 w-4 accent-primary"
                      />
                      Add indicator-based exit (in addition to stop and target)
                    </label>
                    {config[exitKey] && (
                      <GroupEditor
                        group={config[exitKey]!}
                        label={`${side} exit`}
                        onChange={(g) => update(exitKey, g)}
                        budget={50 - nodes}
                      />
                    )}
                  </section>
                ))}
            </Card>
            <Card className="space-y-4 p-6">
              <h2 className="text-lg font-semibold">Risk & protective exits</h2>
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
                    ["targetR", "Target (× stop)", 0.1, 20],
                    ["maxTradesPerDay", "Daily trade limit", 1, 20],
                    ["dailyMaxLossRs", "Daily loss limit (₹)", 1, 100000],
                  ] as const
                ).map(([key, label, min, max]) => (
                  <label key={key} className="space-y-2 text-sm">
                    {label}
                    <Input
                      required
                      type="number"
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
              <p className="text-xs leading-relaxed text-muted-foreground">
                Paper fills use fresh quotes. Stops/targets are polled every 15
                seconds and may fill past the threshold. Session square-off and
                the global kill switch remain active.
              </p>
            </Card>
            <Button
              type="submit"
              loading={saving}
              className="h-12 w-full md:h-12"
            >
              {editId
                ? "Save advanced strategy"
                : "Create advanced paper strategy"}
            </Button>
          </fieldset>
          <aside className="min-w-0 space-y-5 self-start xl:sticky xl:top-6">
            <Card className="space-y-4 p-5">
              <h2 className="text-lg font-semibold">Rule summary</h2>
              {(
                [
                  ["longEntry", "Long entry"],
                  ["shortEntry", "Short entry"],
                  ["longExit", "Long exit"],
                  ["shortExit", "Short exit"],
                ] as const
              ).map(
                ([key, label]) =>
                  config[key] && (
                    <div key={key}>
                      <h3 className="text-sm font-semibold">{label}</h3>
                      <p className="mt-1 break-words text-xs leading-relaxed text-muted-foreground">
                        {describeGroup(config[key]!)}
                      </p>
                    </div>
                  ),
              )}
              <p className="border-t border-border pt-3 text-xs text-muted-foreground">
                Saving does not start execution. V1 strategies remain supported
                without upgrading.
              </p>
            </Card>
            <Card className="space-y-4 p-5">
              <h2 className="text-lg font-semibold">
                Test rules against candles
              </h2>
              <p className="text-sm text-muted-foreground">
                Read-only preview of your unsaved rules. Available outside
                market hours using the latest completed candle.
              </p>
              <label className="block space-y-2 text-sm">
                Preview symbol
                <select
                  className={selectClass}
                  value={previewSymbol}
                  onChange={(e) => setPreviewSymbol(e.target.value)}
                >
                  {[...new Set(chosen)].map((s) => (
                    <option key={s}>{s}</option>
                  ))}
                </select>
              </label>
              <Button
                type="button"
                variant="outline"
                onClick={testRules}
                loading={testing}
                disabled={
                  loadError || !brokerId || !chosen.includes(previewSymbol)
                }
                className="w-full"
              >
                <Play className="h-4 w-4" />
                Check completed candles
              </Button>
              {previewError && (
                <p role="alert" className="text-sm text-loss">
                  {previewError}
                </p>
              )}
              {preview && (
                <div className="space-y-3">
                  <p className="text-sm font-medium">
                    {preview.symbol} ·{" "}
                    {new Date(preview.candle).toLocaleString("en-IN", {
                      timeZone: "Asia/Kolkata",
                    })}{" "}
                    IST
                  </p>
                  <p className={preview.conflict ? "text-warn" : "text-sm"}>
                    {preview.conflict
                      ? "Conflicting long and short signals: entry would be skipped."
                      : preview.matched
                        ? `${preview.side} conditions matched`
                        : "Entry conditions not matched"}
                  </p>
                  <Results label="Long entry" result={preview.long} />
                  <Results label="Short entry" result={preview.short} />
                  <Results label="Long exit" result={preview.exits.long} />
                  <Results label="Short exit" result={preview.exits.short} />
                  <p className="text-xs text-muted-foreground">
                    {preview.recentMatches.length} condition matches in the last{" "}
                    {preview.evaluatedCandles} completed candles.
                  </p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {preview.note}
                  </p>
                </div>
              )}
            </Card>
          </aside>
        </form>
      )}
    </div>
  );
}
export default function AdvancedPage() {
  return (
    <Suspense fallback={<p>Loading advanced builder…</p>}>
      <AdvancedBuilder />
    </Suspense>
  );
}
