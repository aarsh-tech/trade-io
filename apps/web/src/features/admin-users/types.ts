import type { AppPageModule, UserEntitlement } from "@/store";

export type PlanId = "FREE" | "PAPER" | "SINGLE_STRATEGY" | "PRO" | "ELITE" | "UNLIMITED";
export type SubStatus = "ACTIVE" | "TRIAL" | "EXPIRED" | "CANCELLED";

export interface AdminUser {
  id: string;
  name: string;
  email: string;
  role: "ADMIN" | "USER";
  isActive: boolean;
  twoFaEnabled: boolean;
  createdAt: string;
  updatedAt: string;
  sessionCount: number;
  brokerAccountsCount: number;
  strategiesCount: number;
  hasActiveSession: boolean;
  lastActiveAt: string | null;
  entitlement?: UserEntitlement;
}

export interface AdminStats {
  totalUsers: number;
  activeUsers: number;
  totalAdmins: number;
  activeSessions: number;
}

export interface UserSessionRow {
  id: string;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
  expiresAt: string;
}

export interface AuditLogRow {
  id: string;
  userId: string;
  actorId: string | null;
  action: string;
  target: string | null;
  details: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
}

export interface SubscriptionDraft {
  plan: PlanId;
  status: SubStatus;
  durationDays: string;
  maxLiveStrategies: string;
  allowAllStrategies: boolean;
  allowedStrategies: string[];
  allowedPages: AppPageModule[];
  allowLiveTrading: boolean;
  allowScanners: boolean;
  notes: string;
}

export interface CreateUserDraft {
  name: string;
  email: string;
  password: string;
  role: "USER" | "ADMIN";
  plan: PlanId;
  durationDays: string;
  allowAllStrategies: boolean;
  allowedStrategies: string[];
  allowedPages: AppPageModule[];
}

export interface PlanPreset {
  id: PlanId;
  label: string;
  priceLabel: string;
  shortDesc: string;
  maxLive: number;
  live: boolean;
  scanners: boolean;
  allStrategies: boolean;
  defaultPages: AppPageModule[];
}

export const PLAN_PRESETS: PlanPreset[] = [
  {
    id: "PAPER",
    label: "Starter Paper",
    priceLabel: "₹499/mo",
    shortDesc: "Paper + Scanners",
    maxLive: 0,
    live: false,
    scanners: true,
    allStrategies: false,
    defaultPages: ["DASHBOARD", "STRATEGIES", "PAPER_TRADES", "SCANNERS"],
  },
  {
    id: "SINGLE_STRATEGY",
    label: "Single Strategy",
    priceLabel: "₹999/mo",
    shortDesc: "1 Live Slot",
    maxLive: 1,
    live: true,
    scanners: true,
    allStrategies: false,
    defaultPages: ["DASHBOARD", "STRATEGIES", "PAPER_TRADES", "BROKERS", "SCANNERS"],
  },
  {
    id: "PRO",
    label: "Pro Multi",
    priceLabel: "₹1,499/mo",
    shortDesc: "2 Live Slots",
    maxLive: 2,
    live: true,
    scanners: true,
    allStrategies: true,
    defaultPages: ["DASHBOARD", "STRATEGIES", "PAPER_TRADES", "BROKERS", "SCANNERS"],
  },
  {
    id: "ELITE",
    label: "Elite Scale",
    priceLabel: "₹2,499/mo",
    shortDesc: "5 Live Slots",
    maxLive: 5,
    live: true,
    scanners: true,
    allStrategies: true,
    defaultPages: ["DASHBOARD", "STRATEGIES", "PAPER_TRADES", "BROKERS", "SCANNERS"],
  },
  {
    id: "UNLIMITED",
    label: "Owner Unlimited",
    priceLabel: "Full Access",
    shortDesc: "No Limits",
    maxLive: -1,
    live: true,
    scanners: true,
    allStrategies: true,
    defaultPages: ["DASHBOARD", "STRATEGIES", "PAPER_TRADES", "BROKERS", "SCANNERS"],
  },
  {
    id: "FREE",
    label: "Free Trial",
    priceLabel: "₹0",
    shortDesc: "Paper Preview",
    maxLive: 0,
    live: false,
    scanners: false,
    allStrategies: false,
    defaultPages: ["DASHBOARD", "PAPER_TRADES"],
  },
];

export const PAGE_MODULE_CHOICES: { id: AppPageModule; label: string; hint: string }[] = [
  { id: "STRATEGIES", label: "Strategies", hint: "Create & run strategies" },
  { id: "PAPER_TRADES", label: "Orders & Ledger", hint: "Positions, Orders, P&L" },
  { id: "BROKERS", label: "Brokers & Portfolio", hint: "Live Zerodha & Funds" },
  { id: "SCANNERS", label: "Market Scanners", hint: "OHL, Radar, OI, OB, VCP" },
];

export const STRATEGY_CHOICES = [
  { id: "BREAKOUT_15MIN", label: "15-Min Index Breakout" },
  { id: "STOCKS_IN_PLAY", label: "Stocks-in-Play (Fade / ORB)" },
  { id: "EMA_VWAP_CROSSOVER", label: "Intraday Stock Picker" },
  { id: "NIFTY_OPTIONS_SCALPER", label: "Index Option Chain Scalper" },
  { id: "STOCK_IRON_CONDOR", label: "Stock Iron Condor" },
] as const;

export function draftFromUser(user: AdminUser): SubscriptionDraft {
  const ent = user.entitlement;
  return {
    plan: (ent?.plan as PlanId) ?? "PAPER",
    status: (ent?.status as SubStatus) ?? "ACTIVE",
    durationDays: ent?.daysRemaining && ent.daysRemaining > 0 ? String(ent.daysRemaining) : "30",
    maxLiveStrategies: String(ent?.maxLiveStrategies ?? 0),
    allowAllStrategies: ent?.allowAllStrategies ?? false,
    allowedStrategies: ent?.allowedStrategies ? [...ent.allowedStrategies] : [],
    allowedPages: ent?.allowedPages ? [...ent.allowedPages] : ["DASHBOARD", "STRATEGIES", "PAPER_TRADES", "SCANNERS"],
    allowLiveTrading: ent?.allowLiveTrading ?? false,
    allowScanners: ent?.allowScanners ?? true,
    notes: ent?.notes ?? "",
  };
}
