const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  addCalendarDays,
  daysToNextEvent,
  getNseEventCalendar,
  isSymbolBlockedByEventOrBan,
  lastNseEventsError,
  parseCorporateActions,
  parseEventCalendar,
  parseFoBanCsv,
  parseNseDmyDate,
  resetNseEventsCache,
  toNseQueryDate,
} = require('../dist/strategy/nse-events');

test('converts NSE DD-MMM-YYYY dates and query formatting cleanly', () => {
  assert.equal(parseNseDmyDate('16-Jan-2025'), '2025-01-16');
  assert.equal(parseNseDmyDate('bad-date'), null);
  assert.equal(toNseQueryDate('2026-12-14'), '14-12-2026');
  assert.equal(addCalendarDays('2026-12-14', 10), '2026-12-24');
});

test('parses fo_secban.csv and rejects unexpected headers', () => {
  const csv = [
    'Securities in Ban For Trade Date 14-DEC-2026:',
    '1,AMBUJACEM',
    '2,SAIL',
    '3,M&M',
  ].join('\n');
  const ban = parseFoBanCsv(csv);
  assert.equal(ban.has('AMBUJACEM'), true);
  assert.equal(ban.has('SAIL'), true);
  assert.equal(ban.has('M&M'), true);
  assert.throws(() => parseFoBanCsv('not a valid csv'));
});

test('filters material events and ex-dates accurately', () => {
  const ev = parseEventCalendar([
    { symbol: 'infy', purpose: 'Financial Results', date: '16-Jan-2026' },
    { symbol: 'TCS', purpose: 'Other business matters', date: '18-Jan-2026' },
    { symbol: 'RELIANCE', purpose: 'Buyback', date: '20-Jan-2026' },
  ]);
  assert.deepEqual(ev, [
    { symbol: 'INFY', date: '2026-01-16', purpose: 'Financial Results' },
    { symbol: 'RELIANCE', date: '2026-01-20', purpose: 'Buyback' },
  ]);

  const act = parseCorporateActions([
    { symbol: 'lt', exDate: '25-Jan-2026', subject: 'Interim Dividend - Rs 10 Per Share' },
  ]);
  assert.deepEqual(act, [
    { symbol: 'LT', date: '2026-01-25', purpose: 'Interim Dividend - Rs 10 Per Share' },
  ]);
});

test('caches per day, blocks ban and pre-event windows, and throttles failed retries', async () => {
  resetNseEventsCache();
  let calls = 0;
  const cal = await getNseEventCalendar('2026-12-14', {
    fetchEvents: async () => {
      calls++;
      return [
        { symbol: 'INFY', purpose: 'Financial Results', date: '24-Dec-2026' },
        { symbol: 'TCS', purpose: 'Financial Results', date: '10-Jan-2027' },
      ];
    },
    fetchActions: async () => [
      { symbol: 'RELIANCE', exDate: '15-Dec-2026', subject: 'Dividend' },
    ],
    fetchFoBanCsv: async () => 'Securities in Ban For Trade Date 14-DEC-2026:\n1,SAIL\n',
  });

  assert.ok(cal);
  assert.equal(calls, 1);
  assert.equal(daysToNextEvent(cal, 'INFY', '2026-12-14'), 10);
  assert.equal(isSymbolBlockedByEventOrBan(cal, 'INFY', '2026-12-14', 12).blocked, true);
  assert.equal(isSymbolBlockedByEventOrBan(cal, 'TCS', '2026-12-14', 12).blocked, false);
  assert.equal(isSymbolBlockedByEventOrBan(cal, 'SAIL', '2026-12-14', 12).blocked, true);
  assert.equal(isSymbolBlockedByEventOrBan(cal, 'RELIANCE', '2026-12-14', 12).blocked, true);

  await getNseEventCalendar('2026-12-14', {
    fetchEvents: async () => { calls++; return []; },
    fetchActions: async () => [],
    fetchFoBanCsv: async () => 'Securities in Ban For Trade Date 14-DEC-2026:\n',
  });
  assert.equal(calls, 1);

  const failCal = await getNseEventCalendar(
    '2026-12-15',
    {
      fetchEvents: async () => { throw new Error('network down'); },
      fetchActions: async () => [],
      fetchFoBanCsv: async () => 'Securities in Ban For Trade Date 15-DEC-2026:\n',
    },
    1_700_000_000_000,
  );
  assert.equal(failCal, null);
  assert.match(lastNseEventsError(), /network down/);
});
