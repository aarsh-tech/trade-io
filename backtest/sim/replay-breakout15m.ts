/**
 * Replays historical 5m NIFTY sessions through the real Breakout15MinEngine (paper mode,
 * Black-76 option pricing with India VIX) to verify signal/exit/order parity with the backtest.
 * Usage (from apps/auth-service):
 *   node_modules/.bin/ts-node.CMD -T -P tsconfig.json ../../backtest/sim/replay-breakout15m.ts [firstDay] [lastDay]
 */
import * as fs from 'fs';
import * as path from 'path';
import { OrderGateway } from '../../apps/auth-service/src/order-gateway/order-gateway.service';
import { Breakout15MinEngine } from '../../apps/auth-service/src/strategy/breakout15min.engine';

const DATA = path.join(__dirname, '..', 'data', 'futures5');
const firstDay = process.argv[2] || '2026-06-01';
const lastDay = process.argv[3] || '2026-09-25';
const IST = 330 * 60_000;

type Bar = { date: Date; open: number; high: number; low: number; close: number; volume: number };

function loadBars(file: string): Bar[] {
  const raw: any[] = JSON.parse(fs.readFileSync(file, 'utf8'));
  return raw
    .map((r) => ({
      date: new Date(r.t ?? r.date),
      open: Number(r.o ?? r.open),
      high: Number(r.h ?? r.high),
      low: Number(r.l ?? r.low),
      close: Number(r.c ?? r.close),
      volume: Number(r.v ?? r.volume ?? 0),
    }))
    .sort((a, b) => a.date.getTime() - b.date.getTime());
}

const niftyBars = loadBars(path.join(DATA, 'NIFTY-PROXY.json'));
const vixBars = loadBars(path.join(DATA, 'INDIA_VIX.json'));
const dayOf = (d: Date) => new Date(d.getTime() + IST).toISOString().slice(0, 10);
const hhmmOf = (d: Date) => {
  const x = new Date(d.getTime() + IST);
  return x.getUTCHours() * 60 + x.getUTCMinutes();
};

function ncdf(x: number) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp((-x * x) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}
function black76(F: number, K: number, T: number, s: number, call: boolean) {
  if (T <= 0) return Math.max(0, call ? F - K : K - F);
  const v = s * Math.sqrt(T);
  const d1 = (Math.log(F / K) + (v * v) / 2) / v;
  const d2 = d1 - v;
  return call ? F * ncdf(d1) - K * ncdf(d2) : K * ncdf(-d2) - F * ncdf(-d1);
}
function nextExpiry(d: string) {
  const wd = d >= '2025-09-01' ? 2 : 4;
  const x = new Date(`${d}T00:00:00Z`);
  do x.setUTCDate(x.getUTCDate() + 1);
  while (x.getUTCDay() !== wd);
  return Date.parse(`${x.toISOString().slice(0, 10)}T15:30:00+05:30`);
}
function vixAt(tMs: number): number {
  let lo = 0;
  let hi = vixBars.length - 1;
  if (tMs <= vixBars[0].date.getTime()) return vixBars[0].close / 100;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (vixBars[mid].date.getTime() <= tMs) lo = mid;
    else hi = mid - 1;
  }
  return vixBars[lo].close / 100;
}

const byDay = new Map<string, Bar[]>();
for (const b of niftyBars) {
  const d = dayOf(b.date);
  if (!byDay.has(d)) byDay.set(d, []);
  byDay.get(d)!.push(b);
}
const days = Array.from(byDay.keys())
  .filter((d) => d >= firstDay && d <= lastDay)
  .sort();

const orders: any[] = [];
let clock = new Date();
let currentSpot = 24000;
let currentDay = days[0];

const account = { id: 'acct1', userId: 'u1', accessToken: 'tok', broker: 'ZERODHA' };
const strategy = {
  id: 'replay-b15',
  userId: 'u1',
  name: 'Replay B15',
  brokerAccountId: 'acct1',
  isPaperTrade: true,
  config: JSON.stringify({
    symbol: 'NIFTY 50',
    exchange: 'NSE',
    instrumentType: 'INDEX',
    qty: 65,
    lots: 1,
    product: 'MIS',
    stopLossRs: 2500,
    targetRs: 5000,
    maxTradesPerDay: 1,
    maxLossesPerDay: 1,
    riskRewardRatio: 2.0,
    breakevenTriggerR: 1.2,
    entryTimeframe: '5min',
    middayDeadZoneStart: '12:00',
    middayDeadZoneEnd: '13:00',
    stagnationMinutes: 45,
    moneyness: 'ITM',
  }),
  brokerAccount: account,
};

const prisma: any = {
  user: { findUnique: async () => ({ id: 'u1', killSwitchActive: false }) },
  brokerAccount: { findUnique: async () => account, findFirst: async () => account },
  strategy: { findUnique: async () => strategy, update: async () => ({}) },
  strategyExecution: { updateMany: async () => ({}), create: async () => ({ id: 'exec-r' }), update: async () => ({}), findFirst: async () => null, findMany: async () => [] },
  order: {
    findMany: async ({ where }: any) => orders.filter((o) => (!where?.status || o.status === where.status)),
    upsert: async ({ create }: any) => {
      orders.push({ ...create, createdAt: new Date(clock) });
      return create;
    },
    create: async ({ data }: any) => {
      orders.push({ ...data, createdAt: new Date(clock) });
      return data;
    },
    updateMany: async ({ where, data }: any) => {
      for (const o of orders) {
        if ((!where?.executionId || o.executionId === where.executionId) && (!where?.status || o.status === where.status)) {
          Object.assign(o, data);
        }
      }
      return { count: 1 };
    },
  },
};

function optionChainForDay(day: string) {
  const step = 50;
  const center = Math.round(currentSpot / step) * step;
  const list: any[] = [
    { name: 'NIFTY', tradingsymbol: 'NIFTY26DECFUT', instrument_type: 'FUT', segment: 'NFO-FUT', expiry: '2099-12-31', lot_size: 65, tick_size: 0.05 },
  ];
  for (let s = center - 500; s <= center + 500; s += step) {
    for (const tp of ['CE', 'PE']) {
      list.push({ name: 'NIFTY', tradingsymbol: `NIFTY_${day}_${s}${tp}`, instrument_type: tp, segment: 'NFO-OPT', expiry: '2099-12-31', strike: s, lot_size: 65, tick_size: 0.05 });
    }
  }
  return list;
}

function optionPrice(sym: string, spot: number, tMs: number): number {
  const m = sym.match(/_(\d+)(CE|PE)$/);
  if (!m) return spot;
  const K = Number(m[1]);
  const call = m[2] === 'CE';
  const exp = nextExpiry(currentDay);
  const T = Math.max(0.0001, (exp - tMs) / (365 * 86_400_000));
  return Math.max(0.5, Number(black76(spot, K, T, vixAt(tMs) * 1.25, call).toFixed(2)));
}

const client: any = {
  getInstruments: async () => optionChainForDay(currentDay),
  getHistoricalData: async (_sym: string, _ex: string, iv: string, from: Date, to: Date) => {
    const bars = niftyBars.filter((b) => b.date >= from && b.date <= to && b.date.getTime() < clock.getTime());
    if (iv === '15minute') {
      const out: any[] = [];
      for (const b of bars) {
        const d = dayOf(b.date);
        const m = 555 + Math.floor((hhmmOf(b.date) - 555) / 15) * 15;
        const last = out[out.length - 1];
        if (last && last._d === d && last._m === m) {
          last.high = Math.max(last.high, b.high);
          last.low = Math.min(last.low, b.low);
          last.close = b.close;
          last.volume += b.volume;
        } else {
          out.push({ _d: d, _m: m, date: b.date, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });
        }
      }
      return out;
    }
    return bars;
  },
};
client.kite = {
  getLTP: async (keys: string[]) =>
    Object.fromEntries(keys.map((k) => [k, { last_price: optionPrice(k.split(':')[1] || k, currentSpot, clock.getTime()) }])),
  getQuote: async (keys: string[]) =>
    Object.fromEntries(
      keys.map((k) => {
        const px = optionPrice(k.split(':')[1] || k, currentSpot, clock.getTime());
        return [k, { last_price: px, depth: { buy: [{ price: Math.max(0.05, px - 0.1) }], sell: [{ price: px + 0.1 }] } }];
      }),
    ),
};

const factory: any = { createClient: () => client };
const gateway = new OrderGateway(prisma, factory);
const ticker: any = {
  subscribeSymbol: async () => undefined,
  subscribeFullSymbols: async () => undefined,
  getFullQuote: () => null,
  registerListener: () => () => undefined,
  registerOrderListener: () => () => undefined,
};

async function main() {
  const engine = new Breakout15MinEngine(prisma, factory, ticker, gateway) as any;
  let totalNet = 0;
  let trades = 0;
  let wins = 0;

  for (const day of days) {
    currentDay = day;
    orders.length = 0;
    const dayBars = byDay.get(day)!;
    if (dayBars.length < 15) continue;

    clock = new Date(`${day}T09:15:00+05:30`);
    engine.now = () => clock;
    await engine.start('replay-b15');
    const stRef = engine.running.get('replay-b15');
    clearInterval(engine.timers.get('replay-b15'));
    engine.candleCache.clear();

    for (const b of dayBars) {
      const m = hhmmOf(b.date);
      if (m < 570) continue;
      // Advance clock right after the 5m bar closes
      clock = new Date(b.date.getTime() + 5 * 60_000 + 2_500);
      currentSpot = b.close;

      const st = engine.running.get('replay-b15');
      if (!st) break;
      if (st.entryTriggered && st.optionSymbol) {
        const optH = optionPrice(st.optionSymbol, st.signalSide === 'CE' ? b.high : b.low, clock.getTime());
        const optL = optionPrice(st.optionSymbol, st.signalSide === 'CE' ? b.low : b.high, clock.getTime());
        const optC = optionPrice(st.optionSymbol, b.close, clock.getTime());
        for (const px of [optL, optH, optC]) {
          if (!st.entryTriggered) break;
          await engine.evaluatePositionOnPrice(st, client, px, clock.getTime());
        }
      }
      if (engine.running.has('replay-b15')) {
        await engine.tick('replay-b15');
      }
    }

    const dayLogs = stRef?.logs || [];
    const pnlLine = dayLogs.find((l: string) => l.includes('🏁'));
    if (pnlLine) {
      const m = pnlLine.match(/Net:\s*([+-]?₹[\d.-]+)/);
      const val = m ? Number(m[1].replace(/[₹,+]/g, '')) : 0;
      totalNet += val;
      trades++;
      if (val > 0) wins++;
      console.log(`${day}  ${pnlLine.replace(/^\[[^\]]+\]\s*/, '')}`);
    }
    if (engine.running.has('replay-b15')) await engine.stop('replay-b15');
  }

  console.log(`\nReplay Summary (${days[0]} .. ${days[days.length - 1]}, ${days.length} sessions): trades=${trades}, wins=${wins} (${trades ? Math.round((100 * wins) / trades) : 0}%), net=₹${totalNet.toFixed(2)}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
