"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
  CardFooter,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { subscriptionApi } from "@/lib/api";
import { useAuthStore, type BillingCycle, type UserEntitlement } from "@/store";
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
  Globe,
  ShieldCheck,
  ArrowUpRight,
  Clock,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

interface PlanItem {
  plan: string;
  name: string;
  tagline: string;
  priceMonthlyInr: number;
  priceQuarterlyInr: number;
  priceAnnualInr: number;
  includesStaticIp: boolean;
  staticIpNote: string;
  maxLiveStrategies: number;
  allowLiveTrading: boolean;
  allowScanners: boolean;
  allowAllStrategies: boolean;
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

const CYCLE_META: Record<
  BillingCycle,
  { label: string; shortUnit: string; months: number; badge?: string; desc: string }
> = {
  MONTHLY: {
    label: "Monthly",
    shortUnit: "/ month",
    months: 1,
    desc: "30-day rolling access",
  },
  QUARTERLY: {
    label: "Quarterly",
    shortUnit: "/ quarter",
    months: 3,
    badge: "Save up to 10%",
    desc: "90-day billing · fits Kite weekly IP rule",
  },
  ANNUAL: {
    label: "Annual",
    shortUnit: "/ year",
    months: 12,
    badge: "Best Value · Save up to 20%",
    desc: "365-day lock · lowest monthly cost",
  },
};

function formatInr(amount: number) {
  return `₹${amount.toLocaleString("en-IN")}`;
}

export default function SubscriptionPage() {
  const { user, updateUser } = useAuthStore();
  const [loading, setLoading] = useState(true);
  const [entitlement, setEntitlement] = useState<UserEntitlement | null>(user?.entitlement ?? null);
  const [usage, setUsage] = useState<{ liveStrategiesUsed: number; totalStrategiesCount: number }>({
    liveStrategiesUsed: 0,
    totalStrategiesCount: 0,
  });
  const [effectiveStaticIp, setEffectiveStaticIp] = useState<string | null>(
    user?.entitlement?.staticIp?.effectiveIp ?? null
  );
  const [plans, setPlans] = useState<PlanItem[]>([]);
  const [selectedCycle, setSelectedCycle] = useState<BillingCycle>(
    user?.entitlement?.billingCycle ?? "QUARTERLY"
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    subscriptionApi
      .me()
      .then((res) => {
        const d = res.data?.data;
        if (!d) return;
        setEntitlement(d.entitlement);
        setUsage(d.usage ?? { liveStrategiesUsed: 0, totalStrategiesCount: 0 });
        setEffectiveStaticIp(
          d.effectiveStaticIp ?? d.entitlement?.staticIp?.effectiveIp ?? d.serverStaticIp ?? null
        );
        if (d.entitlement?.billingCycle) {
          setSelectedCycle(d.entitlement.billingCycle);
        }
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
    typeof window !== "undefined"
      ? `${window.location.origin}/brokers/callback`
      : "https://tradeio.site/brokers/callback";

  const staticIpState = entitlement?.staticIp;
  const isServerDirect = staticIpState?.mode === "SERVER_DIRECT";
  const hasAssignedIp = Boolean(effectiveStaticIp);

  function getCyclePricing(p: PlanItem, cycle: BillingCycle) {
    const monthly = p.priceMonthlyInr ?? 0;
    const total =
      cycle === "ANNUAL"
        ? p.priceAnnualInr ?? monthly * 12
        : cycle === "QUARTERLY"
          ? p.priceQuarterlyInr ?? monthly * 3
          : monthly;
    const months = CYCLE_META[cycle].months;
    const fullTotal = monthly * months;
    const savings = Math.max(0, fullTotal - total);
    const effectiveMonthly = months > 0 ? Math.round(total / months) : total;
    const discountPct = fullTotal > 0 ? Math.round((savings / fullTotal) * 100) : 0;
    return { total, savings, effectiveMonthly, discountPct };
  }

  return (
    <div className="space-y-6 max-w-7xl mx-auto animate-[fade-up_0.4s_ease_both]">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-lg sm:text-xl font-semibold tracking-tight text-foreground">
              Plans, Pricing &amp; Static IP Setup
            </h1>
            <Badge variant="outline" className="text-[10px] font-medium hidden sm:inline-flex">
              Dedicated Static IP Included
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground mt-0.5">
            Plans start at ₹1,500/month with Dedicated Static IP included — Kite Connect API &amp; Static IP are required for live data and execution (no free trial).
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

      {/* Active Workspace Entitlement Summary */}
      <Card
        className={cn(
          "border overflow-hidden",
          entitlement?.isOwnerBypass || entitlement?.plan === "UNLIMITED"
            ? "border-primary/40 bg-gradient-to-br from-brand-subtle/25 via-card to-card"
            : "border-border"
        )}
      >
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-lg bg-primary/15 text-primary border border-primary/30">
                <Crown className="h-5 w-5" />
              </div>
              <div>
                <CardTitle className="text-base flex flex-wrap items-center gap-2">
                  <span>{loading ? "Loading plan..." : entitlement?.planName || "No Active Plan"}</span>
                  {entitlement?.isOwnerBypass && <Badge variant="running" dot>Owner Full Access</Badge>}
                  {!entitlement?.isOwnerBypass && entitlement && (
                    <Badge variant={entitlement.isActive ? "running" : "secondary"}>
                      {entitlement.status}
                    </Badge>
                  )}
                  {entitlement && !entitlement.isOwnerBypass && entitlement.isActive && (
                    <Badge variant="outline" className="text-[10px] font-medium">
                      {CYCLE_META[entitlement.billingCycle ?? "MONTHLY"]?.label ?? "Monthly"} Billing
                    </Badge>
                  )}
                </CardTitle>
                <CardDescription className="text-xs mt-0.5 flex items-center gap-1.5">
                  <Clock className="h-3 w-3 shrink-0 text-muted-foreground" />
                  {entitlement?.isOwnerBypass || entitlement?.plan === "UNLIMITED"
                    ? "All strategies, live automated execution slots, and real-time scanners are permanently unlocked."
                    : entitlement?.expiresAt
                      ? `Valid until ${new Date(entitlement.expiresAt).toLocaleDateString("en-IN", {
                          day: "2-digit",
                          month: "short",
                          year: "numeric",
                        })} (${entitlement.daysRemaining ?? 0} days remaining)`
                      : "No fixed expiry date configured."}
                </CardDescription>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {entitlement?.allowLiveTrading && (
                <Button size="sm" variant="outline" asChild className="gap-1.5">
                  <Link href="/brokers">
                    Configure Zerodha
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </Link>
                </Button>
              )}
              {user?.role === "ADMIN" && (
                <Button size="sm" asChild>
                  <Link href="/admin/users">Manage Subscriptions</Link>
                </Button>
              )}
            </div>
          </div>
        </CardHeader>

        <CardContent>
          {loading ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="rounded-lg border border-border bg-card p-3 space-y-2">
                  <Skeleton className="h-3.5 w-28" />
                  <Skeleton className="h-5 w-24" />
                  <Skeleton className="h-3 w-40" />
                </div>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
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
                  {entitlement?.isOwnerBypass ||
                  entitlement?.plan === "UNLIMITED" ||
                  entitlement?.allowAllStrategies ||
                  !entitlement?.allowedStrategies?.length
                    ? entitlement?.allowAllStrategies || entitlement?.isOwnerBypass
                      ? "All Supported Strategies"
                      : "None Selected"
                    : entitlement.allowedStrategies.map((s) => STRATEGY_LABELS[s] || s).join(", ")}
                </p>
                <p className="text-[11px] text-muted-foreground mt-0.5">
                  Paper trading remains available for testing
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

              <div className="rounded-lg border border-border bg-card p-3">
                <p className="text-muted-foreground font-medium">Static IP Routing</p>
                <div className="flex items-center gap-1.5 mt-1">
                  {!entitlement?.allowLiveTrading ? (
                    <span className="text-sm font-semibold text-muted-foreground">Not Needed (Paper)</span>
                  ) : staticIpState?.readyForLive ? (
                    <>
                      <ShieldCheck className="h-4 w-4 text-profit shrink-0" />
                      <span className="font-mono text-sm font-semibold text-foreground">
                        {effectiveStaticIp || "Ready"}
                      </span>
                    </>
                  ) : (
                    <span className="text-sm font-semibold text-warn">Pending Assignment</span>
                  )}
                </div>
                <p className="text-[11px] text-muted-foreground mt-0.5 truncate">
                  {!entitlement?.allowLiveTrading
                    ? "Required only on Live broker plans"
                    : isServerDirect
                      ? "Cloud Server Direct IP (Owner)"
                      : staticIpState?.label ||
                        (staticIpState?.readyForLive
                          ? "Dedicated proxy active for Kite orders"
                          : "Whitelist pending — needed before Live start")}
                </p>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Plans & Billing Cycle Pricing Section */}
      <div className="space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 rounded-xl border border-border bg-card p-4 sm:p-5">
          <div className="space-y-1">
            <h2 className="text-base sm:text-lg font-semibold text-foreground">
              Choose Your Billing Cycle &amp; Execution Tier
            </h2>
            <p className="text-xs text-muted-foreground max-w-2xl">
              Every plan <strong className="text-foreground">includes your own Dedicated Static IP proxy</strong> inside the subscription price (₹0 extra IP fee). Because Kite Connect API and a unique Static IP are mandatory, all plans start at ₹1,500/month with Quarterly &amp; Annual discounts up to 20%.
            </p>
          </div>

          <Tabs
            value={selectedCycle}
            onValueChange={(v) => setSelectedCycle(v as BillingCycle)}
            className="w-full lg:w-auto shrink-0"
          >
            <TabsList className="grid w-full lg:w-auto grid-cols-3 h-10 p-1">
              <TabsTrigger value="MONTHLY" className="text-xs px-3 sm:px-4">
                Monthly
              </TabsTrigger>
              <TabsTrigger value="QUARTERLY" className="text-xs px-3 sm:px-4 gap-1.5">
                <span>Quarterly</span>
                <Badge variant="running" className="text-[9px] px-1.5 py-0 hidden sm:inline-flex">
                  -10%
                </Badge>
              </TabsTrigger>
              <TabsTrigger value="ANNUAL" className="text-xs px-3 sm:px-4 gap-1.5">
                <span>Annual</span>
                <Badge variant="running" className="text-[9px] px-1.5 py-0 hidden sm:inline-flex">
                  -20%
                </Badge>
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        {/* Plans Grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {loading ? (
            [1, 2, 3].map((i) => (
              <Card key={i} className="border-border">
                <CardHeader className="pb-3 space-y-2">
                  <Skeleton className="h-4 w-28" />
                  <Skeleton className="h-7 w-24" />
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
          ) : (
            plans.map((p) => {
              const isCurrent = entitlement?.plan === p.plan;
              const { total, savings, effectiveMonthly, discountPct } = getCyclePricing(p, selectedCycle);
              return (
                <Card
                  key={p.plan}
                  className={cn(
                    "flex flex-col justify-between border transition-all relative overflow-hidden",
                    p.highlighted
                      ? "border-primary shadow-md bg-gradient-to-b from-brand-subtle/15 via-card to-card"
                      : "border-border hover:border-border/80",
                    isCurrent && "ring-2 ring-primary/50"
                  )}
                >
                  <CardHeader className="pb-3 space-y-2">
                    <div className="flex items-center justify-between gap-1.5 min-h-[22px]">
                      <span className="text-sm font-semibold text-foreground">{p.name}</span>
                      {p.highlighted && (
                        <Badge variant="running" className="text-[10px] shrink-0">
                          <Sparkles className="h-2.5 w-2.5 mr-1" /> Popular
                        </Badge>
                      )}
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-baseline gap-1">
                        <span className="text-2xl font-bold tracking-tight tabular-nums">
                          {total === 0 ? "Free" : formatInr(total)}
                        </span>
                        {total > 0 && (
                          <span className="text-xs text-muted-foreground">
                            {CYCLE_META[selectedCycle].shortUnit}
                          </span>
                        )}
                      </div>

                      {total > 0 && selectedCycle !== "MONTHLY" ? (
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className="text-muted-foreground font-medium">
                            {formatInr(effectiveMonthly)}/mo equivalent
                          </span>
                          {savings > 0 && (
                            <span className="font-semibold text-profit bg-profit-subtle/80 border border-profit/25 px-1.5 py-px rounded">
                              Save {formatInr(savings)} ({discountPct}%)
                            </span>
                          )}
                        </div>
                      ) : total > 0 ? (
                        <p className="text-[11px] text-muted-foreground">
                          Billed every 30 days
                        </p>
                      ) : (
                        <p className="text-[11px] text-muted-foreground">Evaluation preview</p>
                      )}
                    </div>

                    <div
                      className={cn(
                        "rounded-md border px-2.5 py-1.5 text-[11px] font-medium flex items-center gap-1.5",
                        p.includesStaticIp
                          ? "border-primary/30 bg-brand-subtle/40 text-accent-foreground"
                          : "border-border bg-muted/40 text-muted-foreground"
                      )}
                    >
                      <Globe className="h-3.5 w-3.5 shrink-0" />
                      <span className="leading-tight">
                        {p.includesStaticIp
                          ? "Dedicated Static IP Included"
                          : "No Static IP Required"}
                      </span>
                    </div>

                    <CardDescription className="text-xs leading-relaxed pt-0.5">
                      {p.tagline}
                    </CardDescription>
                  </CardHeader>

                  <CardContent className="flex-1 flex flex-col justify-between pt-0">
                    <ul className="space-y-2 text-xs text-foreground/85">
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
                  </CardContent>

                  <CardFooter className="pt-3 mt-3 border-t border-border/60 flex items-center justify-between gap-2 text-[11px] font-medium">
                    {isCurrent ? (
                      <Badge variant="running" dot>
                        Active Plan
                      </Badge>
                    ) : (
                      <span className="text-muted-foreground">
                        {p.allowLiveTrading
                          ? `${CYCLE_META[selectedCycle].label} · IP Included`
                          : "Contact admin to activate"}
                      </span>
                    )}
                    <span className="font-mono text-[10px] text-muted-foreground">
                      {p.maxLiveStrategies === 0
                        ? "Paper"
                        : `${p.maxLiveStrategies} Live slot${p.maxLiveStrategies === 1 ? "" : "s"}`}
                    </span>
                  </CardFooter>
                </Card>
              );
            })
          )}
        </div>

        {/* Side-by-side Billing Cycle Matrix */}
        {!loading && plans.some((p) => p.priceMonthlyInr > 0) && (
          <Card className="border-border">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-semibold">
                All-Inclusive Pricing Comparison (Software + Dedicated Static IP)
              </CardTitle>
              <CardDescription className="text-xs">
                Zerodha Kite Connect requires 1 unique Static IP per user. Live plans include a dedicated proxy IP at no extra monthly charge; Kite Connect API subscription fees are billed separately by Zerodha.
              </CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Plan Tier</TableHead>
                      <TableHead>Live Slots</TableHead>
                      <TableHead>Dedicated Static IP</TableHead>
                      <TableHead className="text-right">Monthly (30d)</TableHead>
                      <TableHead className="text-right">Quarterly (90d)</TableHead>
                      <TableHead className="text-right">Annual (365d)</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {plans
                      .filter((p) => p.priceMonthlyInr > 0)
                      .map((p) => (
                        <TableRow key={p.plan}>
                          <TableCell className="font-semibold">{p.name}</TableCell>
                          <TableCell>
                            {p.maxLiveStrategies === 0
                              ? "Paper only"
                              : `${p.maxLiveStrategies} strategy slot${p.maxLiveStrategies === 1 ? "" : "s"}`}
                          </TableCell>
                          <TableCell>
                            {p.includesStaticIp ? (
                              <Badge variant="running" className="text-[10px]">Included (₹0 extra)</Badge>
                            ) : (
                              <span className="text-xs text-muted-foreground">Not needed</span>
                            )}
                          </TableCell>
                          <TableCell className="text-right font-mono tabular-nums">
                            {formatInr(p.priceMonthlyInr)}
                          </TableCell>
                          <TableCell className="text-right font-mono tabular-nums">
                            {formatInr(p.priceQuarterlyInr)}
                          </TableCell>
                          <TableCell className="text-right font-mono tabular-nums font-semibold text-profit">
                            {formatInr(p.priceAnnualInr)}
                          </TableCell>
                        </TableRow>
                      ))}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        )}
      </div>

      {/* Personal Static IP Setup Card */}
      <Card className="border-border">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Server className="h-4 w-4 text-primary" />
              <CardTitle className="text-base">
                Your Zerodha Kite Connect — Dedicated Static IP Setup
              </CardTitle>
            </div>
            {staticIpState?.mode && staticIpState.mode !== "NONE" && (
              <Badge variant={staticIpState.readyForLive ? "running" : "secondary"} className="text-[10px]">
                {staticIpState.mode === "SERVER_DIRECT"
                  ? "Server Direct (Owner)"
                  : staticIpState.mode === "BYO_PROXY"
                    ? "BYO Static IP Proxy"
                    : "Managed Dedicated Static IP"}
              </Badge>
            )}
          </div>
          <CardDescription className="text-xs">
            Zerodha rejects duplicate IPs across multiple Kite Developer accounts. Each Live subscriber receives their own unique Static IP address to enter in{" "}
            <strong className="text-foreground">developers.kite.trade &rarr; IP Whitelist</strong>.
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-4">
          {entitlement?.allowLiveTrading && !hasAssignedIp ? (
            <div className="rounded-lg border border-warn/50 bg-warn-subtle/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1 text-xs">
                <p className="font-semibold text-foreground flex items-center gap-1.5">
                  <AlertTriangle className="h-4 w-4 text-warn shrink-0" />
                  Dedicated Static IP Pending Assignment
                </p>
                <p className="text-muted-foreground leading-relaxed">
                  Your plan includes a Dedicated Static IP proxy, but one has not been linked to your account yet. Contact your administrator to provision your unique Static IP (or add your own BYO proxy on the{" "}
                  <Link href="/brokers" className="text-primary font-semibold underline">
                    Brokers
                  </Link>{" "}
                  page) before starting Live strategies.
                </p>
              </div>
              <Button size="sm" variant="outline" asChild className="shrink-0">
                <Link href="/brokers">Open Brokers</Link>
              </Button>
            </div>
          ) : !entitlement?.allowLiveTrading && !entitlement?.isOwnerBypass ? (
            <div className="rounded-lg border border-border bg-muted/30 p-4 text-xs text-muted-foreground">
              Static IP whitelisting is <strong className="text-foreground">not required</strong> in Paper mode. When you upgrade to Single Strategy Live, Pro, or Elite, a dedicated Static IP is provisioned automatically for your account.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="rounded-lg border border-border bg-muted/30 p-3 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    {isServerDirect
                      ? "Owner Cloud Static IP (Whitelist in Kite App)"
                      : "Your Dedicated Static IP (Whitelist in Kite App)"}
                  </p>
                  <p className="font-mono text-sm font-semibold text-foreground mt-0.5">
                    {effectiveStaticIp}
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => copyValue(effectiveStaticIp!, "ip")}
                  className="shrink-0 gap-1.5"
                >
                  {copiedKey === "ip" ? (
                    <Check className="h-3.5 w-3.5 text-profit" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  Copy IP
                </Button>
              </div>

              <div className="rounded-lg border border-border bg-muted/30 p-3 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Kite Redirect / Callback URL
                  </p>
                  <p className="font-mono text-xs sm:text-sm font-semibold text-foreground truncate mt-0.5">
                    {callbackUrl}
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => copyValue(callbackUrl, "cb")}
                  className="shrink-0 gap-1.5"
                >
                  {copiedKey === "cb" ? (
                    <Check className="h-3.5 w-3.5 text-profit" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  Copy URL
                </Button>
              </div>
            </div>
          )}

          <ol className="text-xs text-muted-foreground space-y-1.5 list-decimal pl-5">
            <li>
              Open <strong>developers.kite.trade</strong> under your own Zerodha account and create a Kite Connect App.
            </li>
            <li>
              {hasAssignedIp ? (
                <>
                  Paste your unique IP <strong className="font-mono text-foreground">{effectiveStaticIp}</strong> into the app&apos;s <strong>Primary Static IP</strong> field and set the Redirect URL above.
                </>
              ) : (
                <>
                  Once your Dedicated Static IP is assigned above, paste it into the app&apos;s <strong>Primary Static IP</strong> field and set the Redirect URL.
                </>
              )}
            </li>
            <li>
              Save your <code>API Key</code> and <code>API Secret</code> on the{" "}
              <Link href="/brokers" className="text-primary underline">
                Brokers
              </Link>{" "}
              page, then complete morning 2FA login before 09:15 IST.
            </li>
          </ol>
        </CardContent>
      </Card>

      {/* Mandatory No Guaranteed Returns Box */}
      <Card className="border-warn/60 bg-warn-subtle/30">
        <CardContent className="py-4 px-5 flex items-start gap-3">
          <AlertTriangle className="h-5 w-5 text-warn shrink-0 mt-0.5" />
          <div className="text-xs text-foreground/85 space-y-1 leading-relaxed">
            <p className="font-semibold text-foreground">
              No Guaranteed Returns Policy &amp; SEBI Derivatives Disclosure
            </p>
            <p>
              Subscription fees pay strictly for automated execution software access, scanners, and dedicated static-IP proxy infrastructure. Backtests do not guarantee future profits, and 9 out of 10 individual F&amp;O traders incur net losses per SEBI&apos;s published study. Read the complete{" "}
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
