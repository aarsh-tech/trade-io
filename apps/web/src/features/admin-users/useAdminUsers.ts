"use client";

import { useCallback, useEffect, useState } from "react";
import { adminApi } from "@/lib/api";
import { toast } from "sonner";
import {
  PLAN_PRESETS,
  type AdminStats,
  type AdminUser,
  type CreateUserDraft,
  type SubscriptionDraft,
} from "./types";

const EMPTY_STATS: AdminStats = {
  totalUsers: 0,
  activeUsers: 0,
  totalAdmins: 0,
  activeSessions: 0,
};

export function useAdminUsers() {
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [stats, setStats] = useState<AdminStats>(EMPTY_STATS);
  const [users, setUsers] = useState<AdminUser[]>([]);

  const fetchUsers = useCallback(async () => {
    try {
      setRefreshing(true);
      const res = await adminApi.listUsers();
      if (res.data?.success && res.data?.data) {
        setStats(res.data.data.stats || EMPTY_STATS);
        setUsers(res.data.data.users || []);
      }
    } catch (err: any) {
      toast.error("Failed to load users", {
        description: err?.response?.data?.message || err.message,
      });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    fetchUsers();
  }, [fetchUsers]);

  async function saveSubscription(userId: string, name: string, draft: SubscriptionDraft) {
    const days = parseInt(draft.durationDays, 10);
    await adminApi.updateSubscription(userId, {
      plan: draft.plan,
      status: draft.status,
      billingCycle: draft.billingCycle,
      durationDays:
        draft.plan === "UNLIMITED" || draft.plan === "FREE"
          ? undefined
          : Number.isFinite(days) && days > 0
            ? days
            : 30,
      maxLiveStrategies: parseInt(draft.maxLiveStrategies, 10) || 0,
      allowAllStrategies: draft.plan === "UNLIMITED" ? true : draft.allowAllStrategies,
      allowedStrategies: draft.allowedStrategies,
      allowedPages: Array.from(new Set(["DASHBOARD", ...draft.allowedPages])),
      allowLiveTrading: draft.allowLiveTrading,
      allowScanners: draft.allowScanners,
      notes: draft.notes.trim() || null,
      staticIpMode: draft.staticIpMode,
      assignedStaticIp: draft.assignedStaticIp.trim() || null,
      proxyUrl: draft.clearProxy ? "" : draft.proxyUrl.trim() || undefined,
      staticIpLabel: draft.staticIpLabel.trim() || null,
    });
    toast.success(`Updated plan & access for ${name}`);
    await fetchUsers();
  }

  async function provisionUser(draft: CreateUserDraft) {
    const res = await adminApi.createUser({
      name: draft.name.trim(),
      email: draft.email.trim().toLowerCase(),
      password: draft.password.trim() || undefined,
      role: draft.role,
    });

    const created = res.data?.data;
    const newUserId = created?.user?.id;
    const effectivePlan = draft.role === "ADMIN" ? "UNLIMITED" : draft.plan;
    const preset = PLAN_PRESETS.find((p) => p.id === effectivePlan);

    if (newUserId && preset) {
      const days = parseInt(draft.durationDays, 10);
      await adminApi.updateSubscription(newUserId, {
        plan: effectivePlan,
        status: "ACTIVE",
        billingCycle: draft.role === "ADMIN" ? "ANNUAL" : draft.billingCycle,
        durationDays:
          effectivePlan === "UNLIMITED" || effectivePlan === "FREE"
            ? undefined
            : Number.isFinite(days) && days > 0
              ? days
              : 30,
        maxLiveStrategies: preset.maxLive,
        allowAllStrategies: effectivePlan === "UNLIMITED" ? true : draft.allowAllStrategies,
        allowedStrategies: effectivePlan === "UNLIMITED" ? [] : draft.allowedStrategies,
        allowedPages: effectivePlan === "UNLIMITED" ? preset.defaultPages : Array.from(new Set(["DASHBOARD", ...draft.allowedPages])),
        allowLiveTrading: preset.live,
        allowScanners: preset.scanners,
        staticIpMode: draft.role === "ADMIN" ? "SERVER_DIRECT" : draft.staticIpMode,
        assignedStaticIp: draft.assignedStaticIp.trim() || null,
        proxyUrl: draft.proxyUrl.trim() || undefined,
        staticIpLabel: draft.staticIpLabel.trim() || null,
      });
    }

    toast.success("User account provisioned");
    await fetchUsers();
    return {
      email: created.user.email as string,
      name: created.user.name as string,
      password: created.temporaryPassword as string,
    };
  }

  async function toggleStatus(target: AdminUser) {
    const next = !target.isActive;
    await adminApi.updateStatus(target.id, next);
    toast.success(next ? `${target.name} activated` : `${target.name} suspended`);
    await fetchUsers();
  }

  async function toggleRole(target: AdminUser) {
    const nextRole = target.role === "ADMIN" ? "USER" : "ADMIN";
    await adminApi.updateRole(target.id, nextRole);
    toast.success(`${target.name} updated to ${nextRole}`);
    await fetchUsers();
  }

  async function resetPassword(targetId: string, customPass?: string) {
    const res = await adminApi.resetPassword(targetId, customPass?.trim() || undefined);
    toast.success("Password reset and old sessions terminated");
    await fetchUsers();
    return res.data?.data?.newPassword as string;
  }

  async function revokeSessions(target: AdminUser) {
    await adminApi.revokeSessions(target.id);
    toast.success(`Terminated all active sessions for ${target.name}`);
    await fetchUsers();
  }

  async function deleteUser(target: AdminUser) {
    await adminApi.deleteUser(target.id);
    toast.success(`Deleted account ${target.email}`);
    await fetchUsers();
  }

  return {
    loading,
    refreshing,
    stats,
    users,
    fetchUsers,
    saveSubscription,
    provisionUser,
    toggleStatus,
    toggleRole,
    resetPassword,
    revokeSessions,
    deleteUser,
  };
}
