"use client";

import { useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useShallow } from "zustand/react/shallow";
import { marketApi } from "@/lib/api";
import { EMPTY, formatPct, formatPrice, pnlClass } from "@/lib/format";
import { useMarketSocket } from "@/components/market-socket-provider";
import { useMarketStore } from "@/store/market-store";
import { cn } from "@/lib/utils";

interface IndexConfig {
  key: string;
  label: string;
  hideBelowXl?: boolean;
}

const INDEX_CONFIG: IndexConfig[] = [
  { key: "NSE:NIFTY 50", label: "NIFTY 50" },
  { key: "BSE:SENSEX", label: "SENSEX" },
  { key: "NSE:NIFTY BANK", label: "BANKNIFTY", hideBelowXl: true },
];

const INDEX_KEYS = INDEX_CONFIG.map((i) => i.key);

interface OverviewIndexRow {
  key?: string;
  symbol?: string;
  price?: number;
  close?: number | null;
  change?: number;
  changeAbs?: number;
}

interface IndexQuote {
  key: string;
  label: string;
  price: number | null;
  close: number | null;
  changeAbs: number | null;
  changePct: number | null;
  isWs: boolean;
  hideBelowXl?: boolean;
}

/**
 * Zerodha Kite–style live index bar displaying NIFTY 50, SENSEX, and BANKNIFTY.
 * Seeds from `/market/overview` and overlays real-time WebSocket ticks from `/market`.
 */
export function IndexTicker({
  variant = "header",
  className,
}: {
  variant?: "header" | "strip";
  className?: string;
}) {
  const { subscribe } = useMarketSocket();

  useEffect(() => {
    return subscribe(INDEX_KEYS);
  }, [subscribe]);

  const { data: overviewIndices } = useQuery<OverviewIndexRow[]>({
    queryKey: ["market-overview-indices"],
    queryFn: async () => {
      const res = await marketApi.marketOverview();
      return res.data?.data?.indices ?? [];
    },
    refetchInterval: 30_000,
    staleTime: 10_000,
  });

  const liveTicks = useMarketStore(
    useShallow((s) => ({
      "NSE:NIFTY 50": s.ticks["NSE:NIFTY 50"] ?? null,
      "BSE:SENSEX": s.ticks["BSE:SENSEX"] ?? null,
      "NSE:NIFTY BANK": s.ticks["NSE:NIFTY BANK"] ?? null,
    })),
  );

  const feedStatus = useMarketStore((s) => s.feed.status);

  const items: IndexQuote[] = useMemo(() => {
    const bySymbol = new Map<string, OverviewIndexRow>();
    for (const row of overviewIndices ?? []) {
      if (row.key) bySymbol.set(row.key, row);
      if (row.symbol) bySymbol.set(row.symbol, row);
    }

    return INDEX_CONFIG.map((cfg) => {
      const tick = liveTicks[cfg.key as keyof typeof liveTicks];
      const snap = bySymbol.get(cfg.key) ?? bySymbol.get(cfg.label);

      const rawPrice = tick?.ltp ?? snap?.price ?? null;
      const hasPrice = typeof rawPrice === "number" && Number.isFinite(rawPrice) && rawPrice > 0;
      const close = tick?.close ?? snap?.close ?? null;
      const changeAbs = hasPrice
        ? tick?.change ?? (close && close > 0 ? rawPrice - close : snap?.changeAbs ?? null)
        : null;
      const changePct = hasPrice
        ? tick?.changePct ?? (close && close > 0 && changeAbs !== null ? (changeAbs / close) * 100 : snap?.change ?? null)
        : null;

      return {
        key: cfg.key,
        label: cfg.label,
        price: hasPrice ? rawPrice : null,
        close: typeof close === "number" && close > 0 ? close : null,
        changeAbs,
        changePct,
        isWs: Boolean(tick?.source === "ws" && feedStatus === "connected"),
        hideBelowXl: cfg.hideBelowXl,
      };
    });
  }, [overviewIndices, liveTicks, feedStatus]);

  return (
    <div
      className={cn(
        "flex items-center min-w-0",
        variant === "header"
          ? "gap-3.5"
          : "gap-4 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        className,
      )}
      aria-label="Live market indices"
    >
      {items.map((item, idx) => {
        const tone = pnlClass(item.changeAbs);
        const titleParts = [item.label];
        if (item.close !== null) titleParts.push(`Prev close ${formatPrice(item.close)}`);
        if (item.isWs) titleParts.push("Live WebSocket");

        return (
          <div
            key={item.key}
            title={titleParts.join(" · ")}
            className={cn(
              "flex items-baseline gap-1.5 shrink-0",
              variant === "header" && item.hideBelowXl && "hidden xl:flex",
              idx > 0 && "pl-3.5 border-l border-line-subtle",
            )}
          >
            <span className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
              {item.label}
            </span>
            <span className={cn("text-xs sm:text-[13px] font-semibold num", item.price !== null ? tone : "text-muted-foreground")}>
              {item.price !== null ? formatPrice(item.price) : EMPTY}
            </span>
            {item.price !== null && item.changeAbs !== null && (
              <span className={cn("text-[11px] font-medium num", tone)}>
                {formatPrice(item.changeAbs, { signed: true })}
                {item.changePct !== null ? ` (${formatPct(item.changePct)})` : ""}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
