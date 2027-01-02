"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { subscriptionApi } from "@/lib/api";
import { useAuthStore, type UserEntitlement } from "@/store";
import { openRiskDisclosure } from "@/components/shared/risk-disclosure-modal";
import {
  CheckCircle2,
  Copy,
  Check,
  Crown,
  ShieldAlert,
  Server,
  Sparkles,
  Lock,
  ExternalLink,
  AlertTriangle,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

interface PlanItem {
  plan: string;
  name: string;
  tagline: string;
  priceMonthlyInr: number;
  maxLiveStrategies: number;
  allowLiveTrading: boolean;
  allowScanners: boolean;
  features: string[];
  highlighted?: boolean;
}

const STRATEGY_LABELS: Record<string, string> = {
  BREAKOUT_15MIN: "15-Min Breakout",
  EMA_VWAP_CROSSOVER: "Intraday Stock Picker",
  STOCKS_IN_PLAY: "Stocks-in-Play (Fade / ORB)",
  NIFTY_OPTIONS_SCALPER: "Index Option Chain Scalper",
  STOCK_IRON_CONDOR: "Stock Iron Condor",
};

export default function SubscriptionPage() {
  const { user, updateUser } = useAuthStore();
  const [loading, setLoading] = useState(true);
  const [entitlement, setEntitlement] = useState<UserEntitlement | null>(user?.entitlement ?? null);
  const [usage, setUsage] = useState<{ liveStrategiesUsed: number; totalStrategiesCount: number }>({
    liveStrategiesUsed: 0,
    totalStrategiesCount: 0,
  });
  const [serverStaticIp, setServerStaticIp] = useState("15.135.45.92");
  const [plans, setPlans] = useState<PlanItem[]>([]);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    subscriptionApi
      .me()
      .then((res) => {
        const d = res.data?.data;
        if (!d) return;
        setEntitlement(d.entitlement);
        setUsage(d.usage ?? { liveStrategiesUsed: 0, totalStrategiesCount: 0 });
        if (d.serverStaticIp) setServerStaticIp(d.serverStaticIp);
        if (Array.isArray(d.plans)) setPlans(d.plans);
        if (d.entitlement) updateUser({ entitlement: d.entitlement });
      })
      .catch(() => {
        toast.error("Could not load subscription details");
      })
      .finally(() => setLoading(false));
  }, [updateUser]);

  function copyValue(value: string, key: string) {
    navigator.clipboard.writeText(value);
    setCopiedKey(key);
    toast.success("Copied to clipboard");
    setTimeout(() => setCopiedKey(null), 2000);
  }

  const callbackUrl =
    typeof window !== "undefined" ? `${window.location.origin}/brokers/callback` : "https://tradeio.site/brokers/callback";

  return (
    <div className="space-y-6 max-w-6xl mx-auto animate-[fade-up_0.4s_ease_both]">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-semibold tracking-tight text-foreground">
            Plan, Strategy Access &amp; Static IP Setup
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Active software entitlement, transparent monthly pricing, and Zerodha Kite Connect static IP configuration.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={openRiskDisclosure} className="gap-1.5">
            <ShieldAlert className="h-3.5 w-3.5 text-warn" />
            SEBI Risk Popup
          </Button>
          <Button variant="outline" size="sm" asChild className="gap-1.5">
            <Link href="/policies">
              Full Policy &amp; Terms
              <ExternalLink className="h-3.5 w-3.5" />
            </Link>
          </Button>
        </div>
      </div>

      {/* Current Entitlement Summary */}
      <Card className={cn("border", entitlement?.isOwnerBypass || entitlement?.plan === "UNLIMITED" ? "border-primary/50 bg-brand-subtle/20" : "border-border")}>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-lg bg-primary/15 text-primary border border-primary/30">
                <Crown className="h-5 w-5" />
              </div>
              <div>
                <CardTitle className="text-base flex items-center gap-2">
                  <span>{loading ? "Loading plan..." : entitlement?.planName || "Free Trial"}</span>
                  {entitlement?.isOwnerBypass && (
                    <Badge variant="running" dot>Owner Full Access</Badge>
                  )}
                  {!entitlement?.isOwnerBypass && entitlement && (
                    <Badge variant={entitlement.isActive ? "running" : "secondary"}>
                      {entitlement.status}
                    </Badge>
                  )}
                </CardTitle>
                <CardDescription className="text-xs mt-0.5">
                  {entitlement?.isOwnerBypass || entitlement?.plan === "UNLIMITED"
                    ? "All strategies, live automated execution slots, and real-time scanners are permanently unlocked for your account."
                    : entitlement?.expiresAt
                      ? `Valid until ${new Date(entitlement.expiresAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })} (${entitlement.daysRemaining ?? 0} days remaining)`
                      : "No fixed expiry date configured."}
                </CardDescription>
              </div>
            </div>

            {user?.role === "ADMIN" && (
              <Button size="sm" variant="outline" asChild>
                <Link href="/admin/users">Manage Client Subscriptions</Link>
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {[1, 2, 3].map((i) => (
                <div key={i} className="rounded-lg border border-border bg-card p-3 space-y-2">
                  <Skeleton className="h-3.5 w-28" />
                  <Skeleton className="h-5 w-24" />
                  <Skeleton className="h-3 w-40" />
                </div>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="rounded-lg border border-border bg-card p-3">
                <p className="text-muted-foreground font-medium">Live Execution Slots</p>
                <p className="text-base font-semibold mt-1 tabular-nums">
                  {entitlement?.maxLiveStrategies === -1
                    ? `${usage.liveStrategiesUsed} / Unlimited`
                    : `${usage.liveStrategiesUsed} / ${entitlement?.maxLiveStrategies ?? 0}`}
                </p>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  {entitlement?.allowLiveTrading ? "Live broker orders enabled" : "Paper trading mode only"}
                </p>
              </div>

              <div className="rounded-lg border border-border bg-card p-3">
                <p className="text-muted-foreground font-medium">Allowed Live Strategies</p>
                <p className="text-sm font-semibold mt-1 leading-snug">
                  {entitlement?.isOwnerBypass || entitlement?.plan === "UNLIMITED" || !entitlement?.allowedStrategies?.length
                    ? "All Supported Strategies"
                    : entitlement.allowedStrategies.map((s) => STRATEGY_LABELS[s] || s).join(", ")}
                </p>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Paper trading remains enabled for testing
                </p>
              </div>

              <div className="rounded-lg border border-border bg-card p-3">
                <p className="text-muted-foreground font-medium">Market Scanners &amp; Radar</p>
                <p className="text-base font-semibold mt-1">
                  {entitlement?.allowScanners ? "Unlocked" : "Locked on Current Plan"}
                </p>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  OHL, In-Play Radar, OI Build-up, Order Blocks, Swing VCP
                </p>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Static IP Guide Card */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <div className="flex items-center gap-2">
            <Server className="h-4 w-4 text-primary" />
            <CardTitle className="text-base">Zerodha Kite Connect — Static IP Setup (1-IP Rule Explained)</CardTitle>
          </div>
          <CardDescription className="text-xs">
            Zerodha restricts each Kite Connect App to 1 Primary Static IP. Multiple users can all whitelist our cloud server IP on their own Kite Connect App — clients do NOT need a home static IP.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="rounded-lg border border-border bg-muted/30 p-3 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Server Static IP (Whitelist in Kite App)
                </p>
                <p className="font-mono text-sm font-semibold text-foreground mt-0.5">{serverStaticIp}</p>
              </div>
              <Button type="button" size="sm" variant="outline" onClick={() => copyValue(serverStaticIp, "ip")} className="shrink-0 gap-1.5">
                {copiedKey === "ip" ? <Check className="h-3.5 w-3.5 text-profit" /> : <Copy className="h-3.5 w-3.5" />}
                Copy IP
              </Button>
            </div>

            <div className="rounded-lg border border-border bg-muted/30 p-3 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Kite Redirect / Callback URL
                </p>
                <p className="font-mono text-xs sm:text-sm font-semibold text-foreground truncate mt-0.5">{callbackUrl}</p>
              </div>
              <Button type="button" size="sm" variant="outline" onClick={() => copyValue(callbackUrl, "cb")} className="shrink-0 gap-1.5">
                {copiedKey === "cb" ? <Check className="h-3.5 w-3.5 text-profit" /> : <Copy className="h-3.5 w-3.5" />}
                Copy URL
              </Button>
            </div>
          </div>

          <ol className="text-xs text-muted-foreground space-y-1.5 list-decimal pl-5">
            <li>Client opens <strong>developers.kite.trade</strong> under their own Zerodha account and creates a Kite Connect App.</li>
            <li>Paste <strong>{serverStaticIp}</strong> into the app&apos;s <strong>Primary Static IP</strong> field and set the Redirect URL above.</li>
            <li>Connect the resulting <code>API Key</code> and <code>API Secret</code> on the <Link href="/brokers" className="text-primary underline">Brokers</Link> page, then click <strong>Renew / Login Zerodha</strong> each trading morning before 09:15 IST.</li>
          </ol>
        </CardContent>
      </Card>

      {/* Subscription Plan Catalog */}
      <div>
        <div className="mb-3">
          <h2 className="text-base font-semibold text-foreground">Monthly Subscription Plans</h2>
          <p className="text-xs text-muted-foreground">
            Transparent monthly software pricing in INR. Zerodha Kite Connect API fees (paid directly to Zerodha) and exchange/statutory charges are separate.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">
          {loading ? (
            [1, 2, 3, 4, 5].map((i) => (
              <Card key={i} className="border-border">
                <CardHeader className="pb-3 space-y-2">
                  <Skeleton className="h-4 w-28" />
                  <Skeleton className="h-7 w-20" />
                  <Skeleton className="h-8 w-full" />
                </CardHeader>
                <CardContent className="space-y-2.5">
                  <Skeleton className="h-3.5 w-full" />
                  <Skeleton className="h-3.5 w-5/6" />
                  <Skeleton className="h-3.5 w-4/5" />
                  <Separator className="my-2" />
                  <Skeleton className="h-4 w-24" />
                </CardContent>
              </Card>
            ))
          ) : plans.map((p) => {
            const isCurrent = entitlement?.plan === p.plan;
            return (
              <Card
                key={p.plan}
                className={cn(
                  "flex flex-col justify-between border transition-all",
                  p.highlighted ? "border-primary shadow-sm" : "border-border",
                  isCurrent && "ring-2 ring-primary/40"
                )}
              >
                <CardHeader className="pb-3">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-sm font-semibold text-foreground">{p.name}</span>
                    {p.highlighted && (
                      <Badge variant="running" className="text-[10px]">
                        <Sparkles className="h-2.5 w-2.5 mr-1" /> Popular
                      </Badge>
                    )}
                  </div>
                  <div className="pt-1">
                    <span className="text-2xl font-semibold tracking-tight">
                      {p.priceMonthlyInr === 0 ? "Free" : `₹${p.priceMonthlyInr}`}
                    </span>
                    {p.priceMonthlyInr > 0 && (
                      <span className="text-xs text-muted-foreground"> / month</span>
                    )}
                  </div>
                  <CardDescription className="text-xs leading-relaxed pt-1">{p.tagline}</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4 flex-1 flex flex-col justify-between">
                  <ul className="space-y-2 text-xs text-foreground/80">
                    {p.features.map((feat) => (
                      <li key={feat} className="flex items-start gap-2">
                        {p.allowLiveTrading || !feat.toLowerCase().includes("zero live") ? (
                          <CheckCircle2 className="h-3.5 w-3.5 text-profit shrink-0 mt-0.5" />
                        ) : (
                          <Lock className="h-3.5 w-3.5 text-muted-foreground shrink-0 mt-0.5" />
                        )}
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                  <div className="pt-2 border-t border-border/60 flex items-center justify-between gap-2 text-[11px] font-medium">
                    {isCurrent ? (
                      <Badge variant="running" dot>Active Plan</Badge>
                    ) : (
                      <span className="text-muted-foreground">Contact admin to activate</span>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      </div>

      {/* Mandatory No Guaranteed Returns Box */}
      <Card className="border-warn/60 bg-warn-subtle/30">
        <CardContent className="py-4 px-5 flex items-start gap-3">
          <AlertTriangle className="h-5 w-5 text-warn shrink-0 mt-0.5" />
          <div className="text-xs text-foreground/85 space-y-1 leading-relaxed">
            <p className="font-semibold text-foreground">
              No Guaranteed Returns Policy &amp; SEBI Derivatives Disclosure
            </p>
            <p>
              Subscription fees pay strictly for automated execution software access, scanners, and cloud infrastructure. Backtests do not guarantee future profits, and 9 out of 10 individual F&amp;O traders incur net losses per SEBI&apos;s published study. Read the complete{" "}
              <Link href="/policies" className="text-primary font-semibold underline">
                No Guaranteed Returns Policy, Terms &amp; Refund Rules
              </Link>
              .
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
