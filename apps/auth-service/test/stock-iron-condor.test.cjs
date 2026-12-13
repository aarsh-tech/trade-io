const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  computeDailyIndicators,
  computeScaledLots,
  estimateCondorMarginPerLot,
  evaluateCondorExit,
  evaluateLegLiquidity,
  isCondorCandidate,
  resolveCondorConfig,
  selectCondorStrikes,
} = require('../dist/strategy/stock-iron-condor-signals');
const { validateStrategyConfig } = require('../dist/strategy/strategy-config.validator');

function makeCalmBars(n = 30, base = 1500) {
  const bars = [];
  for (let i = 0; i < n; i++) {
    const px = base + ((i % 2 === 0 ? 1 : -1) * 6);
    bars.push({
      date: `2026-11-${String(i + 1).padStart(2, '0')}`,
      open: px - 2,
      high: px + 8,
      low: px - 8,
      close: px,
      volume: 3_000_000, // 1500 * 3M = ₹450 Cr/day
    });
  }
  return bars;
}

test('computeDailyIndicators and isCondorCandidate accept calm liquid blue chips and reject volatile/illiquid ones', () => {
  const cfg = resolveCondorConfig({});
  const calm = computeDailyIndicators(makeCalmBars(25, 1500));
  assert.ok(calm);
  assert.ok(calm.avgVal20Cr > 400);
  assert.ok(calm.atrPct < 2.0);
  assert.equal(isCondorCandidate(calm, cfg).ok, true);

  const illiquid = { ...calm, avgVal20Cr: 80 };
  assert.equal(isCondorCandidate(illiquid, cfg).ok, false);

  const volatile = { ...calm, atrPct: 3.5 };
  assert.equal(isCondorCandidate(volatile, cfg).ok, false);

  const overbought = { ...calm, rsi14: 75 };
  assert.equal(isCondorCandidate(overbought, cfg).ok, false);
});

test('selectCondorStrikes picks 4% OTM shorts and 5% protective wings in DTE 8..32', () => {
  const strikes = [1300, 1340, 1360, 1380, 1400, 1440, 1480, 1500, 1540, 1560, 1600, 1640, 1660];
  const contracts = [];
  for (const k of strikes) {
    contracts.push({ tradingsymbol: `INFY26DEC${k}CE`, name: 'INFY', expiry: '2026-12-29', strike: k, instrumentType: 'CE', lotSize: 400, tickSize: 0.05 });
    contracts.push({ tradingsymbol: `INFY26DEC${k}PE`, name: 'INFY', expiry: '2026-12-29', strike: k, instrumentType: 'PE', lotSize: 400, tickSize: 0.05 });
  }

  const legs = selectCondorStrikes(contracts, 1500, '2026-12-14', 8, 32, 4, 5);
  assert.ok(legs);
  assert.equal(legs.dte, 15);
  // 1500 * 1.04 = 1560 -> cBuy >= 1560 * 1.05 = 1638 -> 1640
  assert.equal(legs.cShort.strike, 1560);
  assert.equal(legs.cBuy.strike, 1640);
  // 1500 * 0.96 = 1440 -> pBuy <= 1440 * 0.95 = 1368 -> 1360
  assert.equal(legs.pShort.strike, 1440);
  assert.equal(legs.pBuy.strike, 1360);

  const margin = estimateCondorMarginPerLot(legs, 8);
  // max width = 80, (80 - 8) * 400 * 1.25 = 36,000
  assert.equal(margin, 36_000);
});

test('evaluateLegLiquidity enforces depth, minPriceRs, and maxSpreadPct', () => {
  assert.equal(evaluateLegLiquidity({ ltp: 3, bid: 2.95, ask: 3.05, bidQty: 400, askQty: 400, oi: 1000 }, 5, 1.5).ok, true);
  assert.equal(evaluateLegLiquidity({ ltp: 1.0, bid: 0.95, ask: 1.05, bidQty: 400, askQty: 400, oi: 1000 }, 5, 1.5).ok, false);
  assert.equal(evaluateLegLiquidity({ ltp: 10, bid: 9.0, ask: 11.0, bidQty: 400, askQty: 400, oi: 1000 }, 5, 1.5).ok, false);
  assert.equal(evaluateLegLiquidity({ ltp: 10, bid: 0, ask: 10.1, bidQty: 0, askQty: 400, oi: 1000 }, 5, 1.5).ok, false);
});

test('computeScaledLots compounds lots 1 -> 2 -> 3 cleanly inside slot budget', () => {
  assert.equal(computeScaledLots(100_000, 0, 40_000, true, 4), 1);
  assert.equal(computeScaledLots(180_000, 0, 40_000, true, 4), 2);
  assert.equal(computeScaledLots(270_000, 0, 40_000, true, 4), 3);
  assert.equal(computeScaledLots(100_000, 70_000, 40_000, true, 4), 0);
  assert.equal(computeScaledLots(300_000, 0, 40_000, false, 4), 1);
});

test('evaluateCondorExit enforces TOUCH SL, PRE_EVENT, T-5, BOOK_PROFIT, and TIME_EXIT in strict order', () => {
  const cfg = resolveCondorConfig({ bookProfitPerLot: 2500, exitDte: 5, maxHoldDays: 10, preEvExitDays: 1 });
  const pos = {
    id: 'ic-1',
    symbol: 'INFY',
    expiry: '2026-12-29',
    entryDate: '2026-12-14',
    entrySpot: 1500,
    lotSize: 400,
    lots: 1,
    qty: 400,
    cShortSym: 'INFY26DEC1560CE',
    cShortStrike: 1560,
    cBuySym: 'INFY26DEC1640CE',
    cBuyStrike: 1640,
    pShortSym: 'INFY26DEC1440PE',
    pShortStrike: 1440,
    pBuySym: 'INFY26DEC1360PE',
    pBuyStrike: 1360,
    entryNetCreditPerShare: 14,
    entryBuyValueRs: 2000,
    entrySellValueRs: 7600,
    marginBlockedRs: 36000,
    tickSize: 0.05,
    status: 'OPEN',
  };

  assert.equal(evaluateCondorExit(pos, 1562, 10, '2026-12-16', null, cfg).reason, 'CALL_TOUCH_SL');
  assert.equal(evaluateCondorExit(pos, 1438, 10, '2026-12-16', null, cfg).reason, 'PUT_TOUCH_SL');
  assert.equal(evaluateCondorExit(pos, 1500, 12, '2026-12-16', 1, cfg).reason, 'PRE_EVENT');
  assert.equal(evaluateCondorExit(pos, 1500, 12, '2026-12-24', null, cfg).reason, 'EXPIRY_CUTOFF');
  // Credit 14 -> closeCost 5 => gross (9 * 400) = 3600 - ~200 charges = ~3400 >= 2500 -> BOOK_PROFIT
  assert.equal(evaluateCondorExit(pos, 1500, 5, '2026-12-18', null, cfg).reason, 'BOOK_PROFIT');
  assert.equal(evaluateCondorExit(pos, 1500, 12, '2026-12-24', null, { ...cfg, exitDte: 1 }).reason, 'TIME_EXIT');
  assert.equal(evaluateCondorExit(pos, 1500, 12, '2026-12-18', null, cfg).shouldExit, false);
});

test('validateStrategyConfig accepts valid STOCK_IRON_CONDOR config and rejects bad ranges', () => {
  assert.deepEqual(
    validateStrategyConfig('STOCK_IRON_CONDOR', { maxCapital: 100000, bookProfitPerLot: 2500, product: 'NRML', rsiLo: 40, rsiHi: 60 }),
    [],
  );
  const errs = validateStrategyConfig('STOCK_IRON_CONDOR', { maxCapital: 100000, bookProfitPerLot: 2500, rsiLo: 70, rsiHi: 40 });
  assert.ok(errs.some((e) => /Min daily RSI/i.test(e)));
});
