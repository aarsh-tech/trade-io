const { test } = require('node:test');
const assert = require('node:assert/strict');

process.env.ENCRYPTION_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const { BrokerClientFactory } = require('../dist/brokers/broker-client.factory');
const { encrypt } = require('../dist/common/utils/crypto');

test('BrokerClientFactory reuses cached client when encrypted accessToken is unchanged', () => {
  const factory = new BrokerClientFactory();
  const account = {
    id: 'acc-1',
    broker: 'ZERODHA',
    apiKeyEnc: encrypt('api-key-1'),
    accessToken: encrypt('access-token-1'),
  };

  const first = factory.createClient(account);
  const second = factory.createClient({ ...account });
  assert.equal(first, second, 'encrypted accessToken must hit clientCache instead of re-creating client');

  const rotated = factory.createClient({ ...account, accessToken: encrypt('access-token-2') });
  assert.notEqual(rotated, first, 'rotated accessToken must invalidate cached client');
});
