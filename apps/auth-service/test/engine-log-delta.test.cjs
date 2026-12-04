const { test } = require('node:test');
const assert = require('node:assert/strict');

const { pushEngineLog, persistExecutionLogs } = require('../dist/common/utils/engine-log');
const {
  emitStrategyUpdate,
  setStrategySubscriberCount,
  strategyEvents,
  syncEmittedLogCursor,
} = require('../dist/common/events');

test('persistExecutionLogs debounces DB writes and skips unchanged logs', async () => {
  let updates = 0;
  const prisma = {
    strategyExecution: {
      update: async () => {
        updates++;
      },
    },
  };
  const logs = [];
  pushEngineLog(logs, 'line 1');
  await persistExecutionLogs(prisma, 'exec-1', logs);
  assert.equal(updates, 1);

  // Unchanged logs should never write even with force=true
  await persistExecutionLogs(prisma, 'exec-1', logs, true);
  assert.equal(updates, 1);

  // New line inside 15s window should be debounced unless force=true
  pushEngineLog(logs, 'line 2');
  await persistExecutionLogs(prisma, 'exec-1', logs, false);
  assert.equal(updates, 1);

  await persistExecutionLogs(prisma, 'exec-1', logs, true);
  assert.equal(updates, 2);
});

test('emitStrategyUpdate skips when no subscribers and sends logsDelta when subscribed', () => {
  const logs = [];
  pushEngineLog(logs, 'boot');
  let stateBuilt = 0;
  const received = [];
  const listener = (ev) => received.push(ev);
  strategyEvents.on('strategy.update', listener);

  try {
    setStrategySubscriberCount('s1', 0);
    emitStrategyUpdate('s1', logs, () => {
      stateBuilt++;
      return { ok: true };
    });
    assert.equal(stateBuilt, 0);
    assert.equal(received.length, 0);

    syncEmittedLogCursor('s1', logs);
    setStrategySubscriberCount('s1', 1);
    pushEngineLog(logs, 'tick-1');
    pushEngineLog(logs, 'tick-2');
    emitStrategyUpdate('s1', logs, () => {
      stateBuilt++;
      return { ok: true };
    });
    assert.equal(stateBuilt, 1);
    assert.equal(received.length, 1);
    assert.deepEqual(received[0].logsDelta, ['tick-1', 'tick-2']);

    emitStrategyUpdate('s1', logs, () => ({ ok: true }));
    assert.equal(received.length, 2);
    assert.deepEqual(received[1].logsDelta, []);
  } finally {
    strategyEvents.off('strategy.update', listener);
    setStrategySubscriberCount('s1', 0);
  }
});
