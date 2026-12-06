const test = require('node:test');
const assert = require('node:assert/strict');
const { RiskService } = require('../dist/risk/risk.service');

function makeRiskService({ dayPnl, todaysOrders = [], brokerAccounts = [], positions = [] }) {
  const prisma = {
    user: {
      findUnique: async () => ({
        id: 'u1',
        maxDailyLoss: 5000,
        maxOrderValue: 200000,
        maxOrderQty: 1800,
        killSwitchActive: false,
        killSwitchTriggeredAt: null,
      }),
      update: async () => ({}),
    },
    brokerAccount: {
      findMany: async () => brokerAccounts,
    },
    order: {
      findMany: async () => todaysOrders,
    },
  };
  const factory = {
    createClient: () => ({
      getPositions: async () => positions,
    }),
  };
  const ordersService = {
    getDayRealizedPnl: async () => dayPnl,
  };
  const gateway = { resetCircuitBreaker: () => {} };
  const flattener = {};
  const noopEngine = { isRunning: () => false };
  return new RiskService(
    prisma,
    factory,
    gateway,
    flattener,
    ordersService,
    noopEngine,
    noopEngine,
    noopEngine,
  );
}

test('RiskService isolates manual realized loss and manual/CNC open positions from kill-switch breach', async () => {
  const svc = makeRiskService({
    dayPnl: {
      date: '2026-12-06',
      realizedPnl: -6200,
      grossPnl: -6000,
      charges: 200,
      algoPnl: -1200, // algo realized net of charges
      manualPnl: -5000, // manual realized loss should NOT trigger algo kill switch
      trades: 4,
    },
    brokerAccounts: [{ id: 'acc1', broker: 'ZERODHA' }],
    todaysOrders: [
      { brokerAccountId: 'acc1', symbol: 'SBIN', strategyId: 'strat1', tag: 'S12345E' },
    ],
    positions: [
      // Algo MIS position: -1000 unrealized
      { symbol: 'SBIN', product: 'MIS', qty: 100, avgPrice: 800, ltp: 790, pnl: -1000 },
      // Manual MIS position in a different symbol: -4500 unrealized
      { symbol: 'RELIANCE', product: 'MIS', qty: 50, avgPrice: 1300, ltp: 1210, pnl: -4500 },
      // Manual CNC holding in same symbol as algo: -3000 unrealized (must be excluded from algo cap)
      { symbol: 'SBIN', product: 'CNC', qty: 100, avgPrice: 820, ltp: 790, pnl: -3000 },
    ],
  });

  const status = await svc.getRiskStatus('u1');
  // Account-wide fields stay accurate for status-bar / useDayPnl
  assert.equal(status.realizedPnl, -6200);
  assert.equal(status.unrealizedPnl, -8500);
  assert.equal(status.totalDailyPnl, -14700);
  // Algo-only fields drive the kill switch: -1200 realized (net of charges) + -1000 MIS unrealized = -2200
  assert.equal(status.algoRealizedPnl, -1200);
  assert.equal(status.algoUnrealizedPnl, -1000);
  assert.equal(status.algoDailyPnl, -2200);
  assert.equal(status.lossUsagePct, 44);
  assert.equal(status.isLossLimitBreached, false);
});

test('RiskService trips kill-switch breach when algo net loss (including charges) crosses maxDailyLoss', async () => {
  const svc = makeRiskService({
    dayPnl: {
      date: '2026-12-06',
      realizedPnl: -4600,
      grossPnl: -4400,
      charges: 200,
      algoPnl: -4600,
      manualPnl: 0,
      trades: 6,
    },
    brokerAccounts: [{ id: 'acc1', broker: 'ZERODHA' }],
    todaysOrders: [
      { brokerAccountId: 'acc1', symbol: 'TCS', strategyId: null, tag: 'S9AB12E' },
    ],
    positions: [
      { symbol: 'TCS', product: 'MIS', qty: -10, avgPrice: 4000, ltp: 4050, pnl: -500 },
    ],
  });

  const status = await svc.getRiskStatus('u1');
  assert.equal(status.algoDailyPnl, -5100);
  assert.equal(status.lossUsagePct, 100);
  assert.equal(status.isLossLimitBreached, true);
});
