"use client";

import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useLivePositions } from "@/hooks/useLivePositions";
import { PriceFreshness } from "@/components/shared/price-freshness";
import { usePortfolio } from "@/hooks/usePortfolio";
import { brokerApi, strategyApi } from "@/lib/api";
import { cn } from "@/lib/utils";
import {
  AlarmClock,
  Bot,
  ChevronRight,
  ExternalLink,
  Loader2,
  Pause,
  Play,
  RefreshCcw,
  ShieldAlert,
  Square,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { formatINR } from "@/lib/format";

interface LiveAlgoPositionsCardProps {
  activeBroker: {
    id: string;
    broker: string;
    isActive: boolean;
  } | null;
  refreshTrigger?: number;
}

interface Strategy {
  id: string;
  name: string;
  type: string;
  isActive: boolean;
  isPaperTrade?: boolean;
  autoStart?: boolean;
  todayPnl?: number;
  config?: any;
  latestExecution?: {
    id: string;
    status: string;
    startedAt: string;
  };
}

interface StrategyRuntime {
  symbols: string[];
  openPnlRs: number;
  realizedTodayRs?: number;
  tradesToday?: number;
}

interface Position {
  symbol: string;
  exchange?: string;
  qty: number;
  avgPrice: number;
  ltp: number;
  pnl: number;
  side: "BUY" | "SELL";
  product: string;
  strategyId?: string;
}

/**
 * Format raw Indian market symbol into human-readable Zerodha Kite style:
 * e.g. "NIFTY2690823900PE" -> "NIFTY 8th ʷ SEP 23900 PE"
 * e.g. "SBIN24SEP820CE"   -> "SBIN SEP 820 CE"
 */
export function formatKiteInstrument(rawSymbol: string): {
  display: string;
  exchange: string;
  isWeekly?: boolean;
} {
  if (!rawSymbol) return { display: "", exchange: "NSE" };

  const sym = rawSymbol.trim().toUpperCase();

  // 1. Weekly Option: e.g. NIFTY2490823900PE, NIFTY2690823900PE, BANKNIFTY24O1048000CE
  const weeklyMatch = sym.match(/^([A-Z]+)(\d{2})([1-9OND])(\d{2})(\d+)(CE|PE)$/);
  if (weeklyMatch) {
    const [, base, , mChar, dayStr, strike, type] = weeklyMatch;
    const monthMap: Record<string, string> = {
      "1": "JAN", "2": "FEB", "3": "MAR", "4": "APR", "5": "MAY", "6": "JUN",
      "7": "JUL", "8": "AUG", "9": "SEP", "O": "OCT", "N": "NOV", "D": "DEC",
    };
    const month = monthMap[mChar] || "EXP";
    const day = parseInt(dayStr, 10);
    const suffix =
      day === 1 || day === 21 || day === 31
        ? "st"
        : day === 2 || day === 22
          ? "nd"
          : day === 3 || day === 23
            ? "rd"
            : "th";

    return {
      display: `${base} ${day}${suffix} ʷ ${month} ${strike} ${type}`,
      exchange: "NFO",
      isWeekly: true,
    };
  }

  // 2. Monthly Option: e.g. NIFTY24SEP23900PE, SBIN24OCT820CE
  const monthlyMatch = sym.match(/^([A-Z]+)(\d{2})([A-Z]{3})(\d+)(CE|PE)$/);
  if (monthlyMatch) {
    const [, base, , mmm, strike, type] = monthlyMatch;
    return {
      display: `${base} ${mmm} ${strike} ${type}`,
      exchange: "NFO",
      isWeekly: false,
    };
  }

  // 3. Futures: e.g. NIFTY24SEPFUT, RELIANCE24OCTFUT
  const futMatch = sym.match(/^([A-Z]+)(\d{2})([A-Z]{3})FUT$/);
  if (futMatch) {
    const [, base, , mmm] = futMatch;
    return {
      display: `${base} ${mmm} FUT`,
      exchange: "NFO",
    };
  }

  // 4. Default Equity (e.g. INFY, RELIANCE)
  return {
    display: sym,
    exchange: "NSE",
  };
}

function describeStrategyRule(s: Strategy, cfg: any): string {
  const risk = Number(cfg.stopLossRs ?? 0) > 0 ? `₹${cfg.stopLossRs} risk` : null;
  if (s.type === "STOCKS_IN_PLAY") {
    if (cfg.setup === "FADE") {
      const sides = cfg.fadeLongs === true ? "Short + Long" : "Short";
      const exit = Number(cfg.targetR ?? 0) === 0 ? "+1.1R trail" : `${cfg.targetR}R tgt`;
      return [`Fade (${sides})`, "09:20–10:00", risk, exit].filter(Boolean).join(" • ");
    }
    if (cfg.setup === "TREND") return ["15/40 EMA Trend", "09:25–14:30", risk].filter(Boolean).join(" • ");
    if (cfg.setup === "OI") return ["OI Pre-open", "09:00–15:05", risk].filter(Boolean).join(" • ");
    if (cfg.setup === "OI_LIVE") return ["OI Live Board", "09:21–11:00", risk].filter(Boolean).join(" • ");
    return ["ORB", `${cfg.symbol || "AUTO"}`, risk].filter(Boolean).join(" • ");
  }
  if (s.type === "EMA_VWAP_CROSSOVER") {
    return [cfg.symbol === "AUTO" ? "Stock Picker" : cfg.symbol, cfg.product || "MIS", risk].filter(Boolean).join(" • ");
  }
  return [cfg.symbol || "AUTO", cfg.product || "MIS", risk, "09:15–15:05 IST"].filter(Boolean).join(" • ");
}

function extractPositionsFromState(s: Strategy, state: any): Position[] {
  if (!state) return [];
  const product = s.isPaperTrade ? "PAPER" : (s.config?.product || "MIS");

  // Prefer the full positions array (supports multi-position engines like Stocks in Play).
  if (Array.isArray(state.positions) && state.positions.length > 0) {
    const out: Position[] = [];
    for (const p of state.positions) {
      const sym = String(p?.symbol || "").trim();
      const rawQty = Number(p?.qty || 0);
      if (!sym || rawQty === 0) continue;
      const isOpt = sym.endsWith("CE") || sym.endsWith("PE");
      const isShort = (p.side === "SHORT" || p.side === "SELL" || p.side === "PUT") && !isOpt;
      const absQty = Math.abs(rawQty);
      const signedQty = isShort ? -absQty : absQty;
      const avgPrice = Number(p.entryPrice || 0);
      const ltp = Number(p.currentLtp || p.entryPrice || 0);
      const pnl = Number(p.pnlRs ?? (avgPrice > 0 && ltp > 0 ? (ltp - avgPrice) * signedQty : 0));
      out.push({
        symbol: sym,
        exchange: p.exchange || formatKiteInstrument(sym).exchange,
        qty: signedQty,
        avgPrice,
        ltp,
        pnl,
        side: isShort ? "SELL" : "BUY",
        product,
        strategyId: s.id,
      });
    }
    return out;
  }

  // Legacy single-position engines fallback.
  const sym = state.optionSymbol || state.activeSymbol || state.activeStockSymbol || state.futureSymbol || state.symbol || s.config?.symbol;
  if (
    (state.stateType === "ACTIVE_POSITION" || (Number(state.entryPrice) > 0 && Number(state.qty || state.positionQty) > 0) || state.entryTriggered) &&
    sym
  ) {
    const isShortTrade = (state.entryTriggered === "SHORT" || state.signalSide === "SELL" || state.signalSide === "PUT") && !sym.endsWith("CE") && !sym.endsWith("PE");
    const rawQty = Number(state.positionQty || state.qty || 1);
    const signedQty = isShortTrade ? -Math.abs(rawQty) : Math.abs(rawQty);
    return [{
      symbol: sym,
      exchange: state.exchange || formatKiteInstrument(sym).exchange,
      qty: signedQty,
      avgPrice: Number(state.entryPrice || 0),
      ltp: Number(state.currentLtp || state.entryPrice || 0),
      pnl: Number(state.pnlRs || 0),
      side: isShortTrade ? "SELL" : "BUY",
      product,
      strategyId: s.id,
    }];
  }

  return [];
}

function resolveOrderExchange(pos: Position): string {
  if (pos.exchange) return pos.exchange;
  if (pos.symbol.includes("-")) return "NFO";
  return formatKiteInstrument(pos.symbol).exchange;
}

export function LiveAlgoPositionsCard({ activeBroker, refreshTrigger }: LiveAlgoPositionsCardProps) {
  const [strategies, setStrategies] = useState<Strategy[]>([]);
  const [isStrategiesLoading, setIsStrategiesLoading] = useState(true);
  const [actionInProgress, setActionInProgress] = useState<string | null>(null);

  // Square off all confirmation dialog
  const [showBulkSquareOff, setShowBulkSquareOff] = useState(false);
  const [isBulkSquaringOff, setIsBulkSquaringOff] = useState(false);

  // Fetch broker positions
  const {
    positions = [],
    isPositionsLoading,
    refreshPositions,
  } = usePortfolio(activeBroker?.id);

  const [paperPositions, setPaperPositions] = useState<Position[]>([]);
  const [strategyRuntimeById, setStrategyRuntimeById] = useState<Record<string, StrategyRuntime>>({});

  // Load user strategies & active engine positions
  const loadStrategies = useCallback(async () => {
    try {
      const res = await strategyApi.list();
      const list = res.data?.data ?? [];
      setStrategies(list);

      // Check running strategies for active virtual/paper positions & live telemetry
      const active = list.filter((s: Strategy) => s.isActive);
      if (active.length > 0) {
        const virtualPositions: Position[] = [];
        const runtimeMap: Record<string, StrategyRuntime> = {};
        await Promise.all(
          active.map(async (s: Strategy) => {
            try {
              const statusRes = await strategyApi.status(s.id);
              const state = statusRes.data?.data?.state;
              const extracted = extractPositionsFromState(s, state);
              virtualPositions.push(...extracted);
              runtimeMap[s.id] = {
                symbols: extracted.map((p) => p.symbol),
                openPnlRs: Number(state?.pnlRs ?? extracted.reduce((sum, p) => sum + p.pnl, 0)),
                realizedTodayRs: typeof state?.realizedTodayRs === "number" ? state.realizedTodayRs : undefined,
                tradesToday: typeof state?.tradesToday === "number" ? state.tradesToday : undefined,
              };
            } catch { }
          })
        );
        setPaperPositions(virtualPositions);
        setStrategyRuntimeById(runtimeMap);
      } else {
        setPaperPositions([]);
        setStrategyRuntimeById({});
      }
    } catch {
      // ignore
    } finally {
      setIsStrategiesLoading(false);
    }
  }, []);

  useEffect(() => {
    loadStrategies();
    // Poll strategies every 30s instead of 15s to prevent network spam & broker rate limits
    const interval = setInterval(() => {
      loadStrategies();
    }, 30000);
    return () => clearInterval(interval);
  }, [loadStrategies]);

  useEffect(() => {
    if (refreshTrigger) {
      loadStrategies();
    }
  }, [refreshTrigger, loadStrategies]);

  // Combined positions: broker positions + active virtual/paper positions
  const allPositions = useMemo(() => {
    const brokerPos = (positions as Position[]) || [];
    const brokerSymbols = new Set(brokerPos.map((p) => p.symbol));
    const closedBrokerSymbols = new Set(
      brokerPos.filter((p) => Number(p.qty) === 0).map((p) => p.symbol)
    );

    // Only deduplicate live virtual entries against broker rows; keep PAPER positions distinct.
    const uniqueVirtual = paperPositions.filter(
      (p) => p.product === "PAPER" || (!brokerSymbols.has(p.symbol) && !closedBrokerSymbols.has(p.symbol))
    );
    return [...brokerPos, ...uniqueVirtual];
  }, [positions, paperPositions]);

  // Live LTP & P&L from the tick feed between refreshes (same formula as Kite, keeps a partial exit's booked P&L).
  const { positions: tickedPositions, isConnected } = useLivePositions(allPositions);
  const livePositions = useMemo(() => tickedPositions.map((p) => ({ ...p, pnlPercent: p.pnlPct })), [tickedPositions]);

  // Open active positions (non-zero qty)
  const openPositions = useMemo(() => {
    return livePositions.filter((p) => Number(p.qty) !== 0);
  }, [livePositions]);

  // Strategy Counts
  const activeStrategies = useMemo(() => strategies.filter((s) => s.isActive), [strategies]);
  const scheduledStrategies = useMemo(
    () => strategies.filter((s) => s.autoStart && !s.isActive),
    [strategies]
  );

  // Sorted strategies: Running -> Scheduled 09:15 -> Paused
  const sortedStrategies = useMemo(() => {
    const rank = (s: Strategy) => (s.isActive ? 0 : s.autoStart ? 1 : 2);
    return [...strategies].sort((a, b) => rank(a) - rank(b));
  }, [strategies]);

  // Aggregate Metrics
  const totalNetMtm = useMemo(() => {
    return openPositions.reduce((sum, p) => sum + p.pnl, 0);
  }, [openPositions]);

  // Toggle Start / Stop Engine
  const handleToggleStrategy = async (strat: Strategy) => {
    setActionInProgress(`toggle-${strat.id}`);
    try {
      if (strat.isActive) {
        await strategyApi.stop(strat.id);
        toast.info(`Engine paused for ${strat.name}`);
      } else {
        await strategyApi.start(strat.id);
        toast.success(`Engine started for ${strat.name}`);
      }
      await loadStrategies();
    } catch (e: any) {
      toast.error(e?.response?.data?.message || "Failed to update strategy");
    } finally {
      setActionInProgress(null);
    }
  };

  // Square off an individual position
  const handleSquareOffSinglePosition = async (pos: Position) => {
    const rowKey = `${pos.product}-${pos.strategyId ?? "broker"}-${pos.symbol}`;
    setActionInProgress(`exit-${rowKey}`);
    try {
      if (pos.product === "PAPER") {
        const ownerId =
          pos.strategyId ||
          activeStrategies.find(
            (s) => s.isPaperTrade && strategyRuntimeById[s.id]?.symbols.includes(pos.symbol)
          )?.id;
        if (!ownerId) {
          toast.error(`No active paper strategy found owning ${pos.symbol}`);
          return;
        }
        const sqRes = await strategyApi.squareOff(ownerId);
        const result = sqRes.data?.data;
        if (result?.success === false) {
          toast.error(result.message || `Failed to square off paper position ${pos.symbol}`);
        } else {
          toast.success(`Paper square-off executed for ${pos.qty} ${pos.symbol}`);
        }
      } else {
        // If a running live strategy holds this symbol, exit through the engine first so pending SL orders are cancelled cleanly.
        const ownerLive = activeStrategies.find(
          (s) =>
            !s.isPaperTrade &&
            (s.id === pos.strategyId || strategyRuntimeById[s.id]?.symbols.includes(pos.symbol))
        );
        let handledByEngine = false;
        if (ownerLive) {
          try {
            const sqRes = await strategyApi.squareOff(ownerLive.id);
            handledByEngine = Boolean(sqRes.data?.data?.success);
          } catch {
            handledByEngine = false;
          }
        }

        if (handledByEngine) {
          toast.success(`Engine squared off ${pos.symbol} and cancelled pending SL`);
        } else {
          if (!activeBroker?.id) {
            toast.error("No active broker connected");
            return;
          }
          const exitSide = Number(pos.qty) > 0 ? "SELL" : "BUY";
          const exitQty = Math.abs(Number(pos.qty));

          await brokerApi.placeOrder(activeBroker.id, {
            symbol: pos.symbol,
            exchange: resolveOrderExchange(pos),
            side: exitSide,
            product: pos.product || "MIS",
            orderType: "MARKET",
            qty: exitQty,
            price: 0,
          });

          toast.success(`Square-off exit order placed for ${exitQty} ${pos.symbol}`);
        }
      }
      await Promise.all([refreshPositions(), loadStrategies()]);
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "Failed to square off position");
    } finally {
      setActionInProgress(null);
    }
  };

  // Bulk Square-Off All
  const handleSquareOffAll = async () => {
    const brokerOpen = openPositions.filter((p) => p.product !== "PAPER");
    if (brokerOpen.length > 0 && !activeBroker?.id) {
      toast.error("No active broker connected");
      return;
    }
    setIsBulkSquaringOff(true);
    try {
      const engineHandledSymbols = new Set<string>();
      let strategySquareOffCount = 0;

      for (const strat of activeStrategies) {
        try {
          const sqRes = await strategyApi.squareOff(strat.id);
          if (sqRes?.data?.data?.success) {
            strategySquareOffCount++;
            for (const sym of strategyRuntimeById[strat.id]?.symbols ?? []) {
              if (!strat.isPaperTrade) engineHandledSymbols.add(sym);
            }
          }
        } catch { }
      }

      // Only place manual broker exits for non-PAPER positions not already closed by an engine.
      let brokerOrderCount = 0;
      if (activeBroker?.id && brokerOpen.length > 0) {
        const refreshed = await refreshPositions();
        const latestBrokerOpen = ((refreshed.data as Position[]) || []).filter(
          (p) => Number(p.qty) !== 0 && !engineHandledSymbols.has(p.symbol)
        );
        for (const pos of latestBrokerOpen) {
          const exitSide = Number(pos.qty) > 0 ? "SELL" : "BUY";
          const exitQty = Math.abs(Number(pos.qty));

          await brokerApi.placeOrder(activeBroker.id, {
            symbol: pos.symbol,
            exchange: resolveOrderExchange(pos),
            side: exitSide,
            product: pos.product || "MIS",
            orderType: "MARKET",
            qty: exitQty,
            price: 0,
          }).then(() => brokerOrderCount++).catch(() => { });
        }
      }

      const totalClosed = strategySquareOffCount + brokerOrderCount;
      toast.success(`Squared off positions (${strategySquareOffCount} engine, ${brokerOrderCount} manual broker ${totalClosed === 1 ? "exit" : "exits"})`);
      setShowBulkSquareOff(false);
      await Promise.all([refreshPositions(), loadStrategies()]);
    } catch (err: any) {
      toast.error("Error executing bulk square-off");
    } finally {
      setIsBulkSquaringOff(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Open positions */}
      <Card className="p-0 overflow-hidden">
        {/* ── 1. Top Header: Zerodha Style ── */}
        <div className="py-4 px-5 border-b border-line-subtle flex flex-wrap items-center justify-between gap-3 bg-card">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h2 className="text-base font-semibold text-foreground">
              Positions ({openPositions.length})
            </h2>

            {/* Total MTM Pill */}
            {openPositions.length > 0 && (
              <span
                className={cn(
                  "font-mono font-semibold text-xs px-2 py-0.5 rounded",
                  totalNetMtm >= 0
                    ? "text-profit bg-profit-subtle border border-profit/30"
                    : "text-loss bg-loss-subtle border border-loss/30"
                )}
              >
                MTM: {totalNetMtm >= 0 ? "+" : ""}
                {formatINR(totalNetMtm)}
              </span>
            )}

            {/* Active / Scheduled Quick Counters */}
            <div className="hidden sm:flex items-center gap-1.5 text-xs text-muted-foreground">
              <span>•</span>
              <span className="font-semibold text-profit">
                {activeStrategies.length} Live
              </span>
              <span>•</span>
              <span className="font-semibold text-warn">
                {scheduledStrategies.length} Scheduled (09:15 AM)
              </span>
            </div>

            {/* Live Socket Dot */}
            <span
              className={cn(
                "inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded",
                isConnected
                  ? "bg-profit-subtle text-profit border border-profit/30"
                  : "bg-warn-subtle text-warn border border-warn/30"
              )}
              title={isConnected ? "WebSocket streaming live ticks" : "Connecting..."}
            >
              <span
                className={cn(
                  "h-1.5 w-1.5 rounded-full",
                  isConnected ? "bg-profit animate-pulse" : "bg-warn"
                )}
              />
              {isConnected ? "Stream connected" : "Connecting"}
            </span>
          </div>

          {/* Action Header Controls */}
          <div className="flex items-center gap-2 shrink-0">
            {openPositions.length > 0 && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setShowBulkSquareOff(true)}
                disabled={isBulkSquaringOff}
                className="h-7 px-2.5 text-xs font-semibold gap-1.5 border-loss/30 text-loss hover:bg-loss-subtle rounded"
              >
                <ShieldAlert className="h-3.5 w-3.5" />
                <span>Square Off All</span>
              </Button>
            )}

            <Button
              variant="outline"
              size="sm"
              onClick={async () => {
                setActionInProgress("sync-broker");
                try {
                  await Promise.all([refreshPositions(), loadStrategies()]);
                  toast.success("Broker positions & algo telemetry synced successfully");
                } catch {
                  toast.error("Failed to sync broker positions");
                } finally {
                  setActionInProgress(null);
                }
              }}
              disabled={actionInProgress === "sync-broker"}
              title="Sync live broker positions with algo state"
              className="h-7 px-2 text-xs text-foreground/75 hover:text-foreground border-border rounded gap-1"
            >
              <RefreshCcw className={cn("h-3 w-3", actionInProgress === "sync-broker" && "animate-spin")} />
              <span className="hidden sm:inline">Sync Broker</span>
            </Button>
          </div>
        </div>

        {/* ── 2. Positions Table or Compact Idle Strip ── */}
        {isPositionsLoading ? (
          <div className="py-5 text-center text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin mx-auto mb-1 text-accent-foreground" />
            Loading open positions...
          </div>
        ) : openPositions.length === 0 ? (
          <div className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground bg-muted/15">
            <span>
              No open intraday positions right now.{" "}
              {scheduledStrategies.length > 0
                ? `${scheduledStrategies.length} strategy armed for 09:15 IST.`
                : activeStrategies.length > 0
                  ? `${activeStrategies.length} strategy watching market signals.`
                  : "Review your strategies below to start or schedule."}
            </span>
            <Link href="/ledger" className="font-medium text-primary hover:underline inline-flex items-center gap-0.5 shrink-0">
              Trade history <ChevronRight className="h-3 w-3" aria-hidden />
            </Link>
          </div>
        ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm text-left border-collapse">
            <thead className="border-b border-border text-xs font-medium text-muted-foreground bg-muted/40">
              <tr>
                <th className="py-2.5 px-4 w-16">Product</th>
                <th className="py-2.5 px-4">Instrument</th>
                <th className="py-2.5 px-4 text-right">Qty.</th>
                <th className="py-2.5 px-4 text-right">Avg.</th>
                <th className="py-2.5 px-4 text-right">LTP</th>
                <th className="py-2.5 px-4 text-right">P&L</th>
                <th className="py-2.5 px-4 text-right">Chg.</th>
                <th className="py-2.5 px-4 text-center w-24">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border font-sans">
              {openPositions.map((pos) => {
                  const isProfitable = pos.pnl >= 0;
                  const formatted = formatKiteInstrument(pos.symbol);
                  const rowKey = `${pos.product}-${pos.strategyId ?? "broker"}-${pos.symbol}`;
                  const actionKey = `exit-${rowKey}`;

                  return (
                    <tr
                      key={rowKey}
                      className="hover:bg-muted/35 transition-colors group text-sm text-foreground"
                    >
                      {/* Product Tag */}
                      <td className="py-2.5 px-4">
                        <span
                          className={cn(
                            "text-[10px] font-semibold px-1.5 py-0.5 rounded uppercase tracking-wider",
                            pos.product === "MIS"
                              ? "bg-brand-subtle text-accent-foreground border border-primary/30"
                              : pos.product === "PAPER"
                                ? "bg-warn-subtle text-warn border border-warn/30"
                                : "bg-signal-subtle text-signal border border-signal/30"
                          )}
                        >
                          {pos.product || "NRML"}
                        </span>
                      </td>

                      {/* Formatted Zerodha Instrument Name */}
                      <td className="py-2.5 px-4 font-semibold text-foreground whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <span>{formatted.display}</span>
                          <span className="text-[10px] font-medium text-muted-foreground uppercase">
                            {formatted.exchange}
                          </span>
                          {pos.hasLiveTick && (
                            <span className="h-1.5 w-1.5 rounded-full bg-profit animate-ping" />
                          )}
                        </div>
                      </td>

                      {/* Qty (Blue like Zerodha) */}
                      <td className="py-2.5 px-4 text-right font-mono font-medium text-accent-foreground whitespace-nowrap">
                        {pos.qty}
                      </td>

                      {/* Avg Price */}
                      <td className="py-2.5 px-4 text-right font-mono text-foreground/75 whitespace-nowrap">
                        {Number(pos.avgPrice).toFixed(2)}
                      </td>

                      {/* Live LTP */}
                      <td className="py-2.5 px-4 text-right font-mono font-medium text-foreground whitespace-nowrap">
                        <PriceFreshness symbol={pos.symbol} className="mr-1" />{Number(pos.ltp).toFixed(2)}
                      </td>

                      {/* P&L (Red / Green like Zerodha) */}
                      <td
                        className={cn(
                          "py-2.5 px-4 text-right font-mono font-semibold whitespace-nowrap",
                          isProfitable ? "text-profit" : "text-loss"
                        )}
                      >
                        {isProfitable ? "+" : ""}
                        {Number(pos.pnl).toFixed(2)}
                      </td>

                      {/* Chg % */}
                      <td
                        className={cn(
                          "py-2.5 px-4 text-right font-mono font-medium whitespace-nowrap",
                          isProfitable ? "text-profit" : "text-loss"
                        )}
                      >
                        {isProfitable ? "+" : ""}
                        {pos.pnlPercent.toFixed(2)}%
                      </td>

                      {/* Action: Square Off */}
                      <td className="py-2.5 px-4 text-center whitespace-nowrap">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={actionInProgress === actionKey}
                          onClick={() => handleSquareOffSinglePosition(pos)}
                          className="h-6 px-2 text-[11px] font-semibold text-loss border-loss/30 hover:bg-loss-subtle rounded"
                        >
                          {actionInProgress === actionKey ? (
                            <Loader2 className="h-2.5 w-2.5 animate-spin" />
                          ) : (
                            <Square className="h-2.5 w-2.5 fill-loss mr-1" />
                          )}
                          Square Off
                        </Button>
                      </td>
                    </tr>
                  );
                })}
            </tbody>
            <tfoot className="border-t border-border bg-muted/25 text-xs">
              <tr>
                <td colSpan={5} className="py-2 px-4 text-right font-semibold text-foreground/75">
                  Total P&L
                </td>
                <td
                  className={cn(
                    "py-2 px-4 text-right font-mono font-semibold text-sm",
                    totalNetMtm >= 0 ? "text-profit" : "text-loss"
                  )}
                >
                  {totalNetMtm >= 0 ? "+" : ""}
                  {totalNetMtm.toFixed(2)}
                </td>
                <td colSpan={2}></td>
              </tr>
            </tfoot>
          </table>
        </div>
        )}
      </Card>

      {/* Strategy status and controls */}
      <Card className="space-y-4 p-4 sm:p-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Bot className="h-4 w-4 text-accent-foreground" />
              <h3 className="text-base font-semibold text-foreground">
                Strategies ({strategies.length})
              </h3>
            </div>
            <Link
              href="/strategies"
              className="text-xs font-semibold text-primary hover:underline inline-flex items-center gap-0.5"
            >
              <span>Manage all ({strategies.length})</span>
              <ChevronRight className="h-3 w-3" />
            </Link>
          </div>

          {isStrategiesLoading ? (
            <div className="py-3 text-center text-xs text-muted-foreground">
              Loading strategies...
            </div>
          ) : strategies.length === 0 ? (
            <div className="py-3 text-center text-xs text-muted-foreground">
              No strategies configured.{" "}
              <Link href="/strategies/new" className="text-accent-foreground underline font-semibold">
                Create one now
              </Link>
            </div>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
              {sortedStrategies.map((s) => {
                const cfg =
                  typeof s.config === "string" ? JSON.parse(s.config || "{}") : s.config || {};
                const is15Min = s.type === "BREAKOUT_15MIN";
                const isEmaVwap = s.type === "EMA_VWAP_CROSSOVER";
                const isSip = s.type === "STOCKS_IN_PLAY";

                const rt = strategyRuntimeById[s.id];
                const matchingLivePositions = openPositions.filter((p) =>
                  s.isPaperTrade
                    ? p.strategyId === s.id
                    : p.product !== "PAPER" &&
                      (p.strategyId === s.id || rt?.symbols.includes(p.symbol))
                );
                const hasLiveOpen = matchingLivePositions.length > 0 || (rt?.symbols.length ?? 0) > 0;
                const openMtm =
                  matchingLivePositions.length > 0
                    ? matchingLivePositions.reduce(
                        (sum, p) =>
                          sum +
                          (p.avgPrice > 0 && p.ltp > 0
                            ? (p.ltp - p.avgPrice) * p.qty
                            : p.pnl),
                        0
                      )
                    : (rt?.openPnlRs ?? 0);
                const closedTodayPnl =
                  typeof s.todayPnl === "number"
                    ? s.todayPnl
                    : rt && (rt.tradesToday ?? 0) > 0 && typeof rt.realizedTodayRs === "number"
                      ? rt.realizedTodayRs
                      : null;
                const strategyPnl =
                  hasLiveOpen || closedTodayPnl !== null
                    ? (hasLiveOpen ? openMtm : 0) + (closedTodayPnl ?? 0)
                    : null;

                return (
                  <div
                    key={s.id}
                    className={cn(
                      "p-3.5 sm:p-4 rounded-xl border border-l-4 bg-card transition-colors flex items-center justify-between gap-3",
                      s.isActive
                        ? "border-profit/30 border-l-profit"
                        : s.autoStart
                          ? "border-warn/30 border-l-warn"
                          : "border-border border-l-muted-foreground/30 opacity-90"
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {s.isActive ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-1.5 py-0.5 rounded bg-profit-subtle text-profit border border-profit/30">
                            <span className="h-1.5 w-1.5 rounded-full bg-profit animate-ping" />
                            Running
                          </span>
                        ) : s.autoStart ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-1.5 py-0.5 rounded bg-warn-subtle text-warn border border-warn/30">
                            <AlarmClock className="h-3 w-3" />
                            Auto 09:15
                          </span>
                        ) : (
                          <span className="inline-flex items-center text-[11px] font-medium px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                            Paused
                          </span>
                        )}

                        <span
                          className={cn(
                            "text-[10px] font-semibold px-1.5 py-0.5 rounded border uppercase tracking-wider",
                            s.isPaperTrade
                              ? "bg-warn-subtle text-warn border-warn/30"
                              : "bg-brand-subtle text-accent-foreground border-primary/30"
                          )}
                        >
                          {s.isPaperTrade ? "Paper" : "Live"}
                        </span>

                        <span className="text-[11px] font-medium text-muted-foreground">
                          {is15Min
                            ? "15-Min Breakout"
                            : isEmaVwap
                              ? "15-EMA & VWAP"
                              : isSip
                                ? "Stocks in Play"
                                : s.type === "NIFTY_OPTIONS_SCALPER"
                                  ? "Option Chain Scalper"
                                  : s.type}
                        </span>

                        {strategyPnl !== null && (
                          <span
                            className={cn(
                              "inline-flex items-center gap-1 text-[11px] font-mono font-semibold px-1.5 py-0.5 rounded border",
                              strategyPnl >= 0
                                ? "bg-profit-subtle text-profit border-profit/30"
                                : "bg-loss-subtle text-loss border-loss/30"
                            )}
                            title={hasLiveOpen ? "Live open MTM + today's realised P&L" : "Today's realised P&L"}
                          >
                            {hasLiveOpen && (
                              <span
                                className={cn(
                                  "h-1.5 w-1.5 rounded-full animate-pulse",
                                  strategyPnl >= 0 ? "bg-profit" : "bg-loss"
                                )}
                              />
                            )}
                            {hasLiveOpen ? "Live" : "Today"} {strategyPnl >= 0 ? "+" : ""}
                            {formatINR(strategyPnl)}
                          </span>
                        )}
                      </div>

                      <Link
                        href={`/strategies/${s.id}`}
                        className="mt-1.5 block text-sm font-semibold text-foreground hover:text-primary hover:underline truncate"
                        title={s.name}
                      >
                        {s.name}
                      </Link>

                      <p className="text-xs text-muted-foreground mt-0.5 truncate">
                        {describeStrategyRule(s, cfg)}
                      </p>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={actionInProgress === `toggle-${s.id}`}
                        onClick={() => handleToggleStrategy(s)}
                        className={cn(
                          "h-8 px-2.5 text-xs font-semibold rounded",
                          s.isActive
                            ? "border-warn/30 text-warn hover:bg-warn-subtle"
                            : "border-profit/30 text-profit hover:bg-profit-subtle"
                        )}
                      >
                        {actionInProgress === `toggle-${s.id}` ? (
                          <Loader2 className="h-2.5 w-2.5 animate-spin" />
                        ) : s.isActive ? (
                          <>
                            <Pause className="h-3 w-3 mr-1" />
                            Pause
                          </>
                        ) : (
                          <>
                            <Play className="h-3 w-3 mr-1 fill-profit" />
                            Start
                          </>
                        )}
                      </Button>

                      <Button
                        asChild
                        variant="ghost"
                        size="icon"
                        className="h-8 w-8 p-0 text-muted-foreground hover:text-accent-foreground rounded"
                        title="Open strategy console"
                      >
                        <Link href={`/strategies/${s.id}`} aria-label={`View ${s.name} details`}>
                          <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                        </Link>
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
      </Card>

      {/* ── Bulk Square Off Confirmation Dialog ── */}
      <ConfirmDialog
        open={showBulkSquareOff}
        onOpenChange={setShowBulkSquareOff}
        onConfirm={handleSquareOffAll}
        title="Confirm Bulk Square-Off"
        description={`Are you sure you want to square off all ${openPositions.length} active market position(s)? This will immediately place MARKET exit orders to your broker and halt active algorithmic execution.`}
        confirmText={isBulkSquaringOff ? "Squaring Off..." : "Square Off All Positions"}
        cancelText="Cancel"
        variant="destructive"
      />
    </div>
  );
}
