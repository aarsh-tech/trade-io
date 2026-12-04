import { EventEmitter } from 'events';
import { getEngineLogSeq } from './utils/engine-log';

export const strategyEvents = new EventEmitter();

const roomCounts = new Map<string, number>();
const lastEmittedSeq = new Map<string, number>();

export function setStrategySubscriberCount(strategyId: string, count: number): void {
  if (count <= 0) {
    roomCounts.delete(strategyId);
    lastEmittedSeq.delete(strategyId);
  } else {
    roomCounts.set(strategyId, count);
  }
}

export function hasStrategySubscribers(strategyId: string): boolean {
  return (roomCounts.get(strategyId) ?? 0) > 0;
}

export function syncEmittedLogCursor(strategyId: string, logs: string[]): void {
  lastEmittedSeq.set(strategyId, getEngineLogSeq(logs));
}

/**
 * Emits a strategy update with only new log lines (`logsDelta`) when at least one WebSocket client
 * is subscribed to `strategyId`. When nobody is watching, skips both state snapshotting and emit.
 */
export function emitStrategyUpdate(
  strategyId: string,
  logs: string[],
  buildState: () => any,
): void {
  if (!hasStrategySubscribers(strategyId)) return;
  const seq = getEngineLogSeq(logs);
  const prevSeq = lastEmittedSeq.get(strategyId) ?? 0;
  const added = Math.min(logs.length, Math.max(0, seq - prevSeq));
  lastEmittedSeq.set(strategyId, seq);

  strategyEvents.emit('strategy.update', {
    strategyId,
    logsDelta: added > 0 ? logs.slice(-added) : [],
    state: buildState(),
  });
}
