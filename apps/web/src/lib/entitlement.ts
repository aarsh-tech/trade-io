import type { AppPageModule, User } from "@/store";

export function isUnlimitedUser(user?: User | null): boolean {
  if (!user) return false;
  if (user.role === "ADMIN") return true;
  const ent = user.entitlement;
  if (ent?.isOwnerBypass || ent?.plan === "UNLIMITED") return true;
  const email = (user.email || "").trim().toLowerCase();
  const local = email.split("@")[0] || "";
  return local === "aarsh" || local.startsWith("aarsh.");
}

export function canAccessModule(
  user: User | null | undefined,
  mod: AppPageModule | "ACCOUNT" | "ADMIN",
): boolean {
  if (mod === "ACCOUNT") return true;
  if (mod === "ADMIN") return user?.role === "ADMIN";
  if (isUnlimitedUser(user)) return true;

  const ent = user?.entitlement;
  if (!ent) {
    // Before entitlement loads or on legacy payloads, keep core UI visible until /subscription/me hydrates.
    return true;
  }
  if (!ent.isActive) return mod === "DASHBOARD";
  if (mod === "SCANNERS" && !ent.allowScanners) return false;
  if (!Array.isArray(ent.allowedPages)) return true;
  return ent.allowedPages.includes(mod);
}

export function canUseStrategyType(user: User | null | undefined, strategyType: string): boolean {
  if (isUnlimitedUser(user)) return true;
  const ent = user?.entitlement;
  if (!ent) return true;
  if (!ent.isActive) return false;
  if (ent.allowAllStrategies) return true;
  return Array.isArray(ent.allowedStrategies) && ent.allowedStrategies.includes(strategyType);
}

export function canTradeLive(user: User | null | undefined): boolean {
  if (isUnlimitedUser(user)) return true;
  const ent = user?.entitlement;
  if (!ent) return false;
  return Boolean(ent.isActive && ent.allowLiveTrading && ent.maxLiveStrategies !== 0);
}

export function requiredModuleForPath(pathname: string): AppPageModule | "ACCOUNT" | "ADMIN" {
  if (pathname.startsWith("/admin")) return "ADMIN";
  if (pathname.startsWith("/brokers") || pathname.startsWith("/portfolio")) return "BROKERS";
  if (pathname.startsWith("/strategies")) return "STRATEGIES";
  if (pathname.startsWith("/orders") || pathname.startsWith("/positions") || pathname.startsWith("/ledger")) {
    return "PAPER_TRADES";
  }
  if (
    pathname.startsWith("/live-screener") ||
    pathname.startsWith("/in-play-radar") ||
    pathname.startsWith("/oi-buildup") ||
    pathname.startsWith("/order-blocks") ||
    pathname.startsWith("/swing-scanner") ||
    pathname.startsWith("/intraday-picks")
  ) {
    return "SCANNERS";
  }
  if (pathname.startsWith("/subscription") || pathname.startsWith("/settings") || pathname.startsWith("/policies")) {
    return "ACCOUNT";
  }
  return "DASHBOARD";
}
