"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useAuthStore } from "@/store";
import { DataTable } from "@/components/ui/data-table";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { AlertTriangle, RefreshCw, Search, ShieldCheck, UserPlus } from "lucide-react";
import { toast } from "sonner";
import {
  useAdminUsers,
  UserStatsCards,
  UserAccessSheet,
  ProvisionUserDialog,
  ResetPasswordDialog,
  buildUserColumns,
  type AdminUser,
} from "@/features/admin-users";

type RoleFilter = "ALL" | "ADMIN" | "USER";
type PlanFilter = "ALL" | "UNLIMITED" | "LIVE" | "PAPER" | "EXPIRED";

export default function AdminUsersPage() {
  const { user: currentUser } = useAuthStore();
  const {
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
  } = useAdminUsers();

  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<RoleFilter>("ALL");
  const [planFilter, setPlanFilter] = useState<PlanFilter>("ALL");

  const [accessUser, setAccessUser] = useState<AdminUser | null>(null);
  const [resetUser, setResetUser] = useState<AdminUser | null>(null);
  const [provisionOpen, setProvisionOpen] = useState(false);

  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    description: string;
    confirmText: string;
    variant: "default" | "destructive";
    action: () => Promise<void>;
  }>({
    open: false,
    title: "",
    description: "",
    confirmText: "Confirm",
    variant: "default",
    action: async () => {},
  });

  function askConfirm(opts: Omit<typeof confirmState, "open">) {
    setConfirmState({ open: true, ...opts });
  }

  function handleToggleStatus(target: AdminUser) {
    if (target.id === currentUser?.id && target.isActive) {
      toast.error("You cannot suspend your own admin account");
      return;
    }
    const activating = !target.isActive;
    askConfirm({
      title: activating ? `Activate ${target.name}?` : `Suspend ${target.name}?`,
      description: activating
        ? "This user will regain access to sign in and run enabled strategies."
        : "This will immediately terminate active sessions and block sign-in.",
      confirmText: activating ? "Activate" : "Suspend",
      variant: activating ? "default" : "destructive",
      action: async () => {
        try {
          await toggleStatus(target);
        } catch (err: any) {
          toast.error("Failed to update status", { description: err?.response?.data?.message || err.message });
        }
      },
    });
  }

  function handleToggleRole(target: AdminUser) {
    if (target.id === currentUser?.id && target.role === "ADMIN") {
      toast.error("You cannot demote your own admin account");
      return;
    }
    const nextAdmin = target.role !== "ADMIN";
    askConfirm({
      title: nextAdmin ? `Promote ${target.name} to Admin?` : `Demote ${target.name} to Trader?`,
      description: nextAdmin
        ? "Admins gain full platform access plus user and subscription management."
        : "This user will only have standard trader access.",
      confirmText: nextAdmin ? "Promote" : "Demote",
      variant: "default",
      action: async () => {
        try {
          await toggleRole(target);
        } catch (err: any) {
          toast.error("Failed to update role", { description: err?.response?.data?.message || err.message });
        }
      },
    });
  }

  function handleForceLogout(target: AdminUser) {
    askConfirm({
      title: `Force logout ${target.name}?`,
      description: "Terminates all active sessions so the user must sign in again.",
      confirmText: "Force Logout",
      variant: "destructive",
      action: async () => {
        try {
          await revokeSessions(target);
        } catch (err: any) {
          toast.error("Failed to revoke sessions", { description: err?.response?.data?.message || err.message });
        }
      },
    });
  }

  function handleDelete(target: AdminUser) {
    if (target.id === currentUser?.id) {
      toast.error("You cannot delete your own account");
      return;
    }
    askConfirm({
      title: `Delete ${target.name} permanently?`,
      description: "Removes the user account, broker connections, and saved strategies permanently.",
      confirmText: "Delete Account",
      variant: "destructive",
      action: async () => {
        try {
          await deleteUser(target);
        } catch (err: any) {
          toast.error("Failed to delete user", { description: err?.response?.data?.message || err.message });
        }
      },
    });
  }

  const filteredUsers = useMemo(() => {
    const q = query.trim().toLowerCase();
    return users.filter((u) => {
      if (q && !u.name.toLowerCase().includes(q) && !u.email.toLowerCase().includes(q)) return false;
      if (roleFilter !== "ALL" && u.role !== roleFilter) return false;
      const ent = u.entitlement;
      if (planFilter === "UNLIMITED") return Boolean(ent?.isOwnerBypass || ent?.plan === "UNLIMITED");
      if (planFilter === "LIVE") return Boolean(ent?.isActive && ent?.allowLiveTrading && ent?.plan !== "UNLIMITED");
      if (planFilter === "PAPER") return Boolean(!ent?.allowLiveTrading && ent?.isActive);
      if (planFilter === "EXPIRED") return Boolean(ent && !ent.isActive);
      return true;
    });
  }, [users, query, roleFilter, planFilter]);

  const columns = useMemo(
    () =>
      buildUserColumns({
        currentUserId: currentUser?.id,
        onManageAccess: (u) => setAccessUser(u),
        onResetPassword: (u) => setResetUser(u),
        onForceLogout: handleForceLogout,
        onToggleStatus: handleToggleStatus,
        onToggleRole: handleToggleRole,
        onDelete: handleDelete,
      }),
    [currentUser?.id]
  );

  if (!loading && currentUser?.role !== "ADMIN") {
    return (
      <div className="flex flex-col items-center justify-center min-h-[70vh] p-6 text-center">
        <div className="h-14 w-14 rounded-lg bg-loss-subtle border border-loss/30 flex items-center justify-center text-loss mb-4">
          <AlertTriangle className="h-7 w-7" />
        </div>
        <h1 className="text-xl font-semibold text-foreground mb-1">Administrator Access Required</h1>
        <p className="text-sm text-muted-foreground max-w-md mb-5">
          Only administrator accounts can manage client credentials, strategy permissions, and monthly plans.
        </p>
        <Button asChild>
          <Link href="/dashboard">Return to Dashboard</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-7xl mx-auto animate-[fade-up_0.35s_ease_both]">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-lg bg-primary/15 text-primary border border-primary/30">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg sm:text-xl font-semibold tracking-tight text-foreground">
                User &amp; Access Management
              </h1>
              <Badge variant="secondary" className="text-[10px]">ADMIN</Badge>
            </div>
            <p className="text-xs sm:text-sm text-muted-foreground">
              Manage client accounts, monthly strategy subscriptions, and account security controls.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={fetchUsers} disabled={refreshing} className="gap-1.5">
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <Button size="sm" onClick={() => setProvisionOpen(true)} className="gap-1.5">
            <UserPlus className="h-4 w-4" />
            Provision User
          </Button>
        </div>
      </div>

      {/* KPI Ribbon */}
      <UserStatsCards stats={stats} users={users} loading={loading} />

      {/* Users Table Card */}
      <Card className="border-border/80">
        <CardContent className="p-4 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="relative flex-1 max-w-sm">
              <Search className="h-3.5 w-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by name or email..."
                className="pl-8 h-9 text-xs"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Tabs value={roleFilter} onValueChange={(v) => setRoleFilter(v as RoleFilter)}>
                <TabsList className="h-8">
                  <TabsTrigger value="ALL" className="px-2.5 py-1 text-xs">All Roles</TabsTrigger>
                  <TabsTrigger value="ADMIN" className="px-2.5 py-1 text-xs">Admins</TabsTrigger>
                  <TabsTrigger value="USER" className="px-2.5 py-1 text-xs">Traders</TabsTrigger>
                </TabsList>
              </Tabs>

              <Select value={planFilter} onValueChange={(v) => setPlanFilter(v as PlanFilter)}>
                <SelectTrigger className="h-8 w-[180px] bg-background text-xs font-medium" aria-label="Filter by subscription plan">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All Plans</SelectItem>
                  <SelectItem value="UNLIMITED">Owner / Unlimited</SelectItem>
                  <SelectItem value="LIVE">Paid Live Plans</SelectItem>
                  <SelectItem value="PAPER">Paper / Trial</SelectItem>
                  <SelectItem value="EXPIRED">Expired / Inactive</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <DataTable
            columns={columns}
            data={filteredUsers}
            isLoading={loading}
            pageSize={10}
            emptyMessage="No users match your current search or filter."
          />
        </CardContent>
      </Card>

      {/* Modular Slide-Over Sheet & Dialogs */}
      <UserAccessSheet
        user={accessUser}
        isSelf={accessUser?.id === currentUser?.id}
        onClose={() => setAccessUser(null)}
        onSaveSubscription={async (u, draft) => {
          try {
            await saveSubscription(u.id, u.name, draft);
          } catch (err: any) {
            toast.error("Failed to save subscription", { description: err?.response?.data?.message || err.message });
            throw err;
          }
        }}
        onResetPassword={(u) => setResetUser(u)}
        onForceLogout={handleForceLogout}
        onToggleStatus={handleToggleStatus}
        onToggleRole={handleToggleRole}
      />

      <ProvisionUserDialog
        open={provisionOpen}
        onOpenChange={setProvisionOpen}
        onProvision={provisionUser}
      />

      <ResetPasswordDialog
        user={resetUser}
        onClose={() => setResetUser(null)}
        onReset={resetPassword}
      />

      <ConfirmDialog
        open={confirmState.open}
        onOpenChange={(open) => setConfirmState((p) => ({ ...p, open }))}
        onConfirm={confirmState.action}
        title={confirmState.title}
        description={confirmState.description}
        variant={confirmState.variant}
        confirmText={confirmState.confirmText}
      />
    </div>
  );
}
