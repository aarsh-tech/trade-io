import {
  Activity,
  BarChart3,
  BookOpen,
  Boxes,
  ClipboardList,
  CreditCard,
  Crosshair,
  LayoutDashboard,
  Layers,
  Plug,
  ScanSearch,
  Settings,
  ShieldCheck,
  TrendingUp,
  Wallet,
  Zap,
  type LucideIcon,
} from "lucide-react";

import type { AppPageModule } from "@/store";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  module: AppPageModule | "ACCOUNT" | "ADMIN";
  /** Shown as a small "Live" marker next to the label. */
  live?: boolean;
}

export interface NavGroup {
  title: string;
  items: NavItem[];
}

/** Single source for the sidebar, the mobile "More" sheet and the top-bar page title. */
export const NAV_GROUPS: NavGroup[] = [
  {
    title: "Trade",
    items: [
      { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard, module: "DASHBOARD" },
      { href: "/positions", label: "Positions", icon: Activity, module: "PAPER_TRADES" },
      { href: "/orders", label: "Orders", icon: ClipboardList, module: "PAPER_TRADES" },
      { href: "/portfolio", label: "Portfolio", icon: Wallet, module: "BROKERS" },
    ],
  },
  {
    title: "Automate",
    items: [
      { href: "/strategies", label: "Strategies", icon: TrendingUp, module: "STRATEGIES" },
      { href: "/brokers", label: "Brokers", icon: Plug, module: "BROKERS" },
    ],
  },
  {
    title: "Discover",
    items: [
      { href: "/live-screener", label: "OHL Screener", icon: ScanSearch, live: true, module: "SCANNERS" },
      { href: "/in-play-radar", label: "In-Play Radar", icon: Crosshair, live: true, module: "SCANNERS" },
      { href: "/oi-buildup", label: "OI Build-up", icon: BarChart3, live: true, module: "SCANNERS" },
      { href: "/order-blocks", label: "Order Blocks", icon: Boxes, live: true, module: "SCANNERS" },
      { href: "/swing-scanner", label: "Swing Scanner", icon: Layers, module: "SCANNERS" },
      { href: "/intraday-picks", label: "Intraday Picks", icon: Zap, module: "SCANNERS" },
    ],
  },
  {
    title: "Reports",
    items: [
      { href: "/ledger", label: "P&L Ledger", icon: BookOpen, module: "PAPER_TRADES" },
      { href: "/subscription", label: "Plan & Access", icon: CreditCard, module: "ACCOUNT" },
      { href: "/settings", label: "Settings", icon: Settings, module: "ACCOUNT" },
    ],
  },
];

export const ADMIN_NAV: NavItem[] = [{ href: "/admin/users", label: "User Access", icon: ShieldCheck, module: "ADMIN" }];

/** Tabs pinned to the mobile bottom bar; everything else lives in the "More" sheet. */
export const MOBILE_PRIMARY_HREFS = ["/dashboard", "/strategies", "/positions", "/orders"];

export function isActivePath(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`);
}

const PAGE_TITLES: { prefix: string; title: string }[] = [
  { prefix: "/strategies/new", title: "New Strategy" },
  { prefix: "/brokers/callback", title: "Broker Login" },
  ...NAV_GROUPS.flatMap((g) => g.items).map((i) => ({ prefix: i.href, title: i.label })),
  ...ADMIN_NAV.map((i) => ({ prefix: i.href, title: i.label })),
  { prefix: "/admin", title: "Admin" },
];

export function pageTitleFor(pathname: string) {
  return PAGE_TITLES.find((p) => isActivePath(pathname, p.prefix))?.title ?? "";
}

export const ALL_NAV_ITEMS: NavItem[] = NAV_GROUPS.flatMap((g) => g.items);
