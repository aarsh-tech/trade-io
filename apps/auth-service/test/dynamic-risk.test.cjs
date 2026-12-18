const { test } = require('node:test');
const assert = require('node:assert/strict');
const { StocksInPlayEngine, effectiveRiskRs } = require('../dist/strategy/stocks-in-play.engine');
const { validateStrategyConfig } = require('../dist/strategy/strategy-config.validator');
const { OrderGateway } = require('../dist/order-gateway/order-gateway.service');
const { getIstDateStr } = require('../dist/strategy/emavwap-signals');

process.env.SIGNAL_LOG_DIR = require('path').join(require('os').tmpdir(), `dynamic-risk-test-${process.pid}`);

const at = (hhmm) => new Date(`${getIstDateStr(new Date())}T${hhmm}:00.000+05:30`);

test('effectiveRiskRs computes 2% of live funds, respects cap, and falls back to stopLossRs when off', () => {
  assert.deepEqual(effectiveRiskRs({ stopLossRs: 600, riskPct: 0, maxRiskRs: 0 }, 30_000), { riskRs: 600, dynamic: false });
  assert.deepEqual(effectiveRiskRs({ stopLossRs: 600, riskPct: 2, maxRiskRs: 0 }, null), { riskRs: 600, dynamic: false });
  assert.deepEqual(effectiveRiskRs({ stopLossRs: 600, riskPct: 2, maxRiskRs: 0 }, 30_000), { riskRs: 600, dynamic: true });
  assert.deepEqual(effectiveRiskRs({ stopLossRs: 600, riskPct: 2, maxRiskRs: 0 }, 37_500), { riskRs: 750, dynamic: true });
  assert.deepEqual(effectiveRiskRs({ stopLossRs: 600, riskPct: 2, maxRiskRs: 0 }, 26_500), { riskRs: 530, dynamic: true });
  assert.deepEqual(effectiveRiskRs({ stopLossRs: 600, riskPct: 2, maxRiskRs: 1000 }, 80_000), { riskRs: 1000, dynamic: true });
  assert.deepEqual(effectiveRiskRs({ stopLossRs: 600, riskPct: 2, maxRiskRs: 0 }, 2_000), { riskRs: 100, dynamic: true });
});

test('validator accepts valid riskPct and maxRiskRs and rejects out-of-range values', () => {
  assert.deepEqual(validateStrategyConfig('STOCKS_IN_PLAY', { setup: 'FADE', stopLossRs: 600, riskPct: 2, maxRiskRs: 1000 }), []);
  assert.ok(validateStrategyConfig('STOCKS_IN_PLAY', { setup: 'FADE', stopLossRs: 600, riskPct: -1 }).length > 0);
  assert.ok(validateStrategyConfig('STOCKS_IN_PLAY', { setup: 'FADE', stopLossRs: 600, riskPct: 12 }).length > 0);
  assert.ok(validateStrategyConfig('STOCKS_IN_PLAY', { setup: 'FADE', stopLossRs: 600, maxRiskRs: -10 }).length > 0);
});

test('sizeAndEnter uses dynamic 2% risk of live Zerodha cash instead of fixed stopLossRs when riskPct > 0', async () => {
  const placed = [];
  const orders = [];
  let seq = 0;
  const liveCash = 40_000; // 2% = ₹800 (vs stopLossRs fallback ₹600)
  const client = {
    placeOrder: async (p) => {
      placed.push({ ...p });
      seq++;
      const id = `O${seq}`;
      if (p.orderType === 'SL') {
        orders.push({ order_id: id, tradingsymbol: p.symbol, exchange: 'NSE', product: 'MIS', order_type: 'SL', transaction_type: p.side, status: 'TRIGGER PENDING', quantity: p.qty, filled_quantity: 0, average_price: 0, price: p.price || 0, trigger_price: p.triggerPrice || 0, tag: p.tag });
      } else {
        orders.push({ order_id: id, tradingsymbol: p.symbol, exchange: 'NSE', product: 'MIS', order_type: p.orderType, transaction_type: p.side, status: 'COMPLETE', quantity: p.qty, filled_quantity: p.qty, average_price: 1000, price: p.price || 0, trigger_price: 0, tag: p.tag });
      }
      return id;
    },
    cancelOrder: async () => undefined,
    getOrders: async () => orders.map((x) => ({ orderId: x.order_id, symbol: x.tradingsymbol, exchange: 'NSE', type: x.order_type, side: x.transaction_type, product: 'MIS', status: x.status, qty: x.quantity, filledQty: x.filled_quantity, price: x.price, triggerPrice: x.trigger_price, avgPrice: x.average_price, tag: x.tag })),
    getMargins: async () => ({ equity: { available: { live_balance: liveCash } } }),
    getLTP: async () => ({ 'NSE:TEST': 1000 }),
    getTickSize: async () => 0.05,
    kite: {
      getQuote: async () => ({ 'NSE:TEST': { last_price: 1000, depth: { buy: [{ price: 1000 }], sell: [{ price: 1000.5 }] } } }),
      getOrders: async () => orders,
      getPositions: async () => ({ net: [], day: [] }),
      getMargins: async () => ({ equity: { available: { live_balance: liveCash } } }),
    },
  };
  const prisma = {
    user: { findUnique: async () => ({ id: 'u1', maxOrderValue: null, maxOrderQty: null, killSwitchActive: false }) },
    brokerAccount: { findUnique: async () => ({ id: 'acct1', userId: 'u1', accessToken: 'tok', broker: 'ZERODHA' }) },
    order: { findMany: async () => [], findFirst: async () => null, upsert: async ({ create }) => create, create: async ({ data }) => data },
  };
  const factory = { createClient: () => client };
  const gateway = new OrderGateway(prisma, factory);
  const ticker = { subscribeSymbol: async () => undefined, registerListener: () => () => undefined, registerOrderListener: () => () => undefined };
  const engine = new StocksInPlayEngine(prisma, factory, ticker, gateway);

  const cfg = engine.resolveConfig({
    setup: 'FADE',
    stopLossRs: 600,
    riskPct: 2,
    maxRiskRs: 1000,
    stopAtrMult: 0.4,
    stopMinPct: 1.0,
    stopMaxPct: 2.5,
    targetR: 3.5,
    breakevenAtR: 1.2,
    breakevenLockR: 0.2,
    profitLock: true,
    fadeLongs: false,
    rangeFallback: false,
    minRvol: 13,
  });
  assert.equal(cfg.riskPct, 2);
  assert.equal(cfg.maxRiskRs, 1000);
  assert.equal(cfg.rangeFallback, false);

  const state = {
    strategyId: 's-dyn', executionId: 'e-dyn', userId: 'u1', brokerAccountId: 'acct1', isPaperTrade: false,
    config: cfg,
    baselines: new Map([['TEST', { avgFirstVol: 10000, atr: 25, avgValueCr: 50, prevClose: 1000, tick: 0.05 }]]),
    baselineLoading: false, candidates: [], candidatesTriedAt: 0, tradedSymbols: new Set(), positions: [], enteringSymbol: null, uncertainEntry: null, alertedKeys: new Set(), tickErrors: 0, busySince: 0, margins: new Map(), marginCheck: null, surveillance: null, survLogged: false, tradesToday: 0, sideTrades: { LONG: 0, SHORT: 0 }, reentry: null, reentriesToday: 0, run: null, runTradesToday: 0, runBooked: 0, rangeWatch: null, winsToday: 0, lossesToday: 0, realizedTodayRs: 0, logs: [], busy: false, stopping: false, completeReason: null, client, clientCheckedAt: Date.now(), subscribed: new Set(), lastPnlLog: Number.MAX_SAFE_INTEGER, loggedNoSession: false, loggedCutoff: false, oi: null, oiLive: null,
  };
  const cand = {
    symbol: 'TEST', side: 'SHORT', level: 1005, stopDist: 0, rvol: 15, tick: 0.05,
    first: { o: 1005, h: 1010, l: 1002, c: 1004, v: 150000 },
    ltp: 1000, ltpAt: Date.now(), done: false, candles: null, candlesAt: 0, checkedThrough: 0, armedUntil: 0, stopLevel: 0, crossSeen: new Set(),
  };

  await engine.enterTrade(state, client, cand, at('09:20'));
  const entry = placed.find((x) => x.intent === 'ENTRY');
  assert.ok(entry);
  // ATR% = 2.5%, 0.4 * 2.5% = 1.0% stop = ₹10/share -> ₹800 / 10 = 80 shares (vs 60 at ₹600!)
  assert.equal(entry.qty, 80);
  assert.ok(state.logs.some((l) => l.includes('[risk ₹800 = 2%]')));
});
