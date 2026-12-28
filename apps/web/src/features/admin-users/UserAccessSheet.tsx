"use client";

import { useEffect, useState } from "react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Check, CreditCard, KeyRound, Lock, LogOut, Shield } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  PLAN_PRESETS,
  STRATEGY_CHOICES,
  draftFromUser,
  type AdminUser,
  type SubscriptionDraft,
  type SubStatus,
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
  const [draft, setDraft] = useState<SubscriptionDraft | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft(user ? draftFromUser(user) : null);
  }, [user]);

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

  return (
    <Sheet open={Boolean(user)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right" className="w-full sm:max-w-lg p-0">
        {user && draft && (
          <form onSubmit={handleSubmit} className="flex flex-col h-full">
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
            </SheetHeader>

            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 text-xs">
              {/* Plan Presets Grid */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="font-semibold text-foreground flex items-center gap-1.5">
                    <CreditCard className="h-3.5 w-3.5 text-primary" />
                    Subscription Tier
                  </label>
                  <span className="text-[11px] text-muted-foreground">Select preset</span>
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
                                  allowedStrategies: p.id === "UNLIMITED" ? [] : prev.allowedStrategies,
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

              {/* Status & Duration */}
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

              {/* Capabilities & Live Slots */}
              <div className="rounded-lg border border-border bg-muted/20 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.allowLiveTrading}
                      onChange={(e) =>
                        setDraft((p) => (p ? { ...p, allowLiveTrading: e.target.checked } : p))
                      }
                      className="h-4 w-4 accent-primary"
                    />
                    <span className="font-semibold">Live Broker Orders</span>
                  </label>

                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={draft.allowScanners}
                      onChange={(e) =>
                        setDraft((p) => (p ? { ...p, allowScanners: e.target.checked } : p))
                      }
                      className="h-4 w-4 accent-primary"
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

              {/* Allowed Strategies Whitelist */}
              {draft.plan !== "UNLIMITED" && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="font-semibold text-foreground/85">Allowed Live Strategies</label>
                    <button
                      type="button"
                      onClick={() => setDraft((p) => (p ? { ...p, allowedStrategies: [] } : p))}
                      className="text-[11px] text-primary hover:underline cursor-pointer"
                    >
                      Allow all in tier
                    </button>
                  </div>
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
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Leave all unselected to permit any strategy within the user&apos;s live slot cap.
                  </p>
                </div>
              )}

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
        )}
      </SheetContent>
    </Sheet>
  );
}
