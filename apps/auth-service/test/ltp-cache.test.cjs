const { test } = require('node:test');
const assert = require('node:assert/strict');

const { setCachedLtp, getCachedLtp, clearCachedLtp } = require('../dist/common/utils/ltp-cache');

test('ltp-cache returns fresh price within maxAgeMs and expires stale entries', () => {
  clearCachedLtp();
  const now = Date.now();
  setCachedLtp('NSE:RELIANCE', 2850.5, now);
  assert.equal(getCachedLtp('NSE:RELIANCE', 5_000), 2850.5);

  setCachedLtp('NSE:TCS', 3900, now - 10_000);
  assert.equal(getCachedLtp('NSE:TCS', 5_000), null);
});
