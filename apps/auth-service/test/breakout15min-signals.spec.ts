import { Candle } from '../src/strategy/emavwap-signals';
import {
  computeBreakoutLimitEntry,
  computeCprLevels,
  computeDailyAtrFromBars,
  computeOpeningRange,
  computeOptionRiskAndSizing,
  detectBreakout15MinSignal,
} from '../src/strategy/breakout15min-signals';

const ist = (hhmm: string, day = '2026-12-11'): Date => new Date(`${day}T${hhmm}:00+05:30`);
const bar = (hhmm: string, o: number, h: number, l: number, c: number, v = 10_000, day = '2026-12-11'): Candle => ({
  date: ist(hhmm, day),
  open: o,
  high: h,
  low: l,
  close: c,
  volume: v,
});

function warmPriorDays(basePrice = 24000, daysCount = 15): Candle[] {
  const out: Candle[] = [];
  for (let d = 1; d <= daysCount; d++) {
    const day = `2026-11-${String(d + 10).padStart(2, '0')}`;
    for (let k = 0; k < 4; k++) {
      const m = 9 * 60 + 15 + k * 5;
      const hh = String(Math.floor(m / 60)).padStart(2, '0');
      const mm = String(m % 60).padStart(2, '0');
      const p = basePrice + d * 15 + k * 5;
      out.push(bar(`${hh}:${mm}`, p, p + 120, p - 80, p + 20, 10_000, day));
    }
  }
  return out;
}

describe('breakout15min-signals', () => {
  it('computes 09:15-09:30 opening range and prior-day daily ATR', () => {
    const prior = warmPriorDays(24000, 15);
    const today = [
      bar('09:15', 24250, 24290, 24230, 24270, 15_000),
      bar('09:20', 24270, 24310, 24240, 24285, 12_000),
      bar('09:25', 24285, 24305, 24250, 24295, 11_000),
      bar('09:30', 24295, 24350, 24290, 24340, 14_000),
    ];
    const all = [...prior, ...today];
    const or = computeOpeningRange(all, '2026-12-11', 5);
    expect(or).toEqual({ high: 24310, low: 24230, mid: 24270, range: 80 });

    const dAtr = computeDailyAtrFromBars(all, '2026-12-11', 14);
    expect(dAtr).toBeGreaterThan(150);
  });

  it('detects 2-bar confirmed ORB breakout on strong trend alignment', () => {
    const prior: Candle[] = [];
    // Trending prior sessions so EMA15 > EMA50 and ADX >= 22
    for (let i = 0; i < 60; i++) {
      const m = 9 * 60 + 15 + (i % 60) * 5;
      const hh = String(Math.floor(m / 60)).padStart(2, '0');
      const mm = String(m % 60).padStart(2, '0');
      const day = i < 30 ? '2026-12-09' : '2026-12-10';
      const p = 23800 + i * 10;
      prior.push(bar(`${hh}:${mm}`, p, p + 35, p - 15, p + 12, 12_000, day));
    }
    const today = [
      bar('09:15', 24420, 24455, 24400, 24440, 18_000),
      bar('09:20', 24440, 24465, 24415, 24450, 16_000),
      bar('09:25', 24450, 24470, 24420, 24460, 14_000), // OR: 24420..24470? No, min low = 24400, max high = 24470 -> range 70, mid 24435
      bar('09:30', 24460, 24485, 24455, 24480, 20_000), // Bar 1 closes > ORH (24470)
      bar('09:35', 24480, 24515, 24478, 24510, 24_000), // Bar 2 confirms > Bar 1 high
    ];
    const all = [...prior, ...today];
    const or = computeOpeningRange(all, '2026-12-11', 5)!;
    const sig = detectBreakout15MinSignal({
      candles: all,
      todayIst: '2026-12-11',
      openingRange: or,
      dailyAtr: 220, // 70 / 220 = 0.32 <= 0.55
      cpr: computeCprLevels({ high: 24420, low: 24360, close: 24395 }),
      isIndex: true,
    });
    expect(sig).not.toBeNull();
    expect(sig?.side).toBe('BUY');
    expect(sig?.setup).toBe('ORB_2BAR');
    expect(sig?.slPrice).toBeCloseTo(or.mid, 2);

    const blockedWideCpr = detectBreakout15MinSignal({
      candles: all,
      todayIst: '2026-12-11',
      openingRange: or,
      dailyAtr: 220,
      cpr: computeCprLevels({ high: 24450, low: 24100, close: 24395 }), // wide CPR > 0.22%
      isIndex: true,
    });
    expect(blockedWideCpr).toBeNull();
  });

  it('detects failed-breakout trap reclaim when ADX is range-bound', () => {
    const prior: Candle[] = [];
    for (let i = 0; i < 40; i++) {
      const m = 9 * 60 + 15 + (i % 40) * 5;
      const hh = String(Math.floor(m / 60)).padStart(2, '0');
      const mm = String(m % 60).padStart(2, '0');
      const osc = i % 2 === 0 ? 15 : -15;
      prior.push(bar(`${hh}:${mm}`, 24400 + osc, 24425 + osc, 24375 + osc, 24400 - osc, 10_000, '2026-12-10'));
    }
    const today = [
      bar('09:15', 24400, 24440, 24380, 24415, 14_000),
      bar('09:20', 24415, 24445, 24385, 24420, 12_000),
      bar('09:25', 24420, 24435, 24390, 24410, 11_000), // OR: 24380..24445
      bar('09:30', 24410, 24430, 24395, 24415, 10_000),
      bar('09:35', 24415, 24440, 24405, 24425, 10_000),
      // Sweep above 24445 and close back inside OR (< 24445)
      bar('09:40', 24425, 24470, 24418, 24430, 15_000),
      // Structure break below pre-sweep 2-bar low (24395)
      bar('09:45', 24430, 24432, 24382, 24385, 18_000),
    ];
    const all = [...prior, ...today];
    const or = computeOpeningRange(all, '2026-12-11', 5)!;
    const sig = detectBreakout15MinSignal({
      candles: all,
      todayIst: '2026-12-11',
      openingRange: or,
      dailyAtr: 220,
      cpr: null,
      isIndex: true,
      enableVwapFilter: false,
      adxMaxTrap: 30,
    });
    expect(sig).not.toBeNull();
    expect(sig?.side).toBe('SELL');
    expect(sig?.setup).toBe('TRAP_RECLAIM');
  });

  it('skips entries during midday chop dead-zone', () => {
    const prior: Candle[] = [];
    for (let i = 0; i < 40; i++) {
      const m = 9 * 60 + 15 + (i % 40) * 5;
      const hh = String(Math.floor(m / 60)).padStart(2, '0');
      const mm = String(m % 60).padStart(2, '0');
      prior.push(bar(`${hh}:${mm}`, 24400, 24425, 24375, 24405, 10_000, '2026-12-10'));
    }
    const today = [
      bar('09:15', 24400, 24440, 24380, 24415, 14_000),
      bar('09:20', 24415, 24445, 24385, 24420, 12_000),
      bar('09:25', 24420, 24435, 24390, 24410, 11_000),
      bar('12:15', 24410, 24430, 24395, 24415, 10_000),
      bar('12:20', 24415, 24470, 24405, 24430, 15_000),
      bar('12:25', 24430, 24432, 24382, 24385, 18_000),
    ];
    const all = [...prior, ...today];
    const or = computeOpeningRange(all, '2026-12-11', 5)!;
    const sig = detectBreakout15MinSignal({
      candles: all,
      todayIst: '2026-12-11',
      openingRange: or,
      dailyAtr: 220,
      cpr: null,
      isIndex: true,
      deadZoneStartHhmm: 12 * 60,
      deadZoneEndHhmm: 13 * 60,
    });
    expect(sig).toBeNull();
  });

  it('enforces stopLossRs budget and dynamic lot size (e.g. SENSEX 25 lot)', () => {
    const tightBudget = computeOptionRiskAndSizing({
      optionEntry: 200,
      underlyingRiskPts: 40,
      moneyness: 'ITM',
      lotSize: 65,
      tickSize: 0.05,
      requestedLots: 3,
      stopLossRs: 1000,
      riskRewardRatio: 2.0,
      capital: 100_000,
    });
    expect(tightBudget.passed).toBe(true);
    expect(tightBudget.lots).toBe(1);
    expect(tightBudget.maxLossRs).toBeLessThanOrEqual(1050);

    const sensex25 = computeOptionRiskAndSizing({
      optionEntry: 320,
      underlyingRiskPts: 150,
      moneyness: 'ITM',
      lotSize: 25,
      tickSize: 0.05,
      requestedLots: 1,
      stopLossRs: 1500,
      riskRewardRatio: 2.0,
      capital: 25_000,
    });
    expect(sensex25.passed).toBe(true);
    expect(sensex25.qty).toBe(25);
    expect(sensex25.maxLossRs).toBeLessThanOrEqual(1505);

    const impossibleBudget = computeOptionRiskAndSizing({
      optionEntry: 250,
      underlyingRiskPts: 60,
      moneyness: 'ITM',
      lotSize: 65,
      tickSize: 0.05,
      requestedLots: 1,
      stopLossRs: 200, // 200 / 65 = 3.07 pts (< 6% of 250 = 15 pts)
      riskRewardRatio: 2.0,
      capital: 50_000,
    });
    expect(impossibleBudget.passed).toBe(false);
  });

  it('enforces bid-ask spread guard and marketable limit collar', () => {
    const wide = computeBreakoutLimitEntry({ bid: 100, ask: 104 }, 'BUY', 0.05, 1.5, 0.25);
    expect(wide?.tooWide).toBe(true);

    const ok = computeBreakoutLimitEntry({ bid: 150.0, ask: 150.4 }, 'BUY', 0.05, 1.5, 0.25);
    expect(ok?.tooWide).toBe(false);
    expect(ok?.limitPrice).toBeCloseTo(150.8, 2);
  });
});
