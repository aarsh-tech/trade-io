import type { Buildup } from "@/features/oi-buildup/board";

export type RadarSetupKind =
  | "ORB_SHORT"
  | "OI_CONFLUENCE_SHORT"
  | "OI_CONFLUENCE_LONG"
  | "FADE_NEAR_MISS"
  | "FADE_LONG"
  | "FADE_REENTRY"
  | "WATCH";

export interface RadarRow {
  id: string;
  symbol: string;
  setupKind: RadarSetupKind;
  category: "CONFLUENCE" | "MISSED_SETUP";
  side: "BUY" | "SELL";
  ltp: number;
  open: number;
  high: number;
  low: number;
  prevClose: number;
  changePct: number;
  fromOpenPct: number;
  gapPct: number;
  vwap: number;
  vwapDistPct: number;
  rvol: number;
  rvolIsPace: boolean;
  volumePace: number;
  atrPct: number;
  avgValueCr: number;
  range5Pct: number;
  buildup: Buildup | null;
  oiChangePct: number | null;
  oiChange15mPct: number | null;
  lotSize: number;
  triggerTag: string | null;
  stopPct: number;
  stopPrice: number;
  target25Price: number;
  target35Price: number;
  suggestedQtyFor600: number;
  score: number;
  headline: string;
  warnings: string[];
  detectedAt: string;
}

export interface RadarBoard {
  day: string;
  status: string;
  updatedAt: string;
  stale: boolean;
  universe: number;
  counts: {
    confluence: number;
    missed: number;
    orbShort: number;
    oiConfluence: number;
  };
  confluenceRows: RadarRow[];
  missedRows: RadarRow[];
}

export interface ExecuteRadarResult {
  symbol: string;
  side: "BUY" | "SELL";
  qty: number;
  fillPrice: number;
  entryOrderId: string;
  slPrice: number;
  slOrderId: string;
  targetPrice: number | null;
  targetOrderId: string | null;
  actualRiskRs: number;
  leverageText: string;
}
