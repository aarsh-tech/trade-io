const { test } = require('node:test');
const assert = require('node:assert/strict');
const { StocksInPlayEngine } = require('../dist/strategy/stocks-in-play.engine');
const { validateStrategyConfig } = require('../dist/strategy/strategy-config.validator');
const { pickOiLiveSignals } = require('../dist/strategy/oi-live-signals');
const { isTradingDay, closedReason } = require('../dist/market/market-calendar');

function makeEngine() {
  return Object.create(StocksInPlayEngine.prototype);
}

test('validator validates requireVwap, minAtrPct, and oiBoost cleanly', () => {
  assert.deepEqual(
    validateStrategyConfig('STOCKS_IN_PLAY', {
      setup: 'ORB',
      stopLossRs: 600,
      requireVwap: true,
      minAtrPct: 2,
      oiBoost: true,
      stopAtrMult: 0.4,
      targetR: 2.5,
      breakevenAtR: 1.2,
      breakevenLockR: 0.2,
      profitLock: true,
    }),
    [],
  );
  assert.ok(validateStrategyConfig('STOCKS_IN_PLAY', { setup: 'ORB', stopLossRs: 600, minAtrPct: -0.5 }).length > 0);
  assert.ok(validateStrategyConfig('STOCKS_IN_PLAY', { setup: 'ORB', stopLossRs: 600, minAtrPct: 12 }).length > 0);
});

test('resolveConfig preserves legacy ORB defaults when unconfigured and applies Radar Confluence ORB settings when set', () => {
  const engine = makeEngine();

  const legacy = engine.resolveConfig({ setup: 'ORB', stopLossRs: 600 });
  assert.equal(legacy.requireVwap, false);
  assert.equal(legacy.minAtrPct, 0);
  assert.equal(legacy.oiBoost, false);
  assert.equal(legacy.stopAtrMult, 0);
  assert.equal(legacy.targetR, 0);
  assert.equal(legacy.breakevenAtR, 0);
  assert.equal(legacy.profitLock, false);
  assert.deepEqual(engine.lockSteps(legacy), []);

  const radarOrb = engine.resolveConfig({
    setup: 'ORB',
    stopLossRs: 600,
    requireVwap: true,
    minAtrPct: 2,
    oiBoost: true,
    stopAtrMult: 0.4,
    targetR: 2.5,
    breakevenAtR: 1.2,
    breakevenLockR: 0.2,
    profitLock: true,
  });
  assert.equal(radarOrb.requireVwap, true);
  assert.equal(radarOrb.minAtrPct, 2);
  assert.equal(radarOrb.oiBoost, true);
  assert.equal(radarOrb.stopAtrMult, 0.4);
  assert.equal(radarOrb.targetR, 2.5);
  assert.equal(radarOrb.breakevenAtR, 1.2);
  assert.equal(radarOrb.breakevenLockR, 0.2);
  assert.equal(radarOrb.profitLock, true);
  assert.deepEqual(engine.lockSteps(radarOrb), [
    [1.2, 0.2],
    [1.5, 0.4],
    [1.8, 0.7],
    [2.5, 1.4],
  ]);
});

test('resolveConfig enables OI_LIVE Radar gates by default and allows opting out', () => {
  const engine = makeEngine();

  const defaultOi = engine.resolveConfig({ setup: 'OI_LIVE', stopLossRs: 600 });
  assert.equal(defaultOi.requireVwap, true);
  assert.equal(defaultOi.minAtrPct, 2);

  const permissiveOi = engine.resolveConfig({ setup: 'OI_LIVE', stopLossRs: 600, requireVwap: false });
  assert.equal(permissiveOi.requireVwap, false);
  assert.equal(permissiveOi.minAtrPct, 0);
});

test('pickOiLiveSignals enforces VWAP alignment, minAtrPct, and minVolumePace when enabled', () => {
  const mkRow = (symbol, changePct, oiChgPct, extra = {}) => ({
    symbol,
    ltp: 100 * (1 + changePct / 100),
    prevClose: 100,
    changePct,
    oiChgPct,
    lowerCircuit: 80,
    upperCircuit: 120,
    ...extra,
  });
  const { picks, skipped } = pickOiLiveSignals(
    [
      mkRow('GOOD', -2.5, 8.0, { ltp: 97.5, vwap: 98.5, atrPct: 3.1, volume: 200_000, avgDayVol: 1_000_000 }),
      mkRow('BAD_VWAP', -2.5, 9.0, { ltp: 97.5, vwap: 97.0, atrPct: 3.1, volume: 200_000, avgDayVol: 1_000_000 }),
      mkRow('LOW_ATR', -2.5, 9.5, { ltp: 97.5, vwap: 98.5, atrPct: 1.5, volume: 200_000, avgDayVol: 1_000_000 }),
      mkRow('LOW_PACE', -2.5, 10.0, { ltp: 97.5, vwap: 98.5, atrPct: 3.1, volume: 20_000, avgDayVol: 1_000_000 }),
    ],
    {
      allowShorts: true,
      allowLongs: true,
      requireVwap: true,
      minAtrPct: 2.0,
      minVolumePace: 1.3,
      minuteIst: 9 * 60 + 30,
    },
  );
  assert.deepEqual(picks.map((p) => p.symbol), ['GOOD']);
  assert.deepEqual(skipped.map((s) => s.symbol), ['BAD_VWAP', 'LOW_ATR', 'LOW_PACE']);
});

test('FADE buildCandidates rejects thin (< ₹5 Cr) and flat (< 1.2% range) 1st 5m candles while keeping >= ₹5 Cr & >= 1.2% candidates', async () => {
  const engine = makeEngine();
  engine.surveillanceFor = async () => null;
  engine.dropNearCircuit = async (_s, _k, cands) => cands;
  engine.checkMargins = async () => undefined;
  engine.tickerService = { subscribeSymbol: async () => undefined };
  engine.log = (_s, msg) => _s.logs.push(msg);

  const baselines = new Map([
    ['THIN', {
      prevClose: 100,
      avgFirstVol: 10_000,
      avgValueCr: 15,
      atr: 3,
      tick: 0.05,
      first: { o: 103, h: 104, l: 102, c: 103, v: 200_000 }, // 20x RVOL, but ₹2.06 Cr (< ₹5 Cr)
    }],
    ['FLAT', {
      prevClose: 100,
      avgFirstVol: 25_000,
      avgValueCr: 20,
      atr: 3,
      tick: 0.05,
      first: { o: 103, h: 103.5, l: 103, c: 103.2, v: 550_000 }, // 22x RVOL, ₹5.68 Cr, but 0.49% range (< 1.2%)
    }],
    ['LIQUID', {
      prevClose: 100,
      avgFirstVol: 25_000,
      avgValueCr: 20,
      atr: 3,
      tick: 0.05,
      first: { o: 103, h: 104, l: 102, c: 103, v: 550_000 }, // 22x RVOL, ₹5.67 Cr (>= ₹5 Cr), 1.94% range (>= 1.2%)
    }],
  ]);

  const state = {
    strategyId: 's1',
    executionId: 'e1',
    brokerAccountId: 'b1',
    isPaperTrade: false,
    config: engine.resolveConfig({ setup: 'FADE', stopLossRs: 600, minRvol: 10 }),
    baselines,
    candidates: null,
    tradedSymbols: new Set(),
    positions: [],
    logs: [],
    subscribed: new Set(),
    marginCheck: null,
  };

  await engine.buildCandidates(state, {}, new Date('2026-12-22T09:20:05+05:30'));
  assert.deepEqual(state.candidates.map((c) => c.symbol), ['LIQUID']);
  assert.ok(state.logs.some((m) => m.includes('thin 1st 5m bar') && m.includes('THIN')));
  assert.ok(state.logs.some((m) => m.includes('flat 1st 5m bar') && m.includes('FLAT')));
});

test('2026 Christmas & 2027 NSE holidays are marked closed in market-calendar', () => {
  assert.equal(isTradingDay(new Date('2026-12-25T05:00:00Z')), false);
  assert.equal(closedReason(new Date('2026-12-25T05:00:00Z')), 'holiday');
  assert.equal(isTradingDay(new Date('2027-01-26T05:00:00Z')), false);
  assert.equal(closedReason(new Date('2027-01-26T05:00:00Z')), 'holiday');
  assert.equal(isTradingDay(new Date('2027-10-29T05:00:00Z')), false);
  assert.equal(isTradingDay(new Date('2027-01-27T05:00:00Z')), true);
});

test('FADE buildCandidates skips gap-up SHORT candidates whose prevDayChgPct <= -3% while keeping healthy shorts and gap-down longs', async () => {
  const engine = makeEngine();
  engine.surveillanceFor = async () => null;
  engine.dropNearCircuit = async (_s, _k, cands) => cands;
  engine.checkMargins = async () => undefined;
  engine.tickerService = { subscribeSymbol: async () => undefined };
  engine.log = (_s, msg) => _s.logs.push(msg);

  const baselines = new Map([
    ['TEJASCRASH', {
      prevClose: 386,
      prevDayChgPct: -3.28,
      avgFirstVol: 25_000,
      avgValueCr: 20,
      atr: 15,
      tick: 0.05,
      first: { o: 405, h: 409, l: 397, c: 399, v: 300_000 }, // 12x RVOL gap-up after -3.28% drop -> skip
    }],
    ['GOODSHORT', {
      prevClose: 100,
      prevDayChgPct: 1.5,
      avgFirstVol: 25_000,
      avgValueCr: 20,
      atr: 3,
      tick: 0.05,
      first: { o: 104, h: 105, l: 102, c: 103, v: 550_000 },
    }],
    ['GAPDOWNLONG', {
      prevClose: 100,
      prevDayChgPct: -4.2,
      avgFirstVol: 25_000,
      avgValueCr: 20,
      atr: 3,
      tick: 0.05,
      first: { o: 96, h: 98, l: 95, c: 97, v: 550_000 }, // gap-down long NOT blocked by prev-day crash filter
    }],
  ]);

  const state = {
    strategyId: 's1',
    executionId: 'e1',
    brokerAccountId: 'b1',
    isPaperTrade: false,
    config: engine.resolveConfig({ setup: 'FADE', stopLossRs: 600, minRvol: 10 }),
    baselines,
    candidates: null,
    tradedSymbols: new Set(),
    positions: [],
    logs: [],
    subscribed: new Set(),
    marginCheck: null,
  };

  await engine.buildCandidates(state, {}, new Date('2026-12-31T09:20:05+05:30'));
  assert.deepEqual(state.candidates.map((c) => c.symbol).sort(), ['GAPDOWNLONG', 'GOODSHORT']);
  assert.ok(state.logs.some((m) => m.includes('prev day <= -3% bounce') && m.includes('TEJASCRASH')));
});
