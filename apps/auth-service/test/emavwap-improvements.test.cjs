const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP_STATE_DIR = path.join(os.tmpdir(), `emavwap-state-test-${process.pid}`);
const TMP_SIGNAL_DIR = path.join(os.tmpdir(), `emavwap-signal-test-${process.pid}`);
process.env.EMAVWAP_STATE_DIR = TMP_STATE_DIR;
process.env.SIGNAL_LOG_DIR = TMP_SIGNAL_DIR;

const {
  EmaVwapCrossoverEngine,
  EMAVWAP_MAX_ENTRY_SPREAD_PCT,
  EMAVWAP_ENTRY_LIMIT_COLLAR_PCT,
  computeEmaVwapLimitEntry,
  computeCostAwareRiskQty,
} = require('../dist/strategy/emavwap.engine');
const { OrderGateway } = require('../dist/order-gateway/order-gateway.service');

after(() => {
  fs.rmSync(TMP_STATE_DIR, { recursive: true, force: true });
  fs.rmSync(TMP_SIGNAL_DIR, { recursive: true, force: true });
});

function makeCandles(count = 60, basePrice = 500) {
  const startMs = new Date('2026-10-15T09:15:00.000+05:30').getTime();
  const candles = [];
  for (let i = 0; i < count; i++) {
    const p = basePrice + i * 0.2;
    candles.push({
      date: new Date(startMs + i * 5 * 60_000),
      open: p - 0.5,
      high: p + 1.0,
      low: p - 1.0,
      close: p,
      volume: 100_000 + i * 500,
    });
  }
  return candles;
}

function makeHarness(opts = {}) {
  const placed = [];
  const orders = [];
  let seq = 0;
  const tickListeners = new Set();
  const orderListeners = new Set();
  const fullQuotes = opts.fullQuotes || {};
  const candles = opts.candles || makeCandles();
  const positionsNet = opts.positionsNet || [];

  const kite = {
    getQuote: opts.getQuote || (async (keys) => Object.fromEntries(keys.map((k) => [
      k,
      {
        last_price: opts.ltp || 505,
        ohlc: { close: 490 },
        depth: { buy: [{ price: 504.9 }], sell: [{ price: 505.1 }] },
      },
    ]))),
    getLTP: opts.getLTP || (async (keys) => Object.fromEntries(keys.map((k) => [k, { last_price: opts.ltp || 505 }]))),
    getOrders: async () => orders,
    getPositions: async () => ({ net: positionsNet, day: positionsNet }),
    getMargins: async () => ({ equity: { available: { live_balance: opts.liveCash ?? 50_000 } } }),
    modifyOrder: async () => ({}),
  };

  const fetchedFromDates = [];
  const client = {
    kite,
    placeOrder: async (p) => {
      placed.push({ ...p });
      seq += 1;
      const orderId = `ORD_${seq}`;
      const isEntry = p.intent === 'ENTRY' || p.orderType === 'LIMIT';
      const entryUnfilled = isEntry && !!opts.unfilledEntry;
      orders.push({
        order_id: orderId,
        tradingsymbol: p.symbol,
        exchange: p.exchange || 'NSE',
        product: p.product || 'MIS',
        order_type: p.orderType,
        transaction_type: p.side,
        status: p.orderType === 'SL' ? 'TRIGGER PENDING' : (entryUnfilled ? 'OPEN' : 'COMPLETE'),
        quantity: p.qty,
        filled_quantity: p.orderType === 'SL' || entryUnfilled ? 0 : p.qty,
        average_price: p.orderType === 'SL' || entryUnfilled ? 0 : (opts.fillPrice ?? p.price),
        price: p.price || 0,
        trigger_price: p.triggerPrice || 0,
        tag: p.tag,
      });
      return orderId;
    },
    cancelOrder: async (id) => {
      const o = orders.find((x) => x.order_id === id);
      if (o && o.status !== 'COMPLETE') o.status = 'CANCELLED';
    },
    getOrders: async () => orders.map((x) => ({
      orderId: x.order_id,
      symbol: x.tradingsymbol,
      exchange: x.exchange,
      type: x.order_type,
      side: x.transaction_type,
      product: x.product,
      status: x.status,
      qty: x.quantity,
      filledQty: x.filled_quantity,
      price: x.price,
      triggerPrice: x.trigger_price,
      avgPrice: x.average_price,
      tag: x.tag,
    })),
    getMargins: kite.getMargins,
    getOrderMargins: opts.getOrderMargins || (async (reqs) => reqs.map((r) => ({
      tradingsymbol: r.symbol,
      total: (r.qty * r.price) / (opts.misLeverage ?? 5),
      leverage: opts.misLeverage ?? 5,
    }))),
    getHistoricalData: async (_sym, _exch, _int, from) => {
      fetchedFromDates.push(from);
      return candles;
    },
    getTickSize: async () => 0.05,
  };

  const orderRows = opts.orderRows || [];
  const executions = [];
  const strategyId = opts.strategyId || `strat_${Math.random().toString(36).slice(2, 8)}`;

  const prisma = {
    user: { findUnique: async () => ({ id: 'u1', maxOrderValue: null, maxOrderQty: null, killSwitchActive: false }) },
    brokerAccount: { findUnique: async () => ({ id: 'acct1', userId: 'u1', accessToken: 'tok', broker: 'ZERODHA' }) },
    strategy: {
      findUnique: async () => ({
        id: strategyId,
        userId: 'u1',
        brokerAccountId: 'acct1',
        type: 'EMA_VWAP_CROSSOVER',
        name: 'Test EMA-VWAP',
        isPaperTrade: !!opts.isPaperTrade,
        config: JSON.stringify({
          symbol: opts.symbol || 'TESTSYM',
          exchange: 'NSE',
          qty: 1,
          product: 'MIS',
          targetRs: 1000,
          stopLossRs: 500,
          maxTradesPerDay: 2,
          entryCutoffTime: '15:00',
          minDayMovePct: opts.minDayMovePct ?? 0,
          targetMode: 'EMA',
          profitLock: true,
          slowTrail: true,
          maxCapital: opts.liveCash ?? 50_000,
        }),
        brokerAccount: { id: 'acct1', userId: 'u1', accessToken: 'tok', broker: 'ZERODHA' },
      }),
      update: async () => ({}),
    },
    strategyExecution: {
      findUnique: async () => ({ id: 'exec_1', strategyId, strategy: { userId: 'u1', brokerAccountId: 'acct1' } }),
      findFirst: async () => null,
      updateMany: async () => ({ count: 0 }),
      create: async ({ data }) => {
        const row = { id: `exec_${executions.length + 1}`, ...data };
        executions.push(row);
        return row;
      },
      update: async () => ({}),
    },
    order: {
      findMany: async () => orderRows,
      findFirst: async () => null,
      upsert: async ({ create }) => { orderRows.push(create); return create; },
      create: async ({ data }) => { orderRows.push(data); return data; },
    },
  };

  const factory = { createClient: () => client };
  const gateway = new OrderGateway(prisma, factory);
  const ticker = {
    subscribed: [],
    subscribeSymbol: async (_acctId, sym) => { ticker.subscribed.push(sym); },
    registerListener: (fn) => {
      tickListeners.add(fn);
      return () => tickListeners.delete(fn);
    },
    registerOrderListener: (fn) => {
      orderListeners.add(fn);
      return () => orderListeners.delete(fn);
    },
    getFullQuote: (_acctId, key) => fullQuotes[key] || null,
    emitTicks: (ticks) => { for (const fn of Array.from(tickListeners)) fn(ticks); },
    emitOrder: (acctId, upd) => { for (const fn of Array.from(orderListeners)) fn(acctId, upd); },
  };

  const engine = new EmaVwapCrossoverEngine(prisma, factory, ticker, gateway);

  const state = {
    strategyId,
    executionId: 'exec_1',
    config: {
      symbol: opts.symbol || 'TESTSYM',
      exchange: 'NSE',
      qty: 1,
      product: 'MIS',
      targetRs: 1000,
      stopLossRs: 500,
      maxTradesPerDay: 2,
      entryCutoffTime: '15:00',
      minDayMovePct: opts.minDayMovePct ?? 0,
      targetMode: 'EMA',
      profitLock: true,
      slowTrail: true,
      enableProfitFloor: true,
      maxCapital: opts.liveCash ?? 50_000,
    },
    userId: 'u1',
    brokerAccountId: 'acct1',
    isPaperTrade: !!opts.isPaperTrade,
    lastEma: null,
    lastVwap: null,
    waitingForConfirmation: null,
    confirmationHigh: null,
    confirmationLow: null,
    invalidationPrice: null,
    setupTimestamp: null,
    entryPrice: null,
    stopLossPrice: null,
    targetPrice: null,
    slOrderId: null,
    targetOrderId: null,
    entryTriggered: null,
    tradesPlacedToday: 0,
    dailyRealizedPnlRs: 0,
    logs: [],
    isAutoMode: false,
    activeSymbol: opts.symbol || 'TESTSYM',
    peakPnlRs: 0,
    isTrailingEma: false,
    subscribedTriggerSymbols: new Set(),
    prevCloseBySymbol: new Map(),
    margins: opts.margins,
  };

  engine.running.set(strategyId, state);

  return { engine, state, client, kite, prisma, ticker, placed, orders, orderRows, fetchedFromDates, strategyId };
}

test('computeEmaVwapLimitEntry rejects wide spreads, handles invalid quotes, and rounds collar to tick', () => {
  assert.equal(computeEmaVwapLimitEntry(null, 'BUY', 0.05), null);
  assert.equal(computeEmaVwapLimitEntry({ bid: 100.5, ask: 100.0 }, 'BUY', 0.05), null);

  const wide = computeEmaVwapLimitEntry({ bid: 100.0, ask: 100.25 }, 'BUY', 0.05);
  assert.equal(wide.tooWide, true);
  assert.ok(wide.spreadPct > EMAVWAP_MAX_ENTRY_SPREAD_PCT);

  // BUY collar: 1000.50 * (1 + 0.0008) = 1001.3004 -> ceil to 0.05 tick = 1001.35
  const buy = computeEmaVwapLimitEntry({ bid: 1000.0, ask: 1000.5 }, 'BUY', 0.05);
  assert.equal(buy.tooWide, false);
  assert.equal(buy.limitPrice, 1001.35);

  // SELL collar: 1000.00 * (1 - 0.0008) = 999.20 -> floor to 0.05 tick = 999.20
  const sell = computeEmaVwapLimitEntry({ bid: 1000.0, ask: 1000.5 }, 'SELL', 0.05);
  assert.equal(sell.tooWide, false);
  assert.equal(sell.limitPrice, 999.2);
});

test('computeCostAwareRiskQty enforces real Zerodha MIS leverage and friction-aware risk sizing', () => {
  // 2x MIS caps affordable qty much lower than 5x MIS on ₹20,000 capital for ₹1000 stock
  const twoX = computeCostAwareRiskQty({
    maxRiskRs: 1000,
    riskPerShare: 10,
    entryPrice: 1000,
    liveCash: 20_000,
    deployableCapital: 17_000,
    leverage: 2,
  });
  const fiveX = computeCostAwareRiskQty({
    maxRiskRs: 1000,
    riskPerShare: 10,
    entryPrice: 1000,
    liveCash: 20_000,
    deployableCapital: 17_000,
    leverage: 5,
  });
  assert.equal(twoX.effectiveLeverage, 2);
  assert.equal(fiveX.effectiveLeverage, 5);
  assert.equal(twoX.qty, 20); // floor(20_000 * 0.5 * 2 / 1000) = 20
  assert.equal(fiveX.qty, 50); // floor(20_000 * 0.5 * 5 / 1000) = 50

  // Friction rate (0.0005 * 2000 = 1/sh) makes effectiveRiskPerShare = 11 -> floor(500 / 11) = 45
  const friction = computeCostAwareRiskQty({
    maxRiskRs: 500,
    riskPerShare: 10,
    entryPrice: 2000,
    liveCash: 500_000,
    deployableCapital: 425_000,
    leverage: 5,
  });
  assert.equal(friction.riskAllowedQty, 45);
  assert.equal(friction.qty, 45);
  assert.ok(friction.estimatedChargesRs > 0);

  // Leverage clamps to [1, 5] and rejects when 1 share is unaffordable or > maxRiskRs
  const clamped = computeCostAwareRiskQty({
    maxRiskRs: 500,
    riskPerShare: 10,
    entryPrice: 100,
    liveCash: 10_000,
    deployableCapital: 8500,
    leverage: 10,
  });
  assert.equal(clamped.effectiveLeverage, 5);

  const tooCostly = computeCostAwareRiskQty({
    maxRiskRs: 500,
    riskPerShare: 10,
    entryPrice: 20_000,
    liveCash: 5000,
    deployableCapital: 4250,
    leverage: 2,
  });
  assert.equal(tooCostly.qty, 0);
  assert.equal(tooCostly.affordableQty, 0);
});

test('placeTrade skips wide spread quotes without submitting any order', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-15T10:30:00.000+05:30') });
  const { engine, state, client, placed } = makeHarness({
    getQuote: async (keys) => Object.fromEntries(keys.map((k) => [
      k,
      { last_price: 505, ohlc: { close: 490 }, depth: { buy: [{ price: 504.0 }], sell: [{ price: 505.5 }] } },
    ])),
  });

  await engine.placeTrade(state, client, 'BUY', 505, undefined, 500, 505);
  assert.equal(placed.length, 0);
  assert.equal(state.tradesPlacedToday, 0);
  assert.ok(state.logs.some((l) => l.includes('[SPREAD GUARD]')));
});

test('placeTrade uses 2x Zerodha MIS leverage, marketable LIMIT collar from WS FullTick, persists snapshot & ENTRY_QUALITY log', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-15T10:30:00.000+05:30') });
  const { engine, state, client, placed, strategyId } = makeHarness({
    liveCash: 25_000,
    misLeverage: 2,
    fullQuotes: {
      'NSE:TESTSYM': {
        token: 1,
        symbol: 'TESTSYM',
        exchange: 'NSE',
        key: 'NSE:TESTSYM',
        ltp: 1000,
        bestBid: 1000.0,
        bestAsk: 1000.5,
        close: 970,
        receivedAt: Date.now(),
      },
    },
  });

  await engine.placeTrade(state, client, 'BUY', 1000, undefined, 990, 1000);
  engine.stopRealtimeMonitor(state);

  assert.equal(placed.length, 2); // ENTRY LIMIT + PROTECTIVE SL
  assert.equal(placed[0].orderType, 'LIMIT');
  // BUY collar: 1000.5 * (1 + 0.08/100) = 1001.3004 -> ceil 0.05 tick = 1001.35
  assert.equal(placed[0].price, 1001.35);
  // Real 2x MIS margin budget: capitalAllowedQty = floor(25000 * 0.5 * 2 / 1000) = 25 (<= riskAllowedQty ~47)
  assert.equal(placed[0].qty, 25);
  assert.equal(placed[1].orderType, 'SL');
  assert.ok(state.logs.some((l) => l.includes('2.0x MIS')));

  // Verify PositionSnapshot was persisted
  const snapFile = path.join(TMP_STATE_DIR, `${strategyId}.json`);
  assert.ok(fs.existsSync(snapFile));
  const snap = JSON.parse(fs.readFileSync(snapFile, 'utf8'));
  assert.equal(snap.symbol, 'TESTSYM');
  assert.equal(snap.side, 'LONG');
  assert.equal(snap.initialStopPrice, state.initialStopPrice);

  // Allow non-blocking ENTRY_QUALITY log flush briefly
  await new Promise((r) => setTimeout(r, 40));
  const sigFiles = fs.readdirSync(TMP_SIGNAL_DIR).filter((f) => f.endsWith('.jsonl'));
  assert.ok(sigFiles.length >= 1);
  const content = fs.readFileSync(path.join(TMP_SIGNAL_DIR, sigFiles[0]), 'utf8');
  assert.ok(content.includes('"kind":"ENTRY_QUALITY"'));
  assert.ok(content.includes('"leverage":2'));
});

test('ensureTriggerWatch fires immediately on WebSocket tick and prevents duplicate triggers', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-15T10:30:00.000+05:30') });
  const { engine, state, client, ticker, placed } = makeHarness({
    candles: makeCandles(60, 500),
    fullQuotes: {
      'NSE:TESTSYM': {
        symbol: 'TESTSYM',
        exchange: 'NSE',
        key: 'NSE:TESTSYM',
        ltp: 506,
        bestBid: 505.9,
        bestAsk: 506.0,
        close: 495,
        receivedAt: Date.now(),
      },
    },
  });

  state.waitingForConfirmation = 'LONG';
  state.setupType = 'DIRECT';
  state.confirmationHigh = 505;
  state.invalidationPrice = 499;
  state.setupTimestamp = Date.now() - 60_000;
  state.setupArmedAt = Date.now();

  engine.ensureTriggerWatch(state, client);
  assert.ok(ticker.subscribed.includes('TESTSYM'));

  // Emitting tick above trigger should invoke placeTrade immediately; second tick must be ignored.
  ticker.emitTicks({ 'NSE:TESTSYM': 506.0 });
  ticker.emitTicks({ 'NSE:TESTSYM': 506.5 });

  await new Promise((r) => setTimeout(r, 700));
  engine.stopRealtimeMonitor(state);

  const entryOrders = placed.filter((p) => p.intent === 'ENTRY');
  assert.equal(entryOrders.length, 1);
  assert.equal(state.entryTriggered, 'LONG');
  assert.ok(state.logs.some((l) => l.includes('[WS TRIGGER]')));
});

test('onOrderUpdate push arms SL on delayed entry fill and reconciles SL exit immediately', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-15T10:30:00.000+05:30') });
  const { engine, state, client, placed, orders, strategyId } = makeHarness({
    unfilledEntry: true,
    fullQuotes: {
      'NSE:TESTSYM': {
        symbol: 'TESTSYM',
        exchange: 'NSE',
        key: 'NSE:TESTSYM',
        ltp: 500,
        bestBid: 499.9,
        bestAsk: 500.0,
        close: 490,
        receivedAt: Date.now(),
      },
    },
  });

  await engine.placeTrade(state, client, 'BUY', 500, undefined, 494, 500);
  engine.stopRealtimeMonitor(state);

  assert.equal(placed.length, 1); // Only entry LIMIT was placed since filled_quantity = 0
  assert.equal(state.executedQty, 0);
  assert.equal(state.slOrderId, null);

  // Push COMPLETE order_update for entry order -> should immediately arm protective SL order
  await engine.onOrderUpdate(state, {
    orderId: state.entryOrderId,
    status: 'COMPLETE',
    filledQuantity: state.config.qty,
    averagePrice: 500.1,
  });

  assert.equal(state.executedQty, state.config.qty);
  assert.equal(state.entryPrice, 500.1);
  assert.ok(state.slOrderId);
  assert.equal(placed.length, 2);
  assert.equal(placed[1].orderType, 'SL');

  // Now simulate Zerodha SL COMPLETE push -> immediate reconciliation & snapshot removal
  const slId = state.slOrderId;
  orders.find((o) => o.order_id === slId).status = 'COMPLETE';
  await engine.onOrderUpdate(state, {
    orderId: slId,
    status: 'COMPLETE',
    filledQuantity: state.config.qty,
    averagePrice: state.stopLossPrice,
  });

  assert.equal(state.entryTriggered, null);
  assert.ok(state.dailyRealizedPnlRs < 0);
  assert.ok(state.logs.some((l) => l.includes('[WS ORDER EXIT]')));
  assert.equal(fs.existsSync(path.join(TMP_STATE_DIR, `${strategyId}.json`)), false);
});

test('recoverOpenPosition restores PositionSnapshot (initialStopPrice, profitLockStep, slowTrail, entryTime) and tick caches 40-EMA', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-15T12:30:00.000+05:30') });
  const strategyId = `rec_${Date.now()}`;
  const savedEntryMs = Date.now() - 45 * 60_000;
  const { engine, state, strategyId: id } = makeHarness({
    strategyId,
    isPaperTrade: false,
    orderRows: [{
      id: 'db_ord_1',
      brokerOrderId: 'B1',
      symbol: 'TESTSYM',
      exchange: 'NSE',
      side: 'BUY',
      qty: 20,
      price: 500,
      avgPrice: 500,
      status: 'COMPLETE',
      isPaperTrade: false,
      createdAt: new Date(savedEntryMs),
    }],
    positionsNet: [{
      tradingsymbol: 'TESTSYM',
      exchange: 'NSE',
      product: 'MIS',
      quantity: 20,
      average_price: 500,
    }],
  });

  // Pre-seed PositionSnapshot as if engine crashed mid-ride after locking +0.5R and arming 40-EMA slow trail
  const snapFile = path.join(TMP_STATE_DIR, `${id}.json`);
  fs.mkdirSync(TMP_STATE_DIR, { recursive: true });
  fs.writeFileSync(snapFile, JSON.stringify({
    day: '2026-10-15',
    symbol: 'TESTSYM',
    side: 'LONG',
    entryTimeMs: savedEntryMs,
    initialStopPrice: 494,
    profitLockStep: 1,
    slowTrail: true,
    dailyAtrPct: 2.1,
    partialTargetPrice: null,
    partialBooked: false,
    setupType: 'INSIDE_CANDLE',
  }));

  const recovered = await engine.recoverOpenPosition(state, { id: 'acct1', accessToken: 'tok', broker: 'ZERODHA' });
  assert.equal(recovered, true);
  assert.equal(state.entryTriggered, 'LONG');
  assert.equal(state.initialStopPrice, 494);
  assert.equal(state.profitLockStep, 1);
  assert.equal(state.slowTrail, true);
  assert.equal(state.dailyAtrPct, 2.1);
  assert.equal(state.partialBooked, false);
  assert.equal(state.setupType, 'INSIDE_CANDLE');
  assert.equal(state.entryTime.getTime(), savedEntryMs);
  assert.ok(state.logs.some((l) => l.includes('step=1, slowTrail=true')));

  // Verify tick caches 40-EMA for slowTrail on closed 5m candle
  await engine.tick(id);
  assert.ok(state.cachedSlowEma && state.cachedSlowEma.value > 0, 'Expected cachedSlowEma populated during tick');
  engine.stopRealtimeMonitor(state);
});

test('fetchCandles uses 10-day lookback and evaluateStockSetupRaw uses empirical IN_PLAY setup priorities', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-15T10:30:00.000+05:30') });
  const { engine, state, client, fetchedFromDates } = makeHarness();
  const now = new Date('2026-10-15T10:30:00.000+05:30');
  await engine.fetchCandles(client, state.config, '5minute', now);
  assert.equal(fetchedFromDates.length, 1);
  const diffDays = (now.getTime() - fetchedFromDates[0].getTime()) / (24 * 60 * 60 * 1000);
  assert.ok(diffDays >= 9.9 && diffDays <= 10.5, `Expected ~10 day lookback, got ${diffDays}`);

  const { calculateEMA, calculateVWAP } = require('../dist/strategy/emavwap-signals');

  // Inside Candle priority (680) > Direct (650) > Pullback (550) > Open Drive (350)
  const candlesIc = [];
  const dayStart = new Date('2026-10-15T09:15:00.000+05:30').getTime();
  for (let i = 0; i < 16; i++) {
    candlesIc.push({
      date: new Date(dayStart - (16 - i) * 5 * 60_000),
      open: 490, high: 492, low: 488, close: 491, volume: 10_000,
    });
  }
  for (let i = 0; i < 15; i++) {
    const p = 500 + i * 1.5;
    const isMother = i === 13;
    const isBaby = i === 14;
    candlesIc.push({
      date: new Date(dayStart + i * 5 * 60_000),
      open: isMother ? 520 : isBaby ? 521 : p - 0.5,
      high: isMother ? 530 : isBaby ? 528 : p + 1.0,
      low: isMother ? 518 : isBaby ? 519 : p - 1.0,
      close: isMother ? 524 : isBaby ? 526 : p + 0.5,
      volume: 100_000,
    });
  }
  const emas = calculateEMA(candlesIc, 15);
  const vwaps = calculateVWAP(candlesIc, 'close');
  const setup = engine.evaluateStockSetupRaw(candlesIc, emas, vwaps, now, state.config, 'TESTSYM');
  assert.ok(setup, 'Expected Inside Candle or Trend setup to be detected');
  assert.equal(setup.setupType, 'INSIDE_CANDLE');
  assert.equal(setup.scoreBoost, 680);
});
