"use client";

import { ReactNode } from "react";
import Link from "next/link";
import { Zap } from "lucide-react";
import { ThemeToggle } from "@/components/theme-toggle";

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
}: AuthLayoutProps) {
  return (
    <main className="relative flex min-h-dvh flex-col items-center justify-center bg-background px-5 py-20 font-sans text-foreground selection:bg-primary selection:text-primary-foreground">
      <div className="absolute right-5 top-5">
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
