"use client";

import { OrderWindow } from "@/components/dashboard/OrderWindow";
import { LiveAlgoPositionsCard } from "@/components/dashboard/LiveAlgoPositionsCard";
import { MoversCard } from "@/components/dashboard/MoversCard";
import { TodaySummary } from "@/components/dashboard/TodaySummary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useBrokers } from "@/hooks/useBrokers";
import { useDashboard } from "@/hooks/useDashboard";
import { useLivePositions, type BrokerPosition } from "@/hooks/useLivePositions";
import { usePortfolio } from "@/hooks/usePortfolio";
import { marketApi } from "@/lib/api";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/store";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  ExternalLink,
  Loader2,
  PlayCircle,
  Plug,
  RefreshCcw,
  ShieldCheck,
  ShoppingCart,
  Sparkles,
  Zap
} from "lucide-react";
import Link from "next/link";
import React, { useMemo, useState, useEffect } from "react";
interface Holding {
  symbol: string;
  qty: number;
  avgPrice: number;
  ltp: number;
  pnl: number;
}

interface MarginSegment {
  enabled?: boolean;
  net?: number;
  available?: {
    cash?: number;
    live_balance?: number;
    opening_balance?: number;
    collateral?: number;
    intraday_payin?: number;
    adhoc_margin?: number;
    [key: string]: any;
  };
  utilised?: {
    debits?: number;
    exposure?: number;
    m2m_realised?: number;
    m2m_unrealised?: number;
    option_premium?: number;
    pnl?: number;
    span?: number;
    [key: string]: any;
  };
}

interface Margin {
  equity?: MarginSegment;
  commodity?: MarginSegment;
}

interface Broker {
  id: string;
  broker: string;
  clientId: string;
  isActive: boolean;
}

type SessionState = "pre-open" | "open" | "closed" | "holiday" | "weekend";

function getMarketSessionFallback(): { open: boolean; label: string } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const weekday = parts.find((p) => p.type === "weekday")?.value ?? "";
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  const hhmm = hour * 60 + minute;
  const isWeekday = weekday !== "Sat" && weekday !== "Sun";
  const open = isWeekday && hhmm >= 9 * 60 + 15 && hhmm <= 15 * 60 + 30;
  return { open, label: open ? "NSE Market Open" : "NSE Market Closed" };
}

function formatMarketSession(state?: SessionState): { open: boolean; label: string } {
  switch (state) {
    case "open":
      return { open: true, label: "NSE Market Open" };
    case "pre-open":
      return { open: true, label: "NSE Pre-open" };
    case "holiday":
      return { open: false, label: "NSE Holiday" };
    case "weekend":
      return { open: false, label: "Weekend · Market Closed" };
    case "closed":
      return { open: false, label: "NSE Market Closed" };
    default:
      return getMarketSessionFallback();
  }
}

export default function DashboardPage() {
  const queryClient = useQueryClient();
  const { user } = useAuthStore();
  const { movers, isLoading: isDashboardLoading, refresh: refreshDashboard } = useDashboard();
  const { brokers } = useBrokers();
  const { data: sessionInfo } = useQuery({
    queryKey: ["market", "session"],
    queryFn: async () => (await marketApi.session()).data?.data as { state?: SessionState },
    refetchInterval: 60_000,
  });

  const [showRenewModal, setShowRenewModal] = useState(false);
  const [requestToken, setRequestToken] = useState("");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  // Order Window State (Kite Style)
  const [orderState, setOrderState] = React.useState<{
    isOpen: boolean;
    type: "BUY" | "SELL";
    symbol: string;
    ltp: number;
  }>({
    isOpen: false,
    type: "BUY",
    symbol: "",
    ltp: 0,
  });

  const openOrderFor = (symbol: string, ltp: number) =>
    setOrderState({ isOpen: true, type: "BUY", symbol, ltp });

  // Pick active broker
  const activeBroker = useMemo(() => {
    const brokerList = (brokers || []) as Broker[];
    return (
      brokerList.find((b) => b.isActive && b.broker === "ZERODHA") ||
      brokerList.find((b) => b.isActive) ||
      brokerList[0]
    );
  }, [brokers]);

  const {
    holdings = [],
    positions = [],
    margins,
    isLoading: isPortfolioLoading,
    isPositionsLoading,
    positionsError,
    refreshAll,
    renewSession,
    isRenewing,
    getLoginUrl,
  } = usePortfolio(activeBroker?.id);

  const openBrokerPositions = useMemo(
    () => ((positions as BrokerPosition[]) || []).filter((p) => Number(p.qty) !== 0),
    [positions]
  );
  const { positions: liveOpenPositions } = useLivePositions(openBrokerPositions);

  // Auto-detect Zerodha request_token on desktop redirect
  useEffect(() => {
    if (typeof window === "undefined" || !activeBroker?.id) return;
    const params = new URLSearchParams(window.location.search);
    const token = params.get("request_token") || params.get("requestToken");

    // Only auto-submit redirect tokens that carry our signed login state (see getLoginUrl).
    const state = params.get("state");
    if (token && state && (!params.get("status") || params.get("status") === "success")) {
      renewSession({ token, state })
        .then(() => {
          const url = new URL(window.location.href);
          url.searchParams.delete("request_token");
          url.searchParams.delete("requestToken");
          url.searchParams.delete("state");
          url.searchParams.delete("action");
          url.searchParams.delete("status");
          url.searchParams.delete("type");
          const nextUrl = url.pathname + (url.searchParams.toString() ? `?${url.searchParams.toString()}` : "");
          window.history.replaceState({}, document.title, nextUrl);
        })
        .catch((err) => {
          console.error("Auto token renewal failed:", err);
        });
    }
  }, [activeBroker?.id, renewSession]);

  const handleOpenLogin = async () => {
    const url = await getLoginUrl();
    if (url) window.open(url, "_blank");
  };

  const handleAutomatedLogin = async () => {
    if (typeof window !== "undefined") {
      const urlParams = new URLSearchParams(window.location.search);
      const urlToken = urlParams.get("request_token") || urlParams.get("requestToken");
      const urlState = urlParams.get("state");
      if (urlToken && urlState) {
        try {
          await renewSession({ token: urlToken, state: urlState });
          setShowRenewModal(false);
          setRequestToken("");
          return;
        } catch { }
      }

      try {
        if (navigator?.clipboard?.readText) {
          const clipText = await navigator.clipboard.readText();
          let token = (clipText || "").trim();
          if (token.includes("request_token=")) {
            const match = token.match(/request_token=([a-zA-Z0-9]+)/);
            if (match && match[1]) token = match[1];
          }
          if (token && token.length >= 10 && !token.includes(" ")) {
            setRequestToken(token);
            await renewSession(token);
            setShowRenewModal(false);
            setRequestToken("");
            return;
          }
        }
      } catch { }
    }

    await handleOpenLogin();
  };

  const handleRenewSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!requestToken) return;
    try {
      await renewSession(requestToken);
      setShowRenewModal(false);
      setRequestToken("");
    } catch { }
  };

  const handleManualRefresh = async () => {
    setIsRefreshing(true);
    setRefreshTrigger((n) => n + 1);
    try {
      await Promise.allSettled([
        refreshDashboard(),
        refreshAll(),
        queryClient.refetchQueries({ queryKey: ["orders", "day-pnl"] }),
        queryClient.refetchQueries({ queryKey: ["risk", "status"] }),
        queryClient.refetchQueries({ queryKey: ["market", "session"] }),
        queryClient.refetchQueries({ queryKey: queryKeys.strategies.all, exact: false }),
      ]);
    } finally {
      setTimeout(() => setIsRefreshing(false), 500);
    }
  };

  // Calculate Real Portfolio Stats
  const stats = useMemo(() => {
    const safeHoldings = (holdings || []) as Holding[];
    const safeMargins = margins as Margin | null;

    const totalInvestment = safeHoldings.reduce(
      (acc, h) => acc + Number(h.avgPrice || 0) * Number(h.qty || 0),
      0
    );
    const currentValue = safeHoldings.reduce(
      (acc, h) => acc + Number(h.ltp || 0) * Number(h.qty || 0),
      0
    );
    const pnl = currentValue - totalInvestment;
    const pnlPercent = totalInvestment > 0 ? (pnl / totalInvestment) * 100 : 0;

    const marginAvailable =
      safeMargins?.equity?.available?.live_balance ??
      safeMargins?.equity?.available?.cash ??
      safeMargins?.equity?.net ??
      0;
    const marginsUsed = safeMargins?.equity?.utilised?.debits ?? 0;
    const openingBalance =
      safeMargins?.equity?.available?.opening_balance ?? marginAvailable;

    const commodityMarginAvailable =
      safeMargins?.commodity?.available?.live_balance ??
      safeMargins?.commodity?.available?.cash ??
      safeMargins?.commodity?.net ??
      0;
    const commodityMarginsUsed = safeMargins?.commodity?.utilised?.debits ?? 0;
    const commodityOpeningBalance =
      safeMargins?.commodity?.available?.opening_balance ?? commodityMarginAvailable;

    return {
      totalInvestment,
      currentValue,
      pnl,
      pnlPercent,
      marginAvailable,
      marginsUsed,
      openingBalance,
      commodityMarginAvailable,
      commodityMarginsUsed,
      commodityOpeningBalance,
      holdingsCount: safeHoldings.length,
    };
  }, [holdings, margins]);

  const firstName = user?.name?.split(" ")[0] ?? "";
  const today = new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
  const market = formatMarketSession(sessionInfo?.state);
  // Broker funds are only real once the margins call has answered; before that we show "—", never ₹0.
  const hasMargins = Boolean(margins);
  const hasHoldings = !isPortfolioLoading && Boolean(activeBroker) && stats.holdingsCount > 0;
  const liveUnrealizedPnl = useMemo(() => {
    if (!hasMargins || positionsError || isPositionsLoading) return undefined;
    return liveOpenPositions.reduce((sum, p) => {
      const qty = Number(p.qty || 0);
      const avg = Number(p.avgPrice || 0);
      const ltp = Number(p.ltp || 0);
      const posUnrealized = avg > 0 && ltp > 0 ? (ltp - avg) * qty : Number(p.pnl || 0);
      return sum + posUnrealized;
    }, 0);
  }, [hasMargins, positionsError, isPositionsLoading, liveOpenPositions]);

  if (isDashboardLoading && isPortfolioLoading) {
    return (
      <div className="space-y-5 pb-8" role="status" aria-label="Loading dashboard">
        <div className="rounded-xl border border-border bg-card px-4 py-3.5 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-2">
            <Skeleton className="h-6 w-48" />
            <Skeleton className="h-3.5 w-72" />
          </div>
          <div className="flex gap-2">
            <Skeleton className="h-9 w-28" />
            <Skeleton className="h-9 w-24" />
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-28 rounded-xl" />
          ))}
        </div>
        <Skeleton className="h-64 rounded-xl" />
      </div>
    );
  }

  return (
    <div className="space-y-5 pb-8">
      {/* ── 1. Command Header ── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3.5 sm:px-5">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-foreground">
              {firstName ? `Hi, ${firstName}` : "Trading Desk"}
            </h1>
            <span
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium",
                market.open
                  ? "border-profit/30 bg-profit-subtle text-profit"
                  : "border-border bg-muted text-muted-foreground"
              )}
            >
              <span className={cn("h-1.5 w-1.5 rounded-full", market.open ? "bg-profit animate-pulse" : "bg-muted-foreground/60")} />
              {market.label}
            </span>
            {activeBroker && (
              <button
                type="button"
                onClick={() => setShowRenewModal(true)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer",
                  hasMargins
                    ? "border-profit/30 bg-profit-subtle text-profit hover:bg-profit/15"
                    : "border-warn/40 bg-warn-subtle text-warn hover:bg-warn/15"
                )}
              >
                <span className={cn("h-1.5 w-1.5 rounded-full", hasMargins ? "bg-profit" : "bg-warn animate-pulse")} />
                {activeBroker.broker} ({activeBroker.clientId}) · {hasMargins ? "Connected" : "Login needed"}
              </button>
            )}
          </div>
          <p className="text-xs text-muted-foreground mt-1">{today} · Real-time P&amp;L, automated engines &amp; NSE market movers</p>
        </div>

        <div className="flex items-center flex-wrap gap-2 shrink-0">
          {activeBroker && (
            <Button
              variant={hasMargins ? "outline" : "default"}
              size="sm"
              className={cn(
                "h-9 gap-1.5 text-xs font-medium",
                !hasMargins && "bg-warn text-on-warn hover:bg-warn/90"
              )}
              onClick={() => setShowRenewModal(true)}
            >
              <Zap className={cn("h-3.5 w-3.5", hasMargins ? "text-warn" : "text-on-warn")} aria-hidden />
              {hasMargins ? "Daily login" : "Connect Zerodha"}
            </Button>
          )}
          <Button
            size="sm"
            className="h-9 gap-1.5 text-xs font-medium"
            onClick={() => setOrderState({ isOpen: true, type: "BUY", symbol: "", ltp: 0 })}
          >
            <ShoppingCart className="h-3.5 w-3.5" aria-hidden /> Place order
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Refresh dashboard"
            title="Refresh"
            onClick={handleManualRefresh}
            disabled={isRefreshing}
          >
            <RefreshCcw className={cn("h-3.5 w-3.5 text-muted-foreground", isRefreshing && "animate-spin text-primary")} aria-hidden />
          </Button>
        </div>
      </div>

      {/* ── 1b. New Subscriber Onboarding Checklist (only when no broker connected yet) ── */}
      {!activeBroker && (
        <Card className="border-primary/30 bg-brand-subtle/20 p-4 sm:p-5">
          <CardContent className="p-0 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Badge variant="default">Quick Start</Badge>
                <h2 className="text-sm font-semibold text-foreground">
                  Set up your automated trading desk in 3 steps
                </h2>
              </div>
              <Link
                href="/subscription"
                className="text-xs font-semibold text-primary hover:underline inline-flex items-center gap-1"
              >
                View plan &amp; static IP <ArrowRight className="h-3 w-3" />
              </Link>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <Link
                href="/brokers"
                className="rounded-lg border border-border bg-card p-3 hover:border-primary/50 transition-colors flex items-start gap-2.5"
              >
                <Plug className="h-4 w-4 text-primary shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-foreground">1. Connect Broker API</p>
                  <p className="text-muted-foreground mt-0.5">
                    Link your Zerodha Kite Connect key &amp; whitelist our static IP.
                  </p>
                </div>
              </Link>
              <Link
                href="/strategies/new"
                className="rounded-lg border border-border bg-card p-3 hover:border-primary/50 transition-colors flex items-start gap-2.5"
              >
                <PlayCircle className="h-4 w-4 text-profit shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-foreground">2. Create a Strategy</p>
                  <p className="text-muted-foreground mt-0.5">
                    Start in Paper mode or configure Live with rupee stop-loss &amp; square-off time.
                  </p>
                </div>
              </Link>
              <Link
                href="/settings"
                className="rounded-lg border border-border bg-card p-3 hover:border-primary/50 transition-colors flex items-start gap-2.5"
              >
                <ShieldCheck className="h-4 w-4 text-info shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-foreground">3. Enable 2FA &amp; Risk Limits</p>
                  <p className="text-muted-foreground mt-0.5">
                    Protect your account with TOTP 2FA and daily RMS loss limits.
                  </p>
                </div>
              </Link>
            </div>
          </CardContent>
        </Card>
      )}

      {/* ── 2. Unified 4-Tile KPI Bar (Day P&L, Risk Guard, Equity Funds, Holdings) ── */}
      <TodaySummary
        marginAvailable={hasMargins ? stats.marginAvailable : undefined}
        marginsUsed={hasMargins ? stats.marginsUsed : undefined}
        openingBalance={hasMargins ? stats.openingBalance : undefined}
        commodityAvailable={hasMargins ? stats.commodityMarginAvailable : undefined}
        liveUnrealizedPnl={liveUnrealizedPnl}
        holdings={{
          count: stats.holdingsCount,
          pnl: stats.pnl,
          pnlPercent: stats.pnlPercent,
          currentValue: stats.currentValue,
          totalInvestment: stats.totalInvestment,
          hasHoldings,
        }}
      />

      {/* ── 3. Live Algo Positions & Strategy Controls ── */}
      <LiveAlgoPositionsCard activeBroker={activeBroker} refreshTrigger={refreshTrigger} />

      {/* ── 4. Market Movers: Top Gainers & Top Losers (2-Grid) ── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 sm:gap-4">
        <MoversCard kind="gainers" items={movers?.topGainers || []} onSelect={openOrderFor} />
        <MoversCard kind="losers" items={movers?.topLosers || []} onSelect={openOrderFor} />
      </div>

      {/* ── 5. Renew Session Modal (Pure White Background) ── */}
      <Dialog open={showRenewModal} onOpenChange={setShowRenewModal}>
        <DialogContent className="max-w-md p-0 overflow-hidden bg-card text-foreground border border-border shadow-2xl">
          <div className="p-6 pb-2 bg-card">
            <div className="flex items-start gap-3.5 mb-1">
              <div className="h-10 w-10 rounded-lg bg-warn-subtle border border-warn/30 flex items-center justify-center shrink-0">
                <Zap className="h-5 w-5 text-warn" />
              </div>
              <div className="pr-6">
                <DialogTitle className="text-lg font-semibold text-foreground">
                  Broker Daily Login
                </DialogTitle>
                <DialogDescription className="text-xs text-muted-foreground mt-1 leading-relaxed">
                  Brokers require a fresh daily authentication token. Follow these quick steps to sync your account:
                </DialogDescription>
              </div>
            </div>
          </div>

          <div className="px-6 py-3 space-y-3.5 bg-card">
            {/* Step 1 Card */}
            <div className="rounded-lg border border-border bg-muted/40 p-3.5 space-y-2.5">
              <div className="flex items-center gap-2">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-warn text-[10px] font-semibold text-on-warn">
                  1
                </span>
                <span className="text-xs font-semibold text-foreground">
                  Authenticate on Broker Portal
                </span>
              </div>
              <Button
                onClick={handleOpenLogin}
                className="w-full h-9 bg-warn hover:bg-warn/90 text-on-warn font-semibold text-xs gap-1.5"
              >
                <ExternalLink className="h-3.5 w-3.5" /> Open Broker Login Page
              </Button>
            </div>

            {/* Step 2 Card */}
            <div className="rounded-lg border border-border bg-muted/40 p-3.5 space-y-3">
              <div className="flex items-center gap-2">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-primary text-[10px] font-semibold text-primary-foreground">
                  2
                </span>
                <span className="text-xs font-semibold text-foreground">
                  Sync Session Token
                </span>
              </div>

              <form onSubmit={handleRenewSession} className="space-y-3">
                <Button
                  type="button"
                  onClick={handleAutomatedLogin}
                  disabled={isRenewing}
                  className="w-full h-9 bg-primary hover:bg-brand-hover text-primary-foreground font-semibold text-xs gap-1.5"
                >
                  {isRenewing ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" /> Logging in...
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-3.5 w-3.5" /> Run Automated Login
                    </>
                  )}
                </Button>

                <div className="flex items-center gap-2 py-0.5">
                  <div className="h-px flex-1 bg-border" />
                  <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">
                    OR PASTE MANUALLY
                  </span>
                  <div className="h-px flex-1 bg-border" />
                </div>

                <Input
                  value={requestToken}
                  onChange={(e) => {
                    let val = e.target.value.trim();
                    if (val.includes("request_token=")) {
                      const match = val.match(/request_token=([a-zA-Z0-9]+)/);
                      if (match && match[1]) val = match[1];
                    }
                    setRequestToken(val);
                  }}
                  placeholder="Paste token or redirect URL here..."
                  className="h-9 border-border bg-card text-foreground text-xs focus:ring-1 focus:ring-primary placeholder:text-muted-foreground"
                />

                <Button
                  type="submit"
                  disabled={isRenewing || !requestToken}
                  className="w-full h-9 bg-foreground hover:bg-foreground/90 text-background font-semibold text-xs disabled:opacity-50"
                >
                  {isRenewing ? "Activating..." : "Activate Manual Session"}
                </Button>
              </form>
            </div>
          </div>

          <div className="bg-muted/50 px-6 py-3 border-t border-border flex justify-end">
            <Button
              type="button"
              variant="ghost"
              className="text-muted-foreground hover:text-foreground text-xs h-8"
              onClick={() => setShowRenewModal(false)}
            >
              Cancel
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* ── 6. Zerodha Kite Style Order Window ── */}
      <OrderWindow
        isOpen={orderState.isOpen}
        onClose={() => setOrderState((prev) => ({ ...prev, isOpen: false }))}
        symbol={orderState.symbol}
        type={orderState.type}
        ltp={orderState.ltp}
        availableMargin={stats.marginAvailable}
        brokerId={activeBroker?.id}
        onTypeChange={(newType) => setOrderState((prev) => ({ ...prev, type: newType }))}
      />
    </div>
  );
}
