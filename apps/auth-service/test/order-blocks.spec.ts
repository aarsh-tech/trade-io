import {
  Candle, atr, completedOnly, detectOrderBlocks, liveBlocks, rowsFor, sortRows, to15m, zoneDistancePct, zonesFor,
} from '../src/market/order-blocks';

// 2026-11-20 09:15 IST in epoch seconds; bars 5 minutes apart.
const T0 = Math.floor(new Date('2026-11-20T09:15:00+05:30').getTime() / 1000);
const bars = (rows: Array<[number, number, number, number]>, step = 300): Candle[] =>
  rows.map(([o, h, l, c], i) => ({ t: T0 + i * step, o, h, l, c, v: 1000 }));

/** 16 identical chop bars (no swings), a swing high, a 3-bar drop, a rally through the swing high, then a retest and a break. */
function scenario(): Candle[] {
  const chop: Array<[number, number, number, number]> = Array.from({ length: 16 }, (_, i) =>
    i % 2 ? [100.4, 100.6, 99.8, 100.0] : [100.0, 100.6, 99.8, 100.4]);
  return bars([
    ...chop,
    [100.4, 101.5, 100.3, 101.0], // 16 swing high 101.5
    [100.8, 101.0, 100.2, 100.3], // 17 bear
    [100.3, 100.5, 99.5, 99.6], //   18 bear
    [99.6, 99.8, 99.0, 99.1], //     19 bear: the leg's low -> the order block 99.0..99.8
    [99.1, 100.5, 99.05, 100.4], //  20
    [100.4, 101.2, 100.3, 101.1], // 21
    [101.1, 102.2, 101.0, 102.0], // 22 closes above 101.5: break of structure (and a gap over bar 20's high)
    [102.0, 102.1, 101.0, 101.2], // 23
    [101.2, 101.3, 100.0, 100.2], // 24
    [100.2, 100.3, 99.5, 99.9], //   25 trades into 99.0..99.8: first touch
    [99.9, 100.8, 99.85, 100.6], //  26 leaves the zone
    [100.6, 100.7, 99.7, 100.0], //  27 second touch
    [100.0, 100.1, 98.7, 98.9], //   28 closes below 99.0: broken
  ]);
}

describe('detectOrderBlocks', () => {
  it('finds the bullish block, its tests and its break', () => {
    const c = scenario();
    const all = detectOrderBlocks(c.slice(0, 23));
    const bull = all.filter((o) => o.side === 'BULL');
    expect(bull).toHaveLength(1);
    expect(bull[0]).toMatchObject({ formedAt: c[19].t, confirmedAt: c[22].t, bottom: 99.0, top: 99.8, brokenLevel: 101.5, state: 'FRESH', hasFvg: true });
    expect(bull[0].displacementAtr).toBeGreaterThanOrEqual(1.5);

    const tested = detectOrderBlocks(c.slice(0, 28)).find((o) => o.side === 'BULL')!;
    expect(tested.state).toBe('TESTED');
    expect(tested.touches).toBe(2);
    expect(tested.testedAt).toBe(c[25].t);

    const broken = detectOrderBlocks(c).find((o) => o.side === 'BULL')!;
    expect(broken.state).toBe('BROKEN');
    expect(broken.brokenAt).toBe(c[28].t);
  });

  it('uses no future bars: the block appears only on the breaking bar', () => {
    const c = scenario();
    expect(detectOrderBlocks(c.slice(0, 22)).filter((o) => o.side === 'BULL')).toHaveLength(0);
    expect(detectOrderBlocks(c.slice(0, 23)).filter((o) => o.side === 'BULL')).toHaveLength(1);
  });

  it('the close below the latest swing low makes a bearish block from the last up candle before it', () => {
    const c = scenario();
    const bear = detectOrderBlocks(c).filter((o) => o.side === 'BEAR');
    // The latest swing low is bar 25 (99.5, confirmed by bars 26-27); bar 28 closes below it.
    // The leg's high is bar 26, an up candle, so it is the block.
    expect(bear).toHaveLength(1);
    expect(bear[0]).toMatchObject({ formedAt: c[26].t, confirmedAt: c[28].t, top: 100.8, bottom: 99.85, brokenLevel: 99.5, state: 'FRESH' });
  });

  it('ignores a break without displacement', () => {
    // Same path but the rally is tiny relative to a wide ATR.
    const wide: Array<[number, number, number, number]> = Array.from({ length: 16 }, (_, i) =>
      i % 2 ? [100.4, 104, 96, 100.0] : [100.0, 104, 96, 100.4]);
    const c = bars([...wide, [100.4, 104.5, 100.3, 101.0], [100.8, 101, 100.2, 100.3], [100.3, 100.5, 99.5, 99.6], [99.6, 99.8, 99.0, 99.1], [99.1, 104.6, 99.05, 104.6]]);
    expect(detectOrderBlocks(c).filter((o) => o.side === 'BULL')).toHaveLength(0);
  });
});

describe('helpers', () => {
  it('atr starts after the period', () => {
    const a = atr(scenario());
    expect(a[12]).toBeNull();
    expect(a[13]).toBeCloseTo(0.8, 5);
  });

  it('to15m groups 09:15 / 09:30 buckets', () => {
    const c = bars([[1, 2, 0.5, 1.5], [1.5, 3, 1, 2], [2, 2.5, 1.8, 2.2], [2.2, 2.4, 2, 2.1]]);
    const m = to15m(c);
    expect(m).toHaveLength(2);
    expect(m[0]).toMatchObject({ t: T0, o: 1, h: 3, l: 0.5, c: 2.2, v: 3000 });
    expect(m[1]).toMatchObject({ t: T0 + 900, o: 2.2, c: 2.1 });
  });

  it('completedOnly drops the forming bar', () => {
    const c = bars([[1, 1, 1, 1], [1, 1, 1, 1]]);
    expect(completedOnly(c, 300, T0 + 599)).toHaveLength(1);
    expect(completedOnly(c, 300, T0 + 600)).toHaveLength(2);
  });

  it('distance is 0 inside, positive approaching, negative through', () => {
    const bull = { side: 'BULL' as const, top: 100, bottom: 99 };
    expect(zoneDistancePct(bull, 99.5)).toBe(0);
    expect(zoneDistancePct(bull, 101)).toBeCloseTo(0.99, 2);
    expect(zoneDistancePct(bull, 98)).toBeLessThan(0);
    const bear = { side: 'BEAR' as const, top: 101, bottom: 100 };
    expect(zoneDistancePct(bear, 99)).toBeCloseTo(1.01, 2);
    expect(zoneDistancePct(bear, 102)).toBeLessThan(0);
  });

  it('liveBlocks keeps unbroken zones on the right side, nearest first', () => {
    const obs = detectOrderBlocks(scenario().slice(0, 25));
    const live = liveBlocks(obs, 100.2);
    expect(live.map((o) => o.side)).toEqual(['BULL']);
  });

  it('rows: in-zone first, stop on the far side, one per timeframe and side', () => {
    const c5 = scenario().slice(0, 26); // the 5m block (99.0..99.8) has been tested once
    const zones = zonesFor(c5, [], 99.9);
    const z5 = zones.filter((z) => z.tf === '5m');
    expect(z5.length).toBeGreaterThan(0);
    const rows = sortRows(rowsFor('TEST', zones, 99.5, 100));
    const bull5 = rows.find((r) => r.tf === '5m' && r.side === 'BULL')!;
    expect(bull5).toMatchObject({ where: 'IN_ZONE', distancePct: 0, stopRef: 99.0, state: 'TESTED', changePct: -0.5 });
    expect(bull5.riskPct).toBeCloseTo(0.5, 2);
    expect(rowsFor('TEST', zones, 110, 100)).toHaveLength(0); // too far
  });
});
