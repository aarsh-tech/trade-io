"use client";

import { type ReactNode } from "react";
import { MoreVertical } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { Strategy } from "./types";

// ─── Status helpers ──────────────────────────────────────────────────────────

export type RunStatus = "RUNNING" | "STOPPED" | "COMPLETED";

/** Running when the engine is on; otherwise Completed if the latest session finished cleanly, else Stopped. */
export function getRunStatus(s: Pick<Strategy, "isActive" | "executions">): RunStatus {
  if (s.isActive) return "RUNNING";
  const latest = [...(s.executions ?? [])].sort(
    (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
  )[0];
  return latest?.status === "COMPLETED" ? "COMPLETED" : "STOPPED";
}

export function isInPosition(liveState: any): boolean {
  return Boolean(liveState?.entryTriggered) || liveState?.stateType === "ACTIVE_POSITION";
}

const TYPE_LABELS: Record<string, string> = {
  CUSTOM: "Custom (removed)",
  BREAKOUT_15MIN: "15-Min Breakout",
  EMA_VWAP_CROSSOVER: "15-EMA & VWAP",
  STOCKS_IN_PLAY: "Stocks-in-Play",
  DAILY_SCALPER: "Daily Scalper",
  STOCK_IRON_CONDOR: "Stock Iron Condor",
  NIFTY_OPTIONS_SCALPER: "Option Chain Scalper",
};

export function typeLabel(type: string): string {
  return TYPE_LABELS[type] ?? type;
}

// ─── Badges ──────────────────────────────────────────────────────────────────

export function StatusBadge({ status, className }: { status: RunStatus; className?: string }) {
  const map = {
    RUNNING: { label: "Running", cls: "bg-profit-subtle text-profit border-profit/30" },
    STOPPED: { label: "Stopped", cls: "bg-muted text-muted-foreground border-border" },
    COMPLETED: { label: "Completed", cls: "bg-info-subtle text-info border-info/30" },
  }[status];
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold", map.cls, className)}>
      <span className={cn("h-1.5 w-1.5 rounded-full bg-current", status === "RUNNING" && "animate-pulse")} aria-hidden />
      {map.label}
    </span>
  );
}

/** LIVE is a solid, high-contrast chip so real-money strategies are never mistaken for paper ones. */
export function ModeBadge({ paper, className }: { paper: boolean; className?: string }) {
  return paper ? (
    <span className={cn("inline-flex items-center rounded-md border border-info/30 bg-info-subtle px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider text-info", className)}>
      Paper
    </span>
  ) : (
    <span className={cn("inline-flex items-center gap-1 rounded-md bg-warn px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider text-on-warn", className)}>
      <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden />
      Live
    </span>
  );
}

// ─── Layout bits ─────────────────────────────────────────────────────────────

export { Skeleton };

export function SectionCard({
  title,
  icon,
  action,
  children,
  className,
}: {
  title: string;
  icon?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("rounded-lg border border-border bg-card", className)}>
      <header className="flex min-h-12 items-center justify-between gap-3 border-b border-border px-4 py-2">
        <h2 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {icon}
          {title}
        </h2>
        {action}
      </header>
      {children}
    </section>
  );
}

export function EmptyState({ icon, title, hint, action }: { icon: ReactNode; title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-1 px-4 py-10 text-center">
      <div className="mb-2 text-muted-foreground/60">{icon}</div>
      <p className="text-sm font-semibold text-foreground">{title}</p>
      {hint && <p className="max-w-xs text-xs text-muted-foreground">{hint}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

// ─── Overflow menu (shadcn DropdownMenu) ────────────────────────────────────

const noopClose = () => {};

export function OverflowMenu({ label = "More actions", children }: { label?: string; children: (close: () => void) => ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={label}
          className="h-11 w-11 md:h-10 md:w-10"
        >
          <MoreVertical className="h-4 w-4" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[210px]">
        {children(noopClose)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function MenuItem({
  icon,
  children,
  onClick,
  danger,
  disabled,
}: {
  icon?: ReactNode;
  children: ReactNode;
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
}) {
  return (
    <DropdownMenuItem
      disabled={disabled}
      onSelect={onClick}
      className={cn(
        "min-h-11 gap-2.5 px-3 text-[13px] font-medium md:min-h-9",
        danger && "text-loss focus:bg-loss-subtle focus:text-loss",
      )}
    >
      {icon}
      {children}
    </DropdownMenuItem>
  );
}
