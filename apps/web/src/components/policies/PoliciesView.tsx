"use client";

import Link from "next/link";
import { ShieldAlert, FileText, CreditCard, Lock, ArrowLeft, AlertTriangle, CheckCircle2 } from "lucide-react";

export function PoliciesView() {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border bg-card/80 backdrop-blur sticky top-0 z-20">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Link
              href="/login"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground transition-colors"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to Login
            </Link>
            <span className="text-border">|</span>
            <span className="text-sm font-semibold tracking-tight">
              Tradeio<span className="text-muted-foreground font-normal">.site</span> Policies
            </span>
          </div>
          <nav className="hidden sm:flex items-center gap-4 text-xs font-medium text-muted-foreground">
            <a href="#no-guaranteed-returns" className="hover:text-foreground">No Guaranteed Returns</a>
            <a href="#terms" className="hover:text-foreground">Terms of Service</a>
            <a href="#refund" className="hover:text-foreground">Subscription &amp; Refund</a>
            <a href="#privacy" className="hover:text-foreground">Broker Privacy</a>
          </nav>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-8">
        <div className="space-y-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-warn-subtle text-warn border border-warn/40">
            <ShieldAlert className="h-3.5 w-3.5" />
            Mandatory Compliance &amp; Software Disclosures
          </span>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">
            Risk Disclosure, No Guaranteed Returns &amp; Subscription Policies
          </h1>
          <p className="text-sm text-muted-foreground">
            Effective Date: December 2026 &middot; Applies to all Tradeio software users, trial accounts, and monthly strategy subscribers.
          </p>
        </div>

        {/* 1. No Guaranteed Returns */}
        <section
          id="no-guaranteed-returns"
          className="rounded-xl border-2 border-warn/60 bg-card p-6 space-y-4 shadow-sm"
        >
          <div className="flex items-start gap-3">
            <div className="p-2.5 rounded-lg bg-warn-subtle text-warn border border-warn/40 shrink-0">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-semibold text-foreground">
                1. No Guaranteed Returns Policy &amp; SEBI F&amp;O Risk Disclosure
              </h2>
              <p className="text-xs text-muted-foreground mt-0.5">
                Please read carefully before enabling Live Trading on any strategy.
              </p>
            </div>
          </div>

          <div className="space-y-3 text-sm text-foreground/85 leading-relaxed">
            <p className="font-semibold text-foreground bg-warn-subtle/60 border border-warn/40 rounded-lg px-4 py-3">
              IMPORTANT NOTICE: Tradeio does NOT offer guaranteed returns, fixed monthly income, profit assurances, or capital protection. Algorithmic trading in equity cash, futures, and options (F&amp;O) carries substantial risk of capital loss, including losing streaks and drawdown periods.
            </p>
            <ul className="space-y-2 list-disc pl-5 text-[13.5px]">
              <li>
                <strong>Official SEBI F&amp;O Study:</strong> According to SEBI&apos;s published study on individual traders in Equity F&amp;O, approximately <strong>9 out of 10 individual traders (~93%) incurred net losses</strong>, and loss makers incurred an additional ~28% of net losses as brokerage, STT, exchange fees, and statutory charges.
              </li>
              <li>
                <strong>Backtests Are Not Guarantees:</strong> Historical backtests, 2-year simulations, Black-76 option pricing replays, and paper-trading results reflect historical rules under modeled assumptions and <strong>do not guarantee future profitability</strong>. Slippage, sudden gap moves, illiquid option spreads, exchange halts, or broker latency can cause live fills to differ from simulated results.
              </li>
              <li>
                <strong>Software Execution Tool Only:</strong> Tradeio is an automated software execution and scanner workspace. We are <strong>not</strong> a SEBI-registered Investment Adviser (RIA), Research Analyst (RA), or Portfolio Management Service (PMS). We do not take custody of your funds, nor do we execute profit-sharing arrangements.
              </li>
              <li>
                <strong>Client Control &amp; Responsibility:</strong> You decide which strategy to enable, whether to run in Paper or Live mode, your rupee stop-loss (<code>stopLossRs</code>), daily max loss, and order caps, and you can stop strategies or trigger the <strong>RMS Kill Switch</strong> / <strong>Square Off</strong> at any time.
              </li>
            </ul>
          </div>
        </section>

        {/* 2. Terms of Service */}
        <section id="terms" className="rounded-xl border border-border bg-card p-6 space-y-4">
          <div className="flex items-center gap-2.5">
            <FileText className="h-5 w-5 text-primary" />
            <h2 className="text-lg font-semibold">2. Terms of Software Service &amp; Static IP Requirements</h2>
          </div>
          <div className="space-y-2.5 text-[13.5px] text-foreground/80 leading-relaxed">
            <p>
              <strong>2.1 Client Broker Account &amp; API Credentials:</strong> You connect your own Zerodha Kite Connect App (<code>api_key</code> and <code>api_secret</code>). Zerodha levies its own Kite Connect API subscription fees separately directly on your broker account/billing.
            </p>
            <p>
              <strong>2.2 Dedicated Static IP Whitelisting:</strong> Under exchange and Zerodha Kite Connect rules, each client Kite Connect App must whitelist a unique Static IP (multiple users cannot share one IP). Live plans automatically include a dedicated Static IP proxy provisioned for your account, or you may supply your own proxy/relay endpoint. Enter only your assigned IP from the Brokers or Plan page into <code>developers.kite.trade</code>.
            </p>
            <p>
              <strong>2.3 Daily Broker Login:</strong> Zerodha invalidates Kite access tokens daily (~06:00 AM IST). You are responsible for completing your morning 2FA OAuth login via the Brokers page before 09:15 IST on days you intend to trade live.
            </p>
            <p>
              <strong>2.4 No Liability for Market or API Outages:</strong> While Tradeio includes multi-layer safety nets (server-side SL-M orders, tick watchdogs, EOD 15:05 IST square-off, and RMS daily loss caps), Tradeio is not liable for trading losses resulting from market gaps, exchange outages, Kite API throttling/downtime, or user-configured risk settings. Always monitor your broker terminal during live sessions.
            </p>
          </div>
        </section>

        {/* 3. Subscription & Refund Policy */}
        <section id="refund" className="rounded-xl border border-border bg-card p-6 space-y-4">
          <div className="flex items-center gap-2.5">
            <CreditCard className="h-5 w-5 text-primary" />
            <h2 className="text-lg font-semibold">3. Subscription Billing, Access Gating &amp; Refund Policy</h2>
          </div>
          <div className="space-y-2.5 text-[13.5px] text-foreground/80 leading-relaxed">
            <p>
              <strong>3.1 Software Access Plans &amp; Billing Cycles:</strong> Available in Monthly, Quarterly, and Annual billing in INR starting at ₹1,500/month (no free trial or paper-only tier, as Zerodha Kite Connect API and Dedicated Static IP are required). Live plans include a Dedicated Static IP proxy at no extra fee (Single Strategy Live ₹1,500/mo · ₹4,099/qtr · ₹14,999/yr; Pro Multi-Strategy ₹2,499/mo · ₹6,799/qtr · ₹23,999/yr; Elite Scale ₹3,999/mo · ₹10,799/qtr · ₹38,399/yr). Fees are independent of trading profit or loss.
            </p>
            <p>
              <strong>3.2 Expiry Safety Guarantee:</strong> If your monthly subscription expires while a trade is open, the system blocks <em>new</em> automated entries and strategy starts, while keeping manual Square-Off, Stop, and risk-management exits available so open positions are never stranded.
            </p>
            <p>
              <strong>3.3 Cancellation &amp; Refunds:</strong> You may cancel renewal before your next billing cycle. Once a monthly plan is activated and server execution access is provisioned, partial-month refunds are not issued based on market outcomes or trading P&amp;L. Duplicate payments or technical provisioning errors are refunded within 5–7 business days.
            </p>
          </div>
        </section>

        {/* 4. Privacy & Security */}
        <section id="privacy" className="rounded-xl border border-border bg-card p-6 space-y-4">
          <div className="flex items-center gap-2.5">
            <Lock className="h-5 w-5 text-primary" />
            <h2 className="text-lg font-semibold">4. Broker Security, API Key Encryption &amp; Privacy</h2>
          </div>
          <div className="space-y-2.5 text-[13.5px] text-foreground/80 leading-relaxed">
            <p>
              Your broker API keys and secrets are stored encrypted at rest and never exposed in plain text after initial connection. Tradeio only requests order-routing and market-data permissions via Kite Connect and has zero access to bank withdrawals or fund transfers.
            </p>
            <div className="pt-2 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5 text-profit font-medium">
                <CheckCircle2 className="h-3.5 w-3.5" /> Encrypted API Secrets
              </span>
              <span>&middot;</span>
              <span>Zero Fund-Withdrawal Access</span>
              <span>&middot;</span>
              <span>Client-Controlled Kill Switch</span>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
