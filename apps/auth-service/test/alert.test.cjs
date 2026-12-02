const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sendAlert } = require('../dist/common/utils/alert');

test('removed Telegram settings cannot trigger delivery; optional webhooks still work', async () => {
  const env = { ...process.env };
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (...args) => {
    calls.push(args);
    return { ok: true, status: 200 };
  };
  try {
    delete process.env.ALERT_WEBHOOK_URL;
    process.env.TELEGRAM_BOT_TOKEN = 'unused-test-value';
    process.env.TELEGRAM_CHAT_ID = 'unused-test-value';
    await sendAlert('no Telegram delivery');
    assert.equal(calls.length, 0);
    process.env.ALERT_WEBHOOK_URL = 'https://alerts.example.test/notify';
    await sendAlert('webhook notification');
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], process.env.ALERT_WEBHOOK_URL);
    assert.deepEqual(JSON.parse(calls[0][1].body), { text: 'webhook notification' });
  } finally {
    process.env = env;
    global.fetch = originalFetch;
  }
});
