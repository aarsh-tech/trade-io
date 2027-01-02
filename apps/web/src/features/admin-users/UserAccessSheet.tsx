"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { adminApi } from "@/lib/api";
import { toast } from "sonner";
import {
  Activity,
  Check,
  CreditCard,
  KeyRound,
  LayoutGrid,
  Lock,
  LogOut,
  RefreshCw,
  Server,
  Shield,
  Trash2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  BILLING_CYCLE_OPTIONS,
  PAGE_MODULE_CHOICES,
  PLAN_PRESETS,
  STATIC_IP_MODE_CHOICES,
  STRATEGY_CHOICES,
  draftFromUser,
  type AdminUser,
  type AuditLogRow,
  type SubscriptionDraft,
  type SubStatus,
  type UserSessionRow,
} from "./types";

interface UserAccessSheetProps {
  user: AdminUser | null;
  isSelf: boolean;
  onClose: () => void;
  onSaveSubscription: (user: AdminUser, draft: SubscriptionDraft) => Promise<void>;
  onResetPassword: (user: AdminUser) => void;
  onForceLogout: (user: AdminUser) => void;
  onToggleStatus: (user: AdminUser) => void;
  onToggleRole: (user: AdminUser) => void;
}

export function UserAccessSheet({
  user,
  isSelf,
  onClose,
  onSaveSubscription,
  onResetPassword,
  onForceLogout,
  onToggleStatus,
  onToggleRole,
}: UserAccessSheetProps) {
  const [tab, setTab] = useState<"access" | "activity">("access");
  const [draft, setDraft] = useState<SubscriptionDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [testingProxy, setTestingProxy] = useState(false);
  const [proxyTestResult, setProxyTestResult] = useState<{
    ok: boolean;
    latencyMs: number;
    protocol: string;
    error?: string;
  } | null>(null);

  const [activityLoading, setActivityLoading] = useState(false);
  const [sessions, setSessions] = useState<UserSessionRow[]>([]);
  const [logs, setLogs] = useState<AuditLogRow[]>([]);

  const loadActivity = useCallback(async (userId: string) => {
    setActivityLoading(true);
    try {
      const res = await adminApi.getUserActivity(userId);
      const data = res.data?.data;
      setSessions(data?.sessions ?? []);
      setLogs(data?.logs ?? []);
    } catch {
      setSessions([]);
      setLogs([]);
    } finally {
      setActivityLoading(false);
    }
  }, []);

  useEffect(() => {
    setTab("access");
    setDraft(user ? draftFromUser(user) : null);
    setProxyTestResult(null);
    if (user) {
      void loadActivity(user.id);
    } else {
      setSessions([]);
      setLogs([]);
    }
  }, [user, loadActivity]);

  async function handleTestProxy() {
    if (!user || !draft) return;
    setTestingProxy(true);
    setProxyTestResult(null);
    try {
      const res = await adminApi.testProxy({
        proxyUrl: draft.proxyUrl.trim() || undefined,
        userId: user.id,
      });
      const r = res.data?.data;
      setProxyTestResult(r);
      if (r?.ok) {
        toast.success(`Proxy reached api.kite.trade in ${r.latencyMs}ms (${r.protocol})`);
      } else {
        toast.error(r?.error || "Proxy connection failed");
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "Failed to test proxy");
    } finally {
      setTestingProxy(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!user || !draft) return;
    setSaving(true);
    try {
      await onSaveSubscription(user, draft);
      onClose();
    } finally {
      setSaving(false);
    }
  }

  async function handleRevokeSession(sessionId: string) {
    if (!user) return;
    try {
      await adminApi.revokeSingleSession(sessionId);
      toast.success("Session revoked");
      await loadActivity(user.id);
    } catch {
      toast.error("Failed to revoke session");
    }
  }

  return (
    <Sheet open={Boolean(user)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right" className="w-full sm:max-w-lg p-0">
        {user && draft && (
          <div className="flex flex-col h-full">
            <SheetHeader className="bg-muted/30">
              <div className="flex items-center gap-3 pr-8">
                <div className="h-10 w-10 rounded-full bg-primary/15 text-primary border border-primary/30 flex items-center justify-center font-semibold text-sm shrink-0">
                  {user.name.charAt(0).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <SheetTitle className="flex items-center gap-2 truncate">
                    <span className="truncate">{user.name}</span>
                    <Badge variant={user.role === "ADMIN" ? "running" : "secondary"} className="text-[10px]">
                      {user.role}
                    </Badge>
                  </SheetTitle>
                  <SheetDescription className="font-mono truncate mt-0.5">{user.email}</SheetDescription>
                </div>
              </div>

              <Tabs
                value={tab}
                onValueChange={(v) => {
                  const next = v as "access" | "activity";
                  setTab(next);
                  if (next === "activity" && user) void loadActivity(user.id);
                }}
                className="mt-3"
              >
                <TabsList className="grid w-full grid-cols-2 h-9">
                  <TabsTrigger value="access" className="gap-1.5 text-xs">
                    <CreditCard className="h-3.5 w-3.5" />
                    Plan &amp; Permissions
                  </TabsTrigger>
                  <TabsTrigger value="activity" className="gap-1.5 text-xs">
                    <Activity className="h-3.5 w-3.5" />
                    Sessions &amp; Trace ({sessions.length})
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            </SheetHeader>

            {tab === "access" ? (
              <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
                <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 text-xs">
                  {/* Plan Presets Grid */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="font-semibold text-foreground flex items-center gap-1.5">
                        <CreditCard className="h-3.5 w-3.5 text-primary" />
                        Subscription Tier
                      </label>
                      <span className="text-[11px] text-muted-foreground">Auto-fills defaults</span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {PLAN_PRESETS.map((p) => {
                        const selected = draft.plan === p.id;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() =>
                              setDraft((prev) =>
                                prev
                                  ? {
                                      ...prev,
                                      plan: p.id,
                                      maxLiveStrategies: String(p.maxLive),
                                      allowLiveTrading: p.live,
                                      allowScanners: p.scanners,
                                      allowAllStrategies: p.allStrategies,
                                      allowedPages: [...p.defaultPages],
                                      allowedStrategies: p.id === "UNLIMITED" ? [] : prev.allowedStrategies,
                                      staticIpMode:
                                        p.id === "UNLIMITED"
                                          ? "SERVER_DIRECT"
                                          : !p.live
                                            ? "NONE"
                                            : prev.staticIpMode === "NONE"
                                              ? "DEDICATED_MANAGED"
                                              : prev.staticIpMode,
                                    }
                                  : prev
                              )
                            }
                            className={cn(
                              "rounded-lg border p-2.5 text-left transition-all cursor-pointer",
                              selected
                                ? "border-primary bg-brand-subtle/40 ring-1 ring-primary/40"
                                : "border-border bg-card hover:bg-muted/40"
                            )}
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="font-semibold text-foreground truncate">{p.label}</span>
                              {selected && <Check className="h-3 w-3 text-primary shrink-0" />}
                            </div>
                            <p className="text-[11px] font-medium text-primary mt-0.5">{p.priceLabel}</p>
                            <p className="text-[10px] text-muted-foreground">{p.shortDesc}</p>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Billing Cycle & Validity */}
                  {draft.plan !== "UNLIMITED" && (
                    <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-foreground/85">Billing Cycle (Static IP Included on Live)</span>
                        {(() => {
                          const preset = PLAN_PRESETS.find((x) => x.id === draft.plan);
                          if (!preset || preset.priceMonthly === 0) return null;
                          const price =
                            draft.billingCycle === "ANNUAL"
                              ? preset.priceAnnual
                              : draft.billingCycle === "QUARTERLY"
                                ? preset.priceQuarterly
                                : preset.priceMonthly;
                          const unit =
                            draft.billingCycle === "ANNUAL" ? "/yr" : draft.billingCycle === "QUARTERLY" ? "/qtr" : "/mo";
                          return (
                            <span className="font-mono font-semibold text-primary">
                              ₹{price.toLocaleString("en-IN")}
                              {unit}
                            </span>
                          );
                        })()}
                      </div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {BILLING_CYCLE_OPTIONS.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() =>
                              setDraft((p) =>
                                p ? { ...p, billingCycle: c.id, durationDays: c.days } : p
                              )
                            }
                            className={cn(
                              "px-2 py-1.5 rounded-md border text-[11px] font-semibold transition-colors cursor-pointer text-center",
                              draft.billingCycle === c.id
                                ? "bg-primary text-primary-foreground border-primary"
                                : "bg-card text-muted-foreground border-border hover:text-foreground"
                            )}
                          >
                            <div>{c.label}</div>
                            {c.badge && (
                              <div className="text-[9px] opacity-80 font-normal">{c.badge}</div>
                            )}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Status & Validity */}
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="block font-semibold text-foreground/85">Status</label>
                      <div className="grid grid-cols-2 gap-1.5">
                        {(["ACTIVE", "TRIAL", "EXPIRED", "CANCELLED"] as SubStatus[]).map((st) => (
                          <button
                            key={st}
                            type="button"
                            onClick={() => setDraft((p) => (p ? { ...p, status: st } : p))}
                            className={cn(
                              "px-2 py-1.5 rounded-md border text-[11px] font-semibold transition-colors cursor-pointer",
                              draft.status === st
                                ? "bg-primary text-primary-foreground border-primary"
                                : "bg-card text-muted-foreground border-border hover:text-foreground"
                            )}
                          >
                            {st}
                          </button>
                        ))}
                      </div>
                    </div>

                    {draft.plan !== "UNLIMITED" && (
                      <div className="space-y-1.5">
                        <label className="block font-semibold text-foreground/85">Validity (Days)</label>
                        <Input
                          type="number"
                          min={1}
                          max={3650}
                          value={draft.durationDays}
                          onChange={(e) => setDraft((p) => (p ? { ...p, durationDays: e.target.value } : p))}
                          className="h-8 text-xs"
                        />
                        <div className="flex gap-1">
                          {["30", "90", "365"].map((d) => (
                            <button
                              key={d}
                              type="button"
                              onClick={() => setDraft((p) => (p ? { ...p, durationDays: d } : p))}
                              className="px-2 py-0.5 rounded border border-border bg-muted/50 hover:bg-muted text-[10px] font-medium cursor-pointer"
                            >
                              +{d}d
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Page / Sidebar Access */}
                  {draft.plan !== "UNLIMITED" && (
                    <div className="space-y-2">
                      <label className="font-semibold text-foreground/85 flex items-center gap-1.5">
                        <LayoutGrid className="h-3.5 w-3.5 text-primary" />
                        Visible App Pages / Modules
                      </label>
                      <div className="grid grid-cols-2 gap-2">
                        {PAGE_MODULE_CHOICES.map((mod) => {
                          const enabled = draft.allowedPages.includes(mod.id);
                          return (
                            <button
                              key={mod.id}
                              type="button"
                              onClick={() =>
                                setDraft((p) => {
                                  if (!p) return p;
                                  const nextPages = enabled
                                    ? p.allowedPages.filter((x) => x !== mod.id)
                                    : [...p.allowedPages, mod.id];
                                  return {
                                    ...p,
                                    allowedPages: nextPages,
                                    ...(mod.id === "SCANNERS" ? { allowScanners: !enabled } : {}),
                                  };
                                })
                              }
                              className={cn(
                                "rounded-md border p-2.5 text-left transition-colors cursor-pointer",
                                enabled
                                  ? "border-primary bg-brand-subtle/30 text-foreground"
                                  : "border-border bg-card text-muted-foreground hover:text-foreground"
                              )}
                            >
                              <div className="flex items-center justify-between gap-1 font-semibold">
                                <span>{mod.label}</span>
                                {enabled && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
                              </div>
                              <p className="text-[10px] text-muted-foreground mt-0.5">{mod.hint}</p>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Capabilities & Live Slots */}
                  <div className="rounded-lg border border-border bg-muted/20 p-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <Checkbox
                          checked={draft.allowLiveTrading}
                          onCheckedChange={(val) =>
                            setDraft((p) => (p ? { ...p, allowLiveTrading: !!val } : p))
                          }
                        />
                        <span className="font-semibold">Live Broker Orders</span>
                      </label>

                      <label className="flex items-center gap-2 cursor-pointer">
                        <Checkbox
                          checked={draft.allowScanners}
                          onCheckedChange={(val) =>
                            setDraft((p) =>
                              p
                                ? {
                                    ...p,
                                    allowScanners: !!val,
                                    allowedPages: val
                                      ? Array.from(new Set([...p.allowedPages, "SCANNERS"]))
                                      : p.allowedPages.filter((x) => x !== "SCANNERS"),
                                  }
                                : p
                            )
                          }
                        />
                        <span className="font-semibold">Market Scanners</span>
                      </label>
                    </div>

                    {draft.plan !== "UNLIMITED" && (
                      <div className="flex items-center justify-between gap-3 pt-2 border-t border-border/60">
                        <span className="font-medium text-muted-foreground">
                          Concurrent Live Strategy Slots (-1 = Unlimited)
                        </span>
                        <Input
                          type="number"
                          min={-1}
                          max={50}
                          value={draft.maxLiveStrategies}
                          onChange={(e) =>
                            setDraft((p) => (p ? { ...p, maxLiveStrategies: e.target.value } : p))
                          }
                          className="w-20 h-8 text-xs text-center font-mono"
                        />
                      </div>
                    )}
                  </div>

                  {/* Strategy Scope (Enforced on Paper AND Live) */}
                  {draft.plan !== "UNLIMITED" && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <label className="font-semibold text-foreground/85">
                          Permitted Strategies (Paper &amp; Live)
                        </label>
                        <Tabs
                          value={draft.allowAllStrategies ? "all" : "selected"}
                          onValueChange={(v) =>
                            setDraft((p) => (p ? { ...p, allowAllStrategies: v === "all" } : p))
                          }
                        >
                          <TabsList className="h-7 p-0.5">
                            <TabsTrigger value="selected" className="px-2 py-0.5 text-[11px]">
                              Only Selected
                            </TabsTrigger>
                            <TabsTrigger value="all" className="px-2 py-0.5 text-[11px]">
                              All Strategies
                            </TabsTrigger>
                          </TabsList>
                        </Tabs>
                      </div>

                      {draft.allowAllStrategies ? (
                        <p className="text-[11px] text-muted-foreground rounded-md border border-border bg-muted/20 p-2.5">
                          All 5 supported strategies are enabled ({draft.allowLiveTrading ? "Live + Paper" : "Paper only"}). Switch to <strong>Only Selected</strong> to lock this user to specific strategies.
                        </p>
                      ) : (
                        <div className="grid grid-cols-1 gap-1.5">
                          {STRATEGY_CHOICES.map((st) => {
                            const active = draft.allowedStrategies.includes(st.id);
                            return (
                              <button
                                key={st.id}
                                type="button"
                                onClick={() =>
                                  setDraft((p) =>
                                    p
                                      ? {
                                          ...p,
                                          allowedStrategies: active
                                            ? p.allowedStrategies.filter((x) => x !== st.id)
                                            : [...p.allowedStrategies, st.id],
                                        }
                                      : p
                                  )
                                }
                                className={cn(
                                  "flex items-center justify-between rounded-md border px-3 py-2 text-left transition-colors cursor-pointer",
                                  active
                                    ? "border-primary bg-brand-subtle/30 text-foreground font-semibold"
                                    : "border-border bg-card text-muted-foreground hover:text-foreground"
                                )}
                              >
                                <span>{st.label}</span>
                                {active && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
                              </button>
                            );
                          })}
                          {draft.allowedStrategies.length === 0 && (
                            <p className="text-[11px] text-warn font-medium">
                              0 strategies selected — user cannot create or start any strategies (Scanners/Dashboard only).
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Dedicated Static IP & Proxy Tunnel */}
                  <div className="rounded-lg border border-border bg-muted/20 p-3.5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <label className="font-semibold text-foreground flex items-center gap-1.5">
                        <Server className="h-3.5 w-3.5 text-primary" />
                        Dedicated Static IP &amp; Proxy
                      </label>
                      {user.entitlement?.staticIp?.readyForLive ? (
                        <Badge variant="running" className="text-[10px]">Ready</Badge>
                      ) : draft.allowLiveTrading ? (
                        <Badge variant="secondary" className="text-[10px] text-warn">Needs IP/Proxy</Badge>
                      ) : null}
                    </div>

                    <div className="grid grid-cols-2 gap-1.5">
                      {STATIC_IP_MODE_CHOICES.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() =>
                            setDraft((p) => (p ? { ...p, staticIpMode: m.id } : p))
                          }
                          className={cn(
                            "rounded-md border px-2.5 py-2 text-left transition-colors cursor-pointer",
                            draft.staticIpMode === m.id
                              ? "border-primary bg-brand-subtle/30 text-foreground font-semibold"
                              : "border-border bg-card text-muted-foreground hover:text-foreground"
                          )}
                        >
                          <div className="text-[11px]">{m.label}</div>
                          <div className="text-[9.5px] opacity-75 font-normal">{m.hint}</div>
                        </button>
                      ))}
                    </div>

                    {(draft.staticIpMode === "DEDICATED_MANAGED" || draft.staticIpMode === "BYO_PROXY") && (
                      <div className="space-y-2.5 pt-1">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <div className="space-y-1">
                            <label className="text-[11px] font-semibold text-foreground/85">
                              Assigned Static IP (Shown to Client)
                            </label>
                            <Input
                              value={draft.assignedStaticIp}
                              placeholder="e.g. 103.xx.xx.xx"
                              onChange={(e) =>
                                setDraft((p) => (p ? { ...p, assignedStaticIp: e.target.value } : p))
                              }
                              className="h-8 text-xs font-mono"
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[11px] font-semibold text-foreground/85">
                              Provider Label (Optional)
                            </label>
                            <Input
                              value={draft.staticIpLabel}
                              placeholder="e.g. StaticIP.in Mumbai #12"
                              onChange={(e) =>
                                setDraft((p) => (p ? { ...p, staticIpLabel: e.target.value } : p))
                              }
                              className="h-8 text-xs"
                            />
                          </div>
                        </div>

                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <label className="text-[11px] font-semibold text-foreground/85">
                              Proxy URL (Encrypted in DB)
                            </label>
                            {user.entitlement?.staticIp?.hasProxyConfigured && !draft.clearProxy && (
                              <span className="text-[10px] font-mono text-profit">
                                Configured ({user.maskedProxy || "***"})
                              </span>
                            )}
                          </div>
                          <Input
                            type="password"
                            value={draft.proxyUrl}
                            disabled={draft.clearProxy}
                            placeholder={
                              user.entitlement?.staticIp?.hasProxyConfigured
                                ? "Leave blank to keep existing proxy URL"
                                : "http://user:pass@ip:port or socks5://user:pass@ip:port"
                            }
                            onChange={(e) =>
                              setDraft((p) => (p ? { ...p, proxyUrl: e.target.value } : p))
                            }
                            className="h-8 text-xs font-mono"
                          />
                          <div className="flex items-center justify-between gap-2 pt-1">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={testingProxy || (!draft.proxyUrl.trim() && !user.entitlement?.staticIp?.hasProxyConfigured)}
                              onClick={handleTestProxy}
                              className="h-7 px-2.5 text-[11px] gap-1"
                            >
                              <RefreshCw className={cn("h-3 w-3", testingProxy && "animate-spin")} />
                              {testingProxy ? "Testing..." : "Test Proxy → Kite"}
                            </Button>

                            {user.entitlement?.staticIp?.hasProxyConfigured && (
                              <Button
                                type="button"
                                size="sm"
                                variant={draft.clearProxy ? "destructive" : "ghost"}
                                onClick={() =>
                                  setDraft((p) =>
                                    p ? { ...p, clearProxy: !p.clearProxy, proxyUrl: "" } : p
                                  )
                                }
                                className="h-7 px-2 text-[11px]"
                              >
                                {draft.clearProxy ? "Undo Clear Proxy" : "Clear Saved Proxy"}
                              </Button>
                            )}
                          </div>
                          {proxyTestResult && (
                            <p className={cn("text-[11px] font-medium", proxyTestResult.ok ? "text-profit" : "text-loss")}>
                              {proxyTestResult.ok
                                ? `Reachable via ${proxyTestResult.protocol} (${proxyTestResult.latencyMs}ms)`
                                : `Failed: ${proxyTestResult.error || "Unknown error"}`}
                            </p>
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Notes */}
                  <div className="space-y-1.5">
                    <label className="block font-semibold text-foreground/85">Billing / Reference Notes</label>
                    <Input
                      value={draft.notes}
                      placeholder="e.g. UPI Ref # / Single Strategy 15m Breakout Month 1"
                      onChange={(e) => setDraft((p) => (p ? { ...p, notes: e.target.value } : p))}
                      className="h-9 text-xs"
                    />
                  </div>

                  {/* Account Quick Controls */}
                  <div className="rounded-lg border border-border bg-muted/20 p-3.5 space-y-2">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Account Security Controls
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => onResetPassword(user)}
                        className="justify-start gap-2 h-8 text-xs"
                      >
                        <KeyRound className="h-3.5 w-3.5" /> Reset Password
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => onForceLogout(user)}
                        className="justify-start gap-2 h-8 text-xs"
                      >
                        <LogOut className="h-3.5 w-3.5" /> Force Logout
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={isSelf}
                        onClick={() => onToggleStatus(user)}
                        className="justify-start gap-2 h-8 text-xs"
                      >
                        <Lock className="h-3.5 w-3.5" /> {user.isActive ? "Suspend Login" : "Activate Login"}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={isSelf}
                        onClick={() => onToggleRole(user)}
                        className="justify-start gap-2 h-8 text-xs"
                      >
                        <Shield className="h-3.5 w-3.5" /> {user.role === "ADMIN" ? "Make Trader" : "Make Admin"}
                      </Button>
                    </div>
                  </div>
                </div>

                <SheetFooter className="justify-end gap-2 bg-muted/20">
                  <Button type="button" variant="outline" onClick={onClose}>
                    Cancel
                  </Button>
                  <Button type="submit" disabled={saving}>
                    {saving ? "Saving..." : "Save Access"}
                  </Button>
                </SheetFooter>
              </form>
            ) : (
              <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 text-xs">
                <div className="flex items-center justify-between">
                  <p className="font-semibold text-foreground">Live Sessions &amp; Operation Trace</p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => loadActivity(user.id)}
                    disabled={activityLoading}
                    className="h-7 gap-1.5 text-[11px]"
                  >
                    <RefreshCw className={cn("h-3 w-3", activityLoading && "animate-spin")} />
                    Refresh
                  </Button>
                </div>

                {/* Active Sessions */}
                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Active Login Sessions ({sessions.length})
                  </p>
                  {sessions.length === 0 ? (
                    <p className="rounded-md border border-border bg-muted/20 p-3 text-muted-foreground">
                      No active refresh sessions right now.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {sessions.map((s) => (
                        <div
                          key={s.id}
                          className="rounded-lg border border-border bg-card p-3 flex items-start justify-between gap-2"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <p className="font-mono font-semibold text-foreground">
                              {s.ipAddress || "IP unavailable"}
                            </p>
                            <p className="text-[11px] text-muted-foreground truncate">
                              {s.userAgent || "Browser session"}
                            </p>
                            <p className="text-[10px] text-muted-foreground">
                              Signed in {new Date(s.createdAt).toLocaleString("en-IN")} · Expires{" "}
                              {new Date(s.expiresAt).toLocaleDateString("en-IN")}
                            </p>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => handleRevokeSession(s.id)}
                            className="h-7 px-2 text-[11px] text-loss hover:bg-loss-subtle shrink-0 gap-1"
                          >
                            <Trash2 className="h-3 w-3" /> Revoke
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Audit Trail */}
                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Recent Operations Trace ({logs.length})
                  </p>
                  {logs.length === 0 ? (
                    <p className="rounded-md border border-border bg-muted/20 p-3 text-muted-foreground">
                      No recorded actions yet. Logins, strategy starts/stops, broker sessions, kill switches, and plan updates appear here.
                    </p>
                  ) : (
                    <div className="rounded-lg border border-border divide-y divide-border overflow-hidden">
                      {logs.map((log) => (
                        <div key={log.id} className="p-2.5 bg-card space-y-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-[11px] font-semibold text-primary">
                              {log.action}
                            </span>
                            <span className="text-[10px] text-muted-foreground shrink-0">
                              {new Date(log.createdAt).toLocaleString("en-IN", {
                                day: "2-digit",
                                month: "short",
                                hour: "2-digit",
                                minute: "2-digit",
                                second: "2-digit",
                              })}
                            </span>
                          </div>
                          {log.target && (
                            <p className="text-[11px] font-medium text-foreground truncate">{log.target}</p>
                          )}
                          {(log.details || log.ipAddress) && (
                            <p className="text-[10px] text-muted-foreground break-words">
                              {log.details ? log.details : ""}
                              {log.details && log.ipAddress ? " · " : ""}
                              {log.ipAddress ? `IP ${log.ipAddress}` : ""}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
