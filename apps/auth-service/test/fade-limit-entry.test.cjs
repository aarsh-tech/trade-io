const { test } = require('node:test');
const assert = require('node:assert/strict');
const { StocksInPlayEngine, fadeLimitEntry } = require('../dist/strategy/stocks-in-play.engine');
const { OrderGateway } = require('../dist/order-gateway/order-gateway.service');

process.env.SIGNAL_LOG_DIR = require('path').join(require('os').tmpdir(), `fade-limit-test-${process.pid}`);

test('fadeLimitEntry computes spread, rejects wide quotes, and rounds collar to tick', () => {
  assert.equal(fadeLimitEntry(null, 'SELL', 0.05), null);
  assert.equal(fadeLimitEntry({ bid: 100.2, ask: 100.0 }, 'SELL', 0.05), null);

  const wide = fadeLimitEntry({ bid: 100.0, ask: 100.2 }, 'SELL', 0.05);
  assert.equal(wide.tooWide, true);
  assert.ok(wide.spreadPct > 0.1);

  // 1985.40 * (1 - 0.0025) = 1980.4365 -> rounded down to 0.10 tick = 1980.40
  const shortTight = fadeLimitEntry({ bid: 1985.4, ask: 1986.0 }, 'SELL', 0.1);
  assert.equal(shortTight.tooWide, false);
  assert.equal(shortTight.limitPrice, 1980.4);

  // 475.70 * (1 + 0.0025) = 476.88925 -> rounded up to 0.05 tick = 476.90
  const longTight = fadeLimitEntry({ bid: 475.5, ask: 475.7 }, 'BUY', 0.05);
  assert.equal(longTight.tooWide, false);
  assert.equal(longTight.limitPrice, 476.9);
});

function makeEngine(quoteFn, opts = {}) {
  const placed = [];
  const orders = [];
  let seq = 0;
  let cancels = 0;
  const client = {
    placeOrder: async (p) => {
      placed.push({ ...p });
      seq++;
      const orderId = `O${seq}`;
      if (p.orderType === 'SL') {
        orders.push({ order_id: orderId, tradingsymbol: p.symbol, exchange: 'NSE', product: 'MIS', order_type: 'SL', transaction_type: p.side, status: 'TRIGGER PENDING', quantity: p.qty, filled_quantity: 0, average_price: 0, price: p.price || 0, trigger_price: p.triggerPrice || 0, tag: p.tag });
        return orderId;
      }
      const unfilled = opts.limitUnfilledOnly ? p.orderType === 'LIMIT' : !!opts.unfilled;
      const rejected = !!opts.rejected;
      orders.push({
        order_id: orderId,
        tradingsymbol: p.symbol,
        exchange: 'NSE',
        product: 'MIS',
        order_type: p.orderType,
        transaction_type: p.side,
        status: rejected ? 'REJECTED' : unfilled ? 'OPEN' : 'COMPLETE',
        quantity: p.qty,
        filled_quantity: rejected || unfilled ? 0 : p.qty,
        average_price: rejected || unfilled ? 0 : (opts.fillPrice || p.price || 100),
        price: p.price || 0,
        trigger_price: 0,
        tag: p.tag,
      });
      return orderId;
    },
    cancelOrder: async (id) => {
      cancels++;
      const o = orders.find((x) => x.order_id === id);
      if (o && o.status !== 'COMPLETE') o.status = 'CANCELLED';
    },
    getOrders: async () => orders.map((x) => ({ orderId: x.order_id, symbol: x.tradingsymbol, exchange: 'NSE', type: x.order_type, side: x.transaction_type, product: 'MIS', status: x.status, qty: x.quantity, filledQty: x.filled_quantity, price: x.price, triggerPrice: x.trigger_price, avgPrice: x.average_price, tag: x.tag })),
    getMargins: async () => ({ equity: { available: { live_balance: 100000 } } }),
    getLTP: async (keys) => Object.fromEntries(keys.map((k) => [k, opts.freshLtp ?? 100])),
    getTickSize: async () => 0.05,
    kite: {
      getQuote: quoteFn,
      getOrders: async () => orders,
      getPositions: async () => ({ net: [], day: [] }),
      getMargins: async () => ({ equity: { available: { live_balance: 100000 } } }),
    },
  };
  const rows = [];
  const prisma = {
    user: { findUnique: async () => ({ id: 'u1', maxOrderValue: null, maxOrderQty: null, killSwitchActive: false }) },
    brokerAccount: { findUnique: async () => ({ id: 'acct1', userId: 'u1', accessToken: 'tok', broker: 'ZERODHA' }) },
    order: {
      findMany: async () => rows,
      findFirst: async () => null,
      upsert: async ({ create }) => { rows.push(create); return create; },
      create: async ({ data }) => { rows.push(data); return data; },
      updateMany: async () => ({ count: 0 }),
    },
  };
  const factory = { createClient: () => client };
  const gateway = new OrderGateway(prisma, factory);
  const ticker = { subscribeSymbol: async () => undefined, registerListener: () => () => undefined, registerOrderListener: () => () => undefined };
  const engine = new StocksInPlayEngine(prisma, factory, ticker, gateway);
  const state = {
    strategyId: 'strat1', executionId: 'exec1', userId: 'u1', brokerAccountId: 'acct1', isPaperTrade: false,
    config: { setup: 'FADE', stopPct: 1.5, stopAtrMult: 0, stopMinPct: 1.5, stopMaxPct: 2.5, maxGapPct: 6, targetR: 0, breakevenAtR: 1, breakevenLockR: 0.2, skipNearPdlR: 0, profitLock: false, fadeReentries: 0, wickStopMaxPct: 0, pickerFallback: true, runShort: false, stopLossRs: 500, maxPositions: 1, perSideTrades: 1, minRvol: 15, stopAtrFraction: 0.2, minAvgValueCr: 10, minPrice: 50, allowLongs: true, allowShorts: true, leverage: 5, entryCutoffTime: '15:00', watchCount: 1, withGapOnly: true },
    baselines: null, baselineLoading: false, candidates: [], candidatesTriedAt: 0, tradedSymbols: new Set(), positions: [], enteringSymbol: null, uncertainEntry: null, alertedKeys: new Set(), tickErrors: 0, busySince: 0, margins: new Map(), marginCheck: null, surveillance: null, survLogged: false, tradesToday: 0, sideTrades: { LONG: 0, SHORT: 0 }, reentry: null, reentriesToday: 0, winsToday: 0, lossesToday: 0, realizedTodayRs: 0, logs: [], busy: false, stopping: false, completeReason: null, client, clientCheckedAt: Date.now(), subscribed: new Set(), lastPnlLog: Number.MAX_SAFE_INTEGER, loggedNoSession: false, loggedCutoff: false, oi: null,
  };
  const cand = { symbol: 'ABC', side: 'SHORT', level: 100, stopDist: 0, rvol: 18, tick: 0.05, first: { o: 100, h: 101, l: 99, c: 100, v: 1 }, ltp: 100, ltpAt: Date.now(), done: false, candles: null, candlesAt: 0, checkedThrough: 0, armedUntil: 0, stopLevel: 0, crossSeen: new Set() };
  return { engine, state, cand, client, placed, getCancels: () => cancels };
}

test('enterTrade skips wide spread (>cap) without placing an order and keeps FADE SHORT alive', async () => {
  const { engine, state, cand, client, placed } = makeEngine(async () => ({ 'NSE:ABC': { depth: { buy: [{ price: 100.0 }], sell: [{ price: 100.2 }] } } }));
  await engine.enterTrade(state, client, cand, new Date());
  assert.equal(placed.length, 0);
  assert.equal(state.tradesToday, 0);
  assert.equal(cand.done, false);
  assert.ok(state.logs.some((l) => /\d+\.\d+% cap/.test(l)));
});

test('fadeLimitEntry tick-aware floor allows normal 2-tick quote on sub-₹100 stock while rejecting 3+ ticks', () => {
  const twoTicksSub100 = fadeLimitEntry({ bid: 67.5, ask: 67.6 }, 'SELL', 0.05);
  assert.equal(twoTicksSub100.tooWide, false);
  assert.ok(twoTicksSub100.maxSpreadPct > 0.148);
  const threeTicksSub100 = fadeLimitEntry({ bid: 67.5, ask: 67.65 }, 'SELL', 0.05);
  assert.equal(threeTicksSub100.tooWide, true);
});

test('enterTrade places LIMIT collar order on normal spread and arms SL', async () => {
  const { engine, state, cand, client, placed } = makeEngine(async () => ({ 'NSE:ABC': { depth: { buy: [{ price: 100.0 }], sell: [{ price: 100.05 }] } } }));
  await engine.enterTrade(state, client, cand, new Date());
  assert.equal(placed.length, 2);
  assert.equal(placed[0].orderType, 'LIMIT');
  assert.equal(placed[0].price, 99.75);
  assert.equal(placed[1].orderType, 'SL');
  assert.equal(state.tradesToday, 1);
});

test('enterTrade falls back to MARKET if quote is unavailable', async () => {
  const { engine, state, cand, client, placed } = makeEngine(async () => { throw new Error('quote down'); });
  await engine.enterTrade(state, client, cand, new Date());
  assert.equal(placed.length, 2);
  assert.equal(placed[0].orderType, 'MARKET');
  assert.equal(state.tradesToday, 1);
});

test('enterTrade cancels unfilled LIMIT collar without consuming tradesToday', async () => {
  const { engine, state, cand, client, getCancels } = makeEngine(async () => ({ 'NSE:ABC': { depth: { buy: [{ price: 100.0 }], sell: [{ price: 100.05 }] } } }), { unfilled: true });
  await engine.enterTrade(state, client, cand, new Date());
  assert.ok(getCancels() >= 1);
  assert.equal(state.positions.length, 0);
  assert.equal(state.tradesToday, 0);
});

test('enterTrade retries once at MARKET when LIMIT times out unfilled within 0.5R chase', async () => {
  const { engine, state, cand, client, placed, getCancels } = makeEngine(
    async () => ({ 'NSE:ABC': { depth: { buy: [{ price: 100.0 }], sell: [{ price: 100.05 }] } } }),
    { limitUnfilledOnly: true, freshLtp: 99.4, fillPrice: 99.35 },
  );
  await engine.enterTrade(state, client, cand, new Date());
  assert.equal(getCancels(), 1);
  assert.equal(placed.length, 3);
  assert.equal(placed[0].orderType, 'LIMIT');
  assert.equal(placed[1].orderType, 'MARKET');
  assert.equal(placed[2].orderType, 'SL');
  assert.equal(state.tradesToday, 1);
});

test('enterTrade skips MARKET fallback if price already ran >0.5R past signal after LIMIT cancel', async () => {
  const { engine, state, cand, client, placed } = makeEngine(
    async () => ({ 'NSE:ABC': { depth: { buy: [{ price: 100.0 }], sell: [{ price: 100.05 }] } } }),
    { limitUnfilledOnly: true, freshLtp: 98.5 },
  );
  await engine.enterTrade(state, client, cand, new Date());
  assert.equal(placed.length, 1);
  assert.equal(placed[0].orderType, 'LIMIT');
  assert.equal(state.tradesToday, 0);
  assert.ok(state.logs.some((l) => l.includes('skipping MARKET fallback')));
});

test('enterTrade does not retry MARKET if LIMIT was immediately REJECTED by broker', async () => {
  const { engine, state, cand, client, placed } = makeEngine(
    async () => ({ 'NSE:ABC': { depth: { buy: [{ price: 100.0 }], sell: [{ price: 100.05 }] } } }),
    { rejected: true },
  );
  await engine.enterTrade(state, client, cand, new Date());
  assert.equal(placed.length, 1);
  assert.equal(placed[0].orderType, 'LIMIT');
  assert.equal(state.tradesToday, 0);
  assert.equal(cand.done, false);
});

test('moveStopToLock clears cooldown on success so fast multi-step spikes lock immediately, while failures still wait 10s', async () => {
  const { engine, state, client } = makeEngine(async () => ({}));
  const modCalls = [];
  let shouldFail = false;
  client.modifyOrder = async (id, patch) => {
    modCalls.push({ id, ...patch });
    if (shouldFail) throw new Error('rate limit');
  };
  state.config.targetR = 3.5;
  state.config.breakevenAtR = 1.2;
  state.config.breakevenLockR = 0.2;
  state.config.profitLock = true;
  const t0 = new Date('2026-12-24T10:00:00+05:30');
  const pos = {
    symbol: 'ABC', side: 'SHORT', entryPrice: 100, qty: 40, sl: 101.5, target: 94.75, stopDist: 1.5,
    beDone: false, lastBeAttempt: 0, lockedR: null, bestR: 0, tick: 0.05, rvol: 18,
    slOrderId: 'SL1', openedAt: t0.getTime(), ltp: 100, ltpAt: t0.getTime(), slBreachAt: null,
    retryExit: null, lastExitAttempt: 0, lastOrdersCheck: Number.MAX_SAFE_INTEGER, lastBrokerPosCheck: Number.MAX_SAFE_INTEGER,
    candles: null, trendCheckedThrough: 0, trendFetchAt: 0,
  };
  state.positions.push(pos);

  pos.ltp = 98.1; // +1.27R
  await engine.managePositions(state, client, t0);
  assert.equal(pos.lockedR, 0.2);
  assert.equal(pos.lastBeAttempt, 0);

  // Just 1 second later: spikes to +1.85R (hits both +1.5R and +1.8R -> should step straight to +0.7R!)
  pos.ltp = 97.2;
  await engine.managePositions(state, client, new Date(t0.getTime() + 1000));
  assert.equal(pos.lockedR, 0.7);
  assert.equal(modCalls.length, 2);

  // Simulate broker failure on +2.5R -> +1.4R: cooldown engages for 10s
  shouldFail = true;
  pos.ltp = 96.1;
  const tFail = new Date(t0.getTime() + 2000);
  await engine.managePositions(state, client, tFail);
  assert.equal(pos.lockedR, 0.7);
  assert.ok(pos.lastBeAttempt > 0);
  await engine.managePositions(state, client, new Date(tFail.getTime() + 2000));
  assert.equal(modCalls.length, 3); // skipped during 10s cooldown!
});

test('onTicks still reacts to target exit immediately while tick() holds state.busy', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-24T10:00:00+05:30') });
  const { engine, state, placed } = makeEngine(async () => ({}));
  state.isPaperTrade = true;
  state.busy = true;
  const pos = {
    symbol: 'ABC', side: 'SHORT', entryPrice: 100, qty: 40, sl: 101.5, target: 95, stopDist: 1.5,
    beDone: false, lastBeAttempt: 0, lockedR: null, bestR: 0, tick: 0.05, rvol: 18,
    slOrderId: 'SL1', openedAt: Date.now(), ltp: 99, ltpAt: Date.now(), slBreachAt: null,
    retryExit: null, lastExitAttempt: 0, lastOrdersCheck: Number.MAX_SAFE_INTEGER, lastBrokerPosCheck: Number.MAX_SAFE_INTEGER,
    candles: null, trendCheckedThrough: 0, trendFetchAt: 0,
  };
  state.positions.push(pos);
  engine.onTicks(state, { 'NSE:ABC': 94.9 });
  await new Promise((r) => setTimeout(r, 50));
  t.mock.timers.reset();
  assert.equal(state.positions.length, 0);
  assert.equal(placed.length, 0);
  assert.ok(state.logs.some((l) => l.includes('Target hit')));
});
