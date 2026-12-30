const { test } = require('node:test');
const assert = require('node:assert/strict');
const { matchFills } = require('../dist/orders/ledger');

function fill(orderId, side, qty, price, at, overrides = {}) {
  return {
    accountId: 'account-1', orderId, symbol: 'NCC', exchange: 'NSE',
    product: 'MIS', side, qty, price, at: new Date(at), brokeragePerUnit: 0,
    chargesPerUnit: 0.01, algo: true, owner: 'S:fade', strategyName: 'In-play Fade',
    ...overrides,
  };
}

// One 210-share entry order and one exit order, split into seven broker fills.
const partialFills = () => [
  ...[[181, 131.81], [22, 131.80], [7, 131.80]].map(([qty, price]) =>
    fill('entry-1', 'SELL', qty, price, '2026-12-01T03:50:06Z')),
  ...[[26, 129.94], [79, 129.95], [56, 129.96], [49, 129.96]].map(([qty, price]) =>
    fill('exit-1', 'BUY', qty, price, '2026-12-01T09:35:01Z', { chargesPerUnit: 0.02 })),
];

test('combines partial fills into one trade with weighted prices and complete P&L', () => {
  const trades = matchFills(partialFills());
  assert.equal(trades.length, 1);
  assert.deepEqual({ ...trades[0], id: undefined }, {
    id: undefined, symbol: 'NCC', exchange: 'NSE', product: 'MIS', side: 'SHORT',
    qty: 210, entryPrice: 131.81, exitPrice: 129.95,
    entryTime: '2026-12-01T03:50:06.000Z', exitTime: '2026-12-01T09:35:01.000Z',
    date: '2026-12-01', holdingDuration: '5h 45m', grossPnl: 389.52,
    charges: 6.3, chargesExact: true, realizedPnl: 383.22, pnlPct: 1.41,
    status: 'PROFIT', source: 'ALGO', strategyName: 'In-play Fade',
  });
});

test('preserves estimated charges across all matched quantities', () => {
  const fills = partialFills().map(f => ({ ...f, chargesPerUnit: undefined, brokeragePerUnit: 0.01 }));
  const [trade] = matchFills(fills);
  assert.equal(trade.qty, 210);
  assert.equal(trade.grossPnl, 389.52);
  assert.equal(trade.chargesExact, false);
  assert.ok(trade.charges > 0);
  assert.ok(Math.abs(trade.realizedPnl - (trade.grossPnl - trade.charges)) <= 0.011);
});

test('keeps independent round trips in the same instrument separate', () => {
  const trades = matchFills([
    fill('entry-1', 'BUY', 10, 100, '2026-12-01T04:00:00Z'),
    fill('exit-1', 'SELL', 10, 110, '2026-12-01T05:00:00Z'),
    fill('entry-2', 'BUY', 10, 100, '2026-12-01T06:00:00Z'),
    fill('exit-2', 'SELL', 10, 90, '2026-12-01T07:00:00Z'),
  ]);
  assert.equal(trades.length, 2);
  assert.deepEqual(trades.map(t => t.status), ['PROFIT', 'LOSS']);
  assert.notEqual(trades[0].id, trades[1].id);
});

test('keeps different entry or exit orders separate', () => {
  const trades = matchFills([
    fill('entry-1', 'BUY', 10, 100, '2026-12-01T04:00:00Z'),
    fill('entry-2', 'BUY', 10, 101, '2026-12-01T04:01:00Z'),
    fill('exit-1', 'SELL', 15, 110, '2026-12-01T05:00:00Z'),
    fill('exit-2', 'SELL', 5, 109, '2026-12-01T05:01:00Z'),
  ]);
  assert.equal(trades.length, 3);
  assert.equal(trades.reduce((sum, t) => sum + t.qty, 0), 20);
});

test('does not count an unclosed position or include its remaining quantity', () => {
  const entry = fill('entry', 'BUY', 20, 100, '2026-12-01T04:00:00Z');
  assert.deepEqual(matchFills([entry]), []);
  const trades = matchFills([entry, fill('exit', 'SELL', 5, 110, '2026-12-01T05:00:00Z')]);
  assert.equal(trades.length, 1);
  assert.equal(trades[0].qty, 5);
  assert.equal(trades[0].grossPnl, 50);
});

test('retains owner-first matching when a manual position predates an algo position', () => {
  const trades = matchFills([
    fill('manual-entry', 'BUY', 10, 90, '2026-12-01T03:50:00Z', { owner: 'MANUAL', algo: false }),
    fill('algo-entry', 'BUY', 10, 100, '2026-12-01T04:00:00Z'),
    fill('algo-exit', 'SELL', 10, 110, '2026-12-01T05:00:00Z'),
  ]);
  assert.equal(trades.length, 1);
  assert.equal(trades[0].entryPrice, 100);
  assert.equal(trades[0].source, 'ALGO');
});

test('does not merge identical broker order IDs from different accounts', () => {
  const first = partialFills();
  const second = first.map(f => ({ ...f, accountId: 'account-2' }));
  const trades = matchFills([...first, ...second]);
  assert.equal(trades.length, 2);
  assert.notEqual(trades[0].id, trades[1].id);
});

test('MIS does not carry across IST days, while delivery positions do', () => {
  const fills = [
    fill('entry', 'BUY', 10, 100, '2026-12-01T09:00:00Z'),
    fill('exit', 'SELL', 10, 110, '2026-12-02T04:00:00Z'),
  ];
  assert.deepEqual(matchFills(fills), []);
  assert.equal(matchFills(fills.map(f => ({ ...f, product: 'CNC' }))).length, 1);
});

test('uses earliest entry and latest exit fill times, with IDs stable across input order', () => {
  const fills = partialFills();
  fills[2].at = new Date('2026-12-01T03:51:06Z');
  fills[6].at = new Date('2026-12-01T09:36:01Z');
  const [trade] = matchFills(fills);
  assert.equal(trade.entryTime, '2026-12-01T03:50:06.000Z');
  assert.equal(trade.exitTime, '2026-12-01T09:36:01.000Z');
  assert.equal(trade.id, matchFills([...fills].reverse())[0].id);
});
test('monthly summaries, daily counts, filters and pagination all use grouped trades', async () => {
  const { OrdersService } = require('../dist/orders/orders.service');
  const context = {
    loadFills: async () => partialFills(),
    fillMonths: async () => ['2026-12'],
  };
  const ledger = await OrdersService.prototype.getMonthlyLedger.call(context, 'test-user', {
    month: 12, year: 2026, page: 5, pageSize: 1, q: 'NCC', status: 'PROFIT', segment: 'EQUITY',
  });
  assert.equal(ledger.closedTrades.length, 1);
  assert.equal(ledger.summary.totalTrades, 1);
  assert.equal(ledger.summary.winningTrades, 1);
  assert.equal(ledger.summary.totalGrossPnl, 389.52);
  assert.equal(ledger.summary.totalCharges, 6.3);
  assert.equal(ledger.summary.totalRealizedPnl, 383.22);
  assert.equal(ledger.dailyLedger[0].tradesCount, 1);
  assert.equal(ledger.dailyLedger[0].wins, 1);
  assert.equal(ledger.counts.segment.equity, 1);
  assert.equal(ledger.counts.status.wins, 1);
  assert.deepEqual(ledger.pagination, { page: 1, pageSize: 1, total: 1, totalPages: 1 });
});

test('a grouped trade is estimated when any of its fills lacks broker charges', () => {
  const fills = partialFills();
  fills[6].chargesPerUnit = undefined;
  assert.equal(matchFills(fills)[0].chargesExact, false);
});

test('supports cross-month date range filtering (and normalizes reversed bounds)', async () => {
  const { OrdersService } = require('../dist/orders/orders.service');
  const novFills = [
    fill('nov-e', 'BUY', 10, 100, '2026-11-28T04:00:00Z'),
    fill('nov-x', 'SELL', 10, 110, '2026-11-28T05:00:00Z'),
  ];
  const decEarlyFills = partialFills(); // 2026-12-01
  const decLateFills = [
    fill('dec2-e', 'BUY', 10, 200, '2026-12-20T04:00:00Z'),
    fill('dec2-x', 'SELL', 10, 205, '2026-12-20T05:00:00Z'),
  ];
  const allFills = [...novFills, ...decEarlyFills, ...decLateFills];
  let capturedBefore = null;
  const context = {
    loadFills: async (_u, before) => { capturedBefore = before; return allFills; },
    fillMonths: async () => ['2026-12', '2026-11'],
  };
  // Pass reversed bounds 2026-12-10 -> 2026-11-25; should include 2026-11-28 and 2026-12-01, exclude 2026-12-20
  const ledger = await OrdersService.prototype.getMonthlyLedger.call(context, 'test-user', {
    from: '2026-12-10',
    to: '2026-11-25',
  });
  assert.deepEqual(ledger.dateRange, { from: '2026-11-25', to: '2026-12-10' });
  assert.equal(ledger.summary.totalTrades, 2);
  assert.equal(ledger.dailyLedger.length, 2);
  assert.equal(capturedBefore.toISOString(), new Date('2026-12-11T00:00:00+05:30').toISOString());
});
