import { Role, StrategyType, SubscriptionPlan, SubscriptionStatus } from '@prisma/client';
import {
  isOwnerAccount,
  resolveEffectiveEntitlement,
} from '../src/subscription/subscription.plans';
import { SubscriptionService } from '../src/subscription/subscription.service';

function assert(cond: any, msg: string) {
  if (!cond) throw new Error(msg);
}

export async function runSubscriptionSpecs() {
  // 1. Aarsh account always gets full unrestricted bypass even when role is USER
  const aarshEnt = resolveEffectiveEntitlement({
    id: 'u-aarsh',
    email: 'aarsh@tradeio.site',
    role: Role.USER,
    subscriptionPlan: SubscriptionPlan.FREE,
    subscriptionStatus: SubscriptionStatus.EXPIRED,
    allowLiveTrading: false,
    allowScanners: false,
    maxLiveStrategies: 0,
  });
  assert(isOwnerAccount({ role: Role.USER, email: 'aarsh@tradeio.site' }), 'aarsh email must match owner');
  assert(aarshEnt.isOwnerBypass === true, 'aarsh bypass flag must be true');
  assert(aarshEnt.plan === SubscriptionPlan.UNLIMITED, 'aarsh plan must resolve to UNLIMITED');
  assert(aarshEnt.allowLiveTrading && aarshEnt.allowScanners, 'aarsh live & scanners must be unlocked');
  assert(aarshEnt.maxLiveStrategies === -1, 'aarsh maxLiveStrategies must be unlimited (-1)');
  console.log('PASS: subscription :: aarsh owner account unlocks all strategies, scanners, and unlimited live slots');

  // 2. ADMIN role always gets full unrestricted bypass
  const adminEnt = resolveEffectiveEntitlement({
    id: 'u-admin',
    email: 'admin@tradeio.com',
    role: Role.ADMIN,
    subscriptionPlan: SubscriptionPlan.PAPER,
    subscriptionStatus: SubscriptionStatus.CANCELLED,
  });
  assert(adminEnt.isOwnerBypass && adminEnt.plan === SubscriptionPlan.UNLIMITED, 'ADMIN role must bypass');
  console.log('PASS: subscription :: ADMIN account resolves as UNLIMITED regardless of plan fields');

  // 3. Single-strategy client enforcement (BREAKOUT_15MIN allowed, STOCKS_IN_PLAY blocked, 2nd slot blocked)
  const futureDate = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000);
  const clientRow = {
    id: 'u-client1',
    email: 'client1@example.com',
    name: 'Client One',
    role: Role.USER,
    isActive: true,
    subscriptionPlan: SubscriptionPlan.SINGLE_STRATEGY,
    subscriptionStatus: SubscriptionStatus.ACTIVE,
    subscriptionStartsAt: new Date(),
    subscriptionExpiresAt: futureDate,
    maxLiveStrategies: 1,
    allowAllStrategies: false,
    allowedStrategies: [StrategyType.BREAKOUT_15MIN],
    allowedPages: ['DASHBOARD', 'STRATEGIES', 'PAPER_TRADES', 'BROKERS', 'SCANNERS'],
    allowLiveTrading: true,
    allowScanners: true,
    subscriptionNotes: null,
    riskAcceptedAt: null,
  };

  let activeLiveCount = 0;
  const mockPrisma: any = {
    user: {
      findUnique: async () => clientRow,
    },
    strategy: {
      count: async () => activeLiveCount,
    },
  };
  const svc = new SubscriptionService(mockPrisma);

  // Allowed strategy (0 active) -> passes
  await svc.assertCanStartStrategy('u-client1', 's1', StrategyType.BREAKOUT_15MIN, false);

  // Disallowed strategy -> rejected EVEN in Paper mode!
  let deniedOtherLive = false;
  try {
    await svc.assertCanStartStrategy('u-client1', 's2', StrategyType.STOCKS_IN_PLAY, false);
  } catch {
    deniedOtherLive = true;
  }
  assert(deniedOtherLive, 'SINGLE_STRATEGY user must be blocked from starting unentitled strategy');

  let deniedOtherPaper = false;
  try {
    await svc.assertCanCreateStrategy('u-client1', StrategyType.STOCKS_IN_PLAY, true);
  } catch {
    deniedOtherPaper = true;
  }
  assert(deniedOtherPaper, 'User with allowAllStrategies=false must also be blocked from creating unpermitted Paper strategy');

  // 499 Paper plan without BROKERS page -> blocked from Brokers API
  const paperClientRow = {
    ...clientRow,
    id: 'u-paper1',
    subscriptionPlan: SubscriptionPlan.PAPER,
    maxLiveStrategies: 0,
    allowAllStrategies: false,
    allowedStrategies: [],
    allowedPages: ['DASHBOARD', 'PAPER_TRADES', 'SCANNERS'],
    allowLiveTrading: false,
  };
  const paperSvc = new SubscriptionService({
    user: { findUnique: async () => paperClientRow },
    strategy: { count: async () => 0 },
  } as any);
  let deniedBroker = false;
  try {
    await paperSvc.assertCanAccessBrokers('u-paper1');
  } catch {
    deniedBroker = true;
  }
  assert(deniedBroker, 'PAPER plan without BROKERS page must be blocked from broker endpoints');

  let deniedPaperStrat = false;
  try {
    await paperSvc.assertCanCreateStrategy('u-paper1', StrategyType.BREAKOUT_15MIN, true);
  } catch {
    deniedPaperStrat = true;
  }
  assert(deniedPaperStrat, 'PAPER plan with 0 selected strategies & STRATEGIES omitted must block creating any strategy');

  // Second concurrent live strategy -> rejected
  activeLiveCount = 1;
  let deniedSecond = false;
  try {
    await svc.assertCanStartStrategy('u-client1', 's3', StrategyType.BREAKOUT_15MIN, false);
  } catch {
    deniedSecond = true;
  }
  assert(deniedSecond, 'SINGLE_STRATEGY user must be blocked at maxLiveStrategies = 1');

  // Expired client -> rejected on live start
  clientRow.subscriptionExpiresAt = new Date(Date.now() - 60_000);
  activeLiveCount = 0;
  let deniedExpired = false;
  try {
    await svc.assertCanStartStrategy('u-client1', 's1', StrategyType.BREAKOUT_15MIN, false);
  } catch {
    deniedExpired = true;
  }
  assert(deniedExpired, 'Expired user must be blocked from starting new live strategy');
  console.log('PASS: subscription :: single-strategy client gating enforces strategy list, 1-slot cap, and expiry');
}

if (require.main === module) {
  runSubscriptionSpecs()
    .then(() => {
      console.log('\nAll subscription tests passed.');
    })
    .catch((err) => {
      console.error('TEST FAILURE:', err);
      process.exit(1);
    });
}
