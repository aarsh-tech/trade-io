import type { Metadata } from "next";
import Link from "next/link";
import {
  Activity,
  ArrowRight,
  BarChart3,
  Bot,
  Lock,
  Radar,
  ShieldCheck,
  Terminal,
  Zap,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ThemeToggle } from "@/components/theme-toggle";
import { SessionRedirect } from "@/components/home/SessionRedirect";

export const metadata: Metadata = {
  title: "Tradeio.site — Precision Algorithmic Trading Platform for Indian Markets",
  description:
    "Automated NSE & BSE execution terminal powered by Zerodha Kite Connect. Systematic F&O and intraday equity engines, strict stop-loss & kill-switch RMS, live radar, and FIFO net P&L ledger.",
  alternates: {
    canonical: "/",
  },
};

const CAPABILITIES = [
  {
    icon: Bot,
    tag: "Execution",
    title: "Systematic Strategy Engines",
    description:
      "Automated intraday equity, F&O breakout, and mean-reversion engines with deterministic entry/exit scheduling and zero discretionary drift.",
  },
  {
    icon: Zap,
    tag: "Connectivity",
    title: "Zerodha Kite & Static IP",
    description:
      "Direct Kite Connect integration with automated daily TOTP session refresh, static-IP whitelisted routing, and real-time LTP ticker streams.",
  },
  {
    icon: ShieldCheck,
    tag: "Risk Control",
    title: "RMS Kill Switch & SL-M Safety",
    description:
      "Hard per-trade stop-loss rules, account-wide daily max-loss guardrails, trailing protection, and instant one-click emergency flatten.",
  },
  {
    icon: BarChart3,
    tag: "Accounting",
    title: "Exact FIFO Net P&L Ledger",
    description:
      "Full trade audit trail reconciling brokerage, STT, exchange fees, stamp duty, and GST using FIFO matching across NSE & BSE fills.",
  },
];

const ENGINE_MODULES = [
  { name: "In-Play Fade", market: "NSE Cash", mode: "Mean Reversion" },
  { name: "15m F&O Breakout", market: "NSE F&O", mode: "Momentum" },
  { name: "EMA-VWAP Intraday", market: "NSE Cash", mode: "Trend Pullback" },
  { name: "Pre-Market Radar", market: "NSE / BSE", mode: "Live Scanner" },
];

export default function HomePage() {
  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        name: "Tradeio.site",
        url: "https://tradeio.site",
        logo: "https://tradeio.site/icon.svg",
      },
      {
        "@type": "SoftwareApplication",
        name: "Tradeio.site Algorithmic Trading Terminal",
        applicationCategory: "FinanceApplication",
        operatingSystem: "Web",
        url: "https://tradeio.site",
        description:
          "Systematic algorithmic trading and risk management platform for NSE & BSE via Zerodha Kite Connect.",
      },
    ],
  };

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      <SessionRedirect />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />

      {/* Top Navigation */}
      <header className="sticky top-0 z-30 border-b border-border/70 bg-background/85 backdrop-blur-md">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <Link href="/" className="flex items-center gap-2.5 group">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-sm">
              <Terminal className="h-4.5 w-4.5" />
            </div>
            <div className="flex flex-col">
              <span className="text-base font-bold tracking-tight leading-none">
                Tradeio<span className="text-primary">.site</span>
              </span>
              <span className="text-[10px] font-mono uppercase tracking-[0.14em] text-muted-foreground mt-0.5">
                NSE &amp; BSE Execution
              </span>
            </div>
          </Link>

          <nav className="flex items-center gap-2 sm:gap-3" aria-label="Primary navigation">
            <ThemeToggle />
            <Button asChild variant="ghost" size="sm" className="hidden sm:inline-flex">
              <Link href="/policies">Policies</Link>
            </Button>
            <Button asChild variant="outline" size="sm" className="hidden md:inline-flex">
              <Link href="/register">Create Account</Link>
            </Button>
            <Button asChild size="sm" className="gap-1.5 font-semibold">
              <Link href="/login">
                Sign In
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </Button>
          </nav>
        </div>
      </header>

      <main className="flex-1">
        {/* Hero Section */}
        <section className="relative overflow-hidden border-b border-border/60">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-40"
            style={{
              backgroundImage:
                "linear-gradient(to right, hsl(var(--line-subtle)) 1px, transparent 1px), linear-gradient(to bottom, hsl(var(--line-subtle)) 1px, transparent 1px)",
              backgroundSize: "40px 40px",
            }}
          />
          <div className="relative mx-auto max-w-6xl px-4 sm:px-6 py-14 sm:py-20 lg:py-24">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
              <div className="lg:col-span-7 space-y-6">
                <div className="inline-flex items-center gap-2 rounded-full border border-primary/30 bg-primary/10 px-3 py-1 text-xs font-mono uppercase tracking-wider text-primary">
                  <span className="h-1.5 w-1.5 rounded-full bg-profit" />
                  Systematic Indian Equities &amp; F&amp;O Terminal
                </div>

                <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-foreground leading-[1.12]">
                  Deterministic Algo Execution &amp;{" "}
                  <span className="text-primary">Risk Terminal</span>
                </h1>

                <p className="text-base sm:text-lg text-muted-foreground max-w-2xl leading-relaxed">
                  Tradeio.site connects directly to your Zerodha Kite account to run
                  rule-based strategies with hardware-grade stop-loss enforcement, live
                  scanner telemetry, and reconciled FIFO net P&amp;L reporting.
                </p>

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <Button asChild size="lg" className="gap-2 font-semibold px-6">
                    <Link href="/login">
                      Open Trading Terminal
                      <ArrowRight className="h-4 w-4" />
                    </Link>
                  </Button>
                  <Button asChild variant="outline" size="lg" className="gap-2">
                    <Link href="/policies">
                      <ShieldCheck className="h-4 w-4 text-primary" />
                      Risk &amp; Compliance
                    </Link>
                  </Button>
                </div>

                <div className="flex flex-wrap items-center gap-x-6 gap-y-2 pt-2 text-xs text-muted-foreground font-mono">
                  <span className="inline-flex items-center gap-1.5">
                    <Lock className="h-3.5 w-3.5 text-profit" />
                    AES-256 Encrypted Keys
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Activity className="h-3.5 w-3.5 text-primary" />
                    Real-Time Kite WebSocket
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Radar className="h-3.5 w-3.5 text-warn" />
                    Live RMS Kill Switch
                  </span>
                </div>
              </div>

              {/* Architecture Snapshot Panel */}
              <div className="lg:col-span-5">
                <div className="rounded-xl border border-border bg-card shadow-xl overflow-hidden">
                  <div className="flex items-center justify-between border-b border-border bg-sunken px-4 py-3">
                    <div className="flex items-center gap-2">
                      <Terminal className="h-4 w-4 text-primary" />
                      <span className="text-xs font-mono font-semibold uppercase tracking-wider">
                        Engine Architecture
                      </span>
                    </div>
                    <span className="rounded border border-profit/30 bg-profit/10 px-2 py-0.5 text-[10px] font-mono uppercase tracking-wider text-profit">
                      Illustrative Preview
                    </span>
                  </div>

                  <div className="p-4 sm:p-5 space-y-4">
                    <div className="space-y-2">
                      {ENGINE_MODULES.map((mod) => (
                        <div
                          key={mod.name}
                          className="flex items-center justify-between rounded-lg border border-border/70 bg-background/60 px-3 py-2.5"
                        >
                          <div>
                            <p className="text-sm font-semibold text-foreground">{mod.name}</p>
                            <p className="text-[11px] font-mono text-muted-foreground">
                              {mod.market}
                            </p>
                          </div>
                          <span className="rounded bg-sunken border border-border px-2 py-0.5 text-[11px] font-mono text-primary">
                            {mod.mode}
                          </span>
                        </div>
                      ))}
                    </div>

                    <div className="grid grid-cols-3 gap-2 pt-1 border-t border-border/60 text-center">
                      <div className="rounded-md bg-sunken/70 p-2.5">
                        <p className="text-[10px] font-mono uppercase text-muted-foreground">
                          Order Guard
                        </p>
                        <p className="text-xs font-mono font-semibold text-foreground mt-0.5">
                          SL-M Active
                        </p>
                      </div>
                      <div className="rounded-md bg-sunken/70 p-2.5">
                        <p className="text-[10px] font-mono uppercase text-muted-foreground">
                          Ledger Match
                        </p>
                        <p className="text-xs font-mono font-semibold text-foreground mt-0.5">
                          FIFO Exact
                        </p>
                      </div>
                      <div className="rounded-md bg-sunken/70 p-2.5">
                        <p className="text-[10px] font-mono uppercase text-muted-foreground">
                          Auth Layer
                        </p>
                        <p className="text-xs font-mono font-semibold text-foreground mt-0.5">
                          2FA + TOTP
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Capabilities Grid */}
        <section className="mx-auto max-w-6xl px-4 sm:px-6 py-14 sm:py-16">
          <div className="max-w-2xl mb-10">
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight">
              Built for Disciplined Automated Execution
            </h2>
            <p className="text-sm sm:text-base text-muted-foreground mt-2">
              Every module is engineered around position sizing, automated stop-loss
              placement, and transparent post-trade accounting.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-5">
            {CAPABILITIES.map((cap) => {
              const Icon = cap.icon;
              return (
                <article
                  key={cap.title}
                  className="rounded-xl border border-border bg-card p-5 flex flex-col gap-3 shadow-xs"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
                      <Icon className="h-4.5 w-4.5" />
                    </div>
                    <span className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
                      {cap.tag}
                    </span>
                  </div>
                  <h3 className="text-base font-semibold text-foreground">{cap.title}</h3>
                  <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed">
                    {cap.description}
                  </p>
                </article>
              );
            })}
          </div>
        </section>
      </main>

      {/* Compliance Footer */}
      <footer className="border-t border-border bg-sunken/40">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 py-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-muted-foreground">
          <div className="space-y-1 max-w-2xl">
            <p className="font-medium text-foreground/90">
              Tradeio.site — Automated Execution Software (Non-Advisory)
            </p>
            <p>
              Algorithmic trading involves substantial risk of capital loss. Past
              telemetry or illustrative previews do not guarantee future performance.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4 shrink-0">
            <Link href="/login" className="hover:text-foreground transition-colors">
              Sign In
            </Link>
            <Link href="/register" className="hover:text-foreground transition-colors">
              Register
            </Link>
            <Link href="/policies" className="hover:text-foreground transition-colors">
              Terms &amp; Policies
            </Link>
            <Link
              href="/policies#no-guaranteed-returns"
              className="hover:text-foreground transition-colors"
            >
              Risk Disclosure
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
