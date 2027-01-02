import type { AppPageModule, BillingCycle, StaticIpMode, UserEntitlement } from "@/store";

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
  maskedProxy?: string | null;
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
  billingCycle: BillingCycle;
  durationDays: string;
  maxLiveStrategies: string;
  allowAllStrategies: boolean;
  allowedStrategies: string[];
  allowedPages: AppPageModule[];
  allowLiveTrading: boolean;
  allowScanners: boolean;
  notes: string;
  staticIpMode: StaticIpMode;
  assignedStaticIp: string;
  proxyUrl: string;
  clearProxy: boolean;
  staticIpLabel: string;
}

export interface CreateUserDraft {
  name: string;
  email: string;
  password: string;
  role: "USER" | "ADMIN";
  plan: PlanId;
  billingCycle: BillingCycle;
  durationDays: string;
  allowAllStrategies: boolean;
  allowedStrategies: string[];
  allowedPages: AppPageModule[];
  staticIpMode: StaticIpMode;
  assignedStaticIp: string;
  proxyUrl: string;
  staticIpLabel: string;
}

export interface PlanPreset {
  id: PlanId;
  label: string;
  priceLabel: string;
  priceMonthly: number;
  priceQuarterly: number;
  priceAnnual: number;
  includesStaticIp: boolean;
  shortDesc: string;
  maxLive: number;
  live: boolean;
  scanners: boolean;
  allStrategies: boolean;
  defaultPages: AppPageModule[];
}

export const BILLING_CYCLE_OPTIONS: {
  id: BillingCycle;
  label: string;
  days: string;
  badge?: string;
}[] = [
  { id: "MONTHLY", label: "Monthly", days: "30" },
  { id: "QUARTERLY", label: "Quarterly", days: "90", badge: "Save ~10%" },
  { id: "ANNUAL", label: "Annual", days: "365", badge: "Save ~20%" },
];

export const STATIC_IP_MODE_CHOICES: {
  id: StaticIpMode;
  label: string;
  hint: string;
}[] = [
  { id: "NONE", label: "None (Paper Only)", hint: "No Live Static IP needed" },
  { id: "DEDICATED_MANAGED", label: "Managed Static IP", hint: "StaticIP.in included in Live plan" },
  { id: "BYO_PROXY", label: "BYO Static Proxy", hint: "Client's own relay/VPS proxy" },
  { id: "SERVER_DIRECT", label: "Server Direct IP", hint: "Uses cloud host IP (Owner only)" },
];

export const PLAN_PRESETS: PlanPreset[] = [
  {
    id: "SINGLE_STRATEGY",
    label: "Single Strategy",
    priceLabel: "₹1,500/mo",
    priceMonthly: 1500,
    priceQuarterly: 4099,
    priceAnnual: 14999,
    includesStaticIp: true,
    shortDesc: "1 Live + Static IP",
    maxLive: 1,
    live: true,
    scanners: true,
    allStrategies: false,
    defaultPages: ["DASHBOARD", "STRATEGIES", "PAPER_TRADES", "BROKERS", "SCANNERS"],
  },
  {
    id: "PRO",
    label: "Pro Multi",
    priceLabel: "₹2,499/mo",
    priceMonthly: 2499,
    priceQuarterly: 6799,
    priceAnnual: 23999,
    includesStaticIp: true,
    shortDesc: "2 Live + Static IP",
    maxLive: 2,
    live: true,
    scanners: true,
    allStrategies: true,
    defaultPages: ["DASHBOARD", "STRATEGIES", "PAPER_TRADES", "BROKERS", "SCANNERS"],
  },
  {
    id: "ELITE",
    label: "Elite Scale",
    priceLabel: "₹3,999/mo",
    priceMonthly: 3999,
    priceQuarterly: 10799,
    priceAnnual: 38399,
    includesStaticIp: true,
    shortDesc: "5 Live + Static IP",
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
    priceMonthly: 0,
    priceQuarterly: 0,
    priceAnnual: 0,
    includesStaticIp: true,
    shortDesc: "No Limits",
    maxLive: -1,
    live: true,
    scanners: true,
    allStrategies: true,
    defaultPages: ["DASHBOARD", "STRATEGIES", "PAPER_TRADES", "BROKERS", "SCANNERS"],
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
  const rawPlan = ent?.plan as PlanId | undefined;
  const normalizedPlan: PlanId =
    rawPlan && rawPlan !== "FREE" && rawPlan !== "PAPER" ? rawPlan : "SINGLE_STRATEGY";
  return {
    plan: normalizedPlan,
    status: (ent?.status as SubStatus) ?? "EXPIRED",
    billingCycle: ent?.billingCycle ?? "MONTHLY",
    durationDays: ent?.daysRemaining && ent.daysRemaining > 0 ? String(ent.daysRemaining) : "30",
    maxLiveStrategies: String(ent?.maxLiveStrategies ?? 1),
    allowAllStrategies: ent?.allowAllStrategies ?? false,
    allowedStrategies: ent?.allowedStrategies ? [...ent.allowedStrategies] : [],
    allowedPages: ent?.allowedPages ? [...ent.allowedPages] : ["DASHBOARD", "STRATEGIES", "PAPER_TRADES", "BROKERS", "SCANNERS"],
    allowLiveTrading: ent?.allowLiveTrading ?? true,
    allowScanners: ent?.allowScanners ?? true,
    notes: ent?.notes ?? "",
    staticIpMode: ent?.staticIp?.mode ?? "DEDICATED_MANAGED",
    assignedStaticIp: ent?.staticIp?.assignedIp ?? "",
    proxyUrl: "",
    clearProxy: false,
    staticIpLabel: ent?.staticIp?.label ?? "",
  };
}
