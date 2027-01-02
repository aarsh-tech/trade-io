'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const relay = require(path.resolve(__dirname, '../dist/brokers/kite-relay.js'));
const plans = require(path.resolve(__dirname, '../dist/subscription/subscription.plans.js'));

test('parseProxyUrl accepts http and socks5 URLs and rejects invalid ones', () => {
  const httpParsed = relay.parseProxyUrl('http://user1:sec%20ret@103.10.20.30:8080');
  assert.equal(httpParsed.protocol, 'http:');
  assert.equal(httpParsed.hostname, '103.10.20.30');
  assert.equal(httpParsed.port, '8080');

  const socksParsed = relay.parseProxyUrl('socks5://u:p@103.10.20.31:1080');
  assert.equal(socksParsed.protocol, 'socks5:');

  assert.throws(() => relay.parseProxyUrl('ftp://1.2.3.4:21'), /must start with http/);
  assert.throws(() => relay.parseProxyUrl(''), /empty/);
});

test('maskProxyUrl hides credentials while preserving protocol, host, and port', () => {
  assert.equal(
    relay.maskProxyUrl('http://secretUser:secretPass@103.10.20.30:3128'),
    'http://***:***@103.10.20.30:3128',
  );
  assert.equal(relay.maskProxyUrl('http://103.10.20.30:3128'), 'http://103.10.20.30:3128');
  assert.equal(relay.maskProxyUrl(null), null);
});

test('Live plans include Quarterly & Annual pricing and Static IP inclusion', () => {
  const publicPlans = plans.SUBSCRIPTION_PLANS.filter((p) => !p.hiddenFromPublic);
  const single = publicPlans.find((p) => p.plan === 'SINGLE_STRATEGY');
  const paper = publicPlans.find((p) => p.plan === 'PAPER');

  assert.ok(single);
  assert.equal(single.includesStaticIp, true);
  assert.equal(single.priceMonthlyInr, 1199);
  assert.equal(single.priceQuarterlyInr, 3299);
  assert.equal(single.priceAnnualInr, 11999);
  assert.ok(single.priceQuarterlyInr < single.priceMonthlyInr * 3);
  assert.ok(single.priceAnnualInr < single.priceMonthlyInr * 12);

  assert.ok(paper);
  assert.equal(paper.includesStaticIp, false);
  assert.equal(paper.priceMonthlyInr, 499);
  assert.ok(paper.priceQuarterlyInr < paper.priceMonthlyInr * 3);
  assert.ok(paper.priceAnnualInr < paper.priceMonthlyInr * 12);
});

test('resolveEffectiveEntitlement computes Static IP readiness per user role and mode', () => {
  const owner = plans.resolveEffectiveEntitlement({
    id: 'owner1',
    email: 'aarsh@tradeio.site',
    role: 'ADMIN',
  });
  assert.equal(owner.staticIp.mode, 'SERVER_DIRECT');
  assert.equal(owner.staticIp.readyForLive, true);
  assert.ok(owner.staticIp.effectiveIp);

  const pendingClient = plans.resolveEffectiveEntitlement({
    id: 'u1',
    email: 'client1@example.com',
    role: 'USER',
    subscriptionPlan: 'SINGLE_STRATEGY',
    subscriptionStatus: 'ACTIVE',
    billingCycle: 'QUARTERLY',
    staticIpMode: 'NONE',
  });
  assert.equal(pendingClient.billingCycle, 'QUARTERLY');
  assert.equal(pendingClient.allowLiveTrading, true);
  assert.equal(pendingClient.staticIp.readyForLive, false);
  assert.equal(pendingClient.staticIp.effectiveIp, null);

  const readyClient = plans.resolveEffectiveEntitlement({
    id: 'u2',
    email: 'client2@example.com',
    role: 'USER',
    subscriptionPlan: 'PRO',
    subscriptionStatus: 'ACTIVE',
    billingCycle: 'ANNUAL',
    staticIpMode: 'DEDICATED_MANAGED',
    assignedStaticIp: '103.55.66.77',
    proxyUrlEnc: 'v1:encrypted',
    staticIpLabel: 'StaticIP.in Mumbai #4',
  });
  assert.equal(readyClient.billingCycle, 'ANNUAL');
  assert.equal(readyClient.staticIp.readyForLive, true);
  assert.equal(readyClient.staticIp.effectiveIp, '103.55.66.77');
  assert.equal(readyClient.staticIp.hasProxyConfigured, true);
});
