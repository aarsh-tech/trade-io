import { Role, StrategyType, SubscriptionPlan, SubscriptionStatus } from '@prisma/client';

export const ACTIVE_STRATEGY_TYPES: StrategyType[] = [
  StrategyType.BREAKOUT_15MIN,
  StrategyType.EMA_VWAP_CROSSOVER,
  StrategyType.STOCKS_IN_PLAY,
  StrategyType.NIFTY_OPTIONS_SCALPER,
  StrategyType.STOCK_IRON_CONDOR,
];

export interface PlanDefinition {
  plan: SubscriptionPlan;
  name: string;
  tagline: string;
  priceMonthlyInr: number;
  maxLiveStrategies: number; // -1 = unlimited
  allowLiveTrading: boolean;
  allowScanners: boolean;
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
    maxLiveStrategies: 0,
    allowLiveTrading: false,
    allowScanners: false,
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
    maxLiveStrategies: 0,
    allowLiveTrading: false,
    allowScanners: true,
    features: [
      'All live scanners (OHL, In-Play Radar, OI Build-up, Order Blocks, Swing VCP)',
      'Unlimited paper trading across supported strategies',
      'P&L Ledger & contract-note charge simulation',
      'Zero live broker execution',
    ],
  },
  {
    plan: SubscriptionPlan.SINGLE_STRATEGY,
    name: 'Single Strategy Live',
    tagline: 'Run 1 dedicated automated strategy live on your Zerodha account.',
    priceMonthlyInr: 999,
    maxLiveStrategies: 1,
    allowLiveTrading: true,
    allowScanners: true,
    highlighted: true,
    features: [
      '1 live automated strategy slot (e.g. 15-Min Index Breakout or In-Play Fade)',
      '09:15 IST Auto-Start + 15:05 IST Mandatory EOD Square-Off',
      'Server Static IP routing via your own Kite Connect App',
      'Full market scanners, RMS Daily Loss Shield & Telegram alerts',
    ],
  },
  {
    plan: SubscriptionPlan.PRO,
    name: 'Pro Multi-Strategy',
    tagline: 'Combine Index & Equity intraday engines with full scanner suite.',
    priceMonthlyInr: 1499,
    maxLiveStrategies: 2,
    allowLiveTrading: true,
    allowScanners: true,
    features: [
      'Up to 2 live automated strategies simultaneously',
      'Access to all supported intraday & options strategies',
      'All live scanners + 1-Click Radar bracket execution',
      'RMS Kill Switch, Daily Loss Shield & Telegram alerts',
    ],
  },
  {
    plan: SubscriptionPlan.ELITE,
    name: 'Elite Scale',
    tagline: 'Full multi-engine portfolio execution for active F&O desks.',
    priceMonthlyInr: 2499,
    maxLiveStrategies: 5,
    allowLiveTrading: true,
    allowScanners: true,
    features: [
      'Up to 5 live automated strategies simultaneously',
      'All engines: Index Breakout, Stocks-in-Play, Option Scalper, Iron Condor, EMA-VWAP',
      'All live scanners & Swing VCP analytics',
      'Priority support & custom RMS limits configuration',
    ],
  },
  {
    plan: SubscriptionPlan.UNLIMITED,
    name: 'Owner / Unlimited',
    tagline: 'Full unrestricted platform access.',
    priceMonthlyInr: 0,
    maxLiveStrategies: -1,
    allowLiveTrading: true,
    allowScanners: true,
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

export const NO_GUARANTEED_RETURNS_POLICY = {
  version: '2026-12-v1',
  title: 'No Guaranteed Returns & Algorithmic Trading Risk Policy',
  points: [
    'Tradeio provides automated trade-execution software only and is not a SEBI-registered Investment Adviser, Portfolio Manager (PMS), or profit-sharing scheme.',
    'There are NO guaranteed profits, fixed returns, or assured monthly income. Backtests and historical simulations do not guarantee future performance.',
    'Per SEBI studies on individual F&O traders, ~9 out of 10 individual traders in equity derivatives incurred net losses, plus substantial statutory & brokerage costs.',
    'Clients connect their own Zerodha Kite Connect API credentials, maintain their own broker funds, choose their own strategy parameters and rupee stop-loss limits, and retain full control via the Kill Switch and manual Square-Off.',
    'Subscription fees cover software access, infrastructure, and execution tooling only and are independent of trading profits or losses.',
  ],
};

export interface SubscriptionUserLike {
  id: string;
  email: string;
  role: Role;
  subscriptionPlan?: SubscriptionPlan | null;
  subscriptionStatus?: SubscriptionStatus | null;
  subscriptionStartsAt?: Date | string | null;
  subscriptionExpiresAt?: Date | string | null;
  maxLiveStrategies?: number | null;
  allowedStrategies?: StrategyType[] | null;
  allowLiveTrading?: boolean | null;
  allowScanners?: boolean | null;
  subscriptionNotes?: string | null;
  riskAcceptedAt?: Date | string | null;
}

export interface EffectiveEntitlement {
  plan: SubscriptionPlan;
  planName: string;
  status: SubscriptionStatus;
  isActive: boolean;
  isOwnerBypass: boolean;
  allowLiveTrading: boolean;
  allowScanners: boolean;
  maxLiveStrategies: number; // -1 = unlimited
  allowedStrategies: StrategyType[]; // empty = all active strategies allowed
  startsAt: string | null;
  expiresAt: string | null;
  daysRemaining: number | null;
  riskAcceptedAt: string | null;
  notes: string | null;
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

  if (isOwnerAccount(user) || user.subscriptionPlan === SubscriptionPlan.UNLIMITED) {
    return {
      plan: SubscriptionPlan.UNLIMITED,
      planName: 'Owner / Unlimited',
      status: SubscriptionStatus.ACTIVE,
      isActive: true,
      isOwnerBypass: isOwnerAccount(user),
      allowLiveTrading: true,
      allowScanners: true,
      maxLiveStrategies: -1,
      allowedStrategies: [],
      startsAt: user.subscriptionStartsAt ? new Date(user.subscriptionStartsAt).toISOString() : null,
      expiresAt: null,
      daysRemaining: null,
      riskAcceptedAt,
      notes: user.subscriptionNotes ?? null,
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

  return {
    plan,
    planName: def.name,
    status: effectiveStatus,
    isActive,
    isOwnerBypass: false,
    allowLiveTrading: isActive && (user.allowLiveTrading ?? def.allowLiveTrading),
    allowScanners: isActive && (user.allowScanners ?? def.allowScanners),
    maxLiveStrategies: isActive ? (user.maxLiveStrategies ?? def.maxLiveStrategies) : 0,
    allowedStrategies: Array.isArray(user.allowedStrategies) ? user.allowedStrategies : [],
    startsAt: user.subscriptionStartsAt ? new Date(user.subscriptionStartsAt).toISOString() : null,
    expiresAt: expiresDate ? expiresDate.toISOString() : null,
    daysRemaining,
    riskAcceptedAt,
    notes: user.subscriptionNotes ?? null,
  };
}
