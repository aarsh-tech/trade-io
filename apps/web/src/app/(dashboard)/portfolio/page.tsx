"use client";

import { useState, useMemo, useEffect } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Briefcase, TrendingUp, TrendingDown, RefreshCcw, Zap, Search,
  ShoppingCart, Wallet,
  ArrowUpRight, ArrowDownRight, Layers, Activity, Loader2, ShieldCheck, Sparkles, ExternalLink
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useBrokers } from "@/hooks/useBrokers";
import { usePortfolio } from "@/hooks/usePortfolio";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { OrderWindow } from "@/components/dashboard/OrderWindow";
import Link from "next/link";
import { EMPTY, formatINR } from "@/lib/format";

interface Holding {
  symbol: string;
  qty: number;
  avgPrice: number;
  ltp: number;
  pnl?: number;
  pnlPct?: number;
  exchange?: string;
  isin?: string;
  closePrice?: number;
}

interface Position {
  symbol: string;
  qty: number;
  avgPrice: number;
  ltp: number;
  pnl: number;
  side: "BUY" | "SELL";
  product: string;
}

export default function PortfolioPage() {
  const { brokers = [], isLoading: brokersLoading } = useBrokers();
  const [selectedBroker, setSelectedBroker] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<"holdings" | "positions">("holdings");
  const [searchQuery, setSearchQuery] = useState("");
  const [filterType, setFilterType] = useState<"ALL" | "PROFIT" | "LOSS">("ALL");
  const [showRenewModal, setShowRenewModal] = useState(false);
  const [requestToken, setRequestToken] = useState("");

  // Automatically select the active broker if none manually chosen
  const activeBrokerId = useMemo(() => {
    if (selectedBroker) return selectedBroker;
    const active =
      (brokers as any[]).find((b) => b.isActive && b.broker === "ZERODHA") ||
      (brokers as any[]).find((b) => b.isActive) ||
      brokers[0];
    return active?.id || null;
  }, [brokers, selectedBroker]);

  const currentBroker = useMemo(() => {
    return (brokers as any[]).find((b) => b.id === activeBrokerId);
  }, [brokers, activeBrokerId]);

  // Order Window State (Zerodha Kite Style)
  const [orderState, setOrderState] = useState<{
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

  const {
    holdings = [],
    positions = [],
    margins,
    isHoldingsLoading,
    isPositionsLoading,
    refreshHoldings,
    refreshPositions,
    renewSession,
    isRenewing,
    getLoginUrl,
  } = usePortfolio(activeBrokerId);
  // No linked account means no data yet: show "—", not a ₹0.00 that looks like a real balance.
  const hasAccount = Boolean(activeBrokerId);

  // Portfolio metrics calculations
  const metrics = useMemo(() => {
    let totalCurrentValue = 0;
    let totalInvested = 0;
    let profitableHoldings = 0;
    let losingHoldings = 0;

    (holdings as Holding[]).forEach((h) => {
      const curr = (h.ltp || 0) * (h.qty || 0);
      const inv = (h.avgPrice || 0) * (h.qty || 0);
      totalCurrentValue += curr;
      totalInvested += inv;

      const pnl = h.pnl !== undefined ? h.pnl : curr - inv;
      if (pnl > 0) profitableHoldings++;
      else if (pnl < 0) losingHoldings++;
    });

    const totalHoldingPnl = totalCurrentValue - totalInvested;
    const totalHoldingPnlPct = totalInvested > 0 ? (totalHoldingPnl / totalInvested) * 100 : 0;

    let totalPosPnl = 0;
    (positions as Position[]).forEach((p) => {
      totalPosPnl += p.pnl || 0;
    });

    const availableCash =
      margins?.equity?.available?.live_balance ??
      margins?.equity?.available?.cash ??
      margins?.equity?.net ??
      0;

    return {
      totalCurrentValue,
      totalInvested,
      totalHoldingPnl,
      totalHoldingPnlPct,
      profitableHoldings,
      losingHoldings,
      totalPosPnl,
      availableCash,
    };
  }, [holdings, positions, margins]);

  // Filtered Holdings
  const filteredHoldings = useMemo(() => {
    return (holdings as Holding[]).filter((h) => {
      const matchesSearch =
        searchQuery.trim() === ""
          ? true
          : h.symbol.toLowerCase().includes(searchQuery.toLowerCase());

      const curr = (h.ltp || 0) * (h.qty || 0);
      const inv = (h.avgPrice || 0) * (h.qty || 0);
      const pnl = h.pnl !== undefined ? h.pnl : curr - inv;

      const matchesFilter =
        filterType === "ALL"
          ? true
          : filterType === "PROFIT"
          ? pnl > 0
          : pnl < 0;

      return matchesSearch && matchesFilter;
    });
  }, [holdings, searchQuery, filterType]);

  // Filtered Positions
  const filteredPositions = useMemo(() => {
    return (positions as Position[]).filter((p) => {
      const matchesSearch =
        searchQuery.trim() === ""
          ? true
          : p.symbol.toLowerCase().includes(searchQuery.toLowerCase());

      const matchesFilter =
        filterType === "ALL"
          ? true
          : filterType === "PROFIT"
          ? p.pnl > 0
          : p.pnl < 0;

      return matchesSearch && matchesFilter;
    });
  }, [positions, searchQuery, filterType]);

  const openTrade = (item?: any, side: "BUY" | "SELL" = "BUY") => {
    if (!activeBrokerId) {
      toast.error("Please connect and select a broker account first");
      return;
    }
    setOrderState({
      isOpen: true,
      type: side,
      symbol: item ? item.symbol : "",
      ltp: item ? item.ltp || item.avgPrice || 0 : 0,
    });
  };

  // Auto-detect Zerodha request_token on desktop redirect
  useEffect(() => {
    if (typeof window === "undefined" || !activeBrokerId) return;
    const params = new URLSearchParams(window.location.search);
    const token = params.get("request_token") || params.get("requestToken");

    if (token) {
      renewSession(token)
        .then(() => {
          const url = new URL(window.location.href);
          url.searchParams.delete("request_token");
          url.searchParams.delete("requestToken");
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
  }, [activeBrokerId, renewSession]);

  const handleOpenLogin = async () => {
    const url = await getLoginUrl();
    if (url) window.open(url, "_blank");
  };

  const handleAutomatedLogin = async () => {
    if (typeof window !== "undefined") {
      const urlParams = new URLSearchParams(window.location.search);
      const urlToken = urlParams.get("request_token") || urlParams.get("requestToken");
      if (urlToken) {
        try {
          await renewSession(urlToken);
          setShowRenewModal(false);
          setRequestToken("");
          return;
        } catch {}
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
      } catch {}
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
    } catch {}
  };

  const isDataLoading = isHoldingsLoading || isPositionsLoading;

  const handleRefresh = () => {
    if (activeTab === "holdings") {
      refreshHoldings();
    } else {
      refreshPositions();
    }
    toast.success("Refreshing portfolio data...");
  };

  return (
    <div className="space-y-6 animate-[fade-up_0.3s_ease_both]">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-lg sm:text-xl font-semibold tracking-tight text-foreground flex items-center gap-2">
            <Briefcase className="h-6 w-6 text-accent-foreground" />
            Portfolio & Holdings
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Real-time holdings breakdown, intraday positions, valuation, and capital allocation
          </p>
        </div>

        <div className="flex items-center flex-wrap gap-2.5">
          {/* Broker Selector */}
          <Select
            value={activeBrokerId || undefined}
            onValueChange={(v) => setSelectedBroker(v)}
            disabled={brokers?.length === 0 && !brokersLoading}
          >
            <SelectTrigger className="h-9 w-auto min-w-[180px] bg-card text-xs font-medium">
              <SelectValue
                placeholder={
                  brokers?.length === 0 && !brokersLoading
                    ? "No brokers connected"
                    : "Select Broker Account"
                }
              />
            </SelectTrigger>
            <SelectContent>
              {(brokers as any[])?.map((b: any) => (
                <SelectItem key={b.id} value={b.id}>
                  {b.broker} ({b.clientId}) {b.isActive ? "● Active" : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {activeBrokerId && (
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 border-warn/30 text-warn bg-warn/10 hover:bg-warn/20 text-xs h-9"
              onClick={() => setShowRenewModal(true)}
            >
              <Zap className="h-3.5 w-3.5" /> Daily Login
            </Button>
          )}

          <Button
            className="gap-1.5 bg-primary hover:bg-brand-hover text-primary-foreground font-semibold text-xs h-9"
            size="sm"
            onClick={() => openTrade()}
          >
            <ShoppingCart className="h-3.5 w-3.5" /> Place Order
          </Button>

          <Button
            variant="outline"
            size="icon" aria-label="Refresh portfolio"
            className="h-9 w-9 border-border"
            onClick={handleRefresh}
            disabled={isDataLoading}
          >
            <RefreshCcw
              className={cn("h-4 w-4 text-muted-foreground", isDataLoading && "animate-spin text-accent-foreground")}
            />
          </Button>
        </div>
      </div>

      {/* Summary Stat Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        {/* Card 1: Total Portfolio Value */}
        <Card className="border-border bg-card/60">
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wider flex items-center justify-between">
              <span>Total Portfolio Value</span>
              <Wallet className="h-4 w-4 text-muted-foreground/60" />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-lg sm:text-2xl font-semibold font-mono text-foreground tracking-tight">
              {hasAccount ? formatINR(metrics.totalCurrentValue) : EMPTY}
            </div>
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground mt-1">
              <span>Invested:</span>
              <span className="font-mono font-medium text-foreground">
                {hasAccount ? formatINR(metrics.totalInvested) : EMPTY}
              </span>
            </div>
          </CardContent>
        </Card>

        {/* Card 2: Total Unrealized P&L */}
        <Card className="border-border bg-card/60">
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wider flex items-center justify-between">
              <span>Overall Holdings P&L</span>
              {metrics.totalHoldingPnl >= 0 ? (
                <TrendingUp className="h-4 w-4 text-profit" />
              ) : (
                <TrendingDown className="h-4 w-4 text-loss" />
              )}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div
              className={cn(
                "text-lg sm:text-2xl font-semibold font-mono flex items-center gap-1.5 tracking-tight",
                metrics.totalHoldingPnl > 0
                  ? "text-profit"
                  : metrics.totalHoldingPnl < 0
                  ? "text-loss"
                  : "text-foreground"
              )}
            >
              {hasAccount ? `${metrics.totalHoldingPnl > 0 ? "+" : ""}${formatINR(metrics.totalHoldingPnl)}` : EMPTY}
              {metrics.totalHoldingPnl > 0 ? (
                <ArrowUpRight className="h-5 w-5 text-profit" />
              ) : metrics.totalHoldingPnl < 0 ? (
                <ArrowDownRight className="h-5 w-5 text-loss" />
              ) : null}
            </div>
            <div className="flex items-center gap-2 mt-1">
              <Badge
                variant={metrics.totalHoldingPnl >= 0 ? "success" : "destructive"}
                className="text-[10px] font-mono py-0 px-1.5"
              >
                {metrics.totalHoldingPnl >= 0 ? "+" : ""}
                {metrics.totalHoldingPnlPct.toFixed(2)}%
              </Badge>
              <span className="text-xs text-muted-foreground">
                {metrics.profitableHoldings} Up / {metrics.losingHoldings} Down
              </span>
            </div>
          </CardContent>
        </Card>

        {/* Card 3: Available Margin */}
        <Card className="border-border bg-card/60">
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wider flex items-center justify-between">
              <span>Available Cash / Margin</span>
              <ShieldCheck className="h-4 w-4 text-accent-foreground/60" />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="text-lg sm:text-2xl font-semibold font-mono text-foreground tracking-tight">
              {margins ? formatINR(metrics.availableCash) : EMPTY}
            </div>
            <p className="text-xs text-muted-foreground mt-1">
              Live equity trading balance
            </p>
          </CardContent>
        </Card>

        {/* Card 4: Broker Session Status */}
        <Card className="border-border bg-card/60">
          <CardHeader className="pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground uppercase tracking-wider flex items-center justify-between">
              <span>Broker Session</span>
              <Activity className="h-4 w-4 text-muted-foreground/60" />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-2">
              <div
                className={cn(
                  "h-3 w-3 rounded-full",
                  activeBrokerId ? "bg-profit animate-pulse" : "bg-muted"
                )}
              />
              <span className="text-lg font-semibold text-foreground truncate">
                {currentBroker ? `${currentBroker.broker}` : "Disconnected"}
              </span>
            </div>
            <p className="text-xs text-muted-foreground mt-1 truncate">
              {currentBroker
                ? `ID: ${currentBroker.clientId} (${holdings.length} Holdings)`
                : "No active trading account"}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Main Content Table Card */}
      <Card className="border-border bg-card overflow-hidden">
        {/* Table Controls & Tabs Bar */}
        <CardHeader className="border-b border-border py-4 px-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
          {/* Tabs */}
          <div className="flex items-center gap-2">
            <button
              onClick={() => setActiveTab("holdings")}
              className={cn(
                "px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all inline-flex items-center gap-2",
                activeTab === "holdings"
                  ? "bg-primary text-primary-foreground "
                  : "bg-muted/50 text-muted-foreground hover:text-foreground hover:bg-muted"
              )}
            >
              <Layers className="h-3.5 w-3.5" />
              <span>Holdings</span>
              <Badge
                variant={activeTab === "holdings" ? "secondary" : "outline"}
                className={cn(
                  "text-[10px] px-1.5 py-0 font-mono",
                  activeTab === "holdings" ? "bg-primary text-primary-foreground border-transparent" : ""
                )}
              >
                {holdings?.length || 0}
              </Badge>
            </button>

            <button
              onClick={() => setActiveTab("positions")}
              className={cn(
                "px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all inline-flex items-center gap-2",
                activeTab === "positions"
                  ? "bg-primary text-primary-foreground "
                  : "bg-muted/50 text-muted-foreground hover:text-foreground hover:bg-muted"
              )}
            >
              <Activity className="h-3.5 w-3.5" />
              <span>Positions</span>
              <Badge
                variant={activeTab === "positions" ? "secondary" : "outline"}
                className={cn(
                  "text-[10px] px-1.5 py-0 font-mono",
                  activeTab === "positions" ? "bg-primary text-primary-foreground border-transparent" : ""
                )}
              >
                {positions?.length || 0}
              </Badge>
            </button>
          </div>

          {/* Search and Profit/Loss Filters */}
          <div className="flex items-center flex-wrap gap-2.5">
            {/* Filter Pills */}
            <div className="flex items-center rounded-lg bg-muted/40 p-0.5 border border-border">
              <button
                onClick={() => setFilterType("ALL")}
                className={cn(
                  "px-2.5 py-1 text-xs font-medium rounded-md transition-colors",
                  filterType === "ALL"
                    ? "bg-card text-foreground font-semibold "
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                All
              </button>
              <button
                onClick={() => setFilterType("PROFIT")}
                className={cn(
                  "px-2.5 py-1 text-xs font-medium rounded-md transition-colors",
                  filterType === "PROFIT"
                    ? "bg-profit/10 text-profit font-semibold"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                Profit
              </button>
              <button
                onClick={() => setFilterType("LOSS")}
                className={cn(
                  "px-2.5 py-1 text-xs font-medium rounded-md transition-colors",
                  filterType === "LOSS"
                    ? "bg-loss/10 text-loss font-semibold"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                Loss
              </button>
            </div>

            {/* Search Input */}
            <div className="relative min-w-[200px]">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                placeholder="Search symbol..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-8 h-8 text-xs bg-card border-border focus:ring-1 focus:ring-primary"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery("")}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground hover:text-foreground"
                >
                  ✕
                </button>
              )}
            </div>
          </div>
        </CardHeader>

        {/* Table Content */}
        <CardContent className="p-0">
          {!activeBrokerId ? (
            <div className="py-24 text-center px-4">
              <div className="mx-auto w-12 h-12 rounded-full bg-muted/60 flex items-center justify-center mb-3">
                <Briefcase className="h-6 w-6 text-muted-foreground" />
              </div>
              <h3 className="text-base font-semibold text-foreground">Select a Broker Account</h3>
              <p className="text-sm text-muted-foreground max-w-sm mx-auto mt-1 mb-5">
                Connect your trading account to monitor your live holdings, asset valuation, and open positions.
              </p>
              <Link href="/brokers">
                <Button size="sm" variant="default" className="gap-1.5 bg-primary hover:bg-brand-hover">
                  <Zap className="h-4 w-4" /> Manage Brokers
                </Button>
              </Link>
            </div>
          ) : isDataLoading && ((activeTab === "holdings" && holdings.length === 0) || (activeTab === "positions" && positions.length === 0)) ? (
            <div className="py-24 flex flex-col items-center justify-center gap-3">
              <Loader2 className="h-8 w-8 text-accent-foreground animate-spin" />
              <p className="text-sm text-muted-foreground">Fetching portfolio data from broker...</p>
            </div>
          ) : activeTab === "holdings" ? (
            filteredHoldings.length === 0 ? (
              <div className="py-24 text-center px-4">
                <div className="mx-auto w-12 h-12 rounded-full bg-muted/60 flex items-center justify-center mb-3">
                  <Layers className="h-6 w-6 text-muted-foreground" />
                </div>
                <h3 className="text-base font-semibold text-foreground">No Holdings Found</h3>
                <p className="text-sm text-muted-foreground max-w-sm mx-auto mt-1 mb-5">
                  {searchQuery || filterType !== "ALL"
                    ? "No holdings match the current filter or search criteria."
                    : "You currently have no equity delivery holdings in this broker account, or a daily login is required."}
                </p>
                <div className="flex items-center justify-center gap-3">
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1.5"
                    onClick={() => setShowRenewModal(true)}
                  >
                    <Zap className="h-4 w-4 text-warn" />
                    Broker Daily Login
                  </Button>
                  <Button
                    size="sm"
                    variant="default"
                    className="gap-1.5 bg-primary hover:bg-brand-hover"
                    onClick={() => openTrade()}
                  >
                    <ShoppingCart className="h-4 w-4" />
                    Place New Order
                  </Button>
                </div>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-border bg-muted/30 text-muted-foreground uppercase text-[10px] tracking-wider font-semibold">
                      <th className="py-3 px-4">Instrument</th>
                      <th className="py-3 px-4 text-right font-mono">Qty</th>
                      <th className="py-3 px-4 text-right font-mono">Avg Price</th>
                      <th className="py-3 px-4 text-right font-mono">LTP</th>
                      <th className="py-3 px-4 text-right font-mono">Current Value</th>
                      <th className="py-3 px-4 text-right font-mono">P&L / Returns</th>
                      <th className="py-3 px-4 text-center">Quick Trade</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {filteredHoldings.map((h: Holding, idx: number) => {
                      const currValue = (h.ltp || 0) * (h.qty || 0);
                      const invValue = (h.avgPrice || 0) * (h.qty || 0);
                      const pnl = h.pnl !== undefined ? h.pnl : currValue - invValue;
                      const pnlPct =
                        h.pnlPct !== undefined
                          ? h.pnlPct
                          : invValue > 0
                          ? (pnl / invValue) * 100
                          : 0;
                      const isProfit = pnl >= 0;

                      return (
                        <tr
                          key={h.symbol + idx}
                          className="hover:bg-muted/30 transition-colors group"
                        >
                          {/* Instrument */}
                          <td className="py-3.5 px-4">
                            <div className="flex items-center gap-2">
                              <div className="font-semibold text-foreground text-sm group-hover:text-accent-foreground transition-colors">
                                {h.symbol}
                              </div>
                              <Badge variant="outline" className="text-[10px] font-medium py-0 px-1">
                                {h.exchange || "NSE"}
                              </Badge>
                            </div>
                            <div className="text-[11px] text-muted-foreground mt-0.5">
                              Invested: {formatINR(invValue)}
                            </div>
                          </td>

                          {/* Qty */}
                          <td className="py-3.5 px-4 text-right font-mono font-semibold text-foreground">
                            {h.qty}
                          </td>

                          {/* Avg Price */}
                          <td className="py-3.5 px-4 text-right font-mono text-muted-foreground">
                            {formatINR((h.avgPrice || 0))}
                          </td>

                          {/* LTP */}
                          <td className="py-3.5 px-4 text-right font-mono font-semibold text-foreground">
                            {formatINR((h.ltp || 0))}
                          </td>

                          {/* Current Value */}
                          <td className="py-3.5 px-4 text-right font-mono font-semibold text-foreground">
                            {formatINR(currValue)}
                          </td>

                          {/* P&L */}
                          <td className="py-3.5 px-4 text-right">
                            <div
                              className={cn(
                                "font-mono font-semibold flex items-center justify-end gap-1",
                                isProfit ? "text-profit" : "text-loss"
                              )}
                            >
                              {isProfit ? "+" : ""}{formatINR(pnl)}
                              {isProfit ? (
                                <ArrowUpRight className="h-3.5 w-3.5" />
                              ) : (
                                <ArrowDownRight className="h-3.5 w-3.5" />
                              )}
                            </div>
                            <div
                              className={cn(
                                "text-[11px] font-mono mt-0.5",
                                isProfit ? "text-profit/80" : "text-loss/80"
                              )}
                            >
                              {isProfit ? "+" : ""}
                              {pnlPct.toFixed(2)}%
                            </div>
                          </td>

                          {/* Quick Actions */}
                          <td className="py-3.5 px-4 text-center">
                            <div className="flex items-center justify-center gap-1.5">
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 px-2.5 text-[11px] font-semibold border-profit/30 text-profit hover:bg-profit/10 hover:border-profit/50"
                                onClick={() => openTrade(h, "BUY")}
                              >
                                BUY
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 px-2.5 text-[11px] font-semibold border-loss/30 text-loss hover:bg-loss/10 hover:border-loss/50"
                                onClick={() => openTrade(h, "SELL")}
                              >
                                SELL
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )
          ) : (
            // Positions Tab Table
            filteredPositions.length === 0 ? (
              <div className="py-24 text-center px-4">
                <div className="mx-auto w-12 h-12 rounded-full bg-muted/60 flex items-center justify-center mb-3">
                  <Activity className="h-6 w-6 text-muted-foreground" />
                </div>
                <h3 className="text-base font-semibold text-foreground">No Open Positions</h3>
                <p className="text-sm text-muted-foreground max-w-sm mx-auto mt-1 mb-5">
                  {searchQuery || filterType !== "ALL"
                    ? "No positions match the current filter or search criteria."
                    : "You currently have no open intraday or derivative positions in this account."}
                </p>
                <div className="flex items-center justify-center gap-3">
                  <Link href="/live-screener">
                    <Button size="sm" variant="default" className="gap-1.5 bg-primary hover:bg-brand-hover">
                      <Zap className="h-4 w-4" /> Live OHL Screener
                    </Button>
                  </Link>
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1.5"
                    onClick={() => openTrade()}
                  >
                    <ShoppingCart className="h-4 w-4" /> Place Order
                  </Button>
                </div>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-border bg-muted/30 text-muted-foreground uppercase text-[10px] tracking-wider font-semibold">
                      <th className="py-3 px-4">Product / Side</th>
                      <th className="py-3 px-4">Instrument</th>
                      <th className="py-3 px-4 text-right font-mono">Net Qty</th>
                      <th className="py-3 px-4 text-right font-mono">Avg Price</th>
                      <th className="py-3 px-4 text-right font-mono">LTP</th>
                      <th className="py-3 px-4 text-right font-mono">Unrealized P&L</th>
                      <th className="py-3 px-4 text-center">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {filteredPositions.map((pos: Position, idx: number) => {
                      const isLong = pos.qty > 0;
                      const isProfit = (pos.pnl || 0) >= 0;

                      return (
                        <tr
                          key={pos.symbol + idx}
                          className="hover:bg-muted/30 transition-colors group"
                        >
                          <td className="py-3.5 px-4 font-mono text-xs">
                            <div className="flex items-center gap-1.5">
                              <Badge
                                variant={isLong ? "default" : "destructive"}
                                className={cn(
                                  "text-[10px] font-semibold py-0 px-1.5",
                                  isLong
                                    ? "bg-primary/10 text-accent-foreground border-primary/30"
                                    : "bg-warn/10 text-warn border-warn/30"
                                )}
                              >
                                {isLong ? "BUY" : "SELL"}
                              </Badge>
                              <Badge variant="outline" className="text-[10px] font-semibold">
                                {pos.product || "MIS"}
                              </Badge>
                            </div>
                          </td>

                          <td className="py-3.5 px-4 font-semibold text-foreground">
                            {pos.symbol}
                          </td>

                          <td
                            className={cn(
                              "py-3.5 px-4 text-right font-mono font-semibold",
                              isLong ? "text-profit" : "text-loss"
                            )}
                          >
                            {pos.qty > 0 ? `+${pos.qty}` : pos.qty}
                          </td>

                          <td className="py-3.5 px-4 text-right font-mono text-foreground">
                            {formatINR((pos.avgPrice || 0))}
                          </td>

                          <td className="py-3.5 px-4 text-right font-mono font-semibold text-foreground">
                            {formatINR((pos.ltp || 0))}
                          </td>

                          <td className="py-3.5 px-4 text-right">
                            <div
                              className={cn(
                                "font-mono font-semibold flex items-center justify-end gap-1",
                                isProfit ? "text-profit" : "text-loss"
                              )}
                            >
                              {isProfit ? "+" : ""}{formatINR((pos.pnl || 0))}
                              {isProfit ? (
                                <ArrowUpRight className="h-3.5 w-3.5" />
                              ) : (
                                <ArrowDownRight className="h-3.5 w-3.5" />
                              )}
                            </div>
                          </td>

                          <td className="py-3.5 px-4 text-center">
                            <div className="flex items-center justify-center gap-1.5">
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 px-2.5 text-[11px] font-semibold border-primary/30 text-accent-foreground hover:bg-primary/10"
                                onClick={() => openTrade(pos, "BUY")}
                              >
                                Add
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 px-2.5 text-[11px] font-semibold border-loss/30 text-loss hover:bg-loss/10"
                                onClick={() => openTrade(pos, "SELL")}
                              >
                                Exit
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )
          )}
        </CardContent>
      </Card>

      {/* Renew Session Modal */}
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

      {/* Zerodha Kite Style Order Window */}
      <OrderWindow
        isOpen={orderState.isOpen}
        onClose={() => setOrderState((prev) => ({ ...prev, isOpen: false }))}
        symbol={orderState.symbol}
        type={orderState.type}
        ltp={orderState.ltp}
        availableMargin={metrics.availableCash}
        brokerId={activeBrokerId || undefined}
        onTypeChange={(newType) => setOrderState((prev) => ({ ...prev, type: newType }))}
      />
    </div>
  );
}
