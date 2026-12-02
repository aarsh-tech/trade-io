/** Versioned, data-only rules. No user code or expressions are executed. */
export type Indicator =
  | 'OPEN'
  | 'HIGH'
  | 'LOW'
  | 'CLOSE'
  | 'VOLUME'
  | 'EMA'
  | 'SMA'
  | 'RSI'
  | 'VWAP'
  | 'VOLUME_SMA';
export interface Operand {
  indicator: Indicator | 'NUMBER';
  period?: number;
  offset?: number;
  value?: number;
  multiplier?: number;
}
export interface Condition {
  left: Operand;
  operator: 'GT' | 'LT' | 'GTE' | 'LTE' | 'CROSS_ABOVE' | 'CROSS_BELOW';
  right: Operand;
}
export interface CustomConfig {
  version: 1;
  symbols: string[];
  timeframe: 5 | 15;
  side: 'LONG' | 'SHORT';
  match: 'ALL' | 'ANY';
  conditions: Condition[];
  startTime: string;
  endTime: string;
  squareOffTime: string;
  riskPerTrade: number;
  maxCapital: number;
  stopPct: number;
  targetR: number;
  maxTradesPerDay: number;
  dailyMaxLossRs: number;
}
export interface CustomBar {
  at: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}
export const istDay = (at: number) =>
  new Date(at + 19800000).toISOString().slice(0, 10);
export const istMinute = (at: number) =>
  new Date(at + 19800000).toISOString().slice(11, 16);
const fields = [
  'OPEN',
  'HIGH',
  'LOW',
  'CLOSE',
  'VOLUME',
  'EMA',
  'SMA',
  'RSI',
  'VWAP',
  'VOLUME_SMA',
  'NUMBER',
];
export function validateCustomConfig(c: any): string[] {
  const errors: string[] = [];
  if (!c || c.version !== 1) return ['Custom strategy version must be 1'];
  if (
    !Array.isArray(c.symbols) ||
    c.symbols.length < 1 ||
    c.symbols.length > 10 ||
    c.symbols.some(
      (s: any) => typeof s !== 'string' || !/^[A-Z0-9&-]{1,30}$/.test(s),
    ) ||
    new Set(c.symbols).size !== c.symbols.length
  )
    errors.push('Choose 1–10 unique NSE equity symbols');
  if (![5, 15].includes(c.timeframe))
    errors.push('Timeframe must be 5 or 15 minutes');
  if (!['LONG', 'SHORT'].includes(c.side) || !['ALL', 'ANY'].includes(c.match))
    errors.push('Invalid direction or condition group');
  if (
    !Array.isArray(c.conditions) ||
    c.conditions.length < 1 ||
    c.conditions.length > 10
  )
    errors.push('Add 1–10 entry conditions');
  else
    for (const r of c.conditions) {
      if (
        !r ||
        !['GT', 'LT', 'GTE', 'LTE', 'CROSS_ABOVE', 'CROSS_BELOW'].includes(
          r.operator,
        )
      )
        errors.push('Invalid comparison');
      for (const o of [r?.left, r?.right]) {
        if (!o || !fields.includes(o.indicator)) {
          errors.push('Unsupported indicator');
          continue;
        }
        if (
          o.indicator === 'NUMBER' &&
          (typeof o.value !== 'number' || !Number.isFinite(o.value))
        )
          errors.push('Numeric operands need a finite value');
        if (
          ['EMA', 'SMA', 'RSI', 'VOLUME_SMA'].includes(o.indicator) &&
          (!Number.isInteger(o.period) || o.period < 2 || o.period > 100)
        )
          errors.push('Indicator period must be 2–100');
        if (
          o.offset !== undefined &&
          (!Number.isInteger(o.offset) || o.offset < 0 || o.offset > 5)
        )
          errors.push('Candle offset must be 0–5');
        if (
          o.multiplier !== undefined &&
          (typeof o.multiplier !== 'number' ||
            !Number.isFinite(o.multiplier) ||
            o.multiplier <= 0 ||
            o.multiplier > 100)
        )
          errors.push('Multiplier must be greater than 0 and at most 100');
      }
    }
  for (const [key, min, max] of [
    ['riskPerTrade', 1, 100000],
    ['maxCapital', 100, 10000000],
    ['stopPct', 0.1, 10],
    ['targetR', 0.1, 20],
    ['maxTradesPerDay', 1, 20],
    ['dailyMaxLossRs', 1, 100000],
  ] as const) {
    if (
      typeof c[key] !== 'number' ||
      !Number.isFinite(c[key]) ||
      c[key] < min ||
      c[key] > max
    )
      errors.push(`${key} must be between ${min} and ${max}`);
  }
  if (!Number.isInteger(c.maxTradesPerDay))
    errors.push('Daily trade limit must be a whole number');
  if (
    ![c.startTime, c.endTime, c.squareOffTime].every(
      (t) => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t),
    ) ||
    !(
      c.startTime >= '09:15' &&
      c.startTime < c.endTime &&
      c.endTime < c.squareOffTime &&
      c.squareOffTime <= '15:05'
    )
  )
    errors.push('Use 09:15 ≤ start < entry cutoff < square-off ≤ 15:05 IST');
  return errors;
}

export function operandValue(
  bars: CustomBar[],
  operand: Operand,
  index: number,
): number | null {
  const i = index - (operand.offset ?? 0);
  if (i < 0) return null;
  const b = bars[i];
  if (!b) return null;
  const p = operand.period ?? 14;
  let value: number;
  const history = bars.slice(0, i + 1);
  const closes = history.map((b) => b.close);
  if (operand.indicator === 'NUMBER') value = operand.value!;
  else if (
    ['OPEN', 'HIGH', 'LOW', 'CLOSE', 'VOLUME'].includes(operand.indicator)
  )
    value = b[operand.indicator.toLowerCase() as 'close'];
  else if (operand.indicator === 'VWAP') {
    const session = history.filter((k) => istDay(k.at) === istDay(b.at));
    const volume = session.reduce((n, k) => n + k.volume, 0);
    if (!volume) return null;
    value =
      session.reduce(
        (n, k) => n + ((k.high + k.low + k.close) / 3) * k.volume,
        0,
      ) / volume;
  } else {
    if (history.length < p + (operand.indicator === 'RSI' ? 1 : 0)) return null;
    if (operand.indicator === 'SMA' || operand.indicator === 'VOLUME_SMA')
      value =
        history
          .slice(-p)
          .reduce(
            (n, k) => n + (operand.indicator === 'SMA' ? k.close : k.volume),
            0,
          ) / p;
    else if (operand.indicator === 'EMA') {
      value = closes.slice(0, p).reduce((a, b) => a + b, 0) / p;
      for (const c of closes.slice(p)) value += ((c - value) * 2) / (p + 1);
    } else {
      let gain = 0,
        loss = 0;
      for (let j = 1; j <= p; j++) {
        const d = closes[j] - closes[j - 1];
        gain += Math.max(d, 0) / p;
        loss += Math.max(-d, 0) / p;
      }
      for (let j = p + 1; j < closes.length; j++) {
        const d = closes[j] - closes[j - 1];
        gain = (gain * (p - 1) + Math.max(d, 0)) / p;
        loss = (loss * (p - 1) + Math.max(-d, 0)) / p;
      }
      value = !gain && !loss ? 50 : !loss ? 100 : 100 - 100 / (1 + gain / loss);
    }
  }
  value *= operand.multiplier ?? 1;
  return Number.isFinite(value) ? value : null;
}
export function evaluateCustomRules(bars: CustomBar[], config: CustomConfig) {
  const i = bars.length - 1;
  const conditions = config.conditions.map((rule) => {
    const left = operandValue(bars, rule.left, i),
      right = operandValue(bars, rule.right, i);
    const previousLeft = operandValue(bars, rule.left, i - 1),
      previousRight = operandValue(bars, rule.right, i - 1);
    let passed = false;
    if (left !== null && right !== null) {
      if (rule.operator === 'GT') passed = left > right;
      if (rule.operator === 'LT') passed = left < right;
      if (rule.operator === 'GTE') passed = left >= right;
      if (rule.operator === 'LTE') passed = left <= right;
      if (previousLeft !== null && previousRight !== null) {
        if (rule.operator === 'CROSS_ABOVE')
          passed = previousLeft <= previousRight && left > right;
        if (rule.operator === 'CROSS_BELOW')
          passed = previousLeft >= previousRight && left < right;
      }
    }
    return {
      left,
      right,
      passed,
      ready:
        left !== null &&
        right !== null &&
        (!rule.operator.startsWith('CROSS') ||
          (previousLeft !== null && previousRight !== null)),
    };
  });
  return {
    matched:
      conditions.length > 0 &&
      conditions.every((c) => c.ready) &&
      (config.match === 'ALL'
        ? conditions.every((c) => c.passed)
        : conditions.some((c) => c.passed)),
    conditions,
  };
}
