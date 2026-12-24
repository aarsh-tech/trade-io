import { Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaService } from '../prisma/prisma.service';
import { BrokerClientFactory } from '../brokers/broker-client.factory';
import { getSharedInstruments } from '../brokers/instrument-store';
import { TokenException, toKiteError } from '../brokers/kite-errors';
import { isTradingDay, istParts } from './market-calendar';
import { expiryDate } from './oi-buildup';
import { OiBuildupService } from './oi-buildup.service';
import {
  Candle, MAX_DAILY_AGE_BARS, NEAR_PCT, ObBoard, ObChart, ObRow, ObTimeframe, ObZone, completedOnly,
  detectOrderBlocks, istDate, liveBlocks, rowsFor, sortRows, to15m, toCandles, zonesFor,
} from './order-blocks';

/**
 * Order block board for every F&O stock (rules in order-blocks.ts). Places no orders: the pages open the normal
 * order ticket for the stock.
 *
 * Kite history is shared with the live engines (3 calls/s per api_key, FIFO), so this service:
 *  - fetches 3 stocks at a time (an engine call waits at most ~1 s behind it), never between 09:14 and 09:31
 *    (the Stocks-in-Play entry window), and once per 15 minutes: 08:55 pre-market, then 09:31, 09:46, ... 15:31;
 *  - loads daily candles once a day; between scans, prices and distances come from the OI board's minute quotes.
 * One scan is ~218 history calls (~75 s), ~436 with the daily candles.
 */

interface StockState {
  prevClose: number;
  lastClose: number;
  zones: ObZone[];
  c5: Candle[];
  day: Candle[];
}

const TIMER_MS = 20_000;
const INTRADAY_DEMAND_WINDOW_MS = 20 * 60_000;
const PRE_SCAN_FROM = 8 * 60 + 55;
const QUIET_FROM = 9 * 60 + 14;
const FIRST_INTRADAY = 9 * 60 + 31;
const LAST_SCAN = 15 * 60 + 31;
const LAST_SLOT = Math.floor((LAST_SCAN - FIRST_INTRADAY) / 15);
const BATCH = 3;
const DAYS_5M = 7;
const DAYS_DAILY = 400;
const CHART_CACHE_MS = 3 * 60_000;
const CHART_CACHE_MAX = 40;
const EMPTY_COUNTS = { bullInZone: 0, bearInZone: 0, bullNear: 0, bearNear: 0 };

@Injectable()
export class OrderBlockService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OrderBlockService.name);
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private day = '';
  private status = 'idle';
  private scannedAt = '';
  /** -2 = nothing yet today, -1 = pre-market scan done, 0.. = the 15-minute slot last scanned. */
  private lastSlot = -2;
  private lastError = 0;
  private universe: string[] | null = null;
  private dailyLoaded = false;
  private stocks = new Map<string, StockState>();
  private latest: ObBoard | null = null;
  private lastBoardReadAt = 0;
  private chartCache = new Map<string, { at: number; chart: ObChart }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly factory: BrokerClientFactory,
    private readonly oi: OiBuildupService,
  ) {}

  onModuleInit() {
    try { this.latest = JSON.parse(fs.readFileSync(path.join(this.dir(), 'board-latest.json'), 'utf8')); } catch { /* none yet */ }
    this.timer = setInterval(() => void this.tick(), TIMER_MS);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private dir() {
    return path.join(process.cwd(), 'logs', 'order-blocks');
  }

  getBoard(): ObBoard {
    this.rollDay();
    this.lastBoardReadAt = Date.now();
    if (this.stocks.size === 0) {
      if (this.latest) return { ...this.latest, status: this.status, stale: this.latest.day !== this.day };
      return { day: this.day, status: this.status, scannedAt: '', priceAt: '', stale: false, universe: 0, nearPct: NEAR_PCT, counts: EMPTY_COUNTS, rows: [] };
    }
    return this.board();
  }

  /** Read-only view of pre-loaded 5m/daily histories & F&O universe for sibling scanners (zero extra Kite calls). */
  getStockSnapshots(): ReadonlyMap<string, { prevClose: number; lastClose: number; c5: Candle[]; day: Candle[] }> {
    this.rollDay();
    return this.stocks;
  }

  getUniverse(): string[] {
    this.rollDay();
    return this.universe ? [...this.universe] : [];
  }

  /** Rows at the freshest price: the OI board's minute quote when it is newer than the last candle scan. */
  private board(): ObBoard {
    const oiBoard = this.oi.getBoard();
    const useOi = !oiBoard.stale && oiBoard.day === this.day && oiBoard.updatedAt > this.scannedAt;
    const ltp = new Map<string, number>();
    if (useOi) for (const r of oiBoard.rows) ltp.set(r.symbol, r.ltp);
    const rows: ObRow[] = [];
    for (const [sym, s] of this.stocks) rows.push(...rowsFor(sym, s.zones, ltp.get(sym) ?? s.lastClose, s.prevClose));
    sortRows(rows);
    const n = (side: ObRow['side'], w: ObRow['where']) => rows.filter((r) => r.side === side && r.where === w).length;
    return {
      day: this.day, status: this.status, scannedAt: this.scannedAt, priceAt: useOi ? oiBoard.updatedAt : this.scannedAt,
      stale: false, universe: this.stocks.size, nearPct: NEAR_PCT,
      counts: { bullInZone: n('BULL', 'IN_ZONE'), bearInZone: n('BEAR', 'IN_ZONE'), bullNear: n('BULL', 'NEAR'), bearNear: n('BEAR', 'NEAR') },
      rows,
    };
  }

  /** Candles and unbroken zones for the chart. F&O stocks come from the scan; any other NSE stock is fetched once. */
  async getChart(symbolRaw: string, tfRaw: string): Promise<ObChart> {
    this.rollDay();
    const symbol = String(symbolRaw || '').toUpperCase().trim();
    const tf: ObTimeframe = tfRaw === '5m' || tfRaw === 'day' ? tfRaw : '15m';
    if (!/^[A-Z0-9&-]{1,20}$/.test(symbol)) throw new NotFoundException('Unknown symbol');
    const s = this.stocks.get(symbol);
    const have = tf === 'day' ? (s?.day.length ?? 0) > 0 : (s?.c5.length ?? 0) > 0;
    if (have) return this.chartOf(symbol, tf, s!.c5, s!.day);

    const key = `${symbol}|${tf}`;
    const hit = this.chartCache.get(key);
    if (hit && Date.now() - hit.at < CHART_CACHE_MS) return hit.chart;
    const client = await this.client();
    if (!client) throw new NotFoundException('No connected Zerodha account');
    const now = new Date();
    let c5: Candle[] = [];
    let day: Candle[] = [];
    try {
      if (tf === 'day') day = toCandles(await client.getHistoricalData(symbol, 'NSE', 'day', new Date(now.getTime() - DAYS_DAILY * 86_400_000), now));
      else c5 = completedOnly(toCandles(await client.getHistoricalData(symbol, 'NSE', '5minute', new Date(now.getTime() - DAYS_5M * 86_400_000), now)), 300, Math.floor(now.getTime() / 1000));
    } catch (e: any) {
      throw new NotFoundException(`No candles for ${symbol}: ${e?.message || e}`);
    }
    const chart = this.chartOf(symbol, tf, c5, day);
    if (this.chartCache.size >= CHART_CACHE_MAX) this.chartCache.delete(this.chartCache.keys().next().value as string);
    this.chartCache.set(key, { at: Date.now(), chart });
    return chart;
  }

  private chartOf(symbol: string, tf: ObTimeframe, c5: Candle[], day: Candle[]): ObChart {
    const bars = tf === 'day' ? day : tf === '15m' ? to15m(c5) : c5;
    const last = bars[bars.length - 1]?.c ?? 0;
    const since = tf === 'day' && bars.length > MAX_DAILY_AGE_BARS ? bars[bars.length - MAX_DAILY_AGE_BARS].t : 0;
    // Zones of the shown timeframe only, the nearest 12 on each side of price.
    const live = liveBlocks(detectOrderBlocks(bars), last).filter((o) => o.confirmedAt >= since);
    const zones = [...live.filter((o) => o.side === 'BULL').slice(0, 12), ...live.filter((o) => o.side === 'BEAR').slice(0, 12)].map((o) => ({ ...o, tf }));
    return {
      symbol, tf, zones,
      t: bars.map((b) => b.t), o: bars.map((b) => b.o), h: bars.map((b) => b.h), l: bars.map((b) => b.l), c: bars.map((b) => b.c), v: bars.map((b) => b.v),
    };
  }

  private rollDay() {
    const today = istParts().date;
    if (this.day === today) return;
    this.day = today;
    this.lastSlot = -2;
    this.universe = null;
    this.dailyLoaded = false;
    this.stocks = new Map();
    this.chartCache.clear();
  }

  private async client(): Promise<any | null> {
    const account = await this.prisma.brokerAccount.findFirst({
      where: { isActive: true, accessToken: { not: null } },
      orderBy: { updatedAt: 'desc' },
    });
    return account?.accessToken ? this.factory.createClient(account) : null;
  }

  /** -1 = pre-market baseline (always once daily for InPlayRadar), 0.. = 15m intraday slots (only when UI viewed or env enabled, or once mid-day if empty). */
  private slotFor(minute: number): number | null {
    if (minute >= PRE_SCAN_FROM && minute < QUIET_FROM) return -1;
    if (minute >= FIRST_INTRADAY && minute <= LAST_SCAN + 5) {
      const demandActive =
        process.env.ENABLE_ORDER_BLOCKS_INTRADAY === 'true' ||
        this.stocks.size === 0 ||
        Date.now() - this.lastBoardReadAt < INTRADAY_DEMAND_WINDOW_MS;
      if (!demandActive) return null;
      return Math.min(Math.floor((minute - FIRST_INTRADAY) / 15), LAST_SLOT);
    }
    return null;
  }

  private async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      this.rollDay();
      if (!isTradingDay()) { this.status = 'market closed'; return; }
      const minute = istParts().minute;
      const slot = this.slotFor(minute);
      if (slot === null || slot <= this.lastSlot) {
        if (this.status !== 'scanning') {
          this.status = minute > LAST_SCAN + 5 ? 'session over'
            : this.stocks.size ? 'live'
            : minute < PRE_SCAN_FROM ? 'first scan 08:55' : 'next scan 09:31';
        }
        return;
      }
      const client = await this.client();
      if (!client) { this.status = 'no connected broker account'; return; }
      const kite = client['kite'] || client;
      try {
        await kite.getProfile();
      } catch (e) {
        // One check instead of hundreds of failing history calls before the day's Zerodha login.
        if (toKiteError(e) instanceof TokenException) { this.status = 'waiting for the Zerodha login'; return; }
      }
      this.status = 'scanning';
      const done = await this.scan(client, kite);
      if (done) this.lastSlot = slot;
      this.status = this.stocks.size ? 'live' : 'next scan 09:31';
    } catch (e: any) {
      this.status = 'error';
      if (Date.now() - this.lastError > 10 * 60_000) {
        this.lastError = Date.now();
        this.logger.warn(`Order block scan failed: ${e?.message || e}`);
      }
    } finally {
      this.busy = false;
    }
  }

  /** True when the scan ran to the end (it stops early in the 09:14-09:31 window or on a new day). */
  private async scan(client: any, kite: any): Promise<boolean> {
    const day = this.day;
    if (!this.universe) this.universe = await this.loadUniverse(kite);
    const symbols = this.universe;
    const withDaily = !this.dailyLoaded;
    const started = Date.now();
    const nowDate = new Date();
    const nowSec = Math.floor(nowDate.getTime() / 1000);
    const from5 = new Date(nowDate.getTime() - DAYS_5M * 86_400_000);
    const fromDay = new Date(nowDate.getTime() - DAYS_DAILY * 86_400_000);
    let ok = 0;

    for (let i = 0; i < symbols.length; i += BATCH) {
      const m = istParts().minute;
      if (this.day !== day || (m >= QUIET_FROM && m < FIRST_INTRADAY)) {
        this.logger.log(`Order blocks: scan paused at ${i}/${symbols.length} (09:14-09:31 is left to the engines).`);
        return false;
      }
      await Promise.all(symbols.slice(i, i + BATCH).map(async (sym) => {
        try {
          const prev = this.stocks.get(sym);
          const c5 = completedOnly(toCandles(await client.getHistoricalData(sym, 'NSE', '5minute', from5, nowDate)), 300, nowSec);
          const daily = withDaily || !prev?.day.length
            ? toCandles(await client.getHistoricalData(sym, 'NSE', 'day', fromDay, nowDate)).filter((b) => istDate(b.t) < day)
            : prev.day;
          if (c5.length < 30) return;
          const lastClose = c5[c5.length - 1].c;
          let prevClose = daily[daily.length - 1]?.c ?? 0;
          for (let k = c5.length - 1; k >= 0; k--) if (istDate(c5[k].t) < day) { prevClose = c5[k].c; break; }
          this.stocks.set(sym, { c5, day: daily, lastClose, prevClose, zones: zonesFor(c5, daily, lastClose) });
          ok++;
        } catch { /* this stock waits for the next scan */ }
      }));
    }
    if (this.day !== day) return false;
    if (withDaily && ok > 0) this.dailyLoaded = true;
    this.scannedAt = new Date().toISOString();
    this.logger.log(`Order blocks: scanned ${ok}/${symbols.length} F&O stocks in ${Math.round((Date.now() - started) / 1000)}s${withDaily ? ' (with daily candles)' : ''}.`);
    this.latest = { ...this.board(), status: 'last session' };
    try {
      fs.mkdirSync(this.dir(), { recursive: true });
      fs.writeFileSync(path.join(this.dir(), 'board-latest.json'), JSON.stringify(this.latest));
    } catch { /* optional */ }
    return true;
  }

  /** F&O stocks: underlyings with a live stock-futures contract and an NSE equity row. */
  private async loadUniverse(kite: any): Promise<string[]> {
    const nse = await getSharedInstruments(kite, 'NSE');
    const nfo = await getSharedInstruments(kite, 'NFO');
    const eq = new Set<string>();
    for (const i of nse) if (i.instrument_type === 'EQ' && i.exchange === 'NSE') eq.add(i.tradingsymbol);
    const out = new Set<string>();
    for (const i of nfo) {
      if (i.instrument_type !== 'FUT') continue;
      const name = String(i.name || '').toUpperCase();
      const exp = expiryDate(i.expiry);
      if (eq.has(name) && exp && exp >= this.day) out.add(name);
    }
    return Array.from(out).sort();
  }
}
