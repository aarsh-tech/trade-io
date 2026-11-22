import {
  OiPoint, baseLooksWrong, buildRow, classifyBuildup, countBuildups, expiryDate, parsePrevOi, pointBefore,
} from '../src/market/oi-buildup';

describe('classifyBuildup', () => {
  it('labels the four quadrants', () => {
    expect(classifyBuildup(1.2, 4)).toBe('LONG_BUILDUP');
    expect(classifyBuildup(-1.2, 4)).toBe('SHORT_BUILDUP');
    expect(classifyBuildup(1.2, -4)).toBe('SHORT_COVERING');
    expect(classifyBuildup(-1.2, -4)).toBe('LONG_UNWINDING');
  });

  it('is neutral below the thresholds or without data', () => {
    expect(classifyBuildup(0.05, 4)).toBe('NEUTRAL');
    expect(classifyBuildup(2, 0.3)).toBe('NEUTRAL');
    expect(classifyBuildup(null, 4)).toBe('NEUTRAL');
    expect(classifyBuildup(2, NaN)).toBe('NEUTRAL');
    // The 15-minute read uses lower bars.
    expect(classifyBuildup(0.06, 0.25, 0.05, 0.2)).toBe('LONG_BUILDUP');
  });
});

describe('expiryDate', () => {
  it('reads Kite expiry values as IST dates', () => {
    expect(expiryDate('2026-11-24')).toBe('2026-11-24');
    expect(expiryDate(new Date('2026-11-24'))).toBe('2026-11-24');
    expect(expiryDate('2026-11-24T00:00:00.000Z')).toBe('2026-11-24');
    expect(expiryDate(null)).toBe('');
    expect(expiryDate('nope')).toBe('');
  });
});

describe('parsePrevOi', () => {
  const header = 'TradDt,BizDt,Sgmt,Src,FinInstrmTp,FinInstrmId,ISIN,TckrSymb,SctySrs,XpryDt,FininstrmActlXpryDt,StrkPric,OptnTp,FinInstrmNm,OpnPric,HghPric,LwPric,ClsPric,LastPric,PrvsClsgPric,UndrlygPric,SttlmPric,OpnIntrst,ChngInOpnIntrst';
  const row = (tp: string, sym: string, exp: string, oi: number) =>
    `2026-11-20,2026-11-20,FO,NSE,${tp},1,,${sym},,${exp},${exp},,,X,1,1,1,1,1,1,1,1,${oi},0`;

  it('sums live stock futures only and skips options, indices and expired months', () => {
    const csv = [
      header,
      row('STF', 'SBIN', '2026-11-24', 1000),
      row('STF', 'SBIN', '2026-12-29', 500),
      row('STF', 'SBIN', '2026-10-27', 9999), // already expired
      row('STO', 'SBIN', '2026-11-24', 7777), // option
      row('IDF', 'NIFTY', '2026-11-24', 5555), // index future
      row('STF', 'TCS', '2026-11-24', 300),
    ].join('\n');
    const m = parsePrevOi(csv, '2026-11-23');
    expect(m.get('SBIN')).toBe(1500);
    expect(m.get('TCS')).toBe(300);
    expect(m.has('NIFTY')).toBe(false);
  });

  it('drops the month that expired yesterday', () => {
    const csv = [header, row('STF', 'SBIN', '2026-11-24', 1000), row('STF', 'SBIN', '2026-12-29', 500)].join('\n');
    expect(parsePrevOi(csv, '2026-11-25').get('SBIN')).toBe(500);
  });

  it('rejects an unknown file layout', () => {
    expect(() => parsePrevOi('a,b,c\n1,2,3', '2026-11-23')).toThrow();
  });
});

describe('pointBefore', () => {
  const h: OiPoint[] = [570, 571, 572, 580, 585].map((m) => ({ minute: m, ltp: m, futLtp: m, oi: m, volume: 0 }));

  it('returns the reading at or before the window start', () => {
    expect(pointBefore(h, 587, 15)?.minute).toBe(572);
    expect(pointBefore(h, 600, 15)?.minute).toBe(585);
  });

  it('is null when the history is too short or has a long gap', () => {
    expect(pointBefore(h, 580, 15)).toBeNull();
    expect(pointBefore(h, 620, 15)).toBeNull();
  });
});

describe('buildRow', () => {
  const base = {
    symbol: 'SBIN', future: 'SBIN26NOVFUT', nearExpiry: '2026-11-24', lotSize: 750, today: '2026-11-23', minute: 600,
    quote: { ltp: 98, prevClose: 100, high: 101, low: 97.5, vwap: 98.456, volume: 12345, futLtp: 98.4, oi: 1100 },
    baseOi: 1000,
    history: [{ minute: 585, ltp: 99, futLtp: 99.3, oi: 1050, volume: 1 }],
  };

  it('computes day and 15-minute changes', () => {
    const r = buildRow(base);
    expect(r.changePct).toBe(-2);
    expect(r.oiChgPct).toBe(10);
    expect(r.oiChg).toBe(100);
    expect(r.buildup).toBe('SHORT_BUILDUP');
    expect(r.priceChg15mPct).toBeCloseTo(-1.01, 2);
    expect(r.oiChg15mPct).toBeCloseTo(4.76, 2);
    expect(r.buildup15m).toBe('SHORT_BUILDUP');
    expect(r.vwap).toBe(98.46);
    expect(r.expiryToday).toBe(false);
  });

  it('has no OI change without a base, and flags expiry day', () => {
    const r = buildRow({ ...base, baseOi: null, history: [], today: '2026-11-24' });
    expect(r.oiChgPct).toBeNull();
    expect(r.buildup).toBe('NEUTRAL');
    expect(r.oiChg15mPct).toBeNull();
    expect(r.expiryToday).toBe(true);
    expect(countBuildups([r, buildRow(base)])).toEqual({ LONG_BUILDUP: 0, SHORT_BUILDUP: 1, SHORT_COVERING: 0, LONG_UNWINDING: 0, NEUTRAL: 1 });
  });
});

describe('baseLooksWrong', () => {
  const pairs = (ratio: number) => Array.from({ length: 30 }, (_, i) => ({ oi: 1000 * ratio + i, base: 1000 }));
  it('accepts a normal day and rejects a unit mismatch', () => {
    expect(baseLooksWrong(pairs(1.03))).toBe(false);
    expect(baseLooksWrong(pairs(0.97))).toBe(false);
    expect(baseLooksWrong(pairs(100))).toBe(true);
    expect(baseLooksWrong(pairs(0.01))).toBe(true);
    expect(baseLooksWrong(pairs(100).slice(0, 5))).toBe(false); // too few to judge
  });
});
