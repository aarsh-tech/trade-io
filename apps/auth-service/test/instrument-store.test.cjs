const { test } = require('node:test');
const assert = require('node:assert/strict');

const { InstrumentStore } = require('../dist/brokers/instrument-store');

test('InstrumentStore shared resolveToken and findByToken prefer NSE for bare symbols and support clear()', async () => {
  InstrumentStore.clear();
  await InstrumentStore.get('NSE', async () => [
    { instrument_token: 738561, tradingsymbol: 'RELIANCE', exchange: 'NSE' },
  ]);
  await InstrumentStore.get('BSE', async () => [
    { instrument_token: 500325, tradingsymbol: 'RELIANCE', exchange: 'BSE' },
  ]);

  assert.equal(InstrumentStore.resolveToken('RELIANCE'), 738561);
  assert.equal(InstrumentStore.resolveToken('BSE:RELIANCE'), 500325);
  assert.equal(InstrumentStore.findByToken(738561)?.exchange, 'NSE');
  assert.equal(InstrumentStore.findByToken(500325)?.exchange, 'BSE');
  assert.equal(InstrumentStore.size(), 2);

  InstrumentStore.clear();
  assert.equal(InstrumentStore.size(), 0);
  assert.equal(InstrumentStore.resolveToken('RELIANCE'), undefined);
});
