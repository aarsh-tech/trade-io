"use client";

import { ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, Shield, Zap } from "lucide-react";
import { ThemeToggle } from "@/components/theme-toggle";
import { AuthTerminalShowcase } from "@/components/auth/AuthTerminalShowcase";

interface AuthLayoutProps {
  children: ReactNode;
  title?: string;
  subtitle?: string | ReactNode;
  footerLink?: { text: string; actionText: string; href: string };
  showLeftPanel?: boolean;
}

export function AuthLayout({
  children,
  title,
  subtitle,
  footerLink,
  showLeftPanel = false,
}: AuthLayoutProps) {
  if (!showLeftPanel) {
    return (
      <main className="relative flex min-h-dvh flex-col items-center justify-center bg-background px-5 py-20 font-sans text-foreground selection:bg-primary selection:text-primary-foreground">
        <div className="absolute inset-x-5 top-5 flex items-center justify-between">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
            Overview
          </Link>
          <ThemeToggle />
        </div>
        <div className="w-full max-w-[440px] rounded-2xl border border-border bg-card p-6 shadow-sm sm:p-10">
          <div className="mb-9">
            <Link
              href="/"
              className="inline-flex items-center gap-3 rounded-md"
              aria-label="Tradeio home"
            >
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary">
                <Zap
                  className="h-5 w-5 text-primary-foreground"
                  strokeWidth={2.5}
                  aria-hidden
                />
              </span>
              <span className="text-xl font-semibold tracking-tight">
                Tradeio
                <span className="font-normal text-muted-foreground">.site</span>
              </span>
            </Link>
          </div>
          {title && (
            <div className="mb-7">
              <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
              {subtitle && (
                <div className="mt-2 text-sm leading-relaxed text-muted-foreground">
                  {subtitle}
                </div>
              )}
            </div>
          )}
          {children}
        </div>
        <div className="mt-6 w-full max-w-[440px] space-y-4 text-center">
          {footerLink && (
            <p className="text-sm text-muted-foreground">
              {footerLink.text}{" "}
              <Link
                href={footerLink.href}
                className="font-medium text-primary underline-offset-4 hover:underline"
              >
                {footerLink.actionText}
              </Link>
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            Private algorithmic trading workspace &middot;{" "}
            <Link href="/policies#no-guaranteed-returns" className="underline hover:text-foreground">
              No Guaranteed Returns &amp; Risk Policy
            </Link>
          </p>
        </div>
      </main>
    );
  }

  return (
    <div className="min-h-dvh w-full bg-background font-sans text-foreground selection:bg-primary selection:text-primary-foreground lg:grid lg:h-dvh lg:grid-cols-12 lg:overflow-hidden">
      {/* ── Left Institutional Terminal Showcase (Desktop >= lg) ── */}
      <aside className="relative hidden lg:col-span-7 lg:flex lg:min-h-0 lg:flex-col lg:justify-between lg:overflow-y-auto overflow-x-hidden border-r border-border bg-sunken/70 dark:bg-card/30 px-8 py-5 xl:px-12 xl:py-7">
        {/* Subtle terminal coordinate grid & radial ambient lights */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-[0.45] dark:opacity-[0.25]"
          style={{
            backgroundImage:
              "linear-gradient(to right, hsl(var(--border)) 1px, transparent 1px), linear-gradient(to bottom, hsl(var(--border)) 1px, transparent 1px)",
            backgroundSize: "44px 44px",
          }}
        />
        <div
          aria-hidden
          className="pointer-events-none absolute -top-32 right-0 h-96 w-96 rounded-full bg-primary/15 blur-3xl"
        />
        <div
          aria-hidden
          className="pointer-events-none absolute -bottom-32 -left-16 h-80 w-80 rounded-full bg-profit/10 blur-3xl"
        />

        {/* Brand Header */}
        <div className="relative z-10 flex items-center justify-between gap-4">
          <Link
            href="/"
            className="inline-flex items-center gap-3 rounded-md group"
            aria-label="Tradeio overview"
          >
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary shadow-sm transition-transform group-hover:scale-[1.03]">
              <Zap
                className="h-5 w-5 text-primary-foreground"
                strokeWidth={2.5}
                aria-hidden
              />
            </span>
            <div>
              <span className="text-xl font-semibold tracking-tight block leading-none">
                Tradeio<span className="font-normal text-muted-foreground">.site</span>
              </span>
              <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                Execution Terminal
              </span>
            </div>
          </Link>

          <div className="inline-flex items-center gap-2 rounded-full border border-border bg-card/85 px-3 py-1.5 text-[11px] font-mono font-medium text-muted-foreground backdrop-blur-xs">
            <span className="h-1.5 w-1.5 rounded-full bg-profit" aria-hidden />
            NSE · BSE · ZERODHA KITE
          </div>
        </div>

        {/* Center Hero + Interactive Engine Preview */}
        <div className="relative z-10 my-auto py-3 xl:py-5 max-w-2xl space-y-4 xl:space-y-5">
          <div className="space-y-2">
            <h2 className="text-2xl xl:text-3xl font-semibold tracking-tight leading-[1.15] text-foreground">
              Systematic Execution.{" "}
              <span className="text-primary">Full Cost &amp; Risk Precision.</span>
            </h2>
            <p className="text-xs xl:text-sm leading-relaxed text-muted-foreground max-w-xl">
              Automated intraday equity and index strategies with live scanner triggers,
              server-side stop-loss protection, RMS daily loss halts, and exact FIFO net P&amp;L accounting.
            </p>
          </div>

          <AuthTerminalShowcase />
        </div>

        {/* Bottom Compliance Footer */}
        <div className="relative z-10 flex items-center justify-between gap-4 border-t border-border/70 pt-3.5 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <Shield className="h-3.5 w-3.5 text-primary" aria-hidden />
            Non-custodial broker API &middot; Zero withdrawal rights
          </span>
          <div className="flex items-center gap-4">
            <Link href="/policies#terms" className="hover:text-foreground transition-colors">
              Terms
            </Link>
            <Link href="/policies#privacy" className="hover:text-foreground transition-colors">
              Privacy
            </Link>
            <Link href="/policies#no-guaranteed-returns" className="hover:text-foreground transition-colors">
              Risk Policy
            </Link>
          </div>
        </div>
      </aside>

      {/* ── Right Auth Studio ── */}
      <main className="relative flex min-h-dvh flex-col justify-between px-5 py-5 sm:px-8 sm:py-6 lg:col-span-5 lg:min-h-0 lg:h-full lg:overflow-y-auto lg:px-10 lg:py-6 xl:px-14 xl:py-7">
        {/* Top Utility Row */}
        <div className="flex items-center justify-between gap-3">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
            Platform Overview
          </Link>
          <div className="flex items-center gap-3">
            <Link
              href="/policies#no-guaranteed-returns"
              className="hidden sm:inline text-xs text-muted-foreground hover:text-foreground transition-colors"
            >
              Risk Disclosure
            </Link>
            <ThemeToggle />
          </div>
        </div>

        {/* Centered Form Card */}
        <div className="mx-auto my-4 lg:my-auto w-full max-w-[420px]">
          <div className="rounded-2xl border border-border bg-card p-6 shadow-sm sm:p-7 lg:border-border/80 lg:shadow-md">
            {/* Mobile Brand Header (Desktop shows left column brand) */}
            <div className="mb-7 lg:hidden">
              <Link
                href="/"
                className="inline-flex items-center gap-3 rounded-md"
                aria-label="Tradeio home"
              >
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary">
                  <Zap
                    className="h-5 w-5 text-primary-foreground"
                    strokeWidth={2.5}
                    aria-hidden
                  />
                </span>
                <span className="text-xl font-semibold tracking-tight">
                  Tradeio
                  <span className="font-normal text-muted-foreground">.site</span>
                </span>
              </Link>
            </div>

            {title && (
              <div className="mb-6">
                <div className="hidden lg:inline-flex items-center gap-1.5 rounded-md bg-primary/10 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-primary mb-3">
                  Terminal Sign In
                </div>
                <h1 className="text-2xl font-semibold tracking-tight text-foreground">{title}</h1>
                {subtitle && (
                  <div className="mt-1.5 text-sm leading-relaxed text-muted-foreground">
                    {subtitle}
                  </div>
                )}
              </div>
            )}

            {children}
          </div>

          {footerLink && (
            <p className="mt-5 text-center text-sm text-muted-foreground">
              {footerLink.text}{" "}
              <Link
                href={footerLink.href}
                className="font-medium text-primary underline-offset-4 hover:underline"
              >
                {footerLink.actionText}
              </Link>
            </p>
          )}
        </div>

        {/* Bottom Note */}
        <p className="text-center text-[11px] leading-relaxed text-muted-foreground">
          Trading in equity &amp; F&amp;O carries market risk &middot;{" "}
          <Link href="/policies#no-guaranteed-returns" className="underline hover:text-foreground">
            Read SEBI F&amp;O Risk Policy
          </Link>
        </p>
      </main>
    </div>
  );
}
