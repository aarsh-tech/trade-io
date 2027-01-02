"use client";

import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Check, Copy, KeyRound, UserPlus } from "lucide-react";
import { toast } from "sonner";
import {
  BILLING_CYCLE_OPTIONS,
  PAGE_MODULE_CHOICES,
  PLAN_PRESETS,
  STRATEGY_CHOICES,
  type AdminUser,
  type CreateUserDraft,
  type PlanId,
} from "./types";
import type { BillingCycle } from "@/store";

interface ProvisionUserDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onProvision: (draft: CreateUserDraft) => Promise<{ email: string; name: string; password: string }>;
}

const INITIAL_DRAFT: CreateUserDraft = {
  name: "",
  email: "",
  password: "",
  role: "USER",
  plan: "SINGLE_STRATEGY",
  billingCycle: "MONTHLY",
  durationDays: "30",
  allowAllStrategies: false,
  allowedStrategies: ["BREAKOUT_15MIN"],
  allowedPages: ["DASHBOARD", "STRATEGIES", "PAPER_TRADES", "BROKERS", "SCANNERS"],
  staticIpMode: "DEDICATED_MANAGED",
  assignedStaticIp: "",
  proxyUrl: "",
  staticIpLabel: "",
};

export function ProvisionUserDialog({ open, onOpenChange, onProvision }: ProvisionUserDialogProps) {
  const [draft, setDraft] = useState<CreateUserDraft>(INITIAL_DRAFT);
  const [submitting, setSubmitting] = useState(false);
  const [created, setCreated] = useState<{ email: string; name: string; password: string } | null>(null);
  const [copied, setCopied] = useState(false);

  function resetAndClose() {
    setCreated(null);
    setDraft(INITIAL_DRAFT);
    onOpenChange(false);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.name.trim() || !draft.email.trim()) {
      toast.error("Name and email are required");
      return;
    }
    setSubmitting(true);
    try {
      const result = await onProvision(draft);
      setCreated(result);
      setDraft(INITIAL_DRAFT);
    } catch (err: any) {
      toast.error("Failed to create user", {
        description: err?.response?.data?.message || err.message,
      });
    } finally {
      setSubmitting(false);
    }
  }

  function copyCredentials() {
    if (!created) return;
    const loginUrl =
      typeof window !== "undefined" ? `${window.location.origin}/login` : "https://tradeio.site/login";
    navigator.clipboard.writeText(
      `Login URL: ${loginUrl}\nEmail: ${created.email}\nPassword: ${created.password}`
    );
    setCopied(true);
    toast.success("Credentials copied");
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (!next ? resetAndClose() : onOpenChange(true))}>
      <DialogContent className="sm:max-w-lg p-6 max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <div className="flex items-center gap-2 text-primary mb-1">
            <UserPlus className="h-5 w-5" />
            <DialogTitle>Provision Client Account</DialogTitle>
          </div>
          <DialogDescription className="text-xs">
            Create login credentials and assign the user&apos;s monthly plan &amp; allowed strategies in one step.
          </DialogDescription>
        </DialogHeader>

        {created ? (
          <div className="space-y-4 py-2">
            <div className="rounded-lg border border-profit/40 bg-profit-subtle/50 p-4 space-y-3 text-xs">
              <p className="font-semibold text-profit flex items-center gap-1.5">
                <Check className="h-4 w-4" /> Account Ready for Delivery
              </p>
              <div className="rounded-md border border-border bg-card p-3 font-mono space-y-1.5">
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Email:</span>
                  <span className="font-semibold">{created.email}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Password:</span>
                  <span className="font-semibold text-primary">{created.password}</span>
                </div>
              </div>
              <Button type="button" size="sm" onClick={copyCredentials} className="w-full gap-1.5">
                {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? "Copied Credentials" : "Copy Login Credentials"}
              </Button>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={resetAndClose} className="w-full">
                Done
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-3.5 py-2 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="font-semibold text-foreground/85">Full Name</label>
                <Input
                  required
                  placeholder="Client Name"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  className="h-9 text-xs"
                />
              </div>
              <div className="space-y-1">
                <label className="font-semibold text-foreground/85">Email Address</label>
                <Input
                  type="email"
                  required
                  placeholder="client@domain.com"
                  value={draft.email}
                  onChange={(e) => setDraft({ ...draft, email: e.target.value })}
                  className="h-9 text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="font-semibold text-foreground/85">Password (optional)</label>
                <Input
                  placeholder="Auto-generated if blank"
                  value={draft.password}
                  onChange={(e) => setDraft({ ...draft, password: e.target.value })}
                  className="h-9 text-xs"
                />
              </div>
              <div className="space-y-1">
                <Label className="font-semibold text-foreground/85">Role</Label>
                <Select
                  value={draft.role}
                  onValueChange={(v) => setDraft({ ...draft, role: v as "USER" | "ADMIN" })}
                >
                  <SelectTrigger className="h-9 bg-background text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="USER">TRADER (Standard Client)</SelectItem>
                    <SelectItem value="ADMIN">ADMIN (Full Platform Control)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {draft.role === "USER" && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label className="font-semibold text-foreground/85">Subscription Plan</Label>
                    <Select
                      value={draft.plan}
                      onValueChange={(v) => {
                        const next = v as PlanId;
                        const preset = PLAN_PRESETS.find((p) => p.id === next);
                        setDraft({
                          ...draft,
                          plan: next,
                          allowAllStrategies: preset?.allStrategies ?? false,
                          allowedPages: preset ? [...preset.defaultPages] : draft.allowedPages,
                          staticIpMode:
                            next === "UNLIMITED"
                              ? "SERVER_DIRECT"
                              : !preset?.live
                                ? "NONE"
                                : "DEDICATED_MANAGED",
                        });
                      }}
                    >
                      <SelectTrigger className="h-9 bg-background text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {PLAN_PRESETS.map((p) => (
                          <SelectItem key={p.id} value={p.id}>
                            {p.label} ({p.priceLabel})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <label className="font-semibold text-foreground/85">Billing Cycle</label>
                    <Select
                      value={draft.billingCycle}
                      onValueChange={(v) => {
                        const next = v as BillingCycle;
                        const opt = BILLING_CYCLE_OPTIONS.find((x) => x.id === next);
                        setDraft({
                          ...draft,
                          billingCycle: next,
                          durationDays: opt?.days ?? draft.durationDays,
                        });
                      }}
                    >
                      <SelectTrigger className="h-9 bg-background text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {BILLING_CYCLE_OPTIONS.map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.label} ({c.days}d){c.badge ? ` · ${c.badge}` : ""}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                {draft.plan !== "UNLIMITED" && (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="font-semibold text-foreground/85">Validity (Days)</label>
                        <Input
                          type="number"
                          min={1}
                          max={3650}
                          value={draft.durationDays}
                          onChange={(e) => setDraft({ ...draft, durationDays: e.target.value })}
                          className="h-9 text-xs"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="font-semibold text-foreground/85">Dedicated Static IP (Optional)</label>
                        <Input
                          placeholder="e.g. 103.xx.xx.xx"
                          value={draft.assignedStaticIp}
                          onChange={(e) => setDraft({ ...draft, assignedStaticIp: e.target.value })}
                          className="h-9 text-xs font-mono"
                        />
                      </div>
                    </div>

                    {draft.plan !== "PAPER" && draft.plan !== "FREE" && (
                      <div className="space-y-1">
                        <label className="font-semibold text-foreground/85">Static IP Proxy URL (Optional)</label>
                        <Input
                          type="password"
                          placeholder="http://user:pass@ip:port or socks5://user:pass@ip:port"
                          value={draft.proxyUrl}
                          onChange={(e) => setDraft({ ...draft, proxyUrl: e.target.value })}
                          className="h-9 text-xs font-mono"
                        />
                      </div>
                    )}
                    <div className="space-y-1.5">
                      <Label className="font-semibold text-foreground/85">Visible Pages / Modules</Label>
                      <div className="grid grid-cols-2 gap-1.5 rounded-md border border-border bg-muted/20 p-2.5">
                        {PAGE_MODULE_CHOICES.map((mod) => {
                          const checked = draft.allowedPages.includes(mod.id);
                          return (
                            <label key={mod.id} className="flex items-center gap-2 cursor-pointer">
                              <Checkbox
                                checked={checked}
                                onCheckedChange={(val) =>
                                  setDraft((prev) => ({
                                    ...prev,
                                    allowedPages: val
                                      ? [...prev.allowedPages, mod.id]
                                      : prev.allowedPages.filter((x) => x !== mod.id),
                                  }))
                                }
                              />
                              <span>{mod.label}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <Label className="font-semibold text-foreground/85">Permitted Strategies (Paper &amp; Live)</Label>
                        <label className="flex items-center gap-1.5 text-[11px] cursor-pointer">
                          <Checkbox
                            checked={draft.allowAllStrategies}
                            onCheckedChange={(val) =>
                              setDraft((prev) => ({ ...prev, allowAllStrategies: !!val }))
                            }
                          />
                          <span>All strategies</span>
                        </label>
                      </div>
                      {!draft.allowAllStrategies && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 rounded-md border border-border bg-muted/20 p-2.5">
                          {STRATEGY_CHOICES.map((st) => {
                            const checked = draft.allowedStrategies.includes(st.id);
                            return (
                              <label key={st.id} className="flex items-center gap-2 cursor-pointer">
                                <Checkbox
                                  checked={checked}
                                  onCheckedChange={(val) =>
                                    setDraft((prev) => ({
                                      ...prev,
                                      allowedStrategies: val
                                        ? [...prev.allowedStrategies, st.id]
                                        : prev.allowedStrategies.filter((x) => x !== st.id),
                                    }))
                                  }
                                />
                                <span>{st.label}</span>
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </>
            )}

            <DialogFooter className="pt-2">
              <Button type="button" variant="outline" onClick={resetAndClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={submitting}>
                {submitting ? "Creating..." : "Create Account"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

interface ResetPasswordDialogProps {
  user: AdminUser | null;
  onClose: () => void;
  onReset: (userId: string, customPass?: string) => Promise<string>;
}

export function ResetPasswordDialog({ user, onClose, onReset }: ResetPasswordDialogProps) {
  const [customPass, setCustomPass] = useState("");
  const [resultPass, setResultPass] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [copied, setCopied] = useState(false);

  function closeAll() {
    setCustomPass("");
    setResultPass(null);
    onClose();
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    setSubmitting(true);
    try {
      const next = await onReset(user.id, customPass);
      setResultPass(next);
      setCustomPass("");
    } catch (err: any) {
      toast.error("Failed to reset password", {
        description: err?.response?.data?.message || err.message,
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={Boolean(user)} onOpenChange={(open) => !open && closeAll()}>
      <DialogContent className="sm:max-w-md p-6">
        <DialogHeader>
          <div className="flex items-center gap-2 text-primary mb-1">
            <KeyRound className="h-5 w-5" />
            <DialogTitle>Reset Password</DialogTitle>
          </div>
          <DialogDescription className="text-xs">
            Reset credentials for <strong className="text-foreground">{user?.email}</strong>. All active sessions will be signed out.
          </DialogDescription>
        </DialogHeader>

        {resultPass ? (
          <div className="space-y-4 py-2 text-xs">
            <div className="rounded-lg border border-border bg-muted/40 p-3 flex items-center justify-between gap-2 font-mono font-semibold">
              <span>{resultPass}</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  navigator.clipboard.writeText(resultPass);
                  setCopied(true);
                  toast.success("Password copied");
                  setTimeout(() => setCopied(false), 2000);
                }}
                className="h-7 px-2 gap-1"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-profit" /> : <Copy className="h-3.5 w-3.5" />}
                Copy
              </Button>
            </div>
            <DialogFooter>
              <Button type="button" onClick={closeAll} className="w-full">
                Done
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4 py-2 text-xs">
            <div className="space-y-1">
              <label className="font-semibold text-foreground/85">New Password (optional)</label>
              <Input
                value={customPass}
                placeholder="Leave blank to auto-generate"
                onChange={(e) => setCustomPass(e.target.value)}
                className="h-9 text-xs"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={closeAll}>
                Cancel
              </Button>
              <Button type="submit" disabled={submitting}>
                {submitting ? "Resetting..." : "Confirm Reset"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
