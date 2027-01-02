/**
 * Shared intraday square-off time parsing and safety clamping.
 * Zerodha Kite starts MIS auto-square-off at ~15:20 IST, so intraday strategies
 * are hard-capped at 15:15 IST to ensure clean exits without penalty charges.
 */

export const DEFAULT_SQUARE_OFF_HHMM = 15 * 60 + 5; // 15:05 IST
export const MIN_SQUARE_OFF_HHMM = 9 * 60 + 30; // 09:30 IST
export const MAX_INTRADAY_SQUARE_OFF_HHMM = 15 * 60 + 15; // 15:15 IST

const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/**
 * Parses `config.squareOffTime` ("HH:MM") into minutes since midnight IST,
 * clamped to [09:30, 15:15]. Defaults to 15:05 when absent or invalid.
 */
export function parseSquareOffHhmm(
  config: Record<string, any> | null | undefined,
  fallback: number = DEFAULT_SQUARE_OFF_HHMM,
): number {
  const raw = config?.squareOffTime;
  if (typeof raw !== 'string') return fallback;
  const match = TIME_RE.exec(raw.trim());
  if (!match) return fallback;
  const hhmm = Number(match[1]) * 60 + Number(match[2]);
  return Math.max(MIN_SQUARE_OFF_HHMM, Math.min(MAX_INTRADAY_SQUARE_OFF_HHMM, hhmm));
}

/** Formats minutes since midnight (e.g. 910) as "HH:MM" ("15:10"). */
export function formatHhmm(hhmm: number): string {
  const h = Math.floor(hhmm / 60);
  const m = hhmm % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
