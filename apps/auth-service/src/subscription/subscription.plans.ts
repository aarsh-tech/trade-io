import {
  BillingCycle,
  Role,
  StaticIpMode,
  StrategyType,
  SubscriptionPlan,
  SubscriptionStatus,
} from '@prisma/client';

export const ACTIVE_STRATEGY_TYPES: StrategyType[] = [
  StrategyType.BREAKOUT_15MIN,
  StrategyType.EMA_VWAP_CROSSOVER,
  StrategyType.STOCKS_IN_PLAY,
  StrategyType.NIFTY_OPTIONS_SCALPER,
  StrategyType.STOCK_IRON_CONDOR,
];

export const APP_PAGE_MODULES = [
  'DASHBOARD',
  'STRATEGIES',
  'PAPER_TRADES',
  'BROKERS',
  'SCANNERS',
] as const;

export type AppPageModule = (typeof APP_PAGE_MODULES)[number];

export interface PlanDefinition {
  plan: SubscriptionPlan;
  name: string;
  tagline: string;
  priceMonthlyInr: number;
  priceQuarterlyInr: number;
  priceAnnualInr: number;
  includesStaticIp: boolean;
  staticIpNote: string;
  maxLiveStrategies: number; // -1 = unlimited
  allowLiveTrading: boolean;
  allowScanners: boolean;
  allowAllStrategies: boolean;
  defaultAllowedPages: AppPageModule[];
  features: string[];
  highlighted?: boolean;
  hiddenFromPublic?: boolean;
}

export const SUBSCRIPTION_PLANS: PlanDefinition[] = [
  {
    plan: SubscriptionPlan.FREE,
    name: 'Free Trial',
    tagline: 'Evaluate platform workspace in paper mode.',
    priceMonthlyInr: 0,
    priceQuarterlyInr: 0,
    priceAnnualInr: 0,
    includesStaticIp: false,
    staticIpNote: 'Paper workspace only — no Static IP required',
    maxLiveStrategies: 0,
    allowLiveTrading: false,
    allowScanners: false,
    allowAllStrategies: false,
    defaultAllowedPages: ['DASHBOARD', 'PAPER_TRADES'],
    features: [
      'Paper trading workspace',
      'Order & P&L ledger preview',
      'RMS Kill Switch & risk calculators',
      'Zero live broker execution',
    ],
  },
  {
    plan: SubscriptionPlan.PAPER,
    name: 'Starter Paper & Scanners',
    tagline: 'Full market scanners and paper execution before going live.',
    priceMonthlyInr: 499,
    priceQuarterlyInr: 1349,
    priceAnnualInr: 4799,
    includesStaticIp: false,
    staticIpNote: 'Paper & Scanners only — no Static IP required',
    maxLiveStrategies: 0,
    allowLiveTrading: false,
    allowScanners: true,
    allowAllStrategies: false,
    defaultAllowedPages: ['DASHBOARD', 'STRATEGIES', 'PAPER_TRADES', 'SCANNERS'],
    features: [
      'All live scanners (OHL, In-Play Radar, OI Build-up, Order Blocks, Swing VCP)',
      'Paper trading on admin-enabled strategies',
      'P&L Ledger & contract-note charge simulation',
      'Zero live broker execution (no Static IP needed)',
    ],
  },
  {
    plan: SubscriptionPlan.SINGLE_STRATEGY,
    name: 'Single Strategy Live',
    tagline: 'Run 1 automated strategy live with your own dedicated Static IP included.',
    priceMonthlyInr: 1199,
    priceQuarterlyInr: 3299,
    priceAnnualInr: 11999,
    includesStaticIp: true,
    staticIpNote: '1 Dedicated Static IP proxy included (Zero extra IP fee)',
    maxLiveStrategies: 1,
    allowLiveTrading: true,
    allowScanners: true,
    allowAllStrategies: false,
    defaultAllowedPages: ['DASHBOARD', 'STRATEGIES', 'PAPER_TRADES', 'BROKERS', 'SCANNERS'],
    highlighted: true,
    features: [
      '1 live automated strategy slot (e.g. 15-Min Index Breakout or In-Play Fade)',
      '1 Dedicated Static IP proxy included for your Zerodha Kite Connect App',
      '09:15 IST Auto-Start + custom EOD Square-Off & Cutoff controls',
      'Full market scanners, RMS Daily Loss Shield & Telegram alerts',
    ],
  },
  {
    plan: SubscriptionPlan.PRO,
    name: 'Pro Multi-Strategy',
    tagline: 'Combine Index & Equity intraday engines with Dedicated Static IP included.',
    priceMonthlyInr: 1699,
    priceQuarterlyInr: 4599,
    priceAnnualInr: 16799,
    includesStaticIp: true,
    staticIpNote: '1 Dedicated Static IP proxy included (Zero extra IP fee)',
    maxLiveStrategies: 2,
    allowLiveTrading: true,
    allowScanners: true,
    allowAllStrategies: true,
    defaultAllowedPages: ['DASHBOARD', 'STRATEGIES', 'PAPER_TRADES', 'BROKERS', 'SCANNERS'],
    features: [
      'Up to 2 live automated strategies simultaneously',
      '1 Dedicated Static IP proxy included for live Kite order routing',
      'Access to all supported intraday & options strategies',
      'All live scanners + RMS Kill Switch & Daily Loss Shield',
    ],
  },
  {
    plan: SubscriptionPlan.ELITE,
    name: 'Elite Scale',
    tagline: 'Full multi-engine portfolio execution with Dedicated Static IP included.',
    priceMonthlyInr: 2699,
    priceQuarterlyInr: 7299,
    priceAnnualInr: 26399,
    includesStaticIp: true,
    staticIpNote: '1 Dedicated Static IP proxy included + priority provisioning',
    maxLiveStrategies: 5,
    allowLiveTrading: true,
    allowScanners: true,
    allowAllStrategies: true,
    defaultAllowedPages: ['DASHBOARD', 'STRATEGIES', 'PAPER_TRADES', 'BROKERS', 'SCANNERS'],
    features: [
      'Up to 5 live automated strategies simultaneously',
      '1 Dedicated Static IP proxy included + priority IP provisioning',
      'All engines: Index Breakout, Stocks-in-Play, Option Scalper, Iron Condor, EMA-VWAP',
      'All live scanners, Swing VCP analytics & priority RMS tuning',
    ],
  },
  {
    plan: SubscriptionPlan.UNLIMITED,
    name: 'Owner / Unlimited',
    tagline: 'Full unrestricted platform access.',
    priceMonthlyInr: 0,
    priceQuarterlyInr: 0,
    priceAnnualInr: 0,
    includesStaticIp: true,
    staticIpNote: 'Server Direct / Dedicated Static IP enabled',
    maxLiveStrategies: -1,
    allowLiveTrading: true,
    allowScanners: true,
    allowAllStrategies: true,
    defaultAllowedPages: ['DASHBOARD', 'STRATEGIES', 'PAPER_TRADES', 'BROKERS', 'SCANNERS'],
    hiddenFromPublic: true,
    features: [
      'Unlimited live and paper strategies',
      'All scanners, admin controls, and execution engines unlocked',
      'No subscription expiry',
    ],
  },
];

export const PLAN_BY_ID = new Map<SubscriptionPlan, PlanDefinition>(
  SUBSCRIPTION_PLANS.map((p) => [p.plan, p]),
);

export const BILLING_CYCLE_DAYS: Record<BillingCycle, number> = {
  MONTHLY: 30,
  QUARTERLY: 90,
  ANNUAL: 365,
};

export const NO_GUARANTEED_RETURNS_POLICY = {
  version: '2026-12-v1',
  title: 'No Guaranteed Returns & Algorithmic Trading Risk Policy',
  points: [
    'Tradeio provides automated trade-execution software only and is not a SEBI-registered Investment Adviser, Portfolio Manager (PMS), or profit-sharing scheme.',
    'There are NO guaranteed profits, fixed returns, or assured monthly income. Backtests and historical simulations do not guarantee future performance.',
    'Per SEBI studies on individual F&O traders, ~9 out of 10 individual traders in equity derivatives incurred net losses, plus substantial statutory & brokerage costs.',
    'Clients connect their own Zerodha Kite Connect API credentials, maintain their own broker funds, choose their own strategy parameters and rupee stop-loss limits, and retain full control via the Kill Switch and manual Square-Off.',
    'Subscription fees cover software access, dedicated static IP proxy infrastructure (on Live plans), and execution tooling only and are independent of trading profits or losses.',
  ],
};

export interface SubscriptionUserLike {
  id: string;
  email: string;
  role: Role;
  subscriptionPlan?: SubscriptionPlan | null;
  subscriptionStatus?: SubscriptionStatus | null;
  billingCycle?: BillingCycle | null;
  subscriptionStartsAt?: Date | string | null;
  subscriptionExpiresAt?: Date | string | null;
  maxLiveStrategies?: number | null;
  allowAllStrategies?: boolean | null;
  allowedStrategies?: StrategyType[] | null;
  allowedPages?: string[] | null;
  allowLiveTrading?: boolean | null;
  allowScanners?: boolean | null;
  subscriptionNotes?: string | null;
  riskAcceptedAt?: Date | string | null;
  staticIpMode?: StaticIpMode | null;
  assignedStaticIp?: string | null;
  proxyUrlEnc?: string | null;
  staticIpLabel?: string | null;
}

export interface StaticIpEntitlement {
  mode: StaticIpMode;
  assignedIp: string | null;
  label: string | null;
  hasProxyConfigured: boolean;
  effectiveIp: string | null;
  readyForLive: boolean;
}

export interface EffectiveEntitlement {
  plan: SubscriptionPlan;
  planName: string;
  status: SubscriptionStatus;
  billingCycle: BillingCycle;
  isActive: boolean;
  isOwnerBypass: boolean;
  allowLiveTrading: boolean;
  allowScanners: boolean;
  allowAllStrategies: boolean;
  maxLiveStrategies: number; // -1 = unlimited
  allowedStrategies: StrategyType[];
  allowedPages: AppPageModule[];
  startsAt: string | null;
  expiresAt: string | null;
  daysRemaining: number | null;
  riskAcceptedAt: string | null;
  notes: string | null;
  staticIp: StaticIpEntitlement;
}

export function resolveServerStaticIp(): string {
  return (process.env.PUBLIC_STATIC_IP || '15.135.45.92').trim();
}

export function resolveStaticIpEntitlement(
  user: SubscriptionUserLike,
  isOwnerOrUnlimited: boolean,
): StaticIpEntitlement {
  const serverIp = resolveServerStaticIp();
  const hasProxyConfigured = Boolean(user.proxyUrlEnc && user.proxyUrlEnc.trim());
  const assignedIp = user.assignedStaticIp ? user.assignedStaticIp.trim() || null : null;
  const label = user.staticIpLabel ? user.staticIpLabel.trim() || null : null;

  let mode: StaticIpMode = user.staticIpMode ?? StaticIpMode.NONE;
  if (isOwnerOrUnlimited && mode === StaticIpMode.NONE) {
    mode = StaticIpMode.SERVER_DIRECT;
  }

  if (mode === StaticIpMode.SERVER_DIRECT) {
    return {
      mode,
      assignedIp,
      label: label || 'Cloud Execution Server IP',
      hasProxyConfigured,
      effectiveIp: serverIp,
      readyForLive: true,
    };
  }

  if (mode === StaticIpMode.DEDICATED_MANAGED || mode === StaticIpMode.BYO_PROXY) {
    return {
      mode,
      assignedIp,
      label,
      hasProxyConfigured,
      effectiveIp: assignedIp,
      readyForLive: Boolean(assignedIp && hasProxyConfigured),
    };
  }

  return {
    mode: StaticIpMode.NONE,
    assignedIp: null,
    label,
    hasProxyConfigured,
    effectiveIp: null,
    readyForLive: isOwnerOrUnlimited,
  };
}

/**
 * Owner / Admin bypass ensures Aarsh's account (and any ADMIN account) always retains full,
 * unrestricted access to all strategies, scanners, and live execution controls.
 */
export function isOwnerAccount(user: { role?: Role | string | null; email?: string | null }): boolean {
  if (!user) return false;
  if (user.role === Role.ADMIN || user.role === 'ADMIN') return true;
  const email = (user.email || '').trim().toLowerCase();
  if (!email) return false;
  const configured = (process.env.OWNER_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (configured.includes(email)) return true;
  const localPart = email.split('@')[0] || '';
  return localPart === 'aarsh' || localPart.startsWith('aarsh.');
}

export function resolveEffectiveEntitlement(
  user: SubscriptionUserLike,
  now: Date = new Date(),
): EffectiveEntitlement {
  const riskAcceptedAt = user.riskAcceptedAt
    ? new Date(user.riskAcceptedAt).toISOString()
    : null;
  const billingCycle = user.billingCycle ?? BillingCycle.MONTHLY;

  if (isOwnerAccount(user) || user.subscriptionPlan === SubscriptionPlan.UNLIMITED) {
    return {
      plan: SubscriptionPlan.UNLIMITED,
      planName: 'Owner / Unlimited',
      status: SubscriptionStatus.ACTIVE,
      billingCycle,
      isActive: true,
      isOwnerBypass: isOwnerAccount(user),
      allowLiveTrading: true,
      allowScanners: true,
      allowAllStrategies: true,
      maxLiveStrategies: -1,
      allowedStrategies: [],
      allowedPages: [...APP_PAGE_MODULES],
      startsAt: user.subscriptionStartsAt ? new Date(user.subscriptionStartsAt).toISOString() : null,
      expiresAt: null,
      daysRemaining: null,
      riskAcceptedAt,
      notes: user.subscriptionNotes ?? null,
      staticIp: resolveStaticIpEntitlement(user, true),
    };
  }

  const plan = user.subscriptionPlan ?? SubscriptionPlan.PAPER;
  const def = PLAN_BY_ID.get(plan) ?? PLAN_BY_ID.get(SubscriptionPlan.PAPER)!;
  const rawStatus = user.subscriptionStatus ?? SubscriptionStatus.ACTIVE;
  const expiresDate = user.subscriptionExpiresAt ? new Date(user.subscriptionExpiresAt) : null;
  const isExpiredByTime = Boolean(expiresDate && expiresDate.getTime() <= now.getTime());

  let effectiveStatus = rawStatus;
  if (isExpiredByTime && (rawStatus === SubscriptionStatus.ACTIVE || rawStatus === SubscriptionStatus.TRIAL)) {
    effectiveStatus = SubscriptionStatus.EXPIRED;
  }

  const isActive =
    effectiveStatus === SubscriptionStatus.ACTIVE || effectiveStatus === SubscriptionStatus.TRIAL;

  const daysRemaining = expiresDate
    ? Math.max(0, Math.ceil((expiresDate.getTime() - now.getTime()) / (24 * 60 * 60 * 1000)))
    : null;

  const validPages =
    Array.isArray(user.allowedPages) && user.allowedPages.length > 0
      ? user.allowedPages.filter((p): p is AppPageModule =>
          (APP_PAGE_MODULES as readonly string[]).includes(p),
        )
      : [...def.defaultAllowedPages];

  const allowScanners = isActive && (user.allowScanners ?? def.allowScanners);
  const effectivePages = validPages.filter((p) => {
    if (p === 'SCANNERS' && !allowScanners) return false;
    return true;
  });

  return {
    plan,
    planName: def.name,
    status: effectiveStatus,
    billingCycle,
    isActive,
    isOwnerBypass: false,
    allowLiveTrading: isActive && (user.allowLiveTrading ?? def.allowLiveTrading),
    allowScanners,
    allowAllStrategies: user.allowAllStrategies ?? def.allowAllStrategies,
    maxLiveStrategies: isActive ? (user.maxLiveStrategies ?? def.maxLiveStrategies) : 0,
    allowedStrategies: Array.isArray(user.allowedStrategies) ? user.allowedStrategies : [],
    allowedPages: effectivePages,
    startsAt: user.subscriptionStartsAt ? new Date(user.subscriptionStartsAt).toISOString() : null,
    expiresAt: expiresDate ? expiresDate.toISOString() : null,
    daysRemaining,
    riskAcceptedAt,
    notes: user.subscriptionNotes ?? null,
    staticIp: resolveStaticIpEntitlement(user, false),
  };
}
