"use client";

import { Card, CardContent } from "@/components/ui/card";
import { Users, UserCheck, Radio, Crown } from "lucide-react";
import type { AdminStats, AdminUser } from "./types";

interface UserStatsCardsProps {
  stats: AdminStats;
  users: AdminUser[];
  loading: boolean;
}

export function UserStatsCards({ stats, users, loading }: UserStatsCardsProps) {
  const paidLiveCount = users.filter(
    (u) => u.entitlement?.isActive && u.entitlement?.allowLiveTrading
  ).length;

  const items = [
    {
      label: "Total Accounts",
      value: stats.totalUsers,
      sub: `${stats.totalAdmins} admin${stats.totalAdmins === 1 ? "" : "s"}`,
      icon: Users,
      tone: "bg-brand-subtle text-accent-foreground border-primary/30",
      valCls: "text-foreground",
    },
    {
      label: "Active Logins",
      value: stats.activeUsers,
      sub: "Allowed access",
      icon: UserCheck,
      tone: "bg-profit-subtle text-profit border-profit/30",
      valCls: "text-profit",
    },
    {
      label: "Live Execution",
      value: paidLiveCount,
      sub: "Paid / Unlimited",
      icon: Crown,
      tone: "bg-signal-subtle text-signal border-signal/30",
      valCls: "text-signal",
    },
    {
      label: "Online Sessions",
      value: stats.activeSessions,
      sub: "Active right now",
      icon: Radio,
      tone: "bg-warn-subtle text-warn border-warn/30",
      valCls: "text-warn",
    },
  ];

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <Card key={item.label} className="border-border/80">
            <CardContent className="p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider">
                  {item.label}
                </span>
                <div className={`p-1.5 rounded-md border ${item.tone}`}>
                  <Icon className="h-3.5 w-3.5" aria-hidden />
                </div>
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className={`text-2xl sm:text-3xl font-semibold tracking-tight ${item.valCls}`}>
                  {loading ? "..." : item.value}
                </span>
                <span className="text-[11px] text-muted-foreground truncate">{item.sub}</span>
              </div>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
