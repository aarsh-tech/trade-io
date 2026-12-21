import { bandRoomPct, oiLiveSide, pickOiLiveSignals, OiLiveRow } from '../src/strategy/oi-live-signals';

const row = (symbol: string, changePct: number, oiChgPct: number | null, extra: Partial<OiLiveRow> = {}): OiLiveRow => ({
  symbol, ltp: 100 * (1 + changePct / 100), prevClose: 100, changePct, oiChgPct, lowerCircuit: 80, upperCircuit: 120, ...extra,
});
const both = { allowShorts: true, allowLongs: true };

describe('oiLiveSide', () => {
  it('needs price >= 1% against yesterday and OI >= +5%', () => {
    expect(oiLiveSide(row('A', -1.2, 5.5), both)).toBe('SHORT');
    expect(oiLiveSide(row('A', 1.2, 5.5), both)).toBe('LONG');
    expect(oiLiveSide(row('A', -0.9, 9), both)).toBeNull();
    expect(oiLiveSide(row('A', -2, 4.9), both)).toBeNull();
    expect(oiLiveSide(row('A', -2, -6), both)).toBeNull(); // long unwinding, not a build-up
    expect(oiLiveSide(row('A', -2, null), both)).toBeNull();
  });

  it('respects the sides switched off', () => {
    expect(oiLiveSide(row('A', 2, 6), { allowShorts: true, allowLongs: false })).toBeNull();
    expect(oiLiveSide(row('A', -2, 6), { allowShorts: false, allowLongs: true })).toBeNull();
  });

  it('takes other thresholds', () => {
    expect(oiLiveSide(row('A', -1.2, 3.5), { ...both, minOiPct: 3 })).toBe('SHORT');
  });
});

describe('bandRoomPct', () => {
  it('measures to the band the trade runs into', () => {
    expect(bandRoomPct(row('A', -10, 9, { ltp: 90.9, lowerCircuit: 90 }), 'SHORT')).toBeCloseTo(0.99, 2);
    expect(bandRoomPct(row('A', 5, 9, { ltp: 105, upperCircuit: 110 }), 'LONG')).toBeCloseTo(4.76, 2);
    expect(bandRoomPct(row('A', -2, 9, { lowerCircuit: 0 }), 'SHORT')).toBeNull();
  });
});

describe('pickOiLiveSignals', () => {
  it('ranks by OI rise and skips stocks at the band (23 Nov 2026: APLAPOLLO locked 09:16-09:30)', () => {
    const rows = [
      row('CUB', -2.5, 5.2),
      row('APLAPOLLO', -9.3, 9.5, { ltp: 1909.5, prevClose: 2105, lowerCircuit: 1909.5 }),
      row('TATASTEEL', -3.7, 6.1),
      row('TIINDIA', 1.7, 3.2),
    ];
    const { picks, skipped } = pickOiLiveSignals(rows, both);
    expect(picks.map((p) => p.symbol)).toEqual(['TATASTEEL', 'CUB']);
    expect(skipped.map((s) => s.symbol)).toEqual(['APLAPOLLO']);
    expect(skipped[0].reason).toContain('lower');
  });

  it('takes the band-released stock once it has room again', () => {
    const { picks } = pickOiLiveSignals([row('APLAPOLLO', -11.7, 10.2, { ltp: 1855.5, prevClose: 2105, lowerCircuit: 1705 })], both);
    expect(picks[0]).toMatchObject({ symbol: 'APLAPOLLO', side: 'SHORT', oiChgPct: 10.2 });
  });

  it('leaves out excluded and cheap stocks', () => {
    const { picks, skipped } = pickOiLiveSignals([row('A', -2, 6), row('B', -2, 7, { ltp: 40, prevClose: 41 })], { ...both, exclude: new Set(['A']), minPrice: 50 });
    expect(picks).toEqual([]);
    expect(skipped.map((s) => s.symbol)).toEqual(['B']);
  });

  it('enforces VWAP alignment, minAtrPct, and minVolumePace when enabled', () => {
    const rows = [
      row('GOOD', -2.5, 8.0, { ltp: 97.5, vwap: 98.5, atrPct: 3.1, volume: 200_000, avgDayVol: 1_000_000 }),
      row('BAD_VWAP', -2.5, 9.0, { ltp: 97.5, vwap: 97.0, atrPct: 3.1, volume: 200_000, avgDayVol: 1_000_000 }),
      row('LOW_ATR', -2.5, 9.5, { ltp: 97.5, vwap: 98.5, atrPct: 1.5, volume: 200_000, avgDayVol: 1_000_000 }),
      row('LOW_PACE', -2.5, 10.0, { ltp: 97.5, vwap: 98.5, atrPct: 3.1, volume: 20_000, avgDayVol: 1_000_000 }),
    ];
    const { picks, skipped } = pickOiLiveSignals(rows, {
      ...both,
      requireVwap: true,
      minAtrPct: 2.0,
      minVolumePace: 1.3,
      minuteIst: 9 * 60 + 30, // 15 min elapsed -> 200k / (15/375) / 1M = 5.0x pace; 20k = 0.5x
    });
    expect(picks.map((p) => p.symbol)).toEqual(['GOOD']);
    expect(skipped.map((s) => [s.symbol, s.reason])).toEqual([
      ['BAD_VWAP', expect.stringContaining('VWAP')],
      ['LOW_ATR', expect.stringContaining('low ATR')],
      ['LOW_PACE', expect.stringContaining('volume pace')],
    ]);
  });
});
