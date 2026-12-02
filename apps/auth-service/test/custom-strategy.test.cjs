const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  evaluateCustomRules,
  operandValue,
  validateCustomConfig,
} = require('../dist/strategy/custom-strategy.rules');
const {
  CustomStrategyEngine,
} = require('../dist/strategy/custom-strategy.engine');
const { StrategyService } = require('../dist/strategy/strategy.service');
const now = new Date('2026-12-02T10:00:01+05:30').getTime();
function config(extra = {}) {
  return {
    version: 1,
    symbols: ['NCC'],
    timeframe: 5,
    side: 'SHORT',
    match: 'ALL',
    conditions: [
      {
        left: { indicator: 'CLOSE' },
        operator: 'LT',
        right: { indicator: 'NUMBER', value: 105 },
      },
    ],
    startTime: '09:30',
    endTime: '14:00',
    squareOffTime: '15:05',
    riskPerTrade: 250,
    maxCapital: 25000,
    stopPct: 1,
    targetR: 2,
    maxTradesPerDay: 2,
    dailyMaxLossRs: 500,
    ...extra,
  };
}
const bars = [110, 105, 100].map((close, i) => ({
  at: now - (3 - i) * 300000 - 1000,
  open: close,
  high: close + 1,
  low: close - 1,
  close,
  volume: 100,
}));

test('validates V1 and rejects malformed/unsafe rule configurations', () => {
  assert.deepEqual(validateCustomConfig(config()), []);
  for (const bad of [
    { version: 2 },
    { timeframe: 1 },
    { symbols: [] },
    { symbols: ['NCC', 'NCC'] },
    { startTime: '09:99' },
    { side: 'EVAL' },
    { riskPerTrade: Infinity },
    { conditions: [] },
    {
      conditions: [
        {
          left: { indicator: 'EMA', period: 1 },
          operator: 'EXEC',
          right: { indicator: 'NUMBER', value: 'code' },
        },
      ],
    },
  ])
    assert.ok(validateCustomConfig(config(bad)).length);
});
test('calculates SMA, EMA, Wilder RSI, volume and session VWAP', () => {
  assert.equal(operandValue(bars, { indicator: 'SMA', period: 2 }, 2), 102.5);
  assert.equal(operandValue(bars, { indicator: 'EMA', period: 2 }, 2), 102.5);
  assert.equal(operandValue(bars, { indicator: 'RSI', period: 2 }, 2), 0);
  assert.equal(operandValue(bars, { indicator: 'VWAP' }, 2), 105);
  assert.equal(
    operandValue(
      bars,
      { indicator: 'VOLUME_SMA', period: 2, multiplier: 1.5 },
      2,
    ),
    150,
  );
  assert.equal(operandValue(bars, { indicator: 'LOW', offset: 1 }, 2), 104);
  assert.equal(operandValue(bars, { indicator: 'EMA', period: 100 }, 2), null);
  assert.equal(
    operandValue(
      bars.map((b) => ({ ...b, volume: 0 })),
      { indicator: 'VWAP' },
      2,
    ),
    null,
  );
});
test('VWAP resets each IST session instead of carrying yesterday into today', () => {
  const history = [
    { ...bars[0], at: bars[0].at - 86400000, close: 1000 },
    ...bars,
  ];
  assert.equal(operandValue(history, { indicator: 'VWAP' }, 3), 105);
});
test('crossing requires a transition; ALL/ANY use matching conditions and block missing data', () => {
  const cross = {
    left: { indicator: 'CLOSE' },
    operator: 'CROSS_BELOW',
    right: { indicator: 'NUMBER', value: 106 },
  };
  assert.equal(
    evaluateCustomRules(bars.slice(0, 2), config({ conditions: [cross] }))
      .matched,
    true,
  );
  assert.equal(
    evaluateCustomRules(bars, config({ conditions: [cross] })).matched,
    false,
  );
  const pass = config().conditions[0];
  assert.equal(
    evaluateCustomRules(
      bars,
      config({ conditions: [cross, pass], match: 'ANY' }),
    ).matched,
    true,
  );
  assert.equal(
    evaluateCustomRules(
      bars,
      config({ conditions: [cross, pass], match: 'ALL' }),
    ).matched,
    false,
  );
  assert.equal(
    evaluateCustomRules(
      bars,
      config({
        match: 'ANY',
        conditions: [
          pass,
          { ...cross, left: { indicator: 'EMA', period: 100 } },
        ],
      }),
    ).matched,
    false,
  );
});

function fixture() {
  const writes = [];
  const prisma = {
    user: {
      findUnique: async () => ({
        killSwitchActive: false,
        maxDailyLoss: 5000,
        maxOrderValue: 1000,
        maxOrderQty: 50,
      }),
    },
    order: {
      upsert: async (args) => {
        writes.push(args.create);
        return args.create;
      },
    },
    strategyExecution: { update: async () => ({}) },
    strategy: { update: async () => ({}) },
  };
  const client = {
    getHistoricalData: async () => [
      ...bars.map((b) => ({ date: new Date(b.at).toISOString(), ...b })),
      {
        date: new Date(now - 1000).toISOString(),
        open: 80,
        high: 90,
        low: 70,
        close: 80,
        volume: 100,
      },
    ],
    getQuotes: async () => ({
      'NSE:NCC': { ltp: 100, exchangeTs: new Date(now).toISOString() },
    }),
    placeOrder: () => assert.fail('Custom V1 must never place a real order'),
  };
  const run = {
    id: 'custom',
    userId: 'user',
    accountId: 'account',
    executionId: 'execution',
    config: config(),
    client,
    position: null,
    day: '2026-12-02',
    trades: 0,
    pnl: 0,
    logs: [],
    checked: new Map(),
    startedAt: now - 60000,
    stopping: false,
    evaluations: {},
  };
  return {
    engine: new CustomStrategyEngine(prisma, {}),
    prisma,
    client,
    run,
    writes,
  };
}
async function atSession(fn) {
  const OriginalDate = global.Date;
  global.Date = class extends OriginalDate {
    constructor(...args) {
      super(...(args.length ? args : [now]));
    }
    static now() {
      return now;
    }
  };
  try {
    await fn();
  } finally {
    global.Date = OriginalDate;
  }
}
test('paper entries use closed candles, fresh quotes and account sizing limits; same candle cannot re-enter', async () =>
  atSession(async () => {
    const f = fixture();
    await f.engine.tick(f.run);
    assert.equal(f.writes.length, 1);
    assert.equal(f.writes[0].isPaperTrade, true);
    assert.equal(f.writes[0].qty, 10);
    assert.equal(
      f.run.evaluations.NCC.candle,
      new Date(bars[2].at).toISOString(),
    );
    await f.engine.close(f.run, 99, 'test exit');
    await f.engine.tick(f.run);
    assert.equal(f.writes.length, 2);
  }));
test('rejects stale quotes and respects kill switch, daily loss, trade cap and time window', async () =>
  atSession(async () => {
    const f = fixture();
    f.client.getQuotes = async () => ({
      'NSE:NCC': { ltp: 100, exchangeTs: new Date(now - 120000).toISOString() },
    });
    await assert.rejects(() => f.engine.tick(f.run), /quote missing or older/);
    assert.equal(f.writes.length, 0);
    for (const modify of [
      (f) => {
        f.run.trades = 2;
      },
      (f) => {
        f.run.pnl = -500;
      },
      (f) => {
        f.run.config.startTime = '11:00';
      },
      (f) => {
        f.prisma.user.findUnique = async () => ({ killSwitchActive: true });
      },
    ]) {
      const f = fixture();
      modify(f);
      await f.engine.tick(f.run);
      assert.equal(f.writes.length, 0);
    }
  }));
test('stops at a fresh market quote, keeps stops/targets in paper records and realizes costs', async () =>
  atSession(async () => {
    const f = fixture();
    await f.engine.tick(f.run);
    f.client.getQuotes = async () => ({
      'NSE:NCC': { ltp: 102, exchangeTs: new Date(now).toISOString() },
    });
    await f.engine.tick(f.run);
    assert.equal(f.run.position, null);
    assert.equal(f.writes[1].side, 'BUY');
    assert.ok(f.run.pnl < -20);
    assert.equal(JSON.parse(f.writes[0].tag).stop, 101);
  }));
test('live mode is rejected both at save and engine start', async () => {
  const service = new StrategyService({});
  await assert.rejects(
    () => service.create('user', { type: 'CUSTOM', isPaperTrade: false }),
    /paper-only/,
  );
  const engine = new CustomStrategyEngine(
    {
      strategy: {
        findUnique: async () => ({ type: 'CUSTOM', isPaperTrade: false }),
      },
    },
    {},
  );
  await assert.rejects(() => engine.start('custom'), /paper mode only/);
});
test('manual stop serializes with an in-flight poll and refuses to discard exposure on stale quotes', async () =>
  atSession(async () => {
    const f = fixture();
    await f.engine.tick(f.run);
    f.engine.runs.set('custom', f.run);
    f.client.getQuotes = async () => ({});
    await assert.rejects(() => f.engine.stop('custom'), /quote missing/);
    assert.ok(f.run.position);
    assert.equal(f.run.stopping, false);
    f.client.getQuotes = async () => ({
      'NSE:NCC': { ltp: 100, exchangeTs: new Date(now).toISOString() },
    });
    await f.engine.stop('custom');
    assert.equal(f.engine.isRunning('custom'), false);
    assert.equal(f.run.position, null);
  }));

test('restart restores exposure, frozen exit levels and daily counts without placing another entry', async () =>
  atSession(async () => {
    const f = fixture();
    f.prisma.strategy.findUnique = async () => ({
      id: 'custom',
      type: 'CUSTOM',
      isPaperTrade: true,
      userId: 'user',
      brokerAccountId: 'account',
      brokerAccount: { userId: 'user', isActive: true },
      config: JSON.stringify(config()),
    });
    f.prisma.strategyExecution.findFirst = async () => ({ id: 'execution' });
    f.prisma.order.findMany = async () => [
      {
        symbol: 'NCC',
        side: 'SELL',
        filledQty: 10,
        avgPrice: 100,
        brokerOrderId: 'PAPER_CUSTOM_prior_E',
        executionId: 'prior',
        createdAt: new Date(now - 3600000),
      },
      {
        symbol: 'NCC',
        side: 'BUY',
        filledQty: 10,
        avgPrice: 99,
        brokerOrderId: 'PAPER_CUSTOM_prior_X',
        executionId: 'prior',
        createdAt: new Date(now - 1800000),
      },
      {
        symbol: 'NCC',
        side: 'SELL',
        filledQty: 10,
        avgPrice: 100,
        brokerOrderId: 'PAPER_CUSTOM_open_E',
        executionId: 'original-execution',
        tag: JSON.stringify({ stop: 103, target: 94 }),
        createdAt: new Date(now - 300000),
      },
    ];
    f.client.getInstruments = async () => [
      { instrument_type: 'EQ', tradingsymbol: 'NCC' },
    ];
    f.engine.factory = { createClient: () => f.client };
    f.engine.schedule = () => {};
    try {
      await f.engine.start('custom');
      const restored = f.engine.runs.get('custom');
      assert.equal(restored.trades, 2);
      assert.equal(restored.position.stop, 103);
      assert.equal(restored.position.target, 94);
      assert.ok(restored.pnl > 0);
      assert.equal(f.writes.length, 0);
      await f.engine.close(restored, 99, 'test recovery');
      assert.equal(f.writes[0].executionId, 'original-execution');
    } finally {
      await f.engine.onModuleDestroy();
    }
  }));
