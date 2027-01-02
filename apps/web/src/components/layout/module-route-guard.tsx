"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuthStore } from "@/store";
import { canAccessModule, requiredModuleForPath } from "@/lib/entitlement";

export function ModuleRouteGuard({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const user = useAuthStore((s) => s.user);
  const required = requiredModuleForPath(pathname);

  if (!canAccessModule(user, required)) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[65vh] px-4 text-center">
        <div className="h-14 w-14 rounded-xl bg-muted border border-border flex items-center justify-center text-muted-foreground mb-4">
          <Lock className="h-6 w-6" />
        </div>
        <h1 className="text-lg font-semibold text-foreground">Module Not Included in Your Plan</h1>
        <p className="text-sm text-muted-foreground max-w-md mt-1 mb-5">
          Your current subscription ({user?.entitlement?.planName || "No Active Plan"}) does not grant access to this page.
        </p>
        <div className="flex items-center gap-2.5">
          <Button asChild variant="outline">
            <Link href="/dashboard">Back to Dashboard</Link>
          </Button>
          <Button asChild>
            <Link href="/subscription">View Plan &amp; Access</Link>
          </Button>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
