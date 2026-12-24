"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { AlertOctagon, Bot, ChevronRight, Gauge, IndianRupee, PieChart, Wallet } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { useDayPnl } from "@/hooks/useDayPnl";
import { strategyApi } from "@/lib/api";
import { queryKeys } from "@/lib/query-keys";
import { EMPTY, formatINR, formatPct, pnlClass } from "@/lib/format";
import { cn } from "@/lib/utils";

interface StrategyRow {
  id: string;
  name: string;
  isActive: boolean;
  autoStart?: boolean;
  isPaperTrade?: boolean;
}

function Tile({
  icon,
  label,
  action,
  accentClass,
  children,
  footer,
}: {
  icon: React.ReactNode;
  label: string;
  action?: React.ReactNode;
  accentClass?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <Card className={cn("p-0 overflow-hidden border-t-2 transition-colors", accentClass || "border-t-transparent")}>
      <CardContent className="p-4 sm:p-5 flex h-full flex-col justify-between">
        <div>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {icon}
              <span>{label}</span>
            </div>
            {action}
          </div>
          <div className="mt-2.5">{children}</div>
        </div>
        {footer && <div className="mt-3 pt-3 border-t border-line-subtle text-xs text-muted-foreground">{footer}</div>}
      </CardContent>
    </Card>
  );
}

const MetricPair = ({ label, value, className }: { label: string; value: string; className?: string }) => (
  <div className="flex items-center justify-between gap-2">
    <span className="truncate">{label}</span>
    <span className={cn("num font-medium text-foreground shrink-0", className)}>{value}</span>
  </div>
);

export interface HoldingsSummary {
  count: number;
  pnl: number;
  pnlPercent: number;
  currentValue: number;
  totalInvestment: number;
  hasHoldings: boolean;
}

interface TodaySummaryProps {
  /** Equity funds from the broker margins endpoint; undefined while loading or not connected. */
  marginAvailable?: number;
  marginsUsed?: number;
  openingBalance?: number;
  commodityAvailable?: number;
  /** Tick-adjusted unrealized P&L computed from open broker positions; overrides the slower 20s risk poll when ready. */
  liveUnrealizedPnl?: number;
  holdings?: HoldingsSummary;
}

export function TodaySummary({
  marginAvailable,
  marginsUsed,
  openingBalance,
  commodityAvailable,
  liveUnrealizedPnl,
  holdings,
}: TodaySummaryProps) {
  const { realised, unrealized: polledUnrealized, total: _polledTotal, risk } = useDayPnl();
  const unrealized = liveUnrealizedPnl !== undefined ? liveUnrealizedPnl : polledUnrealized;
  const total = realised && unrealized !== undefined ? realised.realizedPnl + unrealized : undefined;

  const { data: strategies } = useQuery({
    queryKey: queryKeys.strategies.lists(),
    queryFn: async () => (await strategyApi.list()).data?.data as StrategyRow[],
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  });
  const running = (strategies ?? []).filter((s) => s.isActive);
  const scheduled = (strategies ?? []).filter((s) => s.autoStart && !s.isActive);

  const lossPct = risk?.lossUsagePct ?? 0;
  // Colour is never the only signal: the label states the level too.
  const level = lossPct >= 80 ? "Critical" : lossPct >= 50 ? "Elevated" : "Normal";
  const barTone = lossPct >= 80 ? "bg-loss" : lossPct >= 50 ? "bg-warn" : "bg-profit";
  const headroom = risk ? Math.max(0, risk.maxDailyLoss - Math.max(0, -(total ?? 0))) : undefined;

  const totalAccent =
    total === undefined || total === 0
      ? "border-t-border"
      : total > 0
        ? "border-t-profit"
        : "border-t-loss";

  const holdingsAccent =
    !holdings?.hasHoldings || holdings.pnl === 0
      ? "border-t-border"
      : holdings.pnl > 0
        ? "border-t-profit"
        : "border-t-loss";

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4" aria-label="Today's summary">
      {/* 1. Day P&L */}
      <Tile
        icon={<IndianRupee className="h-3.5 w-3.5" aria-hidden />}
        label="Day P&L (Net)"
        accentClass={totalAccent}
        action={
          realised ? (
            <Link href="/ledger" className="text-[11px] font-medium text-primary hover:underline inline-flex items-center gap-0.5">
              Ledger <ChevronRight className="h-3 w-3" aria-hidden />
            </Link>
          ) : undefined
        }
        footer={
          <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
            <MetricPair label="Realised" value={realised ? formatINR(realised.realizedPnl, { signed: true }) : EMPTY} className={realised ? pnlClass(realised.realizedPnl) : undefined} />
            <MetricPair label="Unrealised" value={unrealized !== undefined ? formatINR(unrealized, { signed: true }) : EMPTY} className={unrealized !== undefined ? pnlClass(unrealized) : undefined} />
            <MetricPair label="Algo" value={realised ? formatINR(realised.algoPnl, { signed: true }) : EMPTY} className={realised ? pnlClass(realised.algoPnl) : undefined} />
            <MetricPair label="Charges" value={realised ? formatINR(realised.charges) : EMPTY} />
          </div>
        }
      >
        <div className="flex items-baseline justify-between gap-2">
          <div className={cn("text-2xl sm:text-3xl leading-9 font-semibold num tracking-tight", total === undefined ? "text-muted-foreground" : pnlClass(total))}>
            {total === undefined ? EMPTY : formatINR(total, { signed: true })}
          </div>
          {realised && realised.trades > 0 && (
            <span className="text-[11px] font-medium text-muted-foreground num shrink-0">
              {realised.trades} {realised.trades === 1 ? "trade" : "trades"}
            </span>
          )}
        </div>
      </Tile>

      {/* 2. Daily Risk Guard */}
      <Tile
        icon={<Gauge className="h-3.5 w-3.5" aria-hidden />}
        label="Daily Risk Guard"
        accentClass={risk?.killSwitchActive ? "border-t-loss" : lossPct >= 80 ? "border-t-loss" : lossPct >= 50 ? "border-t-warn" : "border-t-border"}
        action={
          risk && (
            <span
              className={cn(
                "text-[10px] font-semibold px-1.5 py-0.5 rounded uppercase tracking-wider",
                risk.killSwitchActive || lossPct >= 80
                  ? "bg-loss-subtle text-loss"
                  : lossPct >= 50
                    ? "bg-warn-subtle text-warn"
                    : "bg-profit-subtle text-profit"
              )}
            >
              {risk.killSwitchActive ? "Kill Switch" : level}
            </span>
          )
        }
        footer={
          risk ? (
            <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
              <MetricPair label="Max loss" value={formatINR(risk.maxDailyLoss, { decimals: 0 })} />
              <MetricPair label="Remaining" value={headroom !== undefined ? formatINR(headroom, { decimals: 0 }) : EMPTY} />
              <MetricPair label="Kill switch" value={risk.killSwitchActive ? "ACTIVE" : "Armed"} className={risk.killSwitchActive ? "text-loss" : "text-profit"} />
              <MetricPair label="Engines" value={strategies ? `${running.length} live / ${scheduled.length} auto` : EMPTY} />
            </div>
          ) : (
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5">
                <Bot className="h-3.5 w-3.5" aria-hidden />
                Engines
              </span>
              <span className="num font-medium text-foreground">
                {strategies ? `${running.length} live / ${scheduled.length} auto` : EMPTY}
              </span>
            </div>
          )
        }
      >
        <div className="flex items-center gap-2">
          <span className="text-2xl sm:text-3xl leading-9 font-semibold num tracking-tight text-foreground">
            {risk ? `${lossPct.toFixed(0)}%` : EMPTY}
          </span>
          {risk?.killSwitchActive && <AlertOctagon className="h-4 w-4 text-loss shrink-0" aria-label="Kill switch active" />}
        </div>
        <div
          className="mt-2 h-1.5 rounded-full bg-muted overflow-hidden"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(lossPct)}
          aria-label="Daily loss limit used"
        >
          <div className={cn("h-full rounded-full transition-all", barTone)} style={{ width: `${Math.min(100, lossPct)}%` }} />
        </div>
      </Tile>

      {/* 3. Equity & Margin */}
      <Tile
        icon={<Wallet className="h-3.5 w-3.5" aria-hidden />}
        label="Available Equity"
        accentClass="border-t-primary"
        action={
          <Link href="/portfolio" className="text-[11px] font-medium text-primary hover:underline inline-flex items-center gap-0.5">
            Funds <ChevronRight className="h-3 w-3" aria-hidden />
          </Link>
        }
        footer={
          <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
            <MetricPair label="Margin used" value={marginsUsed !== undefined ? formatINR(marginsUsed) : EMPTY} />
            <MetricPair label="Opening" value={openingBalance !== undefined ? formatINR(openingBalance) : EMPTY} />
            <MetricPair label="Commodity" value={commodityAvailable !== undefined ? formatINR(commodityAvailable) : EMPTY} />
            <MetricPair label="Leverage" value="Up to 5x MIS" />
          </div>
        }
      >
        <div className="text-2xl sm:text-3xl leading-9 font-semibold num tracking-tight text-foreground">
          {marginAvailable !== undefined ? formatINR(marginAvailable) : EMPTY}
        </div>
      </Tile>

      {/* 4. Holdings & Portfolio */}
      <Tile
        icon={<PieChart className="h-3.5 w-3.5" aria-hidden />}
        label={holdings && holdings.count > 0 ? `Holdings (${holdings.count})` : "Holdings"}
        accentClass={holdingsAccent}
        action={
          <Link href="/portfolio" className="text-[11px] font-medium text-primary hover:underline inline-flex items-center gap-0.5">
            Portfolio <ChevronRight className="h-3 w-3" aria-hidden />
          </Link>
        }
        footer={
          <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
            <MetricPair label="Current" value={holdings?.hasHoldings ? formatINR(holdings.currentValue) : EMPTY} />
            <MetricPair label="Invested" value={holdings?.hasHoldings ? formatINR(holdings.totalInvestment) : EMPTY} />
            <MetricPair label="Stocks" value={holdings ? String(holdings.count) : EMPTY} />
            <MetricPair label="Running" value={strategies ? `${running.length} active` : EMPTY} className={running.length > 0 ? "text-profit" : undefined} />
          </div>
        }
      >
        {holdings?.hasHoldings ? (
          <div className="flex items-baseline gap-2 flex-wrap">
            <span className={cn("text-2xl sm:text-3xl leading-9 font-semibold num tracking-tight", pnlClass(holdings.pnl))}>
              {formatINR(holdings.pnl, { signed: true })}
            </span>
            <span className={cn("text-xs font-semibold num", pnlClass(holdings.pnlPercent))}>
              {formatPct(holdings.pnlPercent)}
            </span>
          </div>
        ) : (
          <div className="text-2xl sm:text-3xl leading-9 font-semibold num tracking-tight text-muted-foreground">
            {holdings ? formatINR(0) : EMPTY}
          </div>
        )}
      </Tile>
    </div>
  );
}
