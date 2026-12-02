"use client";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { Activity, Radio, ShoppingCart } from "lucide-react";
import { EngineConsole } from "./EngineConsole";
import { MetricCards } from "./MetricCards";
import { PositionHero } from "./PositionHero";
import type { DetailCtx } from "./useStrategyDetail";

export function LiveTab({ ctx }: { ctx: DetailCtx }) {
  const { strategy, liveState, activeOrders, activeTab, is15Min } = ctx;
  return (
    <>
      {/* ─── TAB 1: LIVE ENGINE & TELEMETRY ─── */}
      {activeTab === "LIVE" && (
        <div className="space-y-4">
          <MetricCards ctx={ctx} />
          <PositionHero ctx={ctx} />
          <EngineConsole ctx={ctx} />
          {strategy.type === "CUSTOM" && <Card className="space-y-4 p-5">
            <h2 className="text-base font-semibold">Custom condition results</h2>
            <p className="text-sm text-muted-foreground">Results from the last completed candle. A passing group can still be blocked by session, sizing or daily risk limits. See the console for execution details.</p>
            {!Object.keys(liveState?.evaluations ?? {}).length && <p className="text-sm text-muted-foreground">Waiting for a new completed candle after the engine starts.</p>}
            {Object.entries((liveState?.evaluations ?? {}) as Record<string, { candle: string; matched: boolean; conflict?: boolean; conditions: { left: number | null; right: number | null; passed: boolean; ready: boolean }[] }>).map(([symbol, result]) => <div key={symbol} className="rounded-lg border border-border p-4">
              <div className="flex flex-wrap justify-between gap-2 text-sm"><strong>{symbol.startsWith('EXIT:') ? `${symbol.slice(5)} exit rules` : symbol}</strong><span className={result.conflict ? "text-warn" : result.matched ? "text-profit" : "text-muted-foreground"}>{result.conflict ? "Long/short conflict: no entry" : result.matched ? symbol.startsWith('EXIT:') ? "Exit conditions matched" : "Entry conditions matched" : "Waiting for conditions"}</span></div>
              <p className="mt-1 text-xs text-muted-foreground">Candle opened {new Date(result.candle).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" })} IST</p>
              <ul className="mt-3 space-y-2 text-sm">{result.conditions.map((condition, i) => <li key={i} className="flex flex-wrap justify-between gap-2"><span>Condition {i + 1}: {condition.ready ? `${condition.left?.toFixed(2)} vs ${condition.right?.toFixed(2)}` : "Insufficient history"}</span><span className={condition.passed ? "text-profit" : "text-muted-foreground"}>{!condition.ready ? "Warming up" : condition.passed ? "Passed" : "Not met"}</span></li>)}</ul>
            </div>)}
          </Card>}

          {/* Supporting detail: signal status and this run's orders */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Card className="border-border/60 bg-card/60">
              <CardHeader className="p-4 pb-2 border-b border-border/50">
                <CardTitle className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-2">
                  <Activity className="h-3.5 w-3.5 text-accent-foreground" />
                  Strategy Signal & Trend Status
                </CardTitle>
              </CardHeader>
              <CardContent className="p-4 space-y-3">
                {liveState ? (
                  <div className="space-y-2.5 text-xs">
                    <div className="flex justify-between items-center py-1 border-b border-border/40">
                      <span className="text-muted-foreground">Target Instrument</span>
                      <span className="font-semibold text-foreground">
                        {liveState.futureSymbol || strategy.config.symbol || strategy.config.symbols?.join(", ") || "Resolving..."}
                      </span>
                    </div>

                    {is15Min && (
                      <>
                        <div className="flex justify-between items-center py-1 border-b border-border/40">
                          <span className="text-muted-foreground">15-Min Range</span>
                          <span className="font-semibold text-foreground">
                            {liveState.refLow
                              ? `₹${liveState.refLow} — ₹${liveState.refHigh}`
                              : "Scanning 9:15-9:30 AM Range"}
                          </span>
                        </div>
                        {liveState.dynamicAtr !== undefined && (
                          <div className="flex justify-between items-center py-1 border-b border-border/40">
                            <span className="text-muted-foreground">Dynamic ATR(14)</span>
                            <span className="font-semibold text-accent-foreground">
                              ₹{Number(liveState.dynamicAtr).toFixed(2)}
                            </span>
                          </div>
                        )}
                        {liveState.isDynamicTrailingActive && (
                          <div className="flex justify-between items-center py-1 border-b border-border/40">
                            <span className="text-muted-foreground">Trailing Mode</span>
                            <span className="font-semibold text-signal">
                              🚀 Uncapped Momentum Trail Active
                            </span>
                          </div>
                        )}
                        {liveState.isProfitLockTrailed && !liveState.isDynamicTrailingActive && (
                          <div className="flex justify-between items-center py-1 border-b border-border/40">
                            <span className="text-muted-foreground">Trailing Mode</span>
                            <span className="font-semibold text-profit">
                              🔒 +1.5R Profit Locked (+0.75R)
                            </span>
                          </div>
                        )}
                        {liveState.isBreakevenTrailed && !liveState.isProfitLockTrailed && (
                          <div className="flex justify-between items-center py-1 border-b border-border/40">
                            <span className="text-muted-foreground">Trailing Mode</span>
                            <span className="font-semibold text-profit">
                              🛡 Cost SL Trailed (Risk-Free)
                            </span>
                          </div>
                        )}
                        {liveState.dailyRealizedPnlRs !== undefined && liveState.dailyRealizedPnlRs !== 0 && (
                          <div className="flex justify-between items-center py-1 border-b border-border/40">
                            <span className="text-muted-foreground">Realized Daily P&L</span>
                            <span className={cn("font-semibold", liveState.dailyRealizedPnlRs >= 0 ? "text-profit" : "text-loss")}>
                              {liveState.dailyRealizedPnlRs >= 0 ? "+" : ""}₹{Number(liveState.dailyRealizedPnlRs).toFixed(2)}
                            </span>
                          </div>
                        )}
                      </>
                    )}

                    <div className="flex justify-between items-center py-1 border-b border-border/40">
                      <span className="text-muted-foreground">Setup Status</span>
                      <Badge
                        variant={
                          liveState.entryTriggered
                            ? "default"
                            : liveState.isGoalAchieved
                              ? "warning"
                              : "outline"
                        }
                        className="text-[10px] font-semibold"
                      >
                        {liveState.entryTriggered
                          ? `Position Open (${liveState.entryTriggered})`
                          : liveState.isGoalAchieved
                            ? "🎯 Daily Target Win Locked"
                            : "Scanning for Signals"}
                      </Badge>
                    </div>

                    {liveState.optionSymbol && (
                      <div className="flex justify-between items-center py-1">
                        <span className="text-muted-foreground">Selected Strike</span>
                        <span className="font-semibold text-signal">{liveState.optionSymbol}</span>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="py-6 text-center text-xs text-muted-foreground">
                    <Radio className="h-6 w-6 mx-auto mb-2 text-muted-foreground/40" />
                    {strategy.isActive
                      ? "Engine active. Scanning market signals..."
                      : "Start engine to activate real-time telemetry."}
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Active Run Orders */}
            <Card className="border-border/60 bg-card/60">
              <CardHeader className="p-4 pb-2 border-b border-border/50">
                <CardTitle className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-2">
                  <ShoppingCart className="h-3.5 w-3.5 text-warn" />
                  Active Execution Orders
                </CardTitle>
              </CardHeader>
              <CardContent className="p-4">
                <div className="space-y-2 max-h-[180px] overflow-y-auto pr-1">
                  {activeOrders.length === 0 ? (
                    <div className="py-6 text-center text-xs text-muted-foreground">
                      <ShoppingCart className="h-6 w-6 mx-auto mb-2 text-muted-foreground/30" />
                      No orders placed in this run yet.
                    </div>
                  ) : (
                    activeOrders.map((order) => (
                      <div
                        key={order.id}
                        className="flex items-center justify-between p-2.5 rounded-lg bg-card border border-border"
                      >
                        <div className="flex items-center gap-2">
                          <Badge
                            className={cn(
                              "text-[9px] px-1.5 py-0.2 font-semibold",
                              order.side === "BUY"
                                ? "bg-primary text-primary-foreground"
                                : "bg-loss text-on-loss"
                            )}
                          >
                            {order.side}
                          </Badge>
                          <div>
                            <p className="text-xs font-semibold text-foreground leading-tight">
                              {order.symbol}
                            </p>
                            <p className="text-[10px] text-muted-foreground uppercase">
                              {order.orderType} • {order.qty} Qty
                            </p>
                          </div>
                        </div>
                        <div className="text-right">
                          <p className="text-xs font-semibold text-foreground">
                            {/* A filled order shows its fill; `price` is only what was sent (the LTP for a market order). */}
                            ₹{(order.filledQty > 0 && order.avgPrice) || order.price || order.triggerPrice || "Market"}
                          </p>
                          <Badge
                            variant={order.status === "COMPLETE" ? "default" : "secondary"}
                            className="text-[9px] px-1.5 py-0.2"
                          >
                            {order.status}
                          </Badge>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </CardContent>
            </Card>
          </div>

        </div>
      )}

    </>
  );
}
