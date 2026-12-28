import type { UserEntitlement } from "@/store";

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

export interface SubscriptionDraft {
  plan: PlanId;
  status: SubStatus;
  durationDays: string;
  maxLiveStrategies: string;
  allowedStrategies: string[];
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
  allowedStrategies: string[];
}

export interface PlanPreset {
  id: PlanId;
  label: string;
  priceLabel: string;
  shortDesc: string;
  maxLive: number;
  live: boolean;
  scanners: boolean;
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
  },
  {
    id: "SINGLE_STRATEGY",
    label: "Single Strategy",
    priceLabel: "₹999/mo",
    shortDesc: "1 Live Slot",
    maxLive: 1,
    live: true,
    scanners: true,
  },
  {
    id: "PRO",
    label: "Pro Multi",
    priceLabel: "₹1,499/mo",
    shortDesc: "2 Live Slots",
    maxLive: 2,
    live: true,
    scanners: true,
  },
  {
    id: "ELITE",
    label: "Elite Scale",
    priceLabel: "₹2,499/mo",
    shortDesc: "5 Live Slots",
    maxLive: 5,
    live: true,
    scanners: true,
  },
  {
    id: "UNLIMITED",
    label: "Owner Unlimited",
    priceLabel: "Full Access",
    shortDesc: "No Limits",
    maxLive: -1,
    live: true,
    scanners: true,
  },
  {
    id: "FREE",
    label: "Free Trial",
    priceLabel: "₹0",
    shortDesc: "Paper Only",
    maxLive: 0,
    live: false,
    scanners: false,
  },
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
    allowedStrategies: ent?.allowedStrategies ? [...ent.allowedStrategies] : [],
    allowLiveTrading: ent?.allowLiveTrading ?? false,
    allowScanners: ent?.allowScanners ?? true,
    notes: ent?.notes ?? "",
  };
}
