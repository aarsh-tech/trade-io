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

  // 1985.40 * (1 - 0.0006) = 1984.20876 -> rounded down to 0.10 tick = 1984.20
  const shortTight = fadeLimitEntry({ bid: 1985.4, ask: 1986.0 }, 'SELL', 0.1);
  assert.equal(shortTight.tooWide, false);
  assert.equal(shortTight.limitPrice, 1984.2);

  // 475.70 * (1 + 0.0006) = 475.98542 -> rounded up to 0.05 tick = 476.00
  const longTight = fadeLimitEntry({ bid: 475.5, ask: 475.7 }, 'BUY', 0.05);
  assert.equal(longTight.tooWide, false);
  assert.equal(longTight.limitPrice, 476.0);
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
      const unfilled = !!opts.unfilled;
      orders.push({ order_id: orderId, tradingsymbol: p.symbol, exchange: 'NSE', product: 'MIS', order_type: p.orderType, transaction_type: p.side, status: unfilled ? 'OPEN' : 'COMPLETE', quantity: p.qty, filled_quantity: unfilled ? 0 : p.qty, average_price: unfilled ? 0 : (p.price || 100), price: p.price || 0, trigger_price: 0, tag: p.tag });
      return orderId;
    },
    cancelOrder: async (id) => {
      cancels++;
      const o = orders.find((x) => x.order_id === id);
      if (o && o.status !== 'COMPLETE') o.status = 'CANCELLED';
    },
    getOrders: async () => orders.map((x) => ({ orderId: x.order_id, symbol: x.tradingsymbol, exchange: 'NSE', type: x.order_type, side: x.transaction_type, product: 'MIS', status: x.status, qty: x.quantity, filledQty: x.filled_quantity, price: x.price, triggerPrice: x.trigger_price, avgPrice: x.average_price, tag: x.tag })),
    getMargins: async () => ({ equity: { available: { live_balance: 100000 } } }),
    getLTP: async (keys) => Object.fromEntries(keys.map((k) => [k, 100])),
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

test('enterTrade skips wide spread (>0.10%) without placing an order', async () => {
  const { engine, state, cand, client, placed } = makeEngine(async () => ({ 'NSE:ABC': { depth: { buy: [{ price: 100.0 }], sell: [{ price: 100.2 }] } } }));
  await engine.enterTrade(state, client, cand, new Date());
  assert.equal(placed.length, 0);
  assert.equal(state.tradesToday, 0);
  assert.ok(state.logs.some((l) => l.includes('0.10% cap')));
});

test('enterTrade places LIMIT collar order on normal spread and arms SL', async () => {
  const { engine, state, cand, client, placed } = makeEngine(async () => ({ 'NSE:ABC': { depth: { buy: [{ price: 100.0 }], sell: [{ price: 100.05 }] } } }));
  await engine.enterTrade(state, client, cand, new Date());
  assert.equal(placed.length, 2);
  assert.equal(placed[0].orderType, 'LIMIT');
  assert.equal(placed[0].price, 99.9);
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
