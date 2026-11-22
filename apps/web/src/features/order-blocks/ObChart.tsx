"use client";

// Loaded with next/dynamic from the Order Blocks page, so lightweight-charts stays out of the first load.
import { useEffect, useRef, useState } from "react";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  createChart,
  type IChartApi,
  type IPrimitivePaneRenderer,
  type IPrimitivePaneView,
  type ISeriesApi,
  type ISeriesPrimitive,
  type SeriesAttachedParameter,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { IST_SHIFT, type ObChartData, type ObZone } from "./board";

let colorCtx: CanvasRenderingContext2D | null = null;
/** CSS token (HSL triplet) → a colour string the canvas understands. */
function tokenColor(token: string, alpha?: number): string {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(`--${token}`).trim();
  colorCtx ??= document.createElement("canvas").getContext("2d");
  if (!colorCtx || !raw) return "#888888";
  colorCtx.fillStyle = "#888888";
  colorCtx.fillStyle = alpha === undefined ? `hsl(${raw})` : `hsl(${raw} / ${alpha})`;
  return String(colorCtx.fillStyle);
}

interface ZoneColors { bullFill: string; bullFresh: string; bullLine: string; bearFill: string; bearFresh: string; bearLine: string; text: string }

interface Scope {
  context: CanvasRenderingContext2D;
  horizontalPixelRatio: number;
  verticalPixelRatio: number;
  bitmapSize: { width: number; height: number };
}

/** Draws each order block as a shaded box from its candle to the right edge, behind the candles. */
class ZonesPrimitive implements ISeriesPrimitive<Time> {
  private chart: IChartApi | null = null;
  private series: ISeriesApi<"Candlestick"> | null = null;
  private requestUpdate: (() => void) | null = null;
  private zones: ObZone[] = [];
  private colors: ZoneColors | null = null;
  private readonly view: IPrimitivePaneView;

  constructor() {
    const renderer: IPrimitivePaneRenderer = {
      draw: (target) => {
        (target as unknown as { useBitmapCoordinateSpace: (cb: (s: Scope) => void) => void }).useBitmapCoordinateSpace((s) => this.paint(s));
      },
    };
    this.view = { zOrder: () => "bottom", renderer: () => renderer };
  }

  attached(p: SeriesAttachedParameter<Time>) {
    this.chart = p.chart as IChartApi;
    this.series = p.series as ISeriesApi<"Candlestick">;
    this.requestUpdate = p.requestUpdate;
  }

  detached() {
    this.chart = null;
    this.series = null;
    this.requestUpdate = null;
  }

  paneViews() {
    return [this.view];
  }

  set(zones: ObZone[], colors: ZoneColors) {
    this.zones = zones;
    this.colors = colors;
    this.requestUpdate?.();
  }

  private paint({ context: ctx, horizontalPixelRatio: hr, verticalPixelRatio: vr, bitmapSize }: Scope) {
    const chart = this.chart, series = this.series, colors = this.colors;
    if (!chart || !series || !colors) return;
    const ts = chart.timeScale();
    ctx.save();
    ctx.font = `${Math.round(10 * vr)}px sans-serif`;
    for (const z of this.zones) {
      const yTop = series.priceToCoordinate(z.top);
      const yBottom = series.priceToCoordinate(z.bottom);
      if (yTop === null || yBottom === null) continue;
      const x = ts.timeToCoordinate((z.formedAt + IST_SHIFT) as UTCTimestamp);
      const x1 = Math.max(0, Math.round((x ?? 0) * hr));
      const y1 = Math.round(Math.min(yTop, yBottom) * vr);
      const h = Math.max(1, Math.round(Math.abs(yBottom - yTop) * vr));
      const bull = z.side === "BULL";
      ctx.fillStyle = z.state === "FRESH" ? (bull ? colors.bullFresh : colors.bearFresh) : (bull ? colors.bullFill : colors.bearFill);
      ctx.fillRect(x1, y1, bitmapSize.width - x1, h);
      ctx.fillStyle = bull ? colors.bullLine : colors.bearLine;
      ctx.fillRect(x1, y1, bitmapSize.width - x1, Math.max(1, Math.round(vr)));
      ctx.fillRect(x1, y1 + h - Math.max(1, Math.round(vr)), bitmapSize.width - x1, Math.max(1, Math.round(vr)));
      ctx.fillStyle = colors.text;
      const label = `${bull ? "Bull" : "Bear"} OB · ${z.state === "FRESH" ? "fresh" : `tested ${z.touches}x`}${z.hasFvg ? " · FVG" : ""}`;
      ctx.fillText(label, x1 + 4 * hr, bull ? y1 + h - 3 * vr : y1 + 11 * vr);
    }
    ctx.restore();
  }
}

const VISIBLE: Record<ObChartData["tf"], number> = { "5m": 150, "15m": 120, day: 160 };

export default function ObChart({ data }: { data: ObChartData }) {
  const el = useRef<HTMLDivElement>(null);
  const h = useRef<{ chart: IChartApi; candles: ISeriesApi<"Candlestick">; volume: ISeriesApi<"Histogram">; zones: ZonesPrimitive } | null>(null);

  // Repaint when <html>'s theme class changes (next-themes swaps it after React effects run).
  const [theme, setTheme] = useState(0);
  useEffect(() => {
    const obs = new MutationObserver(() => setTheme((n) => n + 1));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    if (!el.current) return;
    const chart = createChart(el.current, {
      autoSize: true,
      crosshair: { mode: CrosshairMode.Normal },
      timeScale: { rightOffset: 6, minBarSpacing: 1.5, timeVisible: true, secondsVisible: false },
      rightPriceScale: { scaleMargins: { top: 0.08, bottom: 0.05 } },
    });
    const candles = chart.addSeries(CandlestickSeries, { borderVisible: false });
    const volume = chart.addSeries(HistogramSeries, { priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false }, 1);
    chart.panes()[0]?.setStretchFactor(4);
    chart.panes()[1]?.setStretchFactor(1);
    const zones = new ZonesPrimitive();
    candles.attachPrimitive(zones);
    h.current = { chart, candles, volume, zones };
    return () => {
      h.current = null;
      chart.remove();
    };
  }, []);

  useEffect(() => {
    const x = h.current;
    if (!x) return;
    const border = tokenColor("border");
    x.chart.applyOptions({
      layout: {
        background: { type: ColorType.Solid, color: tokenColor("card") },
        textColor: tokenColor("muted-foreground"),
        fontSize: 11,
        fontFamily: getComputedStyle(document.body).fontFamily,
        panes: { separatorColor: border, separatorHoverColor: tokenColor("muted", 0.6) },
      },
      grid: { vertLines: { color: tokenColor("line-subtle", 0.6) }, horzLines: { color: tokenColor("line-subtle", 0.6) } },
      rightPriceScale: { borderColor: border },
      timeScale: { borderColor: border },
      crosshair: {
        vertLine: { color: tokenColor("muted-foreground", 0.5), labelBackgroundColor: tokenColor("foreground") },
        horzLine: { color: tokenColor("muted-foreground", 0.5), labelBackgroundColor: tokenColor("foreground") },
      },
    });
    const up = tokenColor("profit");
    const down = tokenColor("loss");
    x.candles.applyOptions({ upColor: up, downColor: down, wickUpColor: up, wickDownColor: down });
  }, [theme]);

  useEffect(() => {
    const x = h.current;
    if (!x) return;
    const time = (i: number) => (data.t[i] + IST_SHIFT) as UTCTimestamp;
    x.candles.setData(data.t.map((_, i) => ({ time: time(i), open: data.o[i], high: data.h[i], low: data.l[i], close: data.c[i] })));
    const upVol = tokenColor("profit", 0.4);
    const downVol = tokenColor("loss", 0.4);
    x.volume.setData(data.t.map((_, i) => ({ time: time(i), value: data.v[i], color: data.c[i] >= data.o[i] ? upVol : downVol })));
    x.zones.set(data.zones, {
      bullFill: tokenColor("profit", 0.08),
      bullFresh: tokenColor("profit", 0.18),
      bullLine: tokenColor("profit", 0.7),
      bearFill: tokenColor("loss", 0.08),
      bearFresh: tokenColor("loss", 0.18),
      bearLine: tokenColor("loss", 0.7),
      text: tokenColor("muted-foreground"),
    });
  }, [data, theme]);

  // Jump to the latest bars when the stock or timeframe changes (not on every refresh).
  useEffect(() => {
    const x = h.current;
    if (!x || !data.t.length) return;
    const n = data.t.length;
    x.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - VISIBLE[data.tf]), to: n + 6 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.symbol, data.tf]);

  return <div ref={el} className="h-full w-full" />;
}
