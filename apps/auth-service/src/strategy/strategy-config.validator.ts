import { BadRequestException } from '@nestjs/common';

/**
 * Server-side guard for the JSON `config` a strategy is saved with. The engines read these values
 * straight into order sizing and risk, so a NaN/negative/inverted value must be refused here rather
 * than discovered mid-session. Mirrored in apps/web/src/lib/strategy-config.ts (keep them in sync).
 *
 * `null` counts as "not set": the wizard serialises an empty numeric input as null (JSON.stringify(NaN)).
 */

type Cfg = Record<string, unknown>;

const isSet = (v: unknown) => v !== undefined && v !== null && v !== '';
const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const toMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** [key, label, min, max, integer] — bounds are inclusive. */
const RANGES: [string, string, number, number, boolean][] = [
  ['lots', 'Lots', 1, 500, true],
  ['qty', 'Quantity', 1, 1_000_000, true],
  ['maxTradesPerDay', 'Max trades per day', 1, 100, true],
  ['maxLossesPerDay', 'Max losses per day', 1, 50, true],
  ['maxWinsPerDay', 'Max wins per day', 1, 50, true],
  ['maxConvictionLots', 'Max conviction lots', 1, 500, true],
  ['maxLots', 'Max lots', 1, 500, true],
  ['emaPeriod', 'EMA period', 2, 500, true],
  ['emaFast', 'Fast EMA', 2, 500, true],
  ['emaSlow', 'Slow EMA', 2, 500, true],
  ['rsiPeriod', 'RSI period', 2, 200, true],
  ['stopLossRs', 'Stop-loss (₹)', 0.01, 100_000_000, false],
  ['riskPct', 'Risk per trade (% of funds)', 0, 10, false],
  ['maxRiskRs', 'Max risk cap (₹)', 0, 10_000_000, false],
  ['targetRs', 'Target (₹)', 0.01, 100_000_000, false],
  ['dailyTargetRs', 'Daily target (₹)', 0.01, 100_000_000, false],
  ['dailyMaxLossRs', 'Daily max loss (₹)', 0.01, 100_000_000, false],
  ['maxCapital', 'Max capital (₹)', 1, 1_000_000_000, false],
  ['riskRewardRatio', 'Risk:reward ratio', 0.1, 50, false],
  ['target1RR', 'Target 1 R-multiple', 0.1, 50, false],
  ['target2RR', 'Target 2 R-multiple', 0.1, 50, false],
  ['partialBookingPct', 'Partial booking %', 1, 99, false],
  ['initialSlPct', 'Initial SL %', 1, 99, false],
  ['protectionBufferPct', 'Protection buffer %', 0, 50, false],
  ['minPremium', 'Min premium', 0, 1_000_000, false],
  ['maxPremium', 'Max premium', 0, 1_000_000, false],
  ['trapSweepBufferPts', 'Trap sniper invalidation buffer (pts)', 0.5, 200, false],
  ['slBufferPct', 'SL buffer %', 0.1, 20, false],
  ['minSlBufferRs', 'Minimum SL buffer (₹)', 0, 1000, false],
  ['partialTargetR', 'Partial booking R-multiple', 0.5, 20, false],
  ['partialBookFraction', 'Partial booking fraction', 0.1, 1, false],
  ['maxPositions', 'Max positions', 1, 5, true],
  ['minRvol', 'Volume multiple (RVOL)', 0.5, 100, false],
  ['stopAtrFraction', 'Stop (x ATR)', 0.05, 1, false],
  ['minAtrPct', 'Min ATR (%)', 0, 10, false],
  ['stopPct', 'Stop distance (%)', 0.3, 5, false],
  ['stopAtrMult', 'Stop multiplier (x ATR%)', 0, 2, false],
  ['stopMinPct', 'Min stop distance (%)', 0.3, 5, false],
  ['stopMaxPct', 'Max stop distance (%)', 0.3, 6, false],
  ['maxGapPct', 'Max opening gap (%)', 0, 50, false],
  ['targetR', 'Target (x stop)', 0, 20, false],
  ['breakevenAtR', 'Stop to entry at (x stop)', 0, 20, false],
  ['breakevenLockR', 'Profit locked at that step (x stop)', 0, 20, false],
  ['fadeReentries', 'Re-entries after a stop-out', 0, 2, true],
  ['wickStopMaxPct', "Stop past the day's high/low when within (%)", 0, 6, false],
  ['skipNearPdlR', "Skip if yesterday's low/high is closer than (x stop)", 0, 10, false],
  ['minAvgValueCr', 'Min avg daily value (₹ Cr)', 0, 100_000, false],
  ['minPrice', 'Min stock price (₹)', 1, 1_000_000, false],
  ['leverage', 'Leverage', 1, 5, false],
  ['watchCount', 'Stocks watched', 1, 10, true],
  ['scanDepth', 'Stocks checked per scan', 1, 25, true],
  ['maxArmedSetups', 'Setups watched at once', 1, 5, true],
  ['stagnationMinutes', 'Stagnation exit (minutes)', 0, 360, true],
  ['maxStopPct', 'Max stop-loss distance (%)', 0.85, 5, false],
  ['minDayMovePct', 'Min move from previous close (%)', 0, 5, false],
  ['minVolumeMultiple', 'Crossover volume multiple', 0, 10, false],
  ['maxSpreadPts', 'Max bid/ask spread (pts)', 0.05, 25, false],
  ['adxThreshold', 'ADX threshold', 10, 60, false],
  ['adxMaxTrap', 'Trap max ADX', 10, 60, false],
  ['maxOrAtrRatio', 'Max opening range / ATR ratio', 0.2, 2.0, false],
  ['bookProfitPerLot', 'Book profit per lot (₹)', 200, 100_000, false],
  ['otmPct', 'Short OTM (%)', 1, 15, false],
  ['wingPct', 'Wing width (%)', 1, 15, false],
  ['minWingRs', 'Min wing price (₹)', 0.1, 500, false],
  ['minCreditRs', 'Min credit per lot (₹)', 100, 100_000, false],
  ['maxMarginPerTrade', 'Max margin per lot (₹)', 5_000, 500_000, false],
  ['maxAtrPct', 'Max ATR (%)', 0.5, 10, false],
  ['rsiLo', 'Min daily RSI', 5, 95, false],
  ['rsiHi', 'Max daily RSI', 5, 95, false],
  ['minDte', 'Min DTE', 1, 60, true],
  ['maxDte', 'Max DTE', 2, 90, true],
  ['exitDte', 'Expiry cutoff DTE', 1, 15, true],
  ['maxHoldDays', 'Max hold days', 1, 45, true],
  ['cooldownDays', 'Symbol cooldown days', 0, 30, true],
  ['preEvBlockDays', 'Pre-event blackout days', 0, 30, true],
  ['preEvExitDays', 'Pre-event exit days', 0, 15, true],
  ['maxSpreadPct', 'Max option bid-ask spread (%)', 0.2, 20, false],
  ['monthlyLossLimitRs', 'Monthly loss limit (₹)', 0, 10_000_000, false],
];

const TIME_FIELDS: [string, string][] = [
  ['startTime', 'Start time'],
  ['endTime', 'End time'],
  ['primeWindowEndTime', 'Prime window end'],
  ['middayDeadZoneStart', 'Midday dead-zone start'],
  ['middayDeadZoneEnd', 'Midday dead-zone end'],
  ['entryCutoffTime', 'Entry cutoff'],
  ['entryStartTime', 'Entry start'],
  ['squareOffTime', 'Square-off time'],
];

const REQUIRED_BY_TYPE: Record<string, string[]> = {
  BREAKOUT_15MIN: ['symbol', 'stopLossRs', 'targetRs'],
  EMA_VWAP_CROSSOVER: ['symbol', 'stopLossRs', 'targetRs'],
  STOCKS_IN_PLAY: ['stopLossRs'],
  EMA_RSI_OPTIONS: ['symbol', 'stopLossRs', 'targetRs'],
  DAILY_SCALPER: ['symbol'],
  STOCK_IRON_CONDOR: ['maxCapital', 'bookProfitPerLot'],
  NIFTY_OPTIONS_SCALPER: ['symbol', 'stopLossRs', 'targetRs'],
};

const PRODUCTS = ['MIS', 'NRML', 'CNC'];

export function validateStrategyConfig(type: string, config: Cfg): string[] {
  if (type === 'CUSTOM') return ['Custom strategy builder has been removed'];
  const errors: string[] = [];

  for (const key of REQUIRED_BY_TYPE[type] ?? []) {
    if (!isSet(config[key])) errors.push(`${key} is required for ${type}`);
  }

  for (const [key, label, min, max, integer] of RANGES) {
    const raw = config[key];
    if (!isSet(raw)) continue;
    const n = num(raw);
    if (!Number.isFinite(n)) errors.push(`${label} must be a number`);
    else if (integer && !Number.isInteger(n)) errors.push(`${label} must be a whole number`);
    else if (n < min || n > max) errors.push(`${label} must be between ${min} and ${max}`);
  }

  if (isSet(config.product) && !PRODUCTS.includes(String(config.product))) {
    errors.push(`Product must be one of ${PRODUCTS.join(', ')}`);
  }
  if (isSet(config.targetMode) && !['FULL', 'PARTIAL', 'QUICK', 'EMA'].includes(String(config.targetMode))) {
    errors.push('Target mode must be one of FULL, PARTIAL, QUICK, EMA');
  }
  if (type === 'EMA_VWAP_CROSSOVER' && isSet(config.entryTimeframe) && !['1min', '5min'].includes(String(config.entryTimeframe))) {
    errors.push('Entry timeframe must be 1min or 5min');
  }
  if (isSet(config.symbol) && String(config.symbol).trim() === '') errors.push('Symbol must not be blank');
  if (type === 'STOCKS_IN_PLAY' && isSet(config.setup) && !['ORB', 'FADE', 'TREND', 'OI', 'OI_LIVE'].includes(String(config.setup))) {
    errors.push('Setup must be ORB, FADE, TREND, OI or OI_LIVE');
  }
  if (type === 'NIFTY_OPTIONS_SCALPER' && isSet(config.exitMode) && !['RUNNER', 'SCALP'].includes(String(config.exitMode))) {
    errors.push('Exit mode must be RUNNER or SCALP');
  }

  const times: Record<string, number> = {};
  for (const [key, label] of TIME_FIELDS) {
    if (!isSet(config[key])) continue;
    const t = String(config[key]);
    if (!TIME_RE.test(t)) errors.push(`${label} must be a time as HH:MM (24-hour)`);
    else times[key] = toMinutes(t);
  }
  if (times.startTime !== undefined && times.endTime !== undefined && times.startTime >= times.endTime) {
    errors.push('Start time must be before end time');
  }
  if (times.middayDeadZoneStart !== undefined && times.middayDeadZoneEnd !== undefined && times.middayDeadZoneStart >= times.middayDeadZoneEnd) {
    errors.push('Midday dead-zone start must be before its end');
  }
  if (times.entryStartTime !== undefined && times.entryCutoffTime !== undefined && times.entryStartTime >= times.entryCutoffTime) {
    errors.push('Entry start must be before entry cutoff');
  }
  if (times.squareOffTime !== undefined) {
    if (times.squareOffTime < 9 * 60 + 30 || times.squareOffTime > 15 * 60 + 15) {
      errors.push('Square-off time must be between 09:30 and 15:15 IST (before Zerodha 15:20 MIS cutoff)');
    }
    if (type !== 'STOCK_IRON_CONDOR' && times.entryCutoffTime !== undefined && times.entryCutoffTime >= times.squareOffTime) {
      errors.push('Entry cutoff must be before square-off time');
    }
  }

  const pair = (lo: string, hi: string, label: string) => {
    if (isSet(config[lo]) && isSet(config[hi]) && num(config[lo]) > num(config[hi])) errors.push(label);
  };
  pair('minPremium', 'maxPremium', 'Min premium must not exceed max premium');
  pair('minPremiumNifty', 'maxPremiumNifty', 'Min NIFTY premium must not exceed max NIFTY premium');
  pair('minPremiumSensex', 'maxPremiumSensex', 'Min SENSEX premium must not exceed max SENSEX premium');
  pair('stopMinPct', 'stopMaxPct', 'Min stop distance (%) must not exceed max stop distance (%)');
  pair('rsiLo', 'rsiHi', 'Min daily RSI must not exceed max daily RSI');
  pair('minDte', 'maxDte', 'Min DTE must not exceed max DTE');
  if (isSet(config.target1RR) && isSet(config.target2RR) && num(config.target2RR) <= num(config.target1RR)) {
    errors.push('Target 2 R-multiple must be greater than Target 1');
  }
  if (isSet(config.emaFast) && isSet(config.emaSlow) && num(config.emaFast) >= num(config.emaSlow)) {
    errors.push('Fast EMA must be shorter than slow EMA');
  }
  if (isSet(config.rsiEntryMin) && isSet(config.rsiEntryMax) && num(config.rsiEntryMin) >= num(config.rsiEntryMax)) {
    errors.push('RSI entry minimum must be below the maximum');
  }

  return errors;
}

/** Parses the stored JSON string and validates it; throws 400 listing every problem. */
export function assertValidStrategyConfig(type: string, rawConfig: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawConfig);
  } catch {
    throw new BadRequestException('Strategy config is not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new BadRequestException('Strategy config must be a JSON object');
  }
  const errors = validateStrategyConfig(type, parsed as Cfg);
  if (errors.length > 0) throw new BadRequestException({ message: errors, error: 'Invalid strategy config' });
}
