const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fadeShortTrigger, fadeLongTrigger, fadeReadings } = require('../dist/strategy/inplay-fade-signals');

function mkSeries(count, startPx = 100, step = 1) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const o = startPx + i * step;
    const c = o + step * 0.8;
    const h = Math.max(o, c) + 0.5;
    const l = Math.min(o, c) - 0.5;
    out.push({ t: 1700000000000 + i * 300_000, o, h, l, c, v: 100_000 });
  }
  return out;
}

test('fadeShortTrigger blocks MFI rollover on green hammer lower-wick artifact (AFFLE pattern)', () => {
  const candles = mkSeries(26, 1500, 2);
  // Bar 25 has MFI > 80. Now add a green hammer with deep lower wick pulling Typical Price down while closing green.
  const prev = candles[candles.length - 1];
  assert.ok(fadeReadings(candles, candles.length - 1).mfi > 80);
  candles.push({
    t: prev.t + 300_000,
    o: prev.c,
    h: prev.c + 3,
    l: prev.c - 30, // deep lower wick pulls TP below prev TP
    c: prev.c + 2.5, // green close!
    v: 5_000_000,
  });
  const rd = fadeReadings(candles, candles.length - 1);
  assert.ok(rd.mfi <= 80, `Expected MFI <= 80, got ${rd.mfi}`);
  assert.equal(fadeShortTrigger(candles, candles.length - 1), null);
});

test('fadeShortTrigger fires MFI on genuine red rollover candle', () => {
  const candles = mkSeries(26, 1500, 2);
  const prev = candles[candles.length - 1];
  candles.push({
    t: prev.t + 300_000,
    o: prev.c,
    h: prev.c + 1,
    l: prev.c - 20,
    c: prev.c - 18, // red candle
    v: 5_000_000,
  });
  assert.equal(fadeShortTrigger(candles, candles.length - 1), 'MFI');
});

test('fadeLongTrigger requires green candle for MFI oversold turn-up', () => {
  const candles = mkSeries(26, 1500, -2);
  const prev = candles[candles.length - 1];
  assert.ok(fadeReadings(candles, candles.length - 1).mfi < 20);
  // Red candle with upper wick raising TP should NOT trigger long MFI (and rawK stays low so STOCH stays oversold)
  candles.push({
    t: prev.t + 300_000,
    o: prev.c + 0.1,
    h: prev.c + 32,
    l: prev.c - 1.4,
    c: prev.c - 0.9, // red (c < o), close near low
    v: 5_000_000,
  });
  const rdRed = fadeReadings(candles, candles.length - 1);
  assert.ok(rdRed.mfi >= 20, `Expected MFI >= 20, got ${rdRed.mfi}`);
  assert.equal(fadeLongTrigger(candles, candles.length - 1), null);

  // Genuine green reversal bar should trigger MFI long
  candles[candles.length - 1] = {
    t: prev.t + 300_000,
    o: prev.c,
    h: prev.c + 20,
    l: prev.c - 1,
    c: prev.c + 18,
    v: 5_000_000,
  };
  assert.equal(fadeLongTrigger(candles, candles.length - 1), 'MFI');
});

test('CMF trigger uses -0.15 / +0.15 threshold', () => {
  // Balanced oscillating bars keep MFI ~50, STOCH ~50, CMF ~0 before the test bars
  const candles = [];
  for (let i = 0; i < 27; i++) {
    const c = i % 2 === 0 ? 100.5 : 99.5;
    candles.push({ t: 1700000000000 + i * 300_000, o: 100, h: 102, l: 98, c, v: 10_000 });
  }
  // Moderate selling bar: CMF ~ -0.12 (above -0.15) -> should NOT trigger
  candles.push({ t: 1700000000000 + 27 * 300_000, o: 102, h: 102, l: 98, c: 98.5, v: 40_000 });
  const rd1 = fadeReadings(candles, candles.length - 1);
  assert.ok(rd1.cmf < -0.10 && rd1.cmf >= -0.15, `Unexpected CMF ${rd1.cmf}`);
  assert.equal(fadeShortTrigger(candles, candles.length - 1), null);

  // Strong selling bar pushing CMF < -0.15 -> should trigger CMF
  candles.push({ t: 1700000000000 + 28 * 300_000, o: 102, h: 102, l: 98, c: 98, v: 100_000 });
  const rd2 = fadeReadings(candles, candles.length - 1);
  assert.ok(rd2.cmf < -0.15, `Expected CMF < -0.15, got ${rd2.cmf}`);
  assert.equal(fadeShortTrigger(candles, candles.length - 1), 'CMF');
});
