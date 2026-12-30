import type { Metadata } from "next";
import Link from "next/link";
import {
  Activity,
  ArrowRight,
  BarChart3,
  Bot,
  CheckCircle2,
  Clock,
  Cpu,
  Lock,
  Radar,
  ShieldAlert,
  ShieldCheck,
  Zap,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ThemeToggle } from "@/components/theme-toggle";
import { SessionRedirect } from "@/components/home/SessionRedirect";
import { AuthTerminalShowcase } from "@/components/auth/AuthTerminalShowcase";

export const metadata: Metadata = {
  title: "Tradeio.site — Precision Algorithmic Trading Platform for Indian Markets",
  description:
    "Automated NSE & BSE execution terminal powered by Zerodha Kite Connect. Systematic F&O and intraday equity engines, strict stop-loss & kill-switch RMS, live radar, and FIFO net P&L ledger.",
  alternates: {
    canonical: "/",
  },
};

const TRUST_METRICS = [
  { label: "Broker Connectivity", value: "Zerodha Kite Connect", accent: "text-primary" },
  { label: "Order Protection", value: "Server-Side SL-M & Trail", accent: "text-profit" },
  { label: "Risk Override", value: "Instant RMS Kill Switch", accent: "text-loss" },
  { label: "Settlement Audit", value: "Exact FIFO Cost Ledger", accent: "text-foreground" },
];

const WORKFLOW_STEPS = [
  {
    step: "01",
    window: "08:45 – 09:15 IST",
    title: "Session Sync & Pre-Market Scan",
    description:
      "Automated TOTP broker authentication verifies margin, token health, and ranks NSE cash & F&O candidates by 10-session relative volume.",
  },
  {
    step: "02",
    window: "09:15 – 11:00 IST",
    title: "Deterministic Rule Triggers",
    description:
      "Strategy engines monitor live 1m/5m Kite WebSocket ticks and trigger entries strictly when liquidity, VWAP, and regime rules align.",
  },
  {
    step: "03",
    window: "Intraday Live Guard",
    title: "SL-M, R-Locks & Daily Loss Cap",
    description:
      "Every fill immediately arms an exchange stop-loss order, steps up breakeven/profit locks, and freezes new entries if daily loss bounds hit.",
  },
  {
    step: "04",
    window: "15:05 IST & Close",
    title: "MIS Auto-Close & FIFO Ledger",
    description:
      "Intraday positions flatten cleanly before broker square-off windows and reconcile per-fill STT, brokerage, stamp duty, and GST.",
  },
];

const CAPABILITIES = [
  {
    icon: Bot,
    tag: "Execution",
    title: "Modular Strategy Engines",
    description:
      "Run Paper or Live instances for In-Play Fade, 15m F&O Breakout, and EMA-VWAP systems with strict owner-tagged order isolation.",
  },
  {
    icon: Cpu,
    tag: "Infrastructure",
    title: "Static-IP & Tick Watchdog",
    description:
      "Whitelisted static-IP execution with automated network retries, ticker disconnect recovery, and stale-candle protection.",
  },
  {
    icon: ShieldAlert,
    tag: "Risk Control",
    title: "Account-Wide Kill Switch",
    description:
      "Enforce max rupee loss per trade and per day, cap simultaneous open exposure, or flatten all algo positions in one click.",
  },
  {
    icon: BarChart3,
    tag: "Accounting",
    title: "Contract-Note Exact P&L",
    description:
      "Reconciled gross-to-net trade ledger matching actual Zerodha fills via FIFO with full brokerage, STT, GST, and custom date filters.",
  },
];

const SECURITY_GUARDS = [
  "Non-custodial architecture — broker API keys have zero fund withdrawal permission",
  "AES-256 encrypted broker API credentials, TOTP secrets, and access tokens at rest",
  "Optional account-level 2FA (TOTP) and strict role/permission scoping on every workspace",
  "Clear owner tagging keeps manual broker trades separate from automated engine exits",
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
    <div className="min-h-screen bg-background text-foreground flex flex-col selection:bg-primary selection:text-primary-foreground">
      <SessionRedirect />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />

      {/* Sticky Top Header */}
      <header className="sticky top-0 z-30 border-b border-border/80 bg-background/85 backdrop-blur-md">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <Link href="/" className="flex items-center gap-2.5 group" aria-label="Tradeio home">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-sm transition-transform group-hover:scale-[1.03]">
              <Zap className="h-4.5 w-4.5" strokeWidth={2.5} aria-hidden />
            </span>
            <div className="flex flex-col">
              <span className="text-base font-bold tracking-tight leading-none">
                Tradeio<span className="font-normal text-muted-foreground">.site</span>
              </span>
              <span className="text-[10px] font-mono uppercase tracking-[0.14em] text-muted-foreground mt-0.5">
                NSE &amp; BSE Terminal
              </span>
            </div>
          </Link>

          <nav
            className="hidden md:flex items-center gap-6 text-xs font-medium text-muted-foreground"
            aria-label="Section navigation"
          >
            <a href="#workflow" className="hover:text-foreground transition-colors">
              Execution Flow
            </a>
            <a href="#capabilities" className="hover:text-foreground transition-colors">
              Architecture
            </a>
            <a href="#security" className="hover:text-foreground transition-colors">
              Security &amp; RMS
            </a>
            <Link href="/policies" className="hover:text-foreground transition-colors">
              Policies
            </Link>
          </nav>

          <div className="flex items-center gap-2 sm:gap-2.5">
            <ThemeToggle />
            <Button asChild variant="outline" size="sm" className="hidden sm:inline-flex">
              <Link href="/policies">Compliance</Link>
            </Button>
            <Button asChild size="sm" className="gap-1.5 font-semibold shadow-xs">
              <Link href="/login">
                Open Terminal
                <ArrowRight className="h-3.5 w-3.5" aria-hidden />
              </Link>
            </Button>
          </div>
        </div>
      </header>

      <main className="flex-1">
        {/* Hero Split Section */}
        <section className="relative overflow-hidden border-b border-border/70">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 opacity-[0.45] dark:opacity-[0.28]"
            style={{
              backgroundImage:
                "linear-gradient(to right, hsl(var(--line-subtle)) 1px, transparent 1px), linear-gradient(to bottom, hsl(var(--line-subtle)) 1px, transparent 1px)",
              backgroundSize: "44px 44px",
            }}
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-24 right-0 h-96 w-96 rounded-full bg-primary/15 blur-3xl"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -bottom-24 left-0 h-72 w-72 rounded-full bg-profit/10 blur-3xl"
          />

          <div className="relative mx-auto max-w-6xl px-4 sm:px-6 py-12 sm:py-16 lg:py-20">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-10 items-center">
              {/* Left Copy */}
              <div className="lg:col-span-6 space-y-6">
                <div className="inline-flex items-center gap-2 rounded-full border border-primary/30 bg-primary/10 px-3 py-1 text-[11px] font-mono uppercase tracking-wider text-primary">
                  <span className="h-1.5 w-1.5 rounded-full bg-profit" aria-hidden />
                  Systematic Indian Equities &amp; F&amp;O
                </div>

                <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-foreground leading-[1.1]">
                  Deterministic Algo Execution &amp;{" "}
                  <span className="text-primary">Risk Control</span>
                </h1>

                <p className="text-sm sm:text-base text-muted-foreground max-w-xl leading-relaxed">
                  Tradeio.site connects directly to your Zerodha Kite Connect account to
                  run rule-based strategies with automated server-side stop losses,
                  live scanner telemetry, and reconciled FIFO net P&amp;L accounting.
                </p>

                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <Button asChild size="lg" className="gap-2 font-semibold px-6 shadow-sm">
                    <Link href="/login">
                      Sign In to Terminal
                      <ArrowRight className="h-4 w-4" aria-hidden />
                    </Link>
                  </Button>
                  <Button asChild variant="outline" size="lg" className="gap-2">
                    <Link href="/policies#no-guaranteed-returns">
                      <ShieldCheck className="h-4 w-4 text-primary" aria-hidden />
                      Risk Disclosures
                    </Link>
                  </Button>
                </div>

                <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-2 text-xs text-muted-foreground font-mono">
                  <span className="inline-flex items-center gap-1.5">
                    <Lock className="h-3.5 w-3.5 text-profit" aria-hidden />
                    AES-256 Vault
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Activity className="h-3.5 w-3.5 text-primary" aria-hidden />
                    Kite WebSocket Stream
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Radar className="h-3.5 w-3.5 text-warn" aria-hidden />
                    15:05 IST MIS Guard
                  </span>
                </div>
              </div>

              {/* Right Interactive Engine Architecture Showcase */}
              <div className="lg:col-span-6">
                <AuthTerminalShowcase />
              </div>
            </div>

            {/* Bottom 4-Metric Spec Strip */}
            <div className="mt-10 grid grid-cols-2 lg:grid-cols-4 gap-3 pt-8 border-t border-border/70">
              {TRUST_METRICS.map((item) => (
                <div
                  key={item.label}
                  className="rounded-xl border border-border/80 bg-card/80 px-4 py-3 backdrop-blur-xs"
                >
                  <p className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
                    {item.label}
                  </p>
                  <p className={`mt-1 text-xs sm:text-sm font-semibold ${item.accent}`}>
                    {item.value}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Session Execution Lifecycle */}
        <section id="workflow" className="border-b border-border/60 bg-sunken/35">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 py-14 sm:py-16">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-10">
              <div className="max-w-2xl">
                <span className="inline-flex items-center gap-1.5 text-xs font-mono uppercase tracking-wider text-primary font-semibold">
                  <Clock className="h-3.5 w-3.5" aria-hidden />
                  Market-Hour Lifecycle
                </span>
                <h2 className="mt-2 text-2xl sm:text-3xl font-bold tracking-tight">
                  From Pre-Market Scan to FIFO Close
                </h2>
              </div>
              <p className="text-xs sm:text-sm text-muted-foreground max-w-sm">
                Every session follows strict time-window, risk-limit, and fill-matching rules.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {WORKFLOW_STEPS.map((item) => (
                <article
                  key={item.step}
                  className="rounded-xl border border-border bg-card p-5 flex flex-col gap-3 shadow-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10 font-mono text-xs font-bold text-primary">
                      {item.step}
                    </span>
                    <span className="rounded bg-sunken border border-border px-2 py-0.5 font-mono text-[10px] text-muted-foreground">
                      {item.window}
                    </span>
                  </div>
                  <h3 className="text-sm sm:text-base font-semibold text-foreground">
                    {item.title}
                  </h3>
                  <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed">
                    {item.description}
                  </p>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* Core Platform Capabilities */}
        <section id="capabilities" className="mx-auto max-w-6xl px-4 sm:px-6 py-14 sm:py-16">
          <div className="max-w-2xl mb-10">
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight">
              Built for Disciplined Automated Execution
            </h2>
            <p className="text-sm sm:text-base text-muted-foreground mt-2">
              Every module prioritizes deterministic order placement, capital preservation,
              and transparent post-trade accounting.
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
                      <Icon className="h-4.5 w-4.5" aria-hidden />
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

        {/* Security & Final CTA Band */}
        <section id="security" className="border-t border-border/70 bg-sunken/30">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 py-12 sm:py-16">
            <div className="rounded-2xl border border-border bg-card p-6 sm:p-8 lg:p-10 shadow-sm grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
              <div className="lg:col-span-7 space-y-4">
                <div className="inline-flex items-center gap-2 text-xs font-mono uppercase tracking-wider text-profit font-semibold">
                  <ShieldCheck className="h-4 w-4" aria-hidden />
                  Non-Custodial Broker Architecture
                </div>
                <h2 className="text-2xl sm:text-3xl font-bold tracking-tight">
                  Your Capital Stays in Your Zerodha Account
                </h2>
                <ul className="space-y-2.5 pt-1">
                  {SECURITY_GUARDS.map((point) => (
                    <li
                      key={point}
                      className="flex items-start gap-2.5 text-xs sm:text-sm text-muted-foreground"
                    >
                      <CheckCircle2
                        className="h-4 w-4 text-profit shrink-0 mt-0.5"
                        aria-hidden
                      />
                      <span>{point}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="lg:col-span-5 rounded-xl border border-border bg-sunken/70 p-6 space-y-4">
                <h3 className="text-lg font-semibold text-foreground">
                  Ready to monitor or configure your engines?
                </h3>
                <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed">
                  Tradeio.site operates as an invite-only private execution terminal.
                  Sign in with your provisioned credentials and optional TOTP 2FA.
                </p>
                <div className="flex flex-col sm:flex-row lg:flex-col gap-2.5 pt-1">
                  <Button asChild size="lg" className="w-full gap-2 font-semibold">
                    <Link href="/login">
                      Launch Trading Terminal
                      <ArrowRight className="h-4 w-4" aria-hidden />
                    </Link>
                  </Button>
                  <Button asChild variant="outline" size="lg" className="w-full">
                    <Link href="/policies">Review Terms &amp; SEBI Risk Policy</Link>
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Compliance Footer */}
      <footer className="border-t border-border bg-background">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 py-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-muted-foreground">
          <div className="space-y-1 max-w-2xl">
            <p className="font-medium text-foreground/90">
              Tradeio.site — Automated Execution Software (Non-Advisory)
            </p>
            <p>
              Algorithmic trading involves substantial risk of capital loss. Illustrative
              previews depict system architecture and do not represent guaranteed returns.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-4 shrink-0">
            <Link href="/login" className="hover:text-foreground transition-colors">
              Sign In
            </Link>
            <Link href="/register" className="hover:text-foreground transition-colors">
              Account Access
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
