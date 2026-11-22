/** GET /market/oi-buildup (apps/auth-service/src/market/oi-buildup.ts is the source of truth for the rules). */

export type Buildup = "LONG_BUILDUP" | "SHORT_BUILDUP" | "SHORT_COVERING" | "LONG_UNWINDING" | "NEUTRAL";

export interface OiRow {
  symbol: string;
  future: string;
  nearExpiry: string;
  lotSize: number;
  ltp: number;
  prevClose: number;
  changePct: number;
  futLtp: number;
  dayHigh: number;
  dayLow: number;
  vwap: number;
  volume: number;
  oi: number;
  baseOi: number;
  oiChg: number;
  oiChgPct: number | null;
  buildup: Buildup;
  priceChg15mPct: number | null;
  oiChg15mPct: number | null;
  buildup15m: Buildup;
  expiryToday: boolean;
}

export interface OiBoard {
  day: string;
  status: string;
  updatedAt: string;
  base: "PREV_DAY" | "SESSION_START" | null;
  prevOiDay: string | null;
  stale: boolean;
  expiryDay: boolean;
  minutesRecorded: number;
  counts: Record<Buildup, number>;
  rows: OiRow[];
}

export const BUILDUP_ORDER: Buildup[] = ["LONG_BUILDUP", "SHORT_BUILDUP", "SHORT_COVERING", "LONG_UNWINDING", "NEUTRAL"];

export const BUILDUP_META: Record<Buildup, { label: string; hint: string; bullish: boolean | null }> = {
  LONG_BUILDUP: { label: "Long build-up", hint: "Price up, OI up: new longs", bullish: true },
  SHORT_BUILDUP: { label: "Short build-up", hint: "Price down, OI up: new shorts", bullish: false },
  SHORT_COVERING: { label: "Short covering", hint: "Price up, OI down: shorts exiting", bullish: true },
  LONG_UNWINDING: { label: "Long unwinding", hint: "Price down, OI down: longs exiting", bullish: false },
  NEUTRAL: { label: "Neutral", hint: "Price or OI barely moved", bullish: null },
};

export type BoardWindow = "DAY" | "15M";
export type BoardSort = "OI" | "PRICE" | "OI15" | "PRICE15" | "SYMBOL";
export type BuildupFilter = Buildup | "ALL";

const abs = (n: number | null) => (n == null ? -1 : Math.abs(n));

export function buildupOf(row: OiRow, window: BoardWindow): Buildup {
  return window === "DAY" ? row.buildup : row.buildup15m;
}

export function countFor(rows: OiRow[], window: BoardWindow): Record<Buildup, number> {
  const out: Record<Buildup, number> = { LONG_BUILDUP: 0, SHORT_BUILDUP: 0, SHORT_COVERING: 0, LONG_UNWINDING: 0, NEUTRAL: 0 };
  for (const r of rows) out[buildupOf(r, window)]++;
  return out;
}

/** Filter by build-up and search text, then sort (largest absolute move first). */
export function selectRows(rows: OiRow[], o: { window: BoardWindow; filter: BuildupFilter; query: string; sort: BoardSort }): OiRow[] {
  const q = o.query.trim().toUpperCase();
  const out = rows.filter((r) => (o.filter === "ALL" || buildupOf(r, o.window) === o.filter) && (!q || r.symbol.includes(q)));
  const key: Record<Exclude<BoardSort, "SYMBOL">, (r: OiRow) => number> = {
    OI: (r) => abs(r.oiChgPct),
    PRICE: (r) => Math.abs(r.changePct),
    OI15: (r) => abs(r.oiChg15mPct),
    PRICE15: (r) => abs(r.priceChg15mPct),
  };
  if (o.sort === "SYMBOL") return out.sort((a, b) => a.symbol.localeCompare(b.symbol));
  const k = key[o.sort];
  return out.sort((a, b) => k(b) - k(a));
}

/** "OI vs 20 Nov close" / "OI vs today's first reading (09:16)". */
export function baseLabel(board: Pick<OiBoard, "base" | "prevOiDay">): string {
  if (board.base === "PREV_DAY" && board.prevOiDay) {
    const d = new Date(`${board.prevOiDay}T12:00:00+05:30`);
    return `OI change vs ${d.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" })} close`;
  }
  if (board.base === "SESSION_START") return "OI change vs today's first reading (yesterday's NSE file not loaded)";
  return "";
}

/** Futures OI in lakh shares, e.g. 65.55L (signed: +1.20L / -0.85L). */
export function formatOi(shares: number, signed = false): string {
  if (!Number.isFinite(shares)) return "—";
  const l = shares / 1e5;
  const body = Math.abs(l) >= 100 ? l.toFixed(0) : l.toFixed(2);
  return `${signed && l > 0 ? "+" : ""}${body}L`;
}
