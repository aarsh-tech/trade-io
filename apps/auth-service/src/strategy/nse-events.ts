/**
 * NSE corporate event calendar (results, buybacks, splits, bonuses, mergers, fund raising),
 * corporate action ex-dates (dividends/splits/bonuses), and daily F&O ban list (`fo_secban.csv`).
 *
 * Used to keep positional stock-option strategies (such as Iron Condors) out of F&O ban names
 * and scheduled corporate event gaps. Cached once per IST day; failed loads retry at most once
 * a minute so callers never block or stall on repeated NSE requests.
 */

export interface NseEventItem {
  symbol: string;
  /** YYYY-MM-DD (IST calendar date). */
  date: string;
  purpose: string;
}

export interface NseEventCalendar {
  day: string;
  /** Symbols currently in NSE F&O Ban for this session. */
  banSymbols: Set<string>;
  /** Symbol -> sorted unique event dates (YYYY-MM-DD) for results/actions. */
  eventsBySymbol: Map<string, string[]>;
  /** Raw parsed event items for logging/inspection. */
  itemsBySymbol: Map<string, NseEventItem[]>;
}

export type NseEventsFetcher = {
  fetchEvents: (fromDmy: string, toDmy: string) => Promise<any>;
  fetchActions: (fromDmy: string, toDmy: string) => Promise<any>;
  fetchFoBanCsv: () => Promise<string>;
};

const RETRY_MS = 60_000;
const TIMEOUT_MS = 12_000;
const DAY_MS = 86_400_000;
const IST_OFFSET_MS = 330 * 60_000;

const MONTHS: Record<string, string> = {
  Jan: '01', Feb: '02', Mar: '03', Apr: '04', May: '05', Jun: '06',
  Jul: '07', Aug: '08', Sep: '09', Oct: '10', Nov: '11', Dec: '12',
};

const MATERIAL_PURPOSE_RE = /Financial Results|Buyback|Bonus|Split|Merger|Demerger|Fund Raising|Dividend/i;

/** Converts `16-Jan-2025` to `2025-01-16`, or `null` when unrecognized. */
export function parseNseDmyDate(raw: unknown): string | null {
  const m = String(raw || '').trim().match(/^(\d{2})-([A-Za-z]{3})-(\d{4})$/);
  if (!m) return null;
  const mon = MONTHS[m[2].slice(0, 1).toUpperCase() + m[2].slice(1, 3).toLowerCase()];
  return mon ? `${m[3]}-${mon}-${m[1]}` : null;
}

/** Formats `YYYY-MM-DD` as `DD-MM-YYYY` for NSE's query parameters. */
export function toNseQueryDate(ymd: string): string {
  return `${ymd.slice(8, 10)}-${ymd.slice(5, 7)}-${ymd.slice(0, 4)}`;
}

/** Adds `days` calendar days to a `YYYY-MM-DD` string. */
export function addCalendarDays(ymd: string, days: number): string {
  const ms = Date.parse(`${ymd}T12:00:00+05:30`) + days * DAY_MS;
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Parses NSE `fo_secban.csv` into an uppercase symbol set. */
export function parseFoBanCsv(csv: string): Set<string> {
  if (typeof csv !== 'string' || !csv.trim()) throw new Error('empty NSE F&O ban CSV');
  const lines = csv.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.some((l) => /Securities in Ban/i.test(l))) {
    throw new Error('unexpected NSE F&O ban CSV header');
  }
  const out = new Set<string>();
  for (const line of lines) {
    const m = line.match(/^\d+\s*,\s*([A-Za-z0-9&-]+)$/);
    if (m) out.add(m[1].toUpperCase());
  }
  return out;
}

/** Extracts material events (`Financial Results`, `Buyback`, `Split`, etc.) from NSE's `event-calendar` payload. */
export function parseEventCalendar(rows: unknown): NseEventItem[] {
  if (!Array.isArray(rows)) throw new Error('unexpected NSE event-calendar response');
  const out: NseEventItem[] = [];
  for (const r of rows as any[]) {
    const symbol = String(r?.symbol || '').trim().toUpperCase();
    const purpose = String(r?.purpose || '').trim();
    const date = parseNseDmyDate(r?.date);
    if (!symbol || !date || !MATERIAL_PURPOSE_RE.test(purpose)) continue;
    out.push({ symbol, date, purpose });
  }
  return out;
}

/** Extracts corporate action ex-dates (dividends/splits/bonuses) from NSE's `corporates-corporateActions` payload. */
export function parseCorporateActions(rows: unknown): NseEventItem[] {
  if (!Array.isArray(rows)) throw new Error('unexpected NSE corporate-actions response');
  const out: NseEventItem[] = [];
  for (const r of rows as any[]) {
    const symbol = String(r?.symbol || '').trim().toUpperCase();
    const date = parseNseDmyDate(r?.exDate);
    const subject = String(r?.subject || 'Corporate Action').trim();
    if (!symbol || !date) continue;
    out.push({ symbol, date, purpose: subject });
  }
  return out;
}

function mergeEvents(items: NseEventItem[]): {
  eventsBySymbol: Map<string, string[]>;
  itemsBySymbol: Map<string, NseEventItem[]>;
} {
  const datesBySym = new Map<string, Set<string>>();
  const itemsBySymbol = new Map<string, NseEventItem[]>();
  for (const item of items) {
    if (!datesBySym.has(item.symbol)) datesBySym.set(item.symbol, new Set());
    datesBySym.get(item.symbol)!.add(item.date);
    if (!itemsBySymbol.has(item.symbol)) itemsBySymbol.set(item.symbol, []);
    itemsBySymbol.get(item.symbol)!.push(item);
  }
  const eventsBySymbol = new Map<string, string[]>();
  for (const [sym, set] of datesBySym) {
    eventsBySymbol.set(sym, [...set].sort());
  }
  return { eventsBySymbol, itemsBySymbol };
}

/**
 * Calendar days from `day` (`YYYY-MM-DD`) to the nearest scheduled event on `symbol`
 * (including `-1` for the day immediately following an event). Returns `null` when none is scheduled.
 */
export function daysToNextEvent(cal: NseEventCalendar | null | undefined, symbol: string, day: string): number | null {
  if (!cal) return null;
  const dates = cal.eventsBySymbol.get(symbol.toUpperCase());
  if (!dates || dates.length === 0) return null;
  const curMs = Date.parse(`${day}T12:00:00+05:30`);
  for (const d of dates) {
    const diff = Math.round((Date.parse(`${d}T12:00:00+05:30`) - curMs) / DAY_MS);
    if (diff >= -1) return diff;
  }
  return null;
}

/** True when `symbol` is in F&O Ban or has a scheduled event within `[-1, preDays]` calendar days. */
export function isSymbolBlockedByEventOrBan(
  cal: NseEventCalendar | null | undefined,
  symbol: string,
  day: string,
  preDays = 12,
): { blocked: boolean; reason?: string } {
  if (!cal) return { blocked: false };
  const sym = symbol.toUpperCase();
  if (cal.banSymbols.has(sym)) {
    return { blocked: true, reason: `${sym} is in NSE F&O Ban` };
  }
  const d = daysToNextEvent(cal, sym, day);
  if (d !== null && d >= -1 && d <= preDays) {
    const nextItem = cal.itemsBySymbol.get(sym)?.find((x) => {
      const diff = Math.round((Date.parse(`${x.date}T12:00:00+05:30`) - Date.parse(`${day}T12:00:00+05:30`)) / DAY_MS);
      return diff === d;
    });
    return {
      blocked: true,
      reason: `${sym} has ${nextItem?.purpose || 'NSE event'} in ${d}d (${nextItem?.date || ''})`.trim(),
    };
  }
  return { blocked: false };
}

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

async function fetchNseJson(url: string, referer: string) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/json', Referer: referer },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`NSE HTTP ${res.status} for ${url}`);
  return res.json();
}

const defaultFetcher: NseEventsFetcher = {
  fetchEvents: (fromDmy, toDmy) =>
    fetchNseJson(
      `https://www.nseindia.com/api/event-calendar?index=equities&from_date=${fromDmy}&to_date=${toDmy}`,
      'https://www.nseindia.com/companies-listing/corporate-filings-event-calendar',
    ),
  fetchActions: (fromDmy, toDmy) =>
    fetchNseJson(
      `https://www.nseindia.com/api/corporates-corporateActions?index=equities&from_date=${fromDmy}&to_date=${toDmy}`,
      'https://www.nseindia.com/companies-listing/corporate-filings-actions',
    ),
  fetchFoBanCsv: async () => {
    const res = await fetch('https://nsearchives.nseindia.com/content/fo/fo_secban.csv', {
      headers: { 'User-Agent': UA, Referer: 'https://www.nseindia.com/' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`NSE fo_secban HTTP ${res.status}`);
    return res.text();
  },
};

let cache: NseEventCalendar | null = null;
let inflight: Promise<NseEventCalendar | null> | null = null;
let failedAt = 0;
let lastError = '';

/**
 * Loads today's NSE F&O ban list and upcoming corporate events (`[day - 2, day + 45]`).
 * Cached per IST day; failed fetches retry at most once per minute.
 */
export function getNseEventCalendar(
  day: string,
  fetcher: NseEventsFetcher = defaultFetcher,
  now = Date.now(),
): Promise<NseEventCalendar | null> {
  if (cache?.day === day) return Promise.resolve(cache);
  if (inflight) return inflight;
  if (now - failedAt < RETRY_MS) return Promise.resolve(null);

  const fromDmy = toNseQueryDate(addCalendarDays(day, -2));
  const toDmy = toNseQueryDate(addCalendarDays(day, 45));

  inflight = (async () => {
    try {
      const [evRaw, actRaw, banCsv] = await Promise.all([
        fetcher.fetchEvents(fromDmy, toDmy),
        fetcher.fetchActions(fromDmy, toDmy),
        fetcher.fetchFoBanCsv(),
      ]);
      const merged = mergeEvents([...parseEventCalendar(evRaw), ...parseCorporateActions(actRaw)]);
      cache = {
        day,
        banSymbols: parseFoBanCsv(banCsv),
        ...merged,
      };
      return cache;
    } catch (e: any) {
      failedAt = Date.now();
      lastError = String(e?.message || e);
      return null;
    } finally {
      inflight = null;
    }
  })();

  return inflight;
}

export function lastNseEventsError(): string {
  return lastError;
}

/** Tests only. */
export function resetNseEventsCache() {
  cache = null;
  inflight = null;
  failedAt = 0;
  lastError = '';
}
