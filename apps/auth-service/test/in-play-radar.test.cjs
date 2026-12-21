const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  computeRadarBaseline,
  evaluateRadarStock,
  roundTick,
  stampFirstDetected,
} = require('../dist/market/in-play-radar');
const { InPlayRadarService } = require('../dist/market/in-play-radar.service');
const { OrderGateway } = require('../dist/order-gateway/order-gateway.service');

const istSec = (dateStr, hhmm) => Math.floor(new Date(`${dateStr}T${hhmm}:00.000+05:30`).getTime() / 1000);

function buildPriorDaily(days = 15, closePx = 1000, range = 30, vol = 1_000_000) {
  const out = [];
  for (let i = 0; i < days; i++) {
    const dayNum = String(i + 1).padStart(2, '0');
    const dateStr = `2026-11-${dayNum}`;
    out.push({
      t: istSec(dateStr, '09:15'),
      o: closePx - range / 4,
      h: closePx + range / 2,
      l: closePx - range / 2,
      c: closePx,
      v: vol,
    });
  }
  return out;
}

function buildPriorC5(dateStr, count = 25, baseClose = 1000, rising = true, avgFirstVol = 100_000) {
  const out = [];
  const start = istSec(dateStr, '09:15');
  for (let i = 0; i < count; i++) {
    const px = rising ? baseClose + i * 2 : baseClose - i * 2;
    out.push({
      t: start + i * 300,
      o: rising ? px - 1 : px + 1,
      h: px + 2,
      l: px - 2,
      c: px,
      v: i === 0 ? avgFirstVol : 30_000,
    });
  }
  return out;
}

test('roundTick snaps cleanly to NSE 0.05 tick', () => {
  assert.equal(roundTick(1000.03), 1000.05);
  assert.equal(roundTick(1000.02), 1000);
  assert.equal(roundTick(512.374), 512.35);
});

test('computeRadarBaseline computes ATR14, avgValueCr, range5Pct, and 09:15 avgFirstVol', () => {
  const daily = buildPriorDaily(15, 1000, 30, 1_000_000);
  const c5 = buildPriorC5('2026-11-15', 25, 1000, true, 120_000);
  const base = computeRadarBaseline(c5, daily, '2026-11-18');
  assert.ok(base);
  assert.equal(base.prevClose, 1000);
  assert.equal(Math.round(base.atr), 30);
  assert.equal(Number(base.atrPct.toFixed(2)), 3.0);
  assert.equal(base.avgFirstVol, 120_000);
  assert.ok(base.avgValueCr >= 99 && base.avgValueCr <= 101);
  assert.ok(base.range5Pct > 2.9 && base.range5Pct < 3.2);
});

test('evaluateRadarStock flags ORB_SHORT on >=6x RVOL red opening below VWAP + warnings', () => {
  const daily = buildPriorDaily(15, 1000, 30, 1_000_000);
  const c5 = buildPriorC5('2026-11-15', 25, 1000, true, 100_000);
  const base = computeRadarBaseline(c5, daily, '2026-11-18');

  const res = evaluateRadarStock(
    base,
    {
      symbol: 'PREMIERENE',
      ltp: 985,
      open: 998,
      high: 1000,
      low: 984,
      vwap: 992,
      volume: 850_000,
      firstBar: { o: 998, h: 1000, l: 986, c: 988, v: 700_000 }, // 7.0x RVOL
      oi: { buildup: 'SHORT_BUILDUP', oiChangePct: 5.2, oiChange15mPct: 1.8, lotSize: 100 },
    },
    9 * 60 + 21,
  );

  assert.ok(res.confluence);
  assert.equal(res.confluence.setupKind, 'ORB_SHORT');
  assert.equal(res.confluence.side, 'SELL');
  assert.equal(res.confluence.rvol, 7);
  assert.ok(res.confluence.stopPrice > 985);
  assert.ok(res.confluence.target25Price < 985);
  assert.equal(res.confluence.warnings.length, 0);

  // Opposite OI buildup + low ATR should generate user warnings
  const lowAtrBase = { ...base, atrPct: 1.4 };
  const warned = evaluateRadarStock(
    lowAtrBase,
    {
      symbol: 'WEAKSTOCK',
      ltp: 985,
      open: 998,
      high: 1000,
      low: 984,
      vwap: 992,
      volume: 850_000,
      firstBar: { o: 998, h: 1000, l: 986, c: 988, v: 700_000 },
      oi: { buildup: 'LONG_BUILDUP', oiChangePct: 4.1, oiChange15mPct: 0.9, lotSize: 100 },
    },
    9 * 60 + 21,
  );
  assert.ok(warned.confluence.warnings.some((w) => w.includes('LONG_BUILDUP')));
  assert.ok(warned.confluence.warnings.some((w) => w.includes('Low ATR')));
});

test('evaluateRadarStock flags OI_CONFLUENCE_SHORT and OI_CONFLUENCE_LONG', () => {
  const daily = buildPriorDaily(15, 1000, 30, 1_000_000);
  const c5 = buildPriorC5('2026-11-15', 25, 1000, true, 100_000);
  const base = computeRadarBaseline(c5, daily, '2026-11-18');

  const shortRes = evaluateRadarStock(
    base,
    {
      symbol: 'WAAREEENER',
      ltp: 980,
      open: 990,
      high: 992,
      low: 978,
      vwap: 986,
      volume: 300_000, // at 09:45 (elapsed 30 min -> pace ~3.75x)
      firstBar: { o: 990, h: 992, l: 988, c: 989, v: 200_000 }, // 2x opening RVOL (<4x watch/orb)
      oi: { buildup: 'SHORT_BUILDUP', oiChangePct: 4.5, oiChange15mPct: 1.5, lotSize: 50 },
    },
    9 * 60 + 45,
  );
  assert.equal(shortRes.confluence?.setupKind, 'OI_CONFLUENCE_SHORT');
  assert.equal(shortRes.confluence?.side, 'SELL');

  const longRes = evaluateRadarStock(
    base,
    {
      symbol: 'BHEL',
      ltp: 1025,
      open: 1008,
      high: 1026,
      low: 1006,
      vwap: 1018,
      volume: 300_000,
      firstBar: { o: 1008, h: 1012, l: 1006, c: 1011, v: 200_000 },
      oi: { buildup: 'LONG_BUILDUP', oiChangePct: 5.0, oiChange15mPct: 1.4, lotSize: 50 },
    },
    9 * 60 + 45,
  );
  assert.equal(longRes.confluence?.setupKind, 'OI_CONFLUENCE_LONG');
  assert.equal(longRes.confluence?.side, 'BUY');
});

test('evaluateRadarStock flags FADE_NEAR_MISS (8-13x), FADE_LONG (gap-down), and FADE_REENTRY (>=13x)', () => {
  const daily = buildPriorDaily(15, 1000, 30, 1_000_000);
  // 25 strongly rising candles => MFI = 100, then one heavy red candle today => MFI crosses below 80 -> 'MFI'
  const c5Up = buildPriorC5('2026-11-15', 25, 1000, true, 100_000);
  const baseUp = computeRadarBaseline(c5Up, daily, '2026-11-18');
  const t0915 = istSec('2026-11-18', '09:15');
  const t0920 = istSec('2026-11-18', '09:20');

  // FADE_NEAR_MISS at 10x RVOL (gap-up open > 1000, strong red 09:20 rollover bar)
  const nearMiss = evaluateRadarStock(
    baseUp,
    {
      symbol: 'NEARMISS',
      ltp: 1010,
      open: 1055,
      high: 1060,
      low: 1008,
      vwap: 1030,
      volume: 1_500_000,
      firstBar: { o: 1055, h: 1060, l: 1050, c: 1058, v: 1_000_000 }, // 10x RVOL
      todayC5: [
        { t: t0915, o: 1055, h: 1060, l: 1050, c: 1058, v: 1_000_000 },
        { t: t0920, o: 1058, h: 1058, l: 1008, c: 1010, v: 5_000_000 }, // sharp drop drops MFI <= 80
      ],
    },
    9 * 60 + 25,
  );
  assert.ok(nearMiss.missed.some((m) => m.setupKind === 'FADE_NEAR_MISS' && m.side === 'SELL'));

  // FADE_LONG mirror on gap-down + 10x RVOL
  const c5Down = buildPriorC5('2026-11-15', 25, 1000, false, 100_000);
  const baseDown = computeRadarBaseline(c5Down, daily, '2026-11-18');
  const fadeLong = evaluateRadarStock(
    baseDown,
    {
      symbol: 'TURNUP',
      ltp: 985,
      open: 940,
      high: 988,
      low: 938,
      vwap: 965,
      volume: 6_000_000,
      firstBar: { o: 940, h: 946, l: 938, c: 942, v: 1_000_000 }, // 10x RVOL
      todayC5: [
        { t: t0915, o: 940, h: 946, l: 938, c: 942, v: 1_000_000 },
        { t: t0920, o: 942, h: 988, l: 942, c: 985, v: 5_000_000 }, // surge lifts MFI >= 20
      ],
    },
    9 * 60 + 25,
  );
  assert.ok(fadeLong.missed.some((m) => m.setupKind === 'FADE_LONG' && m.side === 'BUY'));

  // FADE_REENTRY on >=13x gap-up with >=1% spike and red close < VWAP before 12:00
  const reentry = evaluateRadarStock(
    baseUp,
    {
      symbol: 'PRAJIND',
      ltp: 1030,
      open: 1025,
      high: 1075, // spiked >= 1% above 1040 first close
      low: 1020,
      vwap: 1045,
      volume: 2_000_000,
      firstBar: { o: 1025, h: 1045, l: 1020, c: 1040, v: 1_400_000 }, // 14x RVOL
      todayC5: [
        { t: t0915, o: 1025, h: 1045, l: 1020, c: 1040, v: 1_400_000 },
        { t: t0920, o: 1048, h: 1075, l: 1028, c: 1030, v: 400_000 }, // red close 1030 < vwap 1045
      ],
    },
    9 * 60 + 35,
  );
  assert.ok(reentry.missed.some((m) => m.setupKind === 'FADE_REENTRY' && m.side === 'SELL'));
});

function makeServiceWithMocks({ fillStatus = 'COMPLETE', fillPrice = 1000, ltp = 1000, freeCash = 50_000 }) {
  const placed = [];
  const orders = [];
  let seq = 0;

  const client = {
    placeOrder: async (p) => {
      placed.push({ ...p });
      seq++;
      const id = `ORD-${seq}`;
      const status = p.orderType === 'MARKET' ? fillStatus : 'TRIGGER PENDING';
      orders.push({
        orderId: id,
        symbol: p.symbol,
        exchange: 'NSE',
        type: p.orderType,
        side: p.side,
        product: 'MIS',
        status,
        statusMessage: fillStatus === 'REJECTED' ? 'Insufficient margin simulated' : '',
        qty: p.qty,
        filledQty: status === 'COMPLETE' ? p.qty : 0,
        price: p.price || 0,
        triggerPrice: p.triggerPrice || 0,
        avgPrice: status === 'COMPLETE' ? fillPrice : 0,
        tag: p.tag,
      });
      return id;
    },
    cancelOrder: async () => undefined,
    getOrders: async () => orders,
    getLTP: async () => ({ 'NSE:PRAJIND': ltp }),
    getTickSize: async () => 0.05,
    getMargins: async () => ({ equity: { available: { live_balance: freeCash } } }),
    kite: {
      getMargins: async () => ({ equity: { available: { live_balance: freeCash } } }),
      orderMargins: async () => [{ total: 20_000, leverage: 5 }], // ₹200/share @ ₹1000 -> 5x leverage
    },
  };

  const prisma = {
    user: { findUnique: async () => ({ id: 'u1', maxOrderValue: null, maxOrderQty: null, killSwitchActive: false }) },
    brokerAccount: {
      findFirst: async () => ({ id: 'acct1', userId: 'u1', accessToken: 'tok', broker: 'ZERODHA', isActive: true }),
      findUnique: async () => ({ id: 'acct1', userId: 'u1', accessToken: 'tok', broker: 'ZERODHA', isActive: true }),
    },
    order: {
      findMany: async () => [],
      findFirst: async () => null,
      upsert: async ({ create }) => create,
      create: async ({ data }) => data,
    },
  };

  const factory = { createClient: () => client };
  const gateway = new OrderGateway(prisma, factory);
  const service = new InPlayRadarService(
    prisma,
    factory,
    gateway,
    { getBoard: () => ({ rows: [] }) },
    { getStockSnapshots: () => new Map() },
  );

  return { service, placed };
}

test('executeBracket places MARKET entry -> confirms COMPLETE fill -> places SL + 2.5R Target sized by riskRs', async () => {
  const { service, placed } = makeServiceWithMocks({ fillStatus: 'COMPLETE', fillPrice: 1000, ltp: 1000 });

  // SL = 1020 -> stopDist = ₹20/sh -> ₹600 risk / ₹20 = 30 shares
  const res = await service.executeBracket('u1', {
    symbol: 'PRAJIND',
    side: 'SELL',
    riskRs: 600,
    stopLoss: 1020,
    targetR: 2.5,
  });

  assert.equal(res.symbol, 'PRAJIND');
  assert.equal(res.side, 'SELL');
  assert.equal(res.qty, 30);
  assert.equal(res.fillPrice, 1000);
  assert.equal(res.slPrice, 1020);
  assert.equal(res.targetPrice, 950); // 1000 - 2.5 * 20
  assert.equal(res.actualRiskRs, 600);
  assert.equal(placed.length, 3);
  assert.deepEqual(
    placed.map((p) => [p.orderType, p.side, p.qty, p.tag]),
    [
      ['MARKET', 'SELL', 30, 'RADAR'],
      ['SL', 'BUY', 30, 'RADARSL'],
      ['LIMIT', 'BUY', 30, 'RADARTGT'],
    ],
  );
});

test('executeBracket rejects wrong-side SL and places zero SL/Target orders when entry fails to fill', async () => {
  const { service: badSlSvc } = makeServiceWithMocks({ fillStatus: 'COMPLETE', ltp: 1000 });
  await assert.rejects(
    () => badSlSvc.executeBracket('u1', { symbol: 'PRAJIND', side: 'SELL', riskRs: 600, stopLoss: 990, targetR: 2.5 }),
    /must be above live LTP/,
  );

  const { service: rejectedSvc, placed } = makeServiceWithMocks({ fillStatus: 'REJECTED', ltp: 1000 });
  await assert.rejects(
    () => rejectedSvc.executeBracket('u1', { symbol: 'PRAJIND', side: 'SELL', riskRs: 600, stopLoss: 1020, targetR: 2.5 }),
    /did not fill.*no SL\/Target orders were placed/,
  );
  assert.equal(placed.length, 1); // Only entry was attempted; zero orphaned SL/Target orders placed
});

test('stampFirstDetected preserves initial detection HH:MM across later scans until map is cleared', () => {
  const seen = new Map();
  const r1 = [
    { id: 'ORB_SHORT:WAAREEENER', detectedAt: '09:25' },
    { id: 'OI_CONFLUENCE_SHORT:KALYANKJIL', detectedAt: '09:30' },
  ];
  stampFirstDetected(r1, seen);
  assert.deepEqual(
    r1.map((r) => r.detectedAt),
    ['09:25', '09:30'],
  );

  // Subsequent minute scan (e.g. 15:10) should not overwrite original detection timestamps
  const r2 = [
    { id: 'ORB_SHORT:WAAREEENER', detectedAt: '15:10' },
    { id: 'OI_CONFLUENCE_SHORT:PGEL', detectedAt: '15:10' },
  ];
  stampFirstDetected(r2, seen);
  assert.deepEqual(
    r2.map((r) => r.detectedAt),
    ['09:25', '15:10'],
  );

  // New day clear lets the symbol pick up a fresh timestamp
  seen.clear();
  const r3 = [{ id: 'ORB_SHORT:WAAREEENER', detectedAt: '09:22' }];
  stampFirstDetected(r3, seen);
  assert.equal(r3[0].detectedAt, '09:22');
});
