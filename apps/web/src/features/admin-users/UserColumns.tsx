"use client";

import { ColumnDef } from "@tanstack/react-table";
import { DataTableColumnHeader } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { OverflowMenu, MenuItem } from "@/features/strategies/detail/shared";
import { CreditCard, KeyRound, Lock, LogOut, Shield, Trash2 } from "lucide-react";
import type { AdminUser } from "./types";

interface ColumnHandlers {
  currentUserId?: string;
  onManageAccess: (user: AdminUser) => void;
  onResetPassword: (user: AdminUser) => void;
  onForceLogout: (user: AdminUser) => void;
  onToggleStatus: (user: AdminUser) => void;
  onToggleRole: (user: AdminUser) => void;
  onDelete: (user: AdminUser) => void;
}

export function buildUserColumns(h: ColumnHandlers): ColumnDef<AdminUser>[] {
  return [
    {
      accessorKey: "name",
      header: ({ column }) => <DataTableColumnHeader column={column} title="User" />,
      cell: ({ row }) => {
        const u = row.original;
        const isSelf = u.id === h.currentUserId;
        return (
          <div className="flex items-center gap-3 min-w-[200px]">
            <div className="h-8 w-8 rounded-full bg-primary/10 text-primary border border-primary/25 flex items-center justify-center font-semibold text-xs shrink-0">
              {u.name.charAt(0).toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-foreground text-xs sm:text-sm truncate">{u.name}</span>
                {isSelf && (
                  <span className="text-[9px] font-semibold px-1.5 py-px rounded bg-muted text-muted-foreground border border-border">
                    YOU
                  </span>
                )}
              </div>
              <span className="text-[11px] text-muted-foreground font-mono block truncate">{u.email}</span>
            </div>
          </div>
        );
      },
    },
    {
      accessorKey: "role",
      header: ({ column }) => <DataTableColumnHeader column={column} title="Role & Status" />,
      cell: ({ row }) => {
        const u = row.original;
        return (
          <div className="flex items-center gap-1.5 flex-wrap">
            <Badge variant={u.role === "ADMIN" ? "running" : "secondary"} className="text-[10px]">
              {u.role}
            </Badge>
            <span
              className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full border ${
                u.isActive
                  ? "text-profit bg-profit-subtle/70 border-profit/30"
                  : "text-loss bg-loss-subtle/70 border-loss/30"
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${u.isActive ? "bg-profit" : "bg-loss"}`} />
              {u.isActive ? "Active" : "Suspended"}
            </span>
          </div>
        );
      },
    },
    {
      id: "subscription",
      header: "Plan & Strategy Access",
      cell: ({ row }) => {
        const ent = row.original.entitlement;
        if (!ent) return <span className="text-xs text-muted-foreground">—</span>;
        const isUnlimited = ent.isOwnerBypass || ent.plan === "UNLIMITED";
        const stratText = isUnlimited || ent.allowAllStrategies
          ? "All strategies"
          : ent.allowedStrategies?.length
            ? ent.allowedStrategies.join(", ")
            : "0 strategies";
        const modeText = ent.allowLiveTrading ? "Live + Paper" : "Paper only";
        const cycleLabel =
          ent.billingCycle === "ANNUAL" ? "Annual" : ent.billingCycle === "QUARTERLY" ? "Quarterly" : "Monthly";
        const ipText =
          ent.staticIp?.mode === "SERVER_DIRECT"
            ? "Server IP"
            : ent.staticIp?.effectiveIp
              ? `IP ${ent.staticIp.effectiveIp}`
              : ent.allowLiveTrading
                ? "IP Pending"
                : null;
        const strategySummary = isUnlimited
          ? "All pages · All strategies · Never expires"
          : `${stratText} (${modeText}) · ${cycleLabel} · ${ent.expiresAt ? `${ent.daysRemaining ?? 0}d left` : ent.status}`;
        return (
          <div className="space-y-0.5 min-w-[180px]">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span
                className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                  isUnlimited
                    ? "bg-brand-subtle text-accent-foreground border-primary/30"
                    : ent.isActive
                      ? "bg-profit-subtle text-profit border-profit/30"
                      : "bg-loss-subtle text-loss border-loss/30"
                }`}
              >
                {ent.planName}
              </span>
              {ipText && (
                <span
                  className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                    ent.staticIp?.readyForLive
                      ? "bg-muted/60 text-foreground border-border"
                      : "bg-warn-subtle text-warn border-warn/40"
                  }`}
                >
                  {ipText}
                </span>
              )}
            </div>
            <p className="text-[11px] text-muted-foreground truncate max-w-[240px]" title={strategySummary}>
              {strategySummary}
            </p>
          </div>
        );
      },
    },
    {
      id: "activity",
      header: "Usage",
      cell: ({ row }) => {
        const u = row.original;
        return (
          <div className="text-[11px] space-y-0.5">
            <div className="flex items-center gap-1.5 font-medium">
              <span
                className={`h-1.5 w-1.5 rounded-full ${u.hasActiveSession ? "bg-warn animate-pulse" : "bg-muted-foreground/40"}`}
              />
              <span className={u.hasActiveSession ? "text-foreground" : "text-muted-foreground"}>
                {u.hasActiveSession ? `Online (${u.sessionCount})` : "Offline"}
              </span>
            </div>
            <p className="text-muted-foreground">
              {u.brokerAccountsCount} broker · {u.strategiesCount} strat
            </p>
          </div>
        );
      },
    },
    {
      id: "actions",
      header: () => <div className="text-right">Manage</div>,
      cell: ({ row }) => {
        const u = row.original;
        const isSelf = u.id === h.currentUserId;
        return (
          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => h.onManageAccess(u)}
              className="h-8 gap-1.5 text-xs"
            >
              <CreditCard className="h-3.5 w-3.5 text-primary" />
              Access
            </Button>

            <OverflowMenu label={`More actions for ${u.name}`}>
              {(close) => (
                <>
                  <MenuItem
                    icon={<KeyRound className="h-3.5 w-3.5" />}
                    onClick={() => {
                      close();
                      h.onResetPassword(u);
                    }}
                  >
                    Reset Password
                  </MenuItem>
                  <MenuItem
                    icon={<LogOut className="h-3.5 w-3.5" />}
                    onClick={() => {
                      close();
                      h.onForceLogout(u);
                    }}
                  >
                    Force Logout Sessions
                  </MenuItem>
                  <MenuItem
                    icon={<Lock className="h-3.5 w-3.5" />}
                    disabled={isSelf}
                    onClick={() => {
                      close();
                      h.onToggleStatus(u);
                    }}
                  >
                    {u.isActive ? "Suspend Login" : "Activate Login"}
                  </MenuItem>
                  <MenuItem
                    icon={<Shield className="h-3.5 w-3.5" />}
                    disabled={isSelf}
                    onClick={() => {
                      close();
                      h.onToggleRole(u);
                    }}
                  >
                    {u.role === "ADMIN" ? "Demote to Trader" : "Promote to Admin"}
                  </MenuItem>
                  <MenuItem
                    icon={<Trash2 className="h-3.5 w-3.5" />}
                    danger
                    disabled={isSelf}
                    onClick={() => {
                      close();
                      h.onDelete(u);
                    }}
                  >
                    Delete Account
                  </MenuItem>
                </>
              )}
            </OverflowMenu>
          </div>
        );
      },
    },
  ];
}
