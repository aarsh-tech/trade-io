"use client";

import { useState } from "react";
import { Activity, ShieldCheck, Cpu, Lock, CheckCircle2, Layers } from "lucide-react";
import { cn } from "@/lib/utils";

interface EnginePreset {
  id: "fade" | "breakout" | "ledger";
  label: string;
  tag: string;
  headline: string;
  trigger: string;
  riskGuard: string;
  settlement: string;
  pathD: string;
  areaD: string;
  vwapD: string;
  markers: Array<{ x: number; y: number; label: string; tone: "entry" | "lock" | "exit" }>;
}

const ENGINE_PRESETS: EnginePreset[] = [
  {
    id: "fade",
    label: "In-Play Fade",
    tag: "INTRADAY EQUITY",
    headline: "Exhaustion Fade with MFI Guard & Tiered R-Locks",
    trigger: "Gap extension + VWAP rejection before 11:00 IST",
    riskGuard: "Server SL-M · 1.2R BE Lock · 3.5R Target Trail",
    settlement: "MIS Auto Square-Off 15:05 IST · Exact Zerodha Charges",
    pathD: "M 18 118 C 52 108, 74 44, 108 38 C 138 33, 162 66, 198 84 C 236 102, 272 118, 326 132",
    areaD: "M 18 118 C 52 108, 74 44, 108 38 C 138 33, 162 66, 198 84 C 236 102, 272 118, 326 132 L 326 150 L 18 150 Z",
    vwapD: "M 18 106 Q 112 72, 184 78 T 326 104",
    markers: [
      { x: 108, y: 38, label: "ENTRY SHORT", tone: "entry" },
      { x: 198, y: 84, label: "1.2R BE", tone: "lock" },
      { x: 326, y: 132, label: "3.5R TRAIL", tone: "exit" },
    ],
  },
  {
    id: "breakout",
    label: "15m F&O Breakout",
    tag: "NIFTY & SENSEX",
    headline: "Opening Range Sweep & Reclaim with Dynamic Sizing",
    trigger: "ORH/ORL liquidity trap + VWAP & ADX regime check",
    riskGuard: "Max Rupee Risk Cap · Price-Scaled Risk Bounds",
    settlement: "ITM Strike Selection · Stagnation & EOD Guard",
    pathD: "M 18 122 C 56 128, 78 134, 114 114 C 152 92, 188 78, 226 52 C 264 34, 294 28, 326 22",
    areaD: "M 18 122 C 56 128, 78 134, 114 114 C 152 92, 188 78, 226 52 C 264 34, 294 28, 326 22 L 326 150 L 18 150 Z",
    vwapD: "M 18 118 Q 118 110, 194 86 T 326 48",
    markers: [
      { x: 114, y: 114, label: "RECLAIM CE", tone: "entry" },
      { x: 226, y: 52, label: "1.2R LOCK", tone: "lock" },
      { x: 326, y: 22, label: "2.0R TGT", tone: "exit" },
    ],
  },
  {
    id: "ledger",
    label: "Radar & FIFO Ledger",
    tag: "AUDIT & RECONCILIATION",
    headline: "Per-Fill Zerodha Reconciliation & Daily Risk Caps",
    trigger: "Live Kite Ticker + 10-Session RVOL & In-Play Score",
    riskGuard: "Account Kill Switch · Max Daily Loss Halt · Margin Gate",
    settlement: "NSE/BSE STT + Stamp + GST Reconciled from Contract Notes",
    pathD: "M 18 130 C 64 120, 96 112, 134 94 C 170 78, 210 82, 248 56 C 280 38, 304 34, 326 26",
    areaD: "M 18 130 C 64 120, 96 112, 134 94 C 170 78, 210 82, 248 56 C 280 38, 304 34, 326 26 L 326 150 L 18 150 Z",
    vwapD: "M 18 132 Q 130 106, 214 82 T 326 44",
    markers: [
      { x: 134, y: 94, label: "FILL SYNC", tone: "entry" },
      { x: 248, y: 56, label: "FIFO MATCH", tone: "lock" },
      { x: 326, y: 26, label: "NET P&L", tone: "exit" },
    ],
  },
];

export function AuthTerminalShowcase() {
  const [activeId, setActiveId] = useState<EnginePreset["id"]>("fade");
  const preset = ENGINE_PRESETS.find((p) => p.id === activeId) ?? ENGINE_PRESETS[0];

  return (
    <div className="rounded-2xl border border-border/90 bg-card/90 backdrop-blur-sm shadow-lg overflow-hidden">
      {/* Top Window Chrome */}
      <div className="flex items-center justify-between gap-3 border-b border-border bg-muted/40 px-4 py-2">
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-profit animate-pulse" aria-hidden />
          <span className="font-mono text-[11px] font-medium tracking-wider text-foreground uppercase">
            Engine Architecture Preview
          </span>
        </div>
        <div className="flex items-center gap-2 font-mono text-[10px] text-muted-foreground">
          <span className="rounded border border-profit/30 bg-profit/10 px-2 py-0.5 text-profit font-medium">
            RMS ARMED
          </span>
          <span className="hidden xl:inline rounded border border-border bg-background/70 px-2 py-0.5">
            PAPER · LIVE
          </span>
        </div>
      </div>

      {/* Strategy Switcher Tabs */}
      <div className="grid grid-cols-3 gap-1 border-b border-border bg-muted/20 p-1">
        {ENGINE_PRESETS.map((item) => {
          const active = item.id === preset.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveId(item.id)}
              className={cn(
                "rounded-lg px-2.5 py-1.5 text-left transition-all",
                active
                  ? "bg-card text-foreground shadow-xs ring-1 ring-border"
                  : "text-muted-foreground hover:text-foreground hover:bg-card/40"
              )}
            >
              <div className="font-mono text-[9.5px] uppercase tracking-wider text-primary font-semibold">
                {item.tag}
              </div>
              <div className="text-xs font-semibold truncate mt-0.5">{item.label}</div>
            </button>
          );
        })}
      </div>

      {/* Execution Diagram Canvas */}
      <div className="p-3.5 xl:p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-foreground">{preset.headline}</p>
            <p className="text-xs text-muted-foreground mt-0.5">{preset.trigger}</p>
          </div>
          <span className="shrink-0 rounded-md border border-border bg-muted/50 px-2 py-1 font-mono text-[10px] text-muted-foreground">
            5m / 1m Tick
          </span>
        </div>

        {/* Clean SVG Telemetry Chart */}
        <div className="relative rounded-xl border border-border/80 bg-sunken/70 dark:bg-background/70 p-2.5">
          <svg
            viewBox="0 0 360 156"
            className="w-full h-28 xl:h-32 overflow-visible"
            role="img"
            aria-label={`${preset.label} execution flow diagram`}
          >
            <defs>
              <linearGradient id="tradeio-curve-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="hsl(var(--primary))" stopOpacity="0.24" />
                <stop offset="100%" stopColor="hsl(var(--primary))" stopOpacity="0.01" />
              </linearGradient>
            </defs>

            {/* Horizontal reference grid */}
            {[32, 68, 104, 136].map((y) => (
              <line
                key={y}
                x1="12"
                y1={y}
                x2="348"
                y2={y}
                stroke="hsl(var(--border))"
                strokeDasharray="3 4"
                strokeWidth="1"
              />
            ))}

            {/* Fill & Curves */}
            <path d={preset.areaD} fill="url(#tradeio-curve-fill)" />
            <path
              d={preset.vwapD}
              fill="none"
              stroke="hsl(var(--warn))"
              strokeWidth="1.5"
              strokeDasharray="4 4"
              opacity="0.85"
            />
            <path
              d={preset.pathD}
              fill="none"
              stroke="hsl(var(--primary))"
              strokeWidth="2.5"
              strokeLinecap="round"
            />

            {/* Milestone markers */}
            {preset.markers.map((m) => (
              <g key={m.label}>
                <circle
                  cx={m.x}
                  cy={m.y}
                  r="4.5"
                  fill={
                    m.tone === "exit"
                      ? "hsl(var(--profit))"
                      : m.tone === "lock"
                        ? "hsl(var(--warn))"
                        : "hsl(var(--primary))"
                  }
                  stroke="hsl(var(--card))"
                  strokeWidth="2"
                />
                <text
                  x={m.x > 290 ? m.x - 4 : m.x}
                  y={m.y < 36 ? m.y + 15 : m.y - 9}
                  textAnchor={m.x > 290 ? "end" : "middle"}
                  fill="hsl(var(--foreground))"
                  fontSize="9"
                  fontFamily="var(--font-plex-mono), monospace"
                  fontWeight="600"
                >
                  {m.label}
                </text>
              </g>
            ))}
          </svg>

          <div className="mt-2 flex items-center justify-between text-[10px] font-mono text-muted-foreground border-t border-border/60 pt-2">
            <span className="flex items-center gap-1.5">
              <span className="h-1.5 w-3 rounded-full bg-primary inline-block" /> Execution Trace
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-0.5 w-3 border-t-2 border-dashed border-warn inline-block" /> VWAP / Trailing Reference
            </span>
            <span>Illustrative Architecture</span>
          </div>
        </div>

        {/* 3 Compact Spec Rows */}
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-2 text-xs">
          <div className="rounded-lg border border-border/70 bg-background/60 p-2">
            <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
              <ShieldCheck className="h-3.5 w-3.5 text-profit" /> Risk Guardrail
            </div>
            <div className="mt-0.5 font-medium text-foreground leading-snug">{preset.riskGuard}</div>
          </div>

          <div className="rounded-lg border border-border/70 bg-background/60 p-2">
            <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
              <Cpu className="h-3.5 w-3.5 text-primary" /> Routing &amp; Safety
            </div>
            <div className="mt-0.5 font-medium text-foreground leading-snug">
              Tick Watchdog · Cooldown · Owner-Matched Exits
            </div>
          </div>

          <div className="rounded-lg border border-border/70 bg-background/60 p-2">
            <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
              <Layers className="h-3.5 w-3.5 text-warn" /> Settlement &amp; Costs
            </div>
            <div className="mt-0.5 font-medium text-foreground leading-snug">{preset.settlement}</div>
          </div>
        </div>
      </div>

      {/* Bottom Trust Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/30 px-4 py-2 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <Lock className="h-3.5 w-3.5 text-primary" /> AES-256 Encrypted Broker Secrets
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Activity className="h-3.5 w-3.5 text-profit" /> Static IP Order Routing
        </span>
        <span className="inline-flex items-center gap-1.5">
          <CheckCircle2 className="h-3.5 w-3.5 text-profit" /> TOTP 2FA Ready
        </span>
      </div>
    </div>
  );
}
