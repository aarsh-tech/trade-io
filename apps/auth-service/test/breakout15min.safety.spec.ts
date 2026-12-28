import { OrderGateway } from '../src/order-gateway/order-gateway.service';
import { Breakout15MinEngine } from '../src/strategy/breakout15min.engine';

jest.mock('../src/common/utils/alert', () => ({ sendAlert: jest.fn().mockResolvedValue(undefined) }));
process.env.SIGNAL_LOG_DIR = require('path').join(require('os').tmpdir(), `b15-safety-spec-${process.pid}`);

const SID = 'b15strategy12345';

interface WorldOpts {
  isPaper?: boolean;
  entryFill?: number;
  entryStatus?: 'COMPLETE' | 'OPEN' | 'REJECTED';
  slRejected?: boolean;
  cash?: number;
  config?: Record<string, unknown>;
}

function makeWorld(o: WorldOpts = {}) {
  const b: any = { orders: [], net: {} as Record<string, number>, seq: 0, placed: [] as any[], cancels: 0 };
  const mk = (p: any, status: string, filled: number, avg: number) => {
    b.seq++;
    return {
      order_id: `O${b.seq}`,
      tradingsymbol: p.symbol,
      exchange: p.exchange || 'NFO',
      product: p.product || 'MIS',
      order_type: p.orderType,
      transaction_type: p.side,
      status,
      quantity: p.qty,
      filled_quantity: filled,
      average_price: avg,
      price: p.price || 0,
      trigger_price: p.triggerPrice || 0,
      tag: p.tag,
    };
  };
  const fillPos = (sym: string, side: string, q: number) => {
    b.net[sym] = (b.net[sym] || 0) + (side === 'BUY' ? q : -q);
    if (b.net[sym] === 0) delete b.net[sym];
  };

  const client: any = {
    placeOrder: async (p: any) => {
      b.placed.push({ ...p });
      if (p.orderType === 'SL') {
        if (o.slRejected) throw new Error('RMS SL rejected');
        const x = mk(p, 'TRIGGER PENDING', 0, 0);
        b.orders.push(x);
        return x.order_id;
      }
      if (p.intent === 'EXIT') {
        const x = mk(p, 'COMPLETE', p.qty, o.entryFill ? o.entryFill + 10 : 110);
        b.orders.push(x);
        fillPos(p.symbol, p.side, p.qty);
        return x.order_id;
      }
      const status = o.entryStatus || 'COMPLETE';
      const filled = status === 'COMPLETE' ? p.qty : 0;
      const avg = status === 'COMPLETE' ? (o.entryFill ?? p.price ?? 150) : 0;
      const x = mk(p, status, filled, avg);
      b.orders.push(x);
      if (filled > 0) fillPos(p.symbol, p.side, filled);
      return x.order_id;
    },
    cancelOrder: async (id: string) => {
      b.cancels++;
      const x = b.orders.find((y: any) => y.order_id === id);
      if (x && x.status !== 'COMPLETE') x.status = 'CANCELLED';
    },
    modifyOrder: async (id: string, m: any) => {
      const x = b.orders.find((y: any) => y.order_id === id);
      if (x) {
        if (m.triggerPrice) x.trigger_price = m.triggerPrice;
        if (m.quantity) x.quantity = m.quantity;
      }
    },
    getOrder: async (id: string) => {
      const x = b.orders.find((y: any) => y.order_id === id);
      if (!x) return null;
      return {
        orderId: x.order_id,
        status: x.status,
        filledQty: x.filled_quantity,
        avgPrice: x.average_price,
        price: x.price,
      };
    },
    getOrders: async () =>
      b.orders.map((x: any) => ({
        orderId: x.order_id,
        symbol: x.tradingsymbol,
        exchange: x.exchange,
        type: x.order_type,
        side: x.transaction_type,
        product: x.product,
        status: x.status,
        qty: x.quantity,
        filledQty: x.filled_quantity,
        price: x.price,
        triggerPrice: x.trigger_price,
        avgPrice: x.average_price,
        tag: x.tag,
        orderTime: new Date().toISOString(),
      })),
    getHistoricalData: async () => [],
    getInstruments: async () => [
      {
        name: 'NIFTY',
        tradingsymbol: 'NIFTY26DECFUT',
        instrument_type: 'FUT',
        segment: 'NFO-FUT',
        expiry: '2026-12-31',
        lot_size: 65,
        tick_size: 0.05,
      },
      {
        name: 'NIFTY',
        tradingsymbol: 'NIFTY26DEC24400CE',
        instrument_type: 'CE',
        segment: 'NFO-OPT',
        expiry: '2026-12-31',
        strike: 24400,
        lot_size: 65,
        tick_size: 0.05,
      },
      {
        name: 'NIFTY',
        tradingsymbol: 'NIFTY26DEC24450CE',
        instrument_type: 'CE',
        segment: 'NFO-OPT',
        expiry: '2026-12-31',
        strike: 24450,
        lot_size: 65,
        tick_size: 0.05,
      },
    ],
  };
  client.kite = {
    getOrders: async () => b.orders,
    getPositions: async () => ({
      net: Object.entries(b.net).map(([s, q]) => ({
        tradingsymbol: s,
        quantity: q,
        exchange: 'NFO',
        product: 'MIS',
        average_price: o.entryFill || 150,
      })),
      day: [],
    }),
    getQuote: async (keys: string[]) =>
      Object.fromEntries(
        keys.map((k) => [
          k,
          { last_price: 150, depth: { buy: [{ price: 149.9 }], sell: [{ price: 150.1 }] } },
        ]),
      ),
    getLTP: async (keys: string[]) => Object.fromEntries(keys.map((k) => [k, { last_price: 150 }])),
    getMargins: async () => ({ equity: { available: { live_balance: o.cash ?? 100_000 } } }),
  };

  const rows: any[] = [];
  const account = { id: 'acct1', userId: 'u1', accessToken: 'tok', broker: 'ZERODHA' };
  const strategy = {
    id: SID,
    userId: 'u1',
    name: 'B15',
    brokerAccountId: 'acct1',
    isPaperTrade: !!o.isPaper,
    config: JSON.stringify(
      o.config || {
        symbol: 'NIFTY 50',
        exchange: 'NSE',
        instrumentType: 'INDEX',
        qty: 65,
        lots: 1,
        product: 'MIS',
        stopLossRs: 1500,
        targetRs: 3000,
        maxTradesPerDay: 2,
        maxLossesPerDay: 1,
        riskRewardRatio: 2.0,
        breakevenTriggerR: 1.2,
      },
    ),
    brokerAccount: account,
  };
  const prisma: any = {
    user: { findUnique: async () => ({ id: 'u1', maxOrderValue: null, maxOrderQty: null, killSwitchActive: false }) },
    brokerAccount: { findUnique: async () => account, findFirst: async () => account },
    strategy: { findUnique: async () => strategy, update: async () => ({}) },
    strategyExecution: {
      updateMany: async () => ({}),
      create: async () => ({ id: 'exec1' }),
      update: async () => ({}),
      findFirst: async () => null,
      findMany: async () => [],
    },
    order: {
      findMany: async ({ where }: any) =>
        rows.filter((r) => (where.isPaperTrade === undefined || r.isPaperTrade === where.isPaperTrade) && (!where.status || r.status === where.status)),
      upsert: async ({ create }: any) => {
        rows.push({ ...create, createdAt: new Date() });
        return create;
      },
      create: async ({ data }: any) => {
        rows.push({ ...data, createdAt: new Date() });
        return data;
      },
      updateMany: async ({ where, data }: any) => {
        for (const r of rows) {
          if (
            (!where.executionId || r.executionId === where.executionId) &&
            (where.isPaperTrade === undefined || r.isPaperTrade === where.isPaperTrade) &&
            (!where.status || r.status === where.status)
          ) {
            Object.assign(r, data);
          }
        }
        return { count: 1 };
      },
    },
  };

  const factory: any = { createClient: () => client };
  const gateway = new OrderGateway(prisma, factory);
  const tickListeners: ((ticks: Record<string, number>) => void)[] = [];
  const orderListeners: ((acct: string, u: any) => void)[] = [];
  let fullQuoteMock: any = null;
  const ticker: any = {
    subscribeSymbol: async () => undefined,
    subscribeFullSymbols: async () => undefined,
    getFullQuote: () => fullQuoteMock,
    registerListener: (cb: any) => {
      tickListeners.push(cb);
      return () => {
        const idx = tickListeners.indexOf(cb);
        if (idx >= 0) tickListeners.splice(idx, 1);
      };
    },
    registerOrderListener: (cb: any) => {
      orderListeners.push(cb);
      return () => {
        const idx = orderListeners.indexOf(cb);
        if (idx >= 0) orderListeners.splice(idx, 1);
      };
    },
  };

  const engine = new Breakout15MinEngine(prisma, factory, ticker, gateway) as any;
  const marketNow = new Date('2026-12-28T10:15:00+05:30');
  engine.now = () => marketNow;
  const emitTick = (sym: string, px: number) => tickListeners.forEach((cb) => cb({ [sym]: px }));
  const emitOrder = (u: any) => orderListeners.forEach((cb) => cb('acct1', u));
  return { b, client, account, rows, engine, marketNow, emitTick, emitOrder, setFullQuote: (q: any) => { fullQuoteMock = q; } };
}

describe('Breakout15MinEngine safety', () => {
  it('paper trade: arms SL, locks +0.2R at +1.2R, exits at 2R target without double-counting paper orders', async () => {
    const w = makeWorld({ isPaper: true });
    await w.engine.start(SID);
    const state = w.engine.running.get(SID);

    await w.engine.placeBreakoutTrade(SID, state, w.client, w.account, {
      side: 'BUY',
      setup: 'ORB_2BAR',
      entryPrice: 24450,
      slPrice: 24420,
      riskPts: 30,
    });

    expect(state.entryTriggered).toBe('LONG');
    expect(state.optionSymbol).toBe('NIFTY26DEC24400CE');
    const entry = state.entryPrice!;
    const risk = state.initialRiskPoints!;

    // Trigger +1.25R -> BE lock to +0.2R
    await w.engine.evaluatePositionOnPrice(state, w.client, entry + risk * 1.25, w.marketNow.getTime());
    expect(state.isBreakevenTrailed).toBe(true);
    expect(state.stopLossPrice).toBeGreaterThan(entry);

    // Hit 2.0R target
    await w.engine.evaluatePositionOnPrice(state, w.client, state.targetPrice! + 0.5, w.marketNow.getTime());
    expect(state.entryTriggered).toBeNull();

    const completeOrders = w.rows.filter((r) => r.status === 'COMPLETE');
    const netQty = completeOrders.reduce((s, r) => s + (r.side === 'BUY' ? r.qty : -r.qty), 0);
    expect(netQty).toBe(0);
    expect(w.rows.filter((r) => r.brokerOrderId.startsWith('PAPER_SL_'))[0].status).toBe('CANCELLED');
    await w.engine.stop(SID);
  });

  it('live trade: cancels unfilled entry order cleanly after timeout without leaving phantom position', async () => {
    const w = makeWorld({ isPaper: false, entryStatus: 'OPEN' });
    await w.engine.start(SID);
    const state = w.engine.running.get(SID);

    await w.engine.placeBreakoutTrade(SID, state, w.client, w.account, {
      side: 'BUY',
      setup: 'ORB_2BAR',
      entryPrice: 24450,
      slPrice: 24420,
      riskPts: 30,
    });

    expect(state.entryTriggered).toBeNull();
    expect(w.b.cancels).toBeGreaterThanOrEqual(1);
    expect(w.b.net).toEqual({});
    await w.engine.stop(SID);
  });

  it('live trade: immediately flattens position if protective SL placement fails', async () => {
    const w = makeWorld({ isPaper: false, entryStatus: 'COMPLETE', slRejected: true });
    await w.engine.start(SID);
    const state = w.engine.running.get(SID);

    await w.engine.placeBreakoutTrade(SID, state, w.client, w.account, {
      side: 'BUY',
      setup: 'ORB_2BAR',
      entryPrice: 24450,
      slPrice: 24420,
      riskPts: 30,
    });

    expect(state.entryTriggered).toBeNull();
    expect(w.b.net).toEqual({});
    expect(w.b.placed.some((p: any) => p.intent === 'EXIT')).toBe(true);
    await w.engine.stop(SID);
  });

  it('live trade: WS SL postback closes trade and 1-loss shield completes strategy', async () => {
    const w = makeWorld({ isPaper: false, entryStatus: 'COMPLETE', entryFill: 150 });
    await w.engine.start(SID);
    const state = w.engine.running.get(SID);

    await w.engine.placeBreakoutTrade(SID, state, w.client, w.account, {
      side: 'BUY',
      setup: 'TRAP_RECLAIM',
      entryPrice: 24450,
      slPrice: 24420,
      riskPts: 30,
    });

    expect(state.entryTriggered).toBe('LONG');
    expect(state.slOrderId).toBeTruthy();

    // Simulate SL filling at broker
    const slOrd = w.b.orders.find((o: any) => o.order_id === state.slOrderId);
    slOrd.status = 'COMPLETE';
    slOrd.filled_quantity = 65;
    slOrd.average_price = 132;
    delete w.b.net[state.optionSymbol!];

    await w.engine.handleOrderPostback(state, w.client, {
      orderId: slOrd.order_id,
      status: 'COMPLETE',
      averagePrice: 132,
      filledQuantity: 65,
    });

    expect(w.engine.isRunning(SID)).toBe(false);
    expect(state.dailyLossesCount).toBe(1);
  });

  it('live trade: manual stop squares off open position before cancelling SL', async () => {
    const w = makeWorld({ isPaper: false, entryStatus: 'COMPLETE', entryFill: 150 });
    await w.engine.start(SID);
    const state = w.engine.running.get(SID);

    await w.engine.placeBreakoutTrade(SID, state, w.client, w.account, {
      side: 'BUY',
      setup: 'ORB_2BAR',
      entryPrice: 24450,
      slPrice: 24420,
      riskPts: 30,
    });

    expect(w.engine.isRunning(SID)).toBe(true);
    await w.engine.stop(SID);
    expect(w.engine.isRunning(SID)).toBe(false);
    expect(w.b.net).toEqual({});
    expect(w.b.placed.some((p: any) => p.intent === 'EXIT')).toBe(true);
  });

  it('paper trade: stagnation exit closes flat option trade after 45m', async () => {
    const w = makeWorld({ isPaper: true });
    await w.engine.start(SID);
    const state = w.engine.running.get(SID);

    await w.engine.placeBreakoutTrade(SID, state, w.client, w.account, {
      side: 'BUY',
      setup: 'ORB_2BAR',
      entryPrice: 24450,
      slPrice: 24420,
      riskPts: 30,
    });
    expect(state.entryTriggered).toBe('LONG');

    const laterMs = w.marketNow.getTime() + 46 * 60_000;
    await w.engine.evaluatePositionOnPrice(state, w.client, state.entryPrice! + 1, laterMs);
    expect(state.entryTriggered).toBeNull();
    await w.engine.stop(SID);
  });

  it('5-level depth gate: skips option entry when spread exceeds maxSpreadPts or top-3 ask depth is thin', async () => {
    const w = makeWorld({ isPaper: false, entryStatus: 'COMPLETE' });
    await w.engine.start(SID);
    const state = w.engine.running.get(SID);

    w.setFullQuote({
      token: 123,
      symbol: 'NIFTY26DEC24400CE',
      exchange: 'NFO',
      key: 'NFO:NIFTY26DEC24400CE',
      ltp: 150,
      bestBid: 148.0,
      bestAsk: 150.0,
      spread: 2.0,
      askDepth3Qty: 20,
      bidDepth3Qty: 20,
      imb5: 0,
      oi: 100_000,
      volume: 10_000,
      receivedAt: w.marketNow.getTime(),
    });

    await w.engine.placeBreakoutTrade(SID, state, w.client, w.account, {
      side: 'BUY',
      setup: 'ORB_2BAR',
      entryPrice: 24450,
      slPrice: 24420,
      riskPts: 30,
    });

    expect(state.entryTriggered).toBeNull();
    expect(w.b.placed.length).toBe(0);
    await w.engine.stop(SID);
  });
});
