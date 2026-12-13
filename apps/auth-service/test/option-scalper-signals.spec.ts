import { Candle } from '../src/strategy/emavwap-signals';
import {
  ArmedXoverState,
  ChainStrikeQuote,
  computeSessionLevels,
  computeSessionVwap,
  computeWilderAdx,
  computeWilderAtr,
  detectTrapReclaim,
  detectTrendPullback,
  evaluateArmedXoverBreakout,
  evaluateOptionChainGate,
  evaluateOptionExecutionGate,
  evaluateSrRoomGate,
  evaluateSrTargetAction,
  extractChainOiWalls,
  computeDynamicOptionSl,
  resolveIndexScalperSpec,
  shouldExitOn5mEma,
} from '../src/strategy/option-scalper-signals';

const ist = (hhmm: string, day = '2026-12-11'): Date => new Date(`${day}T${hhmm}:00+05:30`);

function bar(hhmm: string, o: number, h: number, l: number, c: number, v = 10_000, day = '2026-12-11'): Candle {
  return { date: ist(hhmm, day), open: o, high: h, low: l, close: c, volume: v };
}

function makeChainQuote(
  strike: number,
  optionType: 'CE' | 'PE',
  oi: number,
  baselineOi: number,
  overrides: Partial<ChainStrikeQuote> = {},
): ChainStrikeQuote {
  return {
    symbol: `NIFTY26DEC${strike}${optionType}`,
    strike,
    optionType,
    ltp: 150,
    oi,
    baselineOi,
    volume: 50_000,
    bestBid: 149.8,
    bestAsk: 150.1,
    spread: 0.3,
    askDepth3Qty: 650,
    bidDepth3Qty: 650,
    imb5: 0.1,
    receivedAt: 1_000_000,
    ...overrides,
  };
}

describe('resolveIndexScalperSpec', () => {
  it('resolves NIFTY and SENSEX specs', () => {
    expect(resolveIndexScalperSpec('NIFTY 50')).toMatchObject({ id: 'NIFTY', optExchange: 'NFO', strikeStep: 50 });
    expect(resolveIndexScalperSpec('SENSEX')).toMatchObject({ id: 'SENSEX', optExchange: 'BFO', strikeStep: 100 });
  });
});

describe('futures indicators and levels', () => {
  it('computes session VWAP, opening range, and prior day levels', () => {
    const bars: Candle[] = [
      bar('15:20', 24000, 24050, 23980, 24020, 1000, '2026-12-10'),
      bar('15:25', 24020, 24100, 23950, 24080, 1000, '2026-12-10'),
      bar('09:15', 24100, 24140, 24080, 24120, 5000, '2026-12-11'),
      bar('09:20', 24120, 24160, 24090, 24150, 4000, '2026-12-11'),
      bar('09:25', 24150, 24170, 24100, 24130, 3000, '2026-12-11'),
    ];
    const lv = computeSessionLevels(bars, '2026-12-11');
    expect(lv).toEqual({ orHigh: 24170, orLow: 24080, pdHigh: 24100, pdLow: 23950 });

    const vw = computeSessionVwap(bars, '2026-12-11');
    expect(vw[0]).toBeNull();
    expect(vw[1]).toBeNull();
    expect(vw[2]).toBeCloseTo((24140 + 24080 + 24120) / 3, 4);
    expect(vw[4]).toBeGreaterThan(24100);
  });

  it('computes ATR14 and ADX14 on trending series', () => {
    const bars: Candle[] = [];
    for (let i = 0; i < 45; i++) {
      const m = i * 5;
      const hh = String(9 + Math.floor((15 + m) / 60)).padStart(2, '0');
      const mm = String((15 + m) % 60).padStart(2, '0');
      const base = 24000 + i * 12;
      bars.push(bar(`${hh}:${mm}`, base, base + 18, base - 4, base + 12, 10000));
    }
    const atr = computeWilderAtr(bars, 14);
    const adx = computeWilderAdx(bars, 14);
    expect(atr[atr.length - 1]).toBeGreaterThan(15);
    expect(adx[adx.length - 1]).toBeGreaterThan(30);
  });
});

describe('detectTrendPullback', () => {
  it('detects bullish 5m futures pullback with ADX, EMA15/50, VWAP, and RVOL', () => {
    const bars: Candle[] = [];
    // Warm up on prior day (40 steady uptrend bars)
    for (let i = 0; i < 40; i++) {
      const mins = 9 * 60 + 15 + i * 5;
      const hh = String(Math.floor(mins / 60)).padStart(2, '0');
      const mm = String(mins % 60).padStart(2, '0');
      const p = 24000 + i * 10;
      bars.push(bar(`${hh}:${mm}`, p, p + 14, p - 4, p + 10, 10_000, '2026-12-10'));
    }
    // Today morning: uptrend then pullback bar then strong reclaim bar
    const todaySlots = ['09:15', '09:20', '09:25', '09:30', '09:35', '09:40', '09:45', '09:50', '09:55', '10:00', '10:05', '10:10', '10:15', '10:20', '10:25', '10:30'];
    let px = 24410;
    for (let k = 0; k < todaySlots.length - 2; k++) {
      bars.push(bar(todaySlots[k], px, px + 18, px - 4, px + 14, 10_000, '2026-12-11'));
      px += 14;
    }
    // Pullback bar dipping toward EMA15
    bars.push(bar('10:25', px, px + 4, px - 80, px - 65, 9_000, '2026-12-11'));
    // Confirmation bar: touches EMA15 zone and closes strong near high with high volume
    bars.push(bar('10:30', px - 70, px + 20, px - 100, px + 18, 18_000, '2026-12-11'));

    const sig = detectTrendPullback(bars, '2026-12-11');
    expect(sig).not.toBeNull();
    expect(sig?.side).toBe('CE');
    expect(sig?.setup).toBe('TREND_PULLBACK');
  });
});

describe('detectTrapReclaim', () => {
  it('detects 1m sweep below ORL followed by reclaim and 3-bar structure shift', () => {
    const bars5m: Candle[] = [];
    for (let i = 0; i < 20; i++) {
      const mins = 9 * 60 + 15 + i * 5;
      const hh = String(Math.floor(mins / 60)).padStart(2, '0');
      const mm = String(mins % 60).padStart(2, '0');
      bars5m.push(bar(`${hh}:${mm}`, 24100, 24130, 24080, 24110, 10_000, '2026-12-10'));
    }
    bars5m.push(bar('09:15', 24100, 24160, 24050, 24120, 20_000, '2026-12-11'));
    bars5m.push(bar('09:20', 24120, 24170, 24060, 24130, 20_000, '2026-12-11'));
    bars5m.push(bar('09:25', 24130, 24150, 24070, 24100, 20_000, '2026-12-11'));

    const bars1m: Candle[] = [];
    for (let i = 0; i < 13; i++) {
      const mins = 9 * 60 + 30 + i;
      const hh = String(Math.floor(mins / 60)).padStart(2, '0');
      const mm = String(mins % 60).padStart(2, '0');
      bars1m.push(bar(`${hh}:${mm}`, 24070, 24082, 24060, 24068, 2_000, '2026-12-11'));
    }
    // Sweep below ORL (24050) and reclaim above 24050
    bars1m.push(bar('09:43', 24065, 24075, 24030, 24062, 3_500, '2026-12-11'));
    // Next bar closes above pre-sweep 3-bar high (24082) on surge volume
    bars1m.push(bar('09:44', 24062, 24095, 24060, 24090, 4_500, '2026-12-11'));

    const sig = detectTrapReclaim(bars1m, bars5m, '2026-12-11');
    expect(sig).not.toBeNull();
    expect(sig?.side).toBe('CE');
    expect(sig?.setup).toBe('TRAP_RECLAIM');
  });
});

describe('evaluateOptionChainGate', () => {
  const buildChain = (ceDelta: number, peDelta: number, straddleNow = 300, overheadCeDelta = ceDelta): ChainStrikeQuote[] => {
    const strikes = [24400, 24450, 24500, 24550, 24600];
    const half = straddleNow / 2;
    const out: ChainStrikeQuote[] = [];
    for (const s of strikes) {
      const dCe = s === 24550 ? overheadCeDelta : ceDelta;
      out.push(makeChainQuote(s, 'CE', 100_000 + dCe, 100_000, { ltp: s === 24500 ? half : 120 }));
      out.push(makeChainQuote(s, 'PE', 100_000 + peDelta, 100_000, { ltp: s === 24500 ? half : 120 }));
    }
    return out;
  };

  it('passes CE when Put OI builds faster than Call OI without overhead wall', () => {
    const res = evaluateOptionChainGate('CE', 24505, buildChain(5_000, 25_000, 305), 300, {
      strikeStep: 50,
      nowMs: 1_001_000,
    });
    expect(res.passed).toBe(true);
    expect(res.peDeltaOiSum).toBeGreaterThan(res.ceDeltaOiSum);
  });

  it('rejects CE when overhead Call OI builds a fresh resistance wall', () => {
    const res = evaluateOptionChainGate('CE', 24505, buildChain(2_000, 4_000, 300, 45_000), 300, {
      strikeStep: 50,
      nowMs: 1_001_000,
    });
    expect(res.passed).toBe(false);
    expect(res.reason).toContain('CE_OVERHEAD_WALL');
  });

  it('rejects when ATM straddle suffers IV crush', () => {
    const res = evaluateOptionChainGate('CE', 24505, buildChain(5_000, 25_000, 285), 300, {
      strikeStep: 50,
      nowMs: 1_001_000,
    });
    expect(res.passed).toBe(false);
    expect(res.reason).toContain('STRADDLE_CRUSH');
  });
});

describe('evaluateOptionExecutionGate', () => {
  it('accepts tight spread and sufficient top-3 ask depth', () => {
    const q = makeChainQuote(24450, 'CE', 150_000, 140_000, { spread: 0.35, askDepth3Qty: 325, imb5: 0.25 });
    const res = evaluateOptionExecutionGate(q, { orderQty: 65, maxSpreadPts: 0.5, nowMs: 1_001_000 });
    expect(res.passed).toBe(true);
  });

  it('rejects wide spread, thin book, heavy ask wall, or stale quote', () => {
    const wide = makeChainQuote(24450, 'CE', 150_000, 140_000, { spread: 1.2 });
    expect(evaluateOptionExecutionGate(wide, { orderQty: 65, maxSpreadPts: 0.5, nowMs: 1_001_000 }).reason).toContain('WIDE_SPREAD');

    const thin = makeChainQuote(24450, 'CE', 150_000, 140_000, { askDepth3Qty: 25 });
    expect(evaluateOptionExecutionGate(thin, { orderQty: 65, maxSpreadPts: 0.5, nowMs: 1_001_000 }).reason).toContain('THIN_BOOK');

    const wall = makeChainQuote(24450, 'CE', 150_000, 140_000, { imb5: -0.75 });
    expect(evaluateOptionExecutionGate(wall, { orderQty: 65, maxSpreadPts: 0.5, nowMs: 1_001_000 }).reason).toContain('HEAVY_ASK_WALL');

    const stale = makeChainQuote(24450, 'CE', 150_000, 140_000, { receivedAt: 900_000 });
    expect(evaluateOptionExecutionGate(stale, { orderQty: 65, maxSpreadPts: 0.5, nowMs: 1_001_000 }).reason).toContain('STALE_OPTION_QUOTE');
  });
});

describe('Market S/R room and target actions', () => {
  it('blocks entry when nearest overhead resistance or OI wall is too close', () => {
    const res = evaluateSrRoomGate(
      'CE',
      24592,
      24530,
      { orHigh: 24600, orLow: 24480, pdHigh: 24700, pdLow: 24400, maxCeOiStrike: 24600, maxPeOiStrike: 24400 },
      15,
    );
    expect(res.passed).toBe(false);
    expect(res.reason).toContain('SR_NO_ROOM');
    expect(res.nearestTargetLabel).toBe('ORH');
  });

  it('passes with nearest market S/R target when sufficient room exists', () => {
    const chain: ChainStrikeQuote[] = [
      makeChainQuote(24600, 'CE', 350_000, 300_000),
      makeChainQuote(24650, 'CE', 500_000, 450_000),
      makeChainQuote(24400, 'PE', 420_000, 380_000),
    ];
    const walls = extractChainOiWalls(chain, 24520, 1_001_000);
    expect(walls).toEqual({ maxCeOiStrike: 24650, maxPeOiStrike: 24400 });

    const res = evaluateSrRoomGate(
      'CE',
      24560,
      24520,
      { orHigh: 24540, orLow: 24450, pdHigh: 24620, pdLow: 24380, ...walls },
      15,
    );
    expect(res.passed).toBe(true);
    expect(res.nearestTargetLabel).toBe('PDH');
    expect(res.nearestTargetLevel).toBe(24620);
    expect(res.nearestTargetSource).toBe('FUT');
  });

  it('triggers TIGHTEN_AT_SR at 0.8R and EXIT_AT_SR at 1.2R when S/R is tagged', () => {
    expect(evaluateSrTargetAction('CE', 24618, 24620, 3, 0.85)).toBe('TIGHTEN_AT_SR');
    expect(evaluateSrTargetAction('CE', 24618, 24620, 3, 1.2)).toBe('EXIT_AT_SR');
    expect(evaluateSrTargetAction('CE', 24590, 24620, 3, 1.2)).toBe('NONE');
  });

  it('scales option SL from futures ATR and skips when volatility exceeds rupee budget', () => {
    // SENSEX ATR 73.7 -> 0.62 * 73.7 = 45.694 -> 45.70 pts (₹914 at 20 qty)
    const ok = computeDynamicOptionSl('SENSEX', 73.7, 20, 1100, 0.05, 1.5);
    expect(ok.passed).toBe(true);
    expect(ok.slPts).toBeCloseTo(45.7, 1);

    // Tight ₹700 budget (35 pts max) rejects 45.7 pts requirement instead of getting wicked out
    const tooWide = computeDynamicOptionSl('SENSEX', 73.7, 20, 700, 0.05, 1.5);
    expect(tooWide.passed).toBe(false);
    expect(tooWide.reason).toContain('SL_TOO_WIDE');

    // NIFTY ATR 29.8 -> 0.50 * 29.8 = 14.9 pts (₹969 at 65 qty)
    const niftyOk = computeDynamicOptionSl('NIFTY', 29.8, 65, 1100, 0.05, 1.5);
    expect(niftyOk.passed).toBe(true);
    expect(niftyOk.slPts).toBeCloseTo(14.9, 1);
  });
});

describe('armed xover breakout and 5m EMA runner exit', () => {
  function buildDowntrendThenCrossBars(): Candle[] {
    const bars: Candle[] = [];
    // Prior day 15 bars
    for (let k = 0; k < 15; k++) {
      const m = k * 5;
      const hh = 14 + Math.floor(m / 60);
      const mm = String(m % 60).padStart(2, '0');
      bars.push(bar(`${hh}:${mm}`, 25900 - k * 2, 25910 - k * 2, 25885 - k * 2, 25895 - k * 2, 8000, '2026-12-10'));
    }
    // Today morning: open near 25820 so VWAP sits ~25790, then drift lower to ~25735 so EMA15 < VWAP
    for (let k = 0; k < 24; k++) {
      const totalMin = 9 * 60 + 15 + k * 5;
      const hh = String(Math.floor(totalMin / 60)).padStart(2, '0');
      const mm = String(totalMin % 60).padStart(2, '0');
      const base = 25820 - k * 3.5;
      const vol = k < 6 ? 12000 : 7000;
      bars.push(bar(`${hh}:${mm}`, base, base + 8, base - 10, base - 2, vol, '2026-12-11'));
    }
    return bars;
  }

  it('arms EMA15×VWAP cross level, holds through coil, and fires XOVER_BREAKOUT on RVOL surge', () => {
    const bars = buildDowntrendThenCrossBars();
    // Push bars until EMA15 crosses VWAP
    let armed: ArmedXoverState | null = null;
    let minute = 9 * 60 + 15 + 24 * 5; // 11:15
    for (let k = 0; k < 14 && !armed; k++) {
      const hh = String(Math.floor(minute / 60)).padStart(2, '0');
      const mm = String(minute % 60).padStart(2, '0');
      const px = 25765 + k * 9;
      bars.push(bar(`${hh}:${mm}`, px - 6, px + 6, px - 8, px + 2, 9000));
      const res = evaluateArmedXoverBreakout(bars, '2026-12-11', armed, 6, 1.15);
      armed = res.armed;
      expect(res.signal).toBeNull();
      minute += 5;
    }
    expect(armed).not.toBeNull();
    expect(armed!.side).toBe('CE');
    const armedLevel = armed!.level;

    // Two quiet coil candles above VWAP below armed.level -> keeps armed state
    for (let c = 0; c < 2; c++) {
      const hh = String(Math.floor(minute / 60)).padStart(2, '0');
      const mm = String(minute % 60).padStart(2, '0');
      bars.push(bar(`${hh}:${mm}`, armedLevel - 6, armedLevel - 1, armedLevel - 9, armedLevel - 3, 6000));
      const coilRes = evaluateArmedXoverBreakout(bars, '2026-12-11', armed, 6, 1.15);
      expect(coilRes.signal).toBeNull();
      expect(coilRes.armed).not.toBeNull();
      expect(coilRes.armed!.barsElapsed).toBe(c + 1);
      armed = coilRes.armed;
      minute += 5;
    }

    // Breakout bar closes above armedLevel with high volume -> XOVER_BREAKOUT
    const hh = String(Math.floor(minute / 60)).padStart(2, '0');
    const mm = String(minute % 60).padStart(2, '0');
    bars.push(bar(`${hh}:${mm}`, armedLevel - 2, armedLevel + 28, armedLevel - 4, armedLevel + 24, 28_000));
    const boRes = evaluateArmedXoverBreakout(bars, '2026-12-11', armed, 6, 1.15);
    expect(boRes.armed).toBeNull();
    expect(boRes.signal).not.toBeNull();
    expect(boRes.signal!.setup).toBe('XOVER_BREAKOUT');
    expect(boRes.signal!.side).toBe('CE');
  });

  it('invalidates armed xover if VWAP fails during coil', () => {
    const bars = buildDowntrendThenCrossBars();
    let armed: ArmedXoverState | null = null;
    let minute = 9 * 60 + 15 + 24 * 5;
    for (let k = 0; k < 14 && !armed; k++) {
      const hh = String(Math.floor(minute / 60)).padStart(2, '0');
      const mm = String(minute % 60).padStart(2, '0');
      const px = 25765 + k * 9;
      bars.push(bar(`${hh}:${mm}`, px - 6, px + 6, px - 8, px + 2, 9000));
      const res = evaluateArmedXoverBreakout(bars, '2026-12-11', armed, 6, 1.15);
      armed = res.armed;
      minute += 5;
    }
    expect(armed).not.toBeNull();
    const hh = String(Math.floor(minute / 60)).padStart(2, '0');
    const mm = String(minute % 60).padStart(2, '0');
    bars.push(bar(`${hh}:${mm}`, 25786, 25787, 25778, 25779, 8_000));
    const failRes = evaluateArmedXoverBreakout(bars, '2026-12-11', armed, 6, 1.15);
    expect(failRes.signal).toBeNull();
    expect(failRes.armed).toBeNull();
  });

  it('holds 5m runner above EMA15 and exits once 5m bar closes below EMA15 in profit', () => {
    const bars = buildDowntrendThenCrossBars();
    // Strong uptrend bars -> well above EMA15 & VWAP
    let minute = 9 * 60 + 15 + 24 * 5;
    for (let k = 0; k < 6; k++) {
      const hh = String(Math.floor(minute / 60)).padStart(2, '0');
      const mm = String(minute % 60).padStart(2, '0');
      const px = 25800 + k * 25;
      bars.push(bar(`${hh}:${mm}`, px - 10, px + 18, px - 12, px + 14, 15_000));
      minute += 5;
    }
    const holdRes = shouldExitOn5mEma('CE', bars, '2026-12-11', 2.4);
    expect(holdRes.exit).toBe(false);

    // 5m candle closes sharply below EMA15 while trade is in profit (+2.1R)
    const hh = String(Math.floor(minute / 60)).padStart(2, '0');
    const mm = String(minute % 60).padStart(2, '0');
    bars.push(bar(`${hh}:${mm}`, 25920, 25925, 25805, 25810, 18_000));
    const exitRes = shouldExitOn5mEma('CE', bars, '2026-12-11', 2.1);
    expect(exitRes.exit).toBe(true);
    expect(exitRes.reason).toContain('EMA15');
  });
});
