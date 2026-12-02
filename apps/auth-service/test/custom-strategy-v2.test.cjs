const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  validateCustomConfig,
  evaluateCustomEntries,
  evaluateRuleGroup,
  completedCustomBars,
} = require('../dist/strategy/custom-strategy.rules');
const {
  CustomStrategyEngine,
} = require('../dist/strategy/custom-strategy.engine');
const {
  CustomStrategyPreviewService,
} = require('../dist/strategy/custom-strategy-preview.service');
const now = new Date('2026-12-02T10:00:01+05:30').getTime();
const condition = (operator = 'LT', value = 105) => ({
  left: { indicator: 'CLOSE' },
  operator,
  right: { indicator: 'NUMBER', value },
});
const group = (...rules) => ({ match: 'ALL', rules });
const config = (extra = {}) => ({
  version: 2,
  symbols: ['NCC'],
  timeframe: 5,
  side: 'SHORT',
  match: 'ALL',
  conditions: [],
  shortEntry: group(condition()),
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
});
const bars = [110, 105, 100].map((close, i) => ({
  at: now - (3 - i) * 300000 - 1000,
  open: close,
  high: close + 1,
  low: close - 1,
  close,
  volume: 100,
}));

test('V2 accepts nested groups and independent entry/exit trees without changing V1 semantics', () => {
  const cfg = config({
    shortEntry: group(condition(), {
      match: 'ANY',
      rules: [condition('GT', 120), condition('LT', 101)],
    }),
    shortExit: group(condition('GT', 110)),
  });
  assert.deepEqual(validateCustomConfig(cfg), []);
  assert.equal(evaluateCustomEntries(bars, cfg).side, 'SHORT');
  const legacy = {
    ...cfg,
    version: 1,
    conditions: [condition()],
    shortEntry: undefined,
    shortExit: undefined,
  };
  assert.deepEqual(validateCustomConfig(legacy), []);
  assert.equal(evaluateCustomEntries(bars, legacy).side, 'SHORT');
});
test('tree validation rejects malformed nodes, invalid operators, depth and total-node excess', () => {
  const deep = group(group(group(group(condition()))));
  for (const shortEntry of [
    group(),
    { match: 'EXEC', rules: [condition()] },
    group('bad'),
    group({ ...condition(), operator: 'RUN' }),
    deep,
    group(
      ...Array.from({ length: 10 }, () =>
        group(...Array.from({ length: 10 }, () => condition())),
      ),
    ),
  ])
    assert.ok(validateCustomConfig(config({ shortEntry })).length);
  assert.ok(
    validateCustomConfig(config({ side: 'BOTH' })).some((e) =>
      e.includes('longEntry'),
    ),
  );
  assert.ok(validateCustomConfig(config({ shortExit: condition() })).length);
});
test('nested ANY never masks missing indicator history and does not flatten AND/OR semantics', () => {
  const cfg = config({
    shortEntry: group(condition(), {
      match: 'ANY',
      rules: [condition('GT', 120), condition('GT', 130)],
    }),
  });
  assert.equal(evaluateCustomEntries(bars, cfg).matched, false);
  const missing = { ...condition(), left: { indicator: 'EMA', period: 100 } };
  assert.equal(
    evaluateRuleGroup(bars, { match: 'ANY', rules: [condition(), missing] })
      .matched,
    false,
  );
});
test('both-direction conflicts are skipped instead of choosing a side arbitrarily', () => {
  const result = evaluateCustomEntries(
    bars,
    config({ side: 'BOTH', longEntry: group(condition()) }),
  );
  assert.equal(result.conflict, true);
  assert.equal(result.matched, false);
  assert.equal(result.side, null);
  assert.equal(
    evaluateCustomEntries(
      bars,
      config({ side: 'BOTH', longEntry: group(condition('GT', 120)) }),
    ).side,
    'SHORT',
  );
});
test('candle normalization excludes incomplete bars and refuses invalid or duplicate broker data', () => {
  const raw = bars.map((b) => ({ ...b, date: new Date(b.at).toISOString() }));
  assert.equal(
    completedCustomBars(
      [...raw, { ...raw[0], date: new Date(now).toISOString() }],
      5,
      now,
    ).length,
    3,
  );
  assert.throws(
    () => completedCustomBars([...raw, raw[0]], 5, now),
    /Duplicate/,
  );
  assert.throws(
    () => completedCustomBars([{ ...raw[0], close: NaN }], 5, now),
    /Invalid/,
  );
});

function fixture() {
  let clock = now;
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
  };
  const client = {
    getHistoricalData: async () => [
      ...bars.map((b) => ({ ...b, date: new Date(b.at).toISOString() })),
      {
        date: new Date(now - 1000).toISOString(),
        open: 100,
        high: 101,
        low: 99,
        close: 100,
        volume: 100,
      },
    ],
    getQuotes: async () => ({
      'NSE:NCC': { ltp: 100, exchangeTs: new Date(clock).toISOString() },
    }),
    placeOrder: () => assert.fail('V2 must never place broker orders'),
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
  const engine = new CustomStrategyEngine(prisma, {});
  async function session(fn) {
    const OriginalDate = global.Date;
    global.Date = class extends OriginalDate {
      constructor(...args) {
        super(...(args.length ? args : [clock]));
      }
      static now() {
        return clock;
      }
    };
    try {
      await fn(() => {
        clock += 300000;
      });
    } finally {
      global.Date = OriginalDate;
    }
  }
  return { engine, run, writes, prisma, client, session };
}
test('paper engine executes the selected direction and refuses conflicting V2 signals', async () => {
  for (const side of ['LONG', 'SHORT', 'BOTH']) {
    const f = fixture();
    f.run.config = config({ side, longEntry: group(condition()) });
    await f.session(async () => {
      await f.engine.tick(f.run);
    });
    if (side === 'BOTH') assert.equal(f.writes.length, 0);
    else {
      assert.equal(f.writes.length, 1);
      assert.equal(f.writes[0].side, side === 'LONG' ? 'BUY' : 'SELL');
      assert.equal(f.writes[0].isPaperTrade, true);
    }
  }
});
test('indicator exits wait for a candle completed after entry and use a fresh exit quote', async () => {
  const f = fixture();
  f.run.config.shortExit = group(condition());
  await f.session(async (advance) => {
    await f.engine.tick(f.run);
    assert.ok(f.run.position);
    await f.engine.tick(f.run);
    assert.ok(f.run.position);
    assert.equal(f.writes.length, 1);
    advance();
    await f.engine.tick(f.run);
    assert.equal(f.run.position, null);
    assert.equal(f.writes.length, 2);
    await f.engine.tick(f.run);
    assert.equal(f.writes.length, 2, 'Exit candle must not immediately trigger another entry');
    assert.equal(f.writes[1].side, 'BUY');
    assert.ok(
      f.run.logs.some((l) => l.includes('indicator exit conditions matched')),
    );
  });
});
test('kill switch exits have priority over indicator evaluation and do not depend on history', async () => {
  const f = fixture();
  f.run.config.shortExit = group(condition());
  await f.session(async () => {
    await f.engine.tick(f.run);
    f.prisma.user.findUnique = async () => ({ killSwitchActive: true });
    f.client.getHistoricalData = () =>
      assert.fail('Risk exit must not wait on candle history');
    await f.engine.tick(f.run);
    assert.equal(f.run.position, null);
  });
});
test('preview is read-only, account scoped, and never evaluates incomplete candles', async () => {
  let historyCalls = 0;
  const client = {
    getInstruments: async () => [
      { tradingsymbol: 'NCC', instrument_type: 'EQ' },
    ],
    getHistoricalData: async () => {
      historyCalls++;
      return bars.map((b) => ({ ...b, date: new Date(b.at).toISOString() }));
    },
    placeOrder: () => assert.fail('Preview cannot place orders'),
  };
  const prisma = {
    brokerAccount: {
      findFirst: async ({ where }) =>
        where.userId === 'owner' && where.id === 'account'
          ? { id: 'account' }
          : null,
    },
  };
  const service = new CustomStrategyPreviewService(prisma, {
    createClient: () => client,
  });
  const input = {
    brokerAccountId: 'account',
    symbol: 'NCC',
    config: JSON.stringify(config()),
  };
  await assert.rejects(
    () => service.preview('other-user', input),
    /broker not found/,
  );
  assert.equal(historyCalls, 0);
  await assert.rejects(
    () => service.preview('owner', { ...input, symbol: 'OTHER' }),
    /belong/,
  );
  const output = await service.preview('owner', input);
  assert.equal(output.version, 2);
  assert.equal(output.side, 'SHORT');
  assert.equal(output.symbol, 'NCC');
  assert.ok(output.note.includes('not a backtest'));
  assert.equal(output.evaluatedCandles, 3);
  await assert.rejects(
    () => service.preview('owner', { ...input, config: '{' }),
    /Invalid config JSON/,
  );
});
