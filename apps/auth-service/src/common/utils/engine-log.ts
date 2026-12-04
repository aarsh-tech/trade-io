/**
 * Lines an engine keeps in memory and persists per execution. Sized to hold a full trading session
 * of monitor lines, so the console on the strategy page never loses the morning's history.
 */
export const MAX_ENGINE_LOGS = 1500;
const DB_LOG_DEBOUNCE_MS = 15_000;

const logSeq = new WeakMap<string[], number>();
const dbPersistState = new WeakMap<string[], { seq: number; at: number }>();

/** Monotonic count of lines pushed into `logs`, used to skip redundant DB writes and compute WS deltas. */
export function getEngineLogSeq(logs: string[]): number {
  return logSeq.get(logs) ?? logs.length;
}

/** Appends a line and drops only the oldest lines beyond the cap (never a big chunk at once). */
export function pushEngineLog(logs: string[], line: string): void {
  logs.push(line);
  if (logs.length > MAX_ENGINE_LOGS) logs.splice(0, logs.length - MAX_ENGINE_LOGS);
  logSeq.set(logs, (logSeq.get(logs) ?? logs.length - 1) + 1);
}

/**
 * Persists execution logs to Postgres at most once per debounce window (15s) and only when new lines
 * were added since the last write. Pass `force = true` on state transitions or shutdown.
 */
export async function persistExecutionLogs(
  prisma: { strategyExecution: { update: (args: any) => Promise<any> } },
  executionId: string,
  logs: string[],
  force = false,
): Promise<void> {
  const seq = getEngineLogSeq(logs);
  const now = Date.now();
  const prev = dbPersistState.get(logs);
  if (prev && prev.seq === seq) return;
  if (!force && prev && now - prev.at < DB_LOG_DEBOUNCE_MS) return;

  dbPersistState.set(logs, { seq, at: now });
  await prisma.strategyExecution.update({
    where: { id: executionId },
    data: { logs: JSON.stringify(logs.slice(-MAX_ENGINE_LOGS)) },
  });
}

/**
 * A `RUNNING` execution row that `start()` finds still open means the previous run never
 * stopped cleanly — the process crashed, hit its memory cap, or was redeployed — not that the
 * user asked for a fresh session. Without this, `start()` always spins up a brand-new execution
 * with an empty in-memory log buffer, so the console the user is watching suddenly loses the
 * whole day's history the moment the engine reconnects. Reusing that row's persisted lines lets
 * the console resume where it left off instead of silently truncating mid-session.
 */
export async function loadResumableLogs(
  prisma: { strategyExecution: { findFirst: (args: any) => Promise<{ logs: string | null } | null> } },
  strategyId: string,
): Promise<string[]> {
  const stale = await prisma.strategyExecution
    .findFirst({ where: { strategyId, status: 'RUNNING' }, orderBy: { startedAt: 'desc' } })
    .catch(() => null);
  if (!stale?.logs) return [];
  try {
    const parsed = JSON.parse(stale.logs);
    const lines = Array.isArray(parsed) ? parsed.slice(-MAX_ENGINE_LOGS) : [];
    logSeq.set(lines, lines.length);
    dbPersistState.set(lines, { seq: lines.length, at: Date.now() });
    return lines;
  } catch {
    return [];
  }
}
