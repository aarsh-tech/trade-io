/** GET /market/order-blocks and /market/order-blocks/chart/:symbol (rules: apps/auth-service/src/market/order-blocks.ts). */

export type ObTimeframe = "5m" | "15m" | "day";
export type ObSide = "BULL" | "BEAR";
export type ObWhere = "IN_ZONE" | "NEAR" | "PIERCED";

export interface ObRow {
  symbol: string;
  ltp: number;
  changePct: number;
  tf: ObTimeframe;
  side: ObSide;
  state: "FRESH" | "TESTED";
  top: number;
  bottom: number;
  distancePct: number;
  where: ObWhere;
  touches: number;
  formedAt: number;
  confirmedAt: number;
  hasFvg: boolean;
  displacementAtr: number;
  stopRef: number;
  riskPct: number;
}

export interface ObBoard {
  day: string;
  status: string;
  scannedAt: string;
  priceAt: string;
  stale: boolean;
  universe: number;
  nearPct: number;
  counts: { bullInZone: number; bearInZone: number; bullNear: number; bearNear: number };
  rows: ObRow[];
}

export interface ObZone {
  side: ObSide;
  tf: ObTimeframe;
  formedAt: number;
  confirmedAt: number;
  top: number;
  bottom: number;
  state: "FRESH" | "TESTED" | "BROKEN";
  touches: number;
  hasFvg: boolean;
  displacementAtr: number;
}

export interface ObChartData {
  symbol: string;
  tf: ObTimeframe;
  t: number[];
  o: number[];
  h: number[];
  l: number[];
  c: number[];
  v: number[];
  zones: ObZone[];
}

export const TF_LABEL: Record<ObTimeframe, string> = { "5m": "5 min", "15m": "15 min", day: "Daily" };
export const WHERE_LABEL: Record<ObWhere, string> = { IN_ZONE: "In zone", NEAR: "Near", PIERCED: "Through" };

export type SideFilter = ObSide | "ALL";
export type TfFilter = ObTimeframe | "ALL";
export type WhereFilter = "ALL" | "IN_ZONE" | "NEAR";

export function selectObRows(rows: ObRow[], f: { side: SideFilter; tf: TfFilter; where: WhereFilter; freshOnly: boolean; query: string }): ObRow[] {
  const q = f.query.trim().toUpperCase();
  return rows.filter((r) =>
    (f.side === "ALL" || r.side === f.side)
    && (f.tf === "ALL" || r.tf === f.tf)
    && (f.where === "ALL" || (f.where === "IN_ZONE" ? r.where !== "NEAR" : r.where === "NEAR"))
    && (!f.freshOnly || r.state === "FRESH")
    && (!q || r.symbol.includes(q)));
}

/** Seconds since epoch → "20 Nov 14:35" (IST); daily zones show the date only. */
export function zoneTime(sec: number, tf: ObTimeframe): string {
  const d = new Date(sec * 1000);
  const date = d.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
  if (tf === "day") return date;
  const time = d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });
  return `${date} ${time}`;
}

/** lightweight-charts shows UTC: shifting by IST's offset makes the axis read Indian time (daily bars land on their date). */
export const IST_SHIFT = 19_800;
