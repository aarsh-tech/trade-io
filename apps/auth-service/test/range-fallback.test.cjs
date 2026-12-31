const { test } = require('node:test');
const assert = require('node:assert/strict');
const { StocksInPlayEngine } = require('../dist/strategy/stocks-in-play.engine');
const { OrderGateway } = require('../dist/order-gateway/order-gateway.service');
const { getIstDateStr } = require('../dist/strategy/emavwap-signals');

process.env.SIGNAL_LOG_DIR = require('path').join(require('os').tmpdir(), `range-fallback-test-${process.pid}`);

const at = (hhmm) => new Date(`${getIstDateStr(new Date())}T${hhmm}:00.000+05:30`);

function makeWorld(opts = {}) {
  const placed = [];
  const orders = [];
  let seq = 0;
  const client = {
    placeOrder: async (p) => {
      placed.push({ ...p });
      seq++;
      const orderId = `O${seq}`;
      if (p.orderType === 'SL') {
        orders.push({ order_id: orderId, tradingsymbol: p.symbol, exchange: 'NSE', product: 'MIS', order_type: 'SL', transaction_type: p.side, status: 'TRIGGER PENDING', quantity: p.qty, filled_quantity: 0, average_price: 0, price: p.price || 0, trigger_price: p.triggerPrice || 0, tag: p.tag });
        return orderId;
      }
      orders.push({ order_id: orderId, tradingsymbol: p.symbol, exchange: 'NSE', product: 'MIS', order_type: p.orderType, transaction_type: p.side, status: 'COMPLETE', quantity: p.qty, filled_quantity: p.qty, average_price: opts.entryFill || p.price || 990, price: p.price || 0, trigger_price: 0, tag: p.tag });
      return orderId;
    },
    cancelOrder: async () => undefined,
    getOrders: async () => orders.map((x) => ({ orderId: x.order_id, symbol: x.tradingsymbol, exchange: 'NSE', type: x.order_type, side: x.transaction_type, product: 'MIS', status: x.status, qty: x.quantity, filledQty: x.filled_quantity, price: x.price, triggerPrice: x.trigger_price, avgPrice: x.average_price, tag: x.tag })),
    getMargins: async () => ({ equity: { available: { live_balance: 100000 } } }),
    getLTP: async (keys) => Object.fromEntries(keys.map((k) => [k, opts.ltp || 990])),
    getTickSize: async () => 0.05,
    getHistoricalData: async () => [],
    kite: {
      getQuote: opts.quoteFn || (async () => ({})),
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
    strategyId: 'strat-rfb', executionId: 'exec-rfb', userId: 'u1', brokerAccountId: 'acct1', isPaperTrade: false,
    config: { setup: 'FADE', stopPct: 1.8, stopAtrMult: 0.4, stopMinPct: 1.2, stopMaxPct: 2.5, maxGapPct: 6, targetR: 0, breakevenAtR: 1, breakevenLockR: 0.2, skipNearPdlR: 0, profitLock: false, fadeReentries: 0, wickStopMaxPct: 0, pickerFallback: true, rangeFallback: true, runShort: false, stopLossRs: 500, maxPositions: 1, perSideTrades: 1, minRvol: 14, stopAtrFraction: 0.2, minAvgValueCr: 10, minPrice: 50, allowLongs: true, allowShorts: true, leverage: 4, entryCutoffTime: '15:00', watchCount: 1, withGapOnly: true },
    baselines: null, baselineLoading: false, candidates: [], candidatesTriedAt: 0, tradedSymbols: new Set(), positions: [], enteringSymbol: null, uncertainEntry: null, alertedKeys: new Set(), tickErrors: 0, busySince: 0, margins: new Map(), marginCheck: null, surveillance: null, survLogged: false, tradesToday: 0, sideTrades: { LONG: 0, SHORT: 0 }, reentry: null, reentriesToday: 0, run: null, runTradesToday: 0, runBooked: 0, rangeWatch: { active: false, done: false, checkedThrough: 0, loggedStart: false }, winsToday: 0, lossesToday: 0, realizedTodayRs: 0, logs: [], busy: false, stopping: false, completeReason: null, client, clientCheckedAt: Date.now(), subscribed: new Set(), lastPnlLog: Number.MAX_SAFE_INTEGER, loggedNoSession: false, loggedCutoff: false, oi: null, oiLive: null,
  };
  return { engine, state, client, placed };
}

test('resolveConfig enables orbFallback & Best Combo defaults for FADE and respects opt-in rangeFallback / opt-outs', () => {
  const { engine } = makeWorld();
  const fade = engine.resolveConfig({ setup: 'FADE', stopLossRs: 500 });
  assert.equal(fade.orbFallback, true);
  assert.equal(fade.rangeFallback, false);
  assert.equal(fade.allowLongs, true);
  assert.equal(fade.breakevenAtR, 1);
  assert.equal(fade.breakevenLockR, 0.2);
  assert.equal(fade.targetR, 3.5);
  assert.equal(fade.maxGapPct, 8);
  assert.equal(fade.minAtrPct, 1.8);
  assert.equal(fade.minRvol, 10);
  assert.equal(fade.stopMinPct, 1);
  assert.deepEqual(engine.lockSteps(fade), [[1, 0.2], [1.5, 0.4], [1.8, 0.7], [2.5, 1.4], [3.2, 2.1]]);
  const optRange = engine.resolveConfig({ setup: 'FADE', stopLossRs: 500, rangeFallback: true });
  assert.equal(optRange.rangeFallback, true);
  assert.equal(optRange.orbFallback, false);
  assert.equal(engine.resolveConfig({ setup: 'FADE', stopLossRs: 500, orbFallback: false }).orbFallback, false);
  assert.equal(engine.resolveConfig({ setup: 'FADE', stopLossRs: 500, fadeLongs: false }).allowLongs, false);
  assert.equal(engine.resolveConfig({ setup: 'FADE', stopLossRs: 500, pickerFallback: false }).orbFallback, false);
  assert.equal(engine.resolveConfig({ setup: 'ORB', stopLossRs: 500 }).orbFallback, false);
});

test('baselineFrom computes prior 5-day range low/high/% and 10-day avg daily volume', () => {
  const { engine } = makeWorld();
  const todayOpen = at('09:15').getTime();
  const today = getIstDateStr(new Date());
  const raw = [];
  for (let d = 12; d >= 1; d--) {
    const base = todayOpen - d * 24 * 3600_000;
    const lo = d <= 5 ? 100 : 80;
    const hi = d <= 5 ? 102.5 : 120;
    for (let slot = 0; slot < 4; slot++) {
      raw.push({ date: new Date(base + slot * 300_000).toISOString(), open: lo + 1, high: hi, low: lo, close: lo + 1, volume: 25000 });
    }
  }
  const b = engine.baselineFrom(raw, today, 0.05);
  assert.ok(b);
  assert.equal(b.range5Low, 100);
  assert.equal(b.range5High, 102.5);
  assert.ok(Math.abs(b.range5Pct - 2.5) < 1e-6);
  assert.equal(b.avgDayVol, 100000);
});

test('activates rangeWatch cleanly when Fade candidates expire unfilled (SYNGENE case) and stays off if Fade traded', async () => {
  const { engine, state } = makeWorld();
  state.candidates = [{ symbol: 'SYNGENE', side: 'LONG', level: 444.25, stopDist: 0, rvol: 15.9, tick: 0.05, first: { o: 438, h: 444.25, l: 430, c: 436.75, v: 338800 }, ltp: 435, ltpAt: Date.now(), done: false, candles: null, candlesAt: 0, checkedThrough: 0, armedUntil: at('11:09').getTime(), stopLevel: 0, crossSeen: new Set() }];
  await engine.checkFadeLongBreaks(state, makeWorld().client, at('11:10'));
  assert.equal(state.candidates[0].done, true);
  assert.equal(state.completeReason, null);
  assert.equal(state.rangeWatch.active, true);
  assert.ok(state.logs.some((l) => l.includes('Tight 5D Range Breakdown fallback')));

  const { engine: e2, state: s2 } = makeWorld();
  s2.tradesToday = 1;
  s2.sideTrades.SHORT = 1;
  e2.finishOrActivateRangeFallback(s2, 'done', at('11:10'));
  assert.equal(s2.rangeWatch.active, false);
  assert.equal(s2.completeReason, 'done');
});

test('checkRangeFallbackSignals shorts red <5D-low & <VWAP breakdowns with Fade dynamic ATR SL and ends at 13:00', async () => {
  const dayOpen = at('09:15').getTime();
  const { engine, state, client, placed } = makeWorld({
    entryFill: 990,
    ltp: 990,
    quoteFn: async (keys) => Object.fromEntries(keys.map((k) => {
      if (k === 'NSE:SBIN' || k === 'NSE:LOWATR') return [k, { last_price: 990, volume: 320000, average_price: 1002, lower_circuit_limit: 900, upper_circuit_limit: 1120, depth: { buy: [{ price: 990.0 }], sell: [{ price: 990.5 }] } }];
      if (k === 'NSE:FLAT') return [k, { last_price: 999.5, volume: 500000, average_price: 1002, lower_circuit_limit: 900, upper_circuit_limit: 1120 }];
      if (k === 'NSE:GREEN') return [k, { last_price: 990, volume: 320000, average_price: 1002, lower_circuit_limit: 900, upper_circuit_limit: 1120 }];
      if (k === 'NSE:ABVVWAP') return [k, { last_price: 990, volume: 320000, average_price: 985, lower_circuit_limit: 900, upper_circuit_limit: 1120 }];
      if (k === 'NSE:SLOW') return [k, { last_price: 192, volume: 120000, average_price: 195, lower_circuit_limit: 170, upper_circuit_limit: 220 }];
      return [k, { last_price: 480, volume: 400000, average_price: 485, lower_circuit_limit: 430, upper_circuit_limit: 550 }];
    })),
  });
  // SBIN ATR = 45, prevClose = 1010 -> 0.4 * (45/1010*100) = 1.782% dynamic SL (proves no fixed 1.5% SL)
  // FLAT: closes 999.5 vs prevClose 1000 (-0.05%, < 0.5% drop required); LOWATR: ATR 1.5% (< 1.8% min); MIDRNG: 4.2% range (<= 4.5% allowed)
  state.baselines = new Map([
    ['SBIN', { avgFirstVol: 50000, atr: 45, avgValueCr: 50, prevClose: 1010, tick: 0.05, range5Low: 1000, range5High: 1025, range5Pct: 2.5, avgDayVol: 1000000 }],
    ['GREEN', { avgFirstVol: 50000, atr: 45, avgValueCr: 50, prevClose: 1010, tick: 0.05, range5Low: 1000, range5High: 1025, range5Pct: 2.5, avgDayVol: 1000000 }],
    ['ABVVWAP', { avgFirstVol: 50000, atr: 45, avgValueCr: 50, prevClose: 1010, tick: 0.05, range5Low: 1000, range5High: 1025, range5Pct: 2.5, avgDayVol: 1000000 }],
    ['FLAT', { avgFirstVol: 50000, atr: 30, avgValueCr: 50, prevClose: 1000, tick: 0.05, range5Low: 1000, range5High: 1025, range5Pct: 2.5, avgDayVol: 1000000 }],
    ['LOWATR', { avgFirstVol: 50000, atr: 15, avgValueCr: 50, prevClose: 1010, tick: 0.05, range5Low: 1000, range5High: 1025, range5Pct: 2.5, avgDayVol: 1000000 }],
    ['WIDE', { avgFirstVol: 50000, atr: 20, avgValueCr: 50, prevClose: 500, tick: 0.05, range5Low: 490, range5High: 514.5, range5Pct: 5.0, avgDayVol: 500000 }],
    ['SLOW', { avgFirstVol: 50000, atr: 10, avgValueCr: 50, prevClose: 200, tick: 0.05, range5Low: 195, range5High: 200, range5Pct: 2.56, avgDayVol: 1000000 }],
  ]);
  client.getHistoricalData = async (sym, _ex, interval) => {
    if (interval === 'minute') {
      // 60 x 1m bars 09:15..10:14: SBIN VWAP 1002 > 990 (qualifies), ABVVWAP VWAP 985 < 990 (rejected)
      const px = sym === 'ABVVWAP' ? 985 : 1002;
      return Array.from({ length: 60 }, (_, m) => ({ date: new Date(dayOpen + m * 60000).toISOString(), open: px, high: px, low: px, close: px, volume: 1000 }));
    }
    return Array.from({ length: 12 }, (_, j) => ({
      date: new Date(dayOpen + j * 300000).toISOString(),
      // GREEN closes above open (988 -> 990); FLAT closes 999.5 (<0.5% down); SBIN/ABVVWAP/LOWATR close red (995 -> 990)
      open: sym === 'GREEN' ? 988 : sym === 'FLAT' ? 1001 : 995, high: 1002, low: 987, close: sym === 'SLOW' ? 192 : sym === 'FLAT' ? 999.5 : 990,
      volume: sym === 'SLOW' ? 10000 : Math.round(320000 / 12),
    }));
  };
  state.rangeWatch = { active: true, done: false, checkedThrough: 0, loggedStart: true };

  await engine.checkRangeFallbackSignals(state, client, new Date(dayOpen + 60 * 60000 + 3000)); // 10:15:03 IST
  const entries = placed.filter((x) => x.intent === 'ENTRY');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].symbol, 'SBIN');
  assert.equal(entries[0].side, 'SELL');
  assert.equal(state.positions.length, 1);
  assert.equal(state.positions[0].rangeFallback, true);
  const expectedPct = (45 / 1010) * 100 * 0.4;
  assert.ok(Math.abs(state.positions[0].stopDist - 990 * (expectedPct / 100)) < 0.05);
  assert.equal(state.rangeWatch.done, true);
  assert.equal(state.rangeWatch.active, false);

  const { engine: eEnd, state: sEnd } = makeWorld();
  sEnd.baselines = new Map();
  sEnd.rangeWatch = { active: true, done: false, checkedThrough: at('12:55').getTime(), loggedStart: true };
  await eEnd.checkRangeFallbackSignals(sEnd, eEnd.client || makeWorld().client, at('13:01'));
  assert.equal(sEnd.rangeWatch.done, true);
  assert.match(sEnd.completeReason, /13:00/);
});

test('checkRangeFallbackSignals allows 4.2% range, skips LONG_BUILDUP and prefers SHORT_BUILDUP via OiBuildupService', async () => {
  const dayOpen = at('09:15').getTime();
  const { OiBuildupService } = require('../dist/market/oi-buildup.service');
  const today = getIstDateStr(new Date());
  const { engine, state, client, placed } = makeWorld({
    entryFill: 990,
    ltp: 990,
    quoteFn: async (keys) => Object.fromEntries(keys.map((k) => [k, {
      last_price: 990,
      volume: k === 'NSE:LONGBLD' ? 600000 : k === 'NSE:NEUTRAL' ? 500000 : 320000,
      average_price: 1002,
      lower_circuit_limit: 900,
      upper_circuit_limit: 1120,
      depth: { buy: [{ price: 990.0 }], sell: [{ price: 990.5 }] },
    }])),
  });
  engine.moduleRef = {
    get: (cls) => cls === OiBuildupService ? {
      liveRows: () => ({
        day: today,
        minute: 615,
        base: 'PREV_DAY',
        rows: [
          { symbol: 'LONGBLD', buildup: 'LONG_BUILDUP' },
          { symbol: 'NEUTRAL', buildup: 'NEUTRAL' },
          { symbol: 'SHORTBLD', buildup: 'SHORT_BUILDUP' },
        ],
      }),
    } : undefined,
  };
  state.baselines = new Map([
    ['LONGBLD', { avgFirstVol: 50000, atr: 45, avgValueCr: 50, prevClose: 1010, tick: 0.05, range5Low: 1000, range5High: 1042, range5Pct: 4.2, avgDayVol: 1000000 }],
    ['NEUTRAL', { avgFirstVol: 50000, atr: 45, avgValueCr: 50, prevClose: 1010, tick: 0.05, range5Low: 1000, range5High: 1042, range5Pct: 4.2, avgDayVol: 1000000 }],
    ['SHORTBLD', { avgFirstVol: 50000, atr: 45, avgValueCr: 50, prevClose: 1010, tick: 0.05, range5Low: 1000, range5High: 1042, range5Pct: 4.2, avgDayVol: 1000000 }],
  ]);
  client.getHistoricalData = async (sym, _ex, interval) => {
    if (interval === 'minute') {
      return Array.from({ length: 60 }, (_, m) => ({ date: new Date(dayOpen + m * 60000).toISOString(), open: 1002, high: 1002, low: 1002, close: 1002, volume: 1000 }));
    }
    const vol = sym === 'NEUTRAL' ? 500000 : 320000;
    return Array.from({ length: 12 }, (_, j) => ({
      date: new Date(dayOpen + j * 300000).toISOString(),
      open: 995, high: 1002, low: 987, close: 990,
      volume: Math.round(vol / 12),
    }));
  };
  state.rangeWatch = { active: true, done: false, checkedThrough: 0, loggedStart: true };
  await engine.checkRangeFallbackSignals(state, client, new Date(dayOpen + 60 * 60000 + 3000));
  const entries = placed.filter((x) => x.intent === 'ENTRY');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].symbol, 'SHORTBLD');
});

test('Best Combo buildCandidates filters ATR<1.8%, gap>8%, and long RVOL<12x while populating orbWatch pool', async () => {
  const { engine, state, client } = makeWorld();
  engine.surveillanceFor = async () => null;
  engine.dropNearCircuit = async (_s, _k, cands) => cands;
  engine.checkMargins = async () => undefined;
  engine.tickerService = { subscribeSymbol: async () => undefined };
  state.config = engine.resolveConfig({ setup: 'FADE', stopLossRs: 600, stopAtrMult: 0.4 });
  state.orbWatch = { active: false, done: false, candidates: [], loggedStart: false };
  state.baselines = new Map([
    ['LOWATR', { prevClose: 100, avgFirstVol: 25_000, avgValueCr: 20, atr: 1.4, tick: 0.05, first: { o: 102, h: 104, l: 101.5, c: 103, v: 600_000 } }],
    ['HUGEGAP', { prevClose: 100, avgFirstVol: 25_000, avgValueCr: 20, atr: 3.0, tick: 0.05, first: { o: 109, h: 111, l: 108, c: 109.5, v: 600_000 } }],
    ['WEAKLONG', { prevClose: 100, avgFirstVol: 50_000, avgValueCr: 20, atr: 3.0, tick: 0.05, first: { o: 98, h: 99.5, l: 97.5, c: 99, v: 550_000 } }], // 11x < 12x long gate
    ['GOODLONG', { prevClose: 100, avgFirstVol: 50_000, avgValueCr: 20, atr: 3.0, tick: 0.05, first: { o: 98, h: 99.5, l: 97.5, c: 99, v: 650_000 } }], // 13x >= 12x
    ['ORBFALL', { prevClose: 100, avgFirstVol: 20_000, avgValueCr: 20, atr: 2.0, tick: 0.05, first: { o: 99, h: 99.2, l: 98.5, c: 98.7, v: 220_000 } }], // 11x red 1st bar
  ]);
  await engine.buildCandidates(state, client, at('09:20'));
  assert.deepEqual(state.candidates.map((c) => c.symbol), ['GOODLONG']);
  assert.deepEqual(state.orbWatch.candidates.map((c) => c.symbol), ['ORBFALL']);
});

test('checkFadeLongBreaks requires first-candle high > session VWAP before entering', async () => {
  let quoteVwap = 105;
  const { engine, state, client, placed } = makeWorld({
    entryFill: 102.5,
    ltp: 102.5,
    quoteFn: async () => ({ 'NSE:LONGSYM': { average_price: quoteVwap, depth: { buy: [{ price: 102.4 }], sell: [{ price: 102.5 }] } } }),
  });
  state.config = engine.resolveConfig({ setup: 'FADE', stopLossRs: 600 });
  state.candidates = [{
    symbol: 'LONGSYM', side: 'LONG', level: 102, stopDist: 0, rvol: 13, tick: 0.05,
    first: { o: 99, h: 102, l: 98.5, c: 101.5, v: 600_000 },
    ltp: 102.5, ltpAt: at('09:35').getTime(), done: false, candles: null, candlesAt: 0, checkedThrough: 0,
    armedUntil: at('11:00').getTime(), stopLevel: 0, crossSeen: new Set(),
  }];
  await engine.checkFadeLongBreaks(state, client, at('09:35'));
  assert.equal(placed.filter((x) => x.intent === 'ENTRY').length, 0);
  quoteVwap = 101;
  state.candidates[0].lastVwapCheck = 0;
  state.candidates[0].ltpAt = at('09:36').getTime();
  await engine.checkFadeLongBreaks(state, client, at('09:36'));
  const entries = placed.filter((x) => x.intent === 'ENTRY');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].side, 'BUY');
});

test('checkOrbFallbackBreaks activates when Fade ends with 0 trades, enters on <1st-low, and ends at 11:45 IST', async () => {
  const { engine, state, client, placed } = makeWorld({ entryFill: 98.4, ltp: 98.4 });
  state.config = engine.resolveConfig({ setup: 'FADE', stopLossRs: 600, stopAtrMult: 0.4 });
  state.baselines = new Map([['ORBSYM', { avgFirstVol: 20_000, atr: 2.5, avgValueCr: 20, prevClose: 100, tick: 0.05 }]]);
  state.orbWatch = {
    active: false, done: false, loggedStart: false,
    candidates: [{
      symbol: 'ORBSYM', side: 'SHORT', level: 98.5, stopDist: 0, rvol: 11.2, tick: 0.05,
      first: { o: 99, h: 99.4, l: 98.5, c: 98.6, v: 224_000 },
      ltp: 98.4, ltpAt: at('11:03').getTime(), done: false, candles: null, candlesAt: 0, checkedThrough: 0,
      armedUntil: 0, stopLevel: 0, crossSeen: new Set(), orbFallback: true,
    }],
  };
  engine.finishOrActivateRangeFallback(state, 'no fade', at('11:02'));
  assert.equal(state.orbWatch.active, true);
  assert.equal(state.completeReason, null);
  await engine.checkOrbFallbackBreaks(state, client, at('11:03'));
  const entries = placed.filter((x) => x.intent === 'ENTRY');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].symbol, 'ORBSYM');
  assert.equal(entries[0].side, 'SELL');
  assert.equal(state.positions[0].orbFallback, true);
  assert.equal(state.orbWatch.done, true);

  const { engine: eEnd, state: sEnd, client: cEnd } = makeWorld();
  sEnd.config = eEnd.resolveConfig({ setup: 'FADE', stopLossRs: 600 });
  sEnd.orbWatch = { active: true, done: false, loggedStart: true, candidates: [] };
  await eEnd.checkOrbFallbackBreaks(sEnd, cEnd, at('11:46'));
  assert.equal(sEnd.orbWatch.done, true);
  assert.match(sEnd.completeReason, /11:45/);
});

test('baselineFrom computes prevDayChgPct and checkFadeSignals drops delayed candidates and closes Fade window at 10:00', async () => {
  const { engine, state, client, placed } = makeWorld();
  const todayOpen = at('09:15').getTime();
  const today = getIstDateStr(new Date());
  const raw = [];
  for (let d = 12; d >= 1; d--) {
    const base = todayOpen - d * 24 * 3600_000;
    const closePx = d === 1 ? 95 : 100; // yesterday closed -5% vs day before (100 -> 95)
    for (let slot = 0; slot < 4; slot++) {
      raw.push({ date: new Date(base + slot * 300_000).toISOString(), open: closePx, high: closePx + 1, low: closePx - 1, close: closePx, volume: 25000 });
    }
  }
  const b = engine.baselineFrom(raw, today, 0.05);
  assert.ok(b);
  assert.ok(Math.abs(b.prevDayChgPct - (-5)) < 1e-6);

  // Build 26 historical 5m candles + today 09:15 bar where CMF turns < -0.15 AND price already dropped > 4.5% off day high -> skipped, not delayed
  const histCandles = [];
  for (let i = 26; i >= 1; i--) {
    histCandles.push({ t: todayOpen - (i + 5) * 300_000, o: 100, h: 102, l: 99, c: 101.8, v: 50000 });
  }
  // 09:15 bar opens at 105, spikes to 110, closes near low at 100 (> 4.5% off high 110, huge negative CMF)
  histCandles.push({ t: todayOpen, o: 105, h: 110, l: 99.8, c: 100, v: 500000 });
  state.config = engine.resolveConfig({ setup: 'FADE', stopLossRs: 600, orbFallback: false });
  state.candidates = [{
    symbol: 'OVEREXT', side: 'SHORT', level: 100, stopDist: 0, rvol: 14, tick: 0.05,
    first: { o: 105, h: 110, l: 99.8, c: 100, v: 500000 },
    ltp: 100, ltpAt: todayOpen + 305_000, done: false,
    candles: histCandles, candlesAt: todayOpen + 305_000, checkedThrough: 0,
    armedUntil: 0, stopLevel: 0, crossSeen: new Set(),
  }];
  await engine.checkFadeSignals(state, client, new Date(todayOpen + 305_000));
  assert.equal(placed.length, 0);
  assert.equal(state.candidates[0].done, true);
  assert.ok(state.logs.some((l) => l.includes('[FADE SHORT SKIPPED]') && l.includes('OVEREXT')));

  // Separate check: after 10:00 (e.g. 10:02), pending Fade candidates expire at 10:00 instead of running to 11:00
  const { engine: e2, state: s2, client: c2 } = makeWorld();
  s2.config = e2.resolveConfig({ setup: 'FADE', stopLossRs: 600, orbFallback: false });
  s2.candidates = [{
    symbol: 'LATESYM', side: 'SHORT', level: 102, stopDist: 0, rvol: 12, tick: 0.05,
    first: { o: 102, h: 103, l: 101, c: 102, v: 200000 },
    ltp: 102, ltpAt: Date.now(), done: false, candles: histCandles, candlesAt: Date.now(),
    checkedThrough: todayOpen + 8 * 300_000, armedUntil: 0, stopLevel: 0, crossSeen: new Set(),
  }];
  await e2.checkFadeSignals(s2, c2, at('10:02'));
  assert.equal(s2.candidates[0].done, true);
  assert.match(s2.completeReason, /10:00 close/);
});
