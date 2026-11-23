import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaService } from '../prisma/prisma.service';
import { BrokerClientFactory } from '../brokers/broker-client.factory';
import { getSharedInstruments } from '../brokers/instrument-store';
import { TokenException, toKiteError } from '../brokers/kite-errors';
import { foBhavUrl, previousTradingDays, unzipSingle } from '../strategy/oi-buildup-signals';
import { isTradingDay, istParts } from './market-calendar';
import {
  Buildup, OiPoint, OiRow, baseLooksWrong, buildRow, countBuildups, expiryDate, parsePrevOi,
} from './oi-buildup';

/**
 * Live futures OI build-up board for every F&O stock (see oi-buildup.ts for the rules). Places no orders:
 * the web and app pages open the normal order ticket for the stock.
 *
 * - 08:45: loads the day's futures contracts from the Kite instrument master and yesterday's total futures OI
 *   from NSE's F&O bhavcopy (retried every 5 minutes until it loads; meanwhile the base is today's first reading).
 * - 09:16-15:30, once a minute: two or three Kite quote calls (cash price + every live futures contract), one row
 *   per stock. 09:19-09:20 are skipped so the Stocks-in-Play 09:20 entry never queues behind this scan.
 * - Every minute's reading is appended to logs/oi-buildup/oi-<day>.jsonl: our own intraday OI history, which Kite
 *   does not keep for expired contracts. The last board is kept in board-latest.json for evenings and weekends.
 */

export type OiBase = 'PREV_DAY' | 'SESSION_START';

export interface OiBoard {
  day: string;
  status: string;
  updatedAt: string;
  /** What the OI change is measured from. */
  base: OiBase | null;
  /** The trading day whose closing OI is the base, when base is PREV_DAY. */
  prevOiDay: string | null;
  /** True when this board is from an earlier session (evening, weekend, before the first scan). */
  stale: boolean;
  /** Some stocks' near-month futures expire today: their OI falls as positions roll or settle. */
  expiryDay: boolean;
  minutesRecorded: number;
  counts: Record<Buildup, number>;
  rows: OiRow[];
}

interface Contract {
  future: string;
  nearExpiry: string;
  lotSize: number;
  /** `NFO:<tradingsymbol>` of every live futures expiry, near month first. */
  keys: string[];
}

const TIMER_MS = 5_000;
const PREP_MINUTE = 8 * 60 + 45;
const FIRST_MINUTE = 9 * 60 + 16;
const LAST_MINUTE = 15 * 60 + 30;
/** The Stocks-in-Play entry minute and the one before it. */
const SKIP_MINUTES = new Set([9 * 60 + 19, 9 * 60 + 20]);
const PREV_OI_RETRY_MS = 5 * 60_000;
const QUOTE_BATCH = 500;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

const hhmm = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

@Injectable()
export class OiBuildupService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OiBuildupService.name);
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private day = '';
  private status = 'idle';
  private updatedAt = '';
  private lastMinute = -1;
  private lastError = 0;

  private contracts: Map<string, Contract> | null = null;
  private contractsLoading = false;
  private prevOi: Map<string, number> | null = null;
  private prevOiDay: string | null = null;
  private prevOiTried = 0;
  private prevOiLoading = false;
  /** Set for the day when yesterday's OI does not line up with Kite's (see baseLooksWrong). */
  private prevOiRejected = false;
  private history = new Map<string, OiPoint[]>();
  private rows: OiRow[] = [];
  /** IST minute of the scan that produced `rows` (-1 = none today). */
  private rowsMinute = -1;
  private latest: OiBoard | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly factory: BrokerClientFactory,
  ) {}

  onModuleInit() {
    this.latest = this.readLatest();
    this.timer = setInterval(() => void this.tick(), TIMER_MS);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  getBoard(): OiBoard {
    this.rollDay();
    if (this.rows.length === 0 && this.latest) {
      return { ...this.latest, status: this.status, stale: this.latest.day !== this.day };
    }
    return this.board();
  }

  /**
   * Today's latest scan for the OI_LIVE strategy: the rows, the IST minute they were read and what the OI change is
   * measured from. Null before today's first scan (never an earlier session's board).
   */
  liveRows(): { day: string; minute: number; base: OiBase; rows: OiRow[] } | null {
    this.rollDay();
    if (this.rows.length === 0 || this.rowsMinute < 0) return null;
    return { day: this.day, minute: this.rowsMinute, base: this.base(), rows: this.rows };
  }

  private board(): OiBoard {
    const base = this.base();
    return {
      day: this.day,
      status: this.status,
      updatedAt: this.updatedAt,
      base: this.rows.length ? base : null,
      prevOiDay: base === 'PREV_DAY' ? this.prevOiDay : null,
      stale: false,
      expiryDay: this.rows.some((r) => r.expiryToday),
      minutesRecorded: Math.max(0, ...Array.from(this.history.values(), (h) => h.length)),
      counts: countBuildups(this.rows),
      rows: this.rows,
    };
  }

  private base(): OiBase {
    return this.prevOi && !this.prevOiRejected ? 'PREV_DAY' : 'SESSION_START';
  }

  private dir() {
    return path.join(process.cwd(), 'logs', 'oi-buildup');
  }

  private rollDay() {
    const today = istParts().date;
    if (this.day === today) return;
    this.day = today;
    this.contracts = null;
    this.prevOi = null;
    this.prevOiDay = null;
    this.prevOiTried = 0;
    this.prevOiRejected = false;
    this.history = new Map();
    this.rows = [];
    this.rowsMinute = -1;
    this.lastMinute = -1;
    this.restoreHistory(today);
  }

  /** After a restart, today's recorded minutes come back so the 15-minute read and the fallback base survive. */
  private restoreHistory(day: string) {
    let text = '';
    try { text = fs.readFileSync(path.join(this.dir(), `oi-${day}.jsonl`), 'utf8'); } catch { return; }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const { m, d } = JSON.parse(line) as { m: number; d: Record<string, [number, number, number, number]> };
        for (const [sym, [ltp, futLtp, oi, volume]] of Object.entries(d)) {
          const h = this.history.get(sym) ?? [];
          h.push({ minute: m, ltp, futLtp, oi, volume });
          this.history.set(sym, h);
        }
        this.lastMinute = Math.max(this.lastMinute, m);
      } catch { /* a torn last line after a crash */ }
    }
    if (this.history.size) this.logger.log(`OI build-up: restored ${this.history.size} stocks' readings for ${day}.`);
  }

  private async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      this.rollDay();
      const now = istParts();
      if (!isTradingDay()) { this.status = 'market closed'; return; }
      if (now.minute < PREP_MINUTE || now.minute > LAST_MINUTE) {
        this.status = now.minute > LAST_MINUTE ? 'session over' : 'opens 09:16';
        return;
      }

      if (!this.prevOi && !this.prevOiLoading && Date.now() - this.prevOiTried > PREV_OI_RETRY_MS) void this.loadPrevOi();

      const account = await this.prisma.brokerAccount.findFirst({
        where: { isActive: true, accessToken: { not: null } },
        orderBy: { updatedAt: 'desc' },
      });
      if (!account?.accessToken) { this.status = 'no connected broker account'; return; }
      const client: any = this.factory.createClient(account);
      const kite = client['kite'] || client;

      if (!this.contracts) {
        if (!this.contractsLoading) void this.loadContracts(kite);
        this.status = 'loading futures contracts';
        return;
      }
      if (now.minute < FIRST_MINUTE) { this.status = 'opens 09:16'; return; }
      if (now.minute === this.lastMinute || SKIP_MINUTES.has(now.minute)) return;
      this.lastMinute = now.minute;
      await this.scan(kite, now.minute);
      this.status = now.minute >= LAST_MINUTE ? 'session over' : 'live';
    } catch (e: any) {
      const err = toKiteError(e);
      this.status = err instanceof TokenException ? 'waiting for the Zerodha login' : 'error';
      if (Date.now() - this.lastError > 10 * 60_000) {
        this.lastError = Date.now();
        this.logger.warn(`OI build-up scan failed: ${e?.message || e}`);
      }
    } finally {
      this.busy = false;
    }
  }

  private async scan(kite: any, minute: number) {
    const contracts = this.contracts!;
    const keys: string[] = [];
    for (const [sym, c] of contracts) keys.push(`NSE:${sym}`, ...c.keys);
    const quotes: Record<string, any> = {};
    for (let i = 0; i < keys.length; i += QUOTE_BATCH) {
      Object.assign(quotes, await kite.getQuote(keys.slice(i, i + QUOTE_BATCH)));
    }

    const record: Record<string, [number, number, number, number]> = {};
    const readings: Array<{ sym: string; c: Contract; q: any; futLtp: number; oi: number }> = [];
    for (const [sym, c] of contracts) {
      const q = quotes[`NSE:${sym}`];
      const ltp = Number(q?.last_price);
      if (!(ltp > 0)) continue;
      // A missing contract would understate the total and read as unwinding, so the stock waits for the next minute.
      const futs = c.keys.map((k) => quotes[k]);
      if (futs.some((f) => f == null || !Number.isFinite(Number(f.oi)))) continue;
      const oi = futs.reduce((a, f) => a + Number(f.oi), 0);
      if (!(oi > 0)) continue;
      const futLtp = Number(futs[0].last_price) || 0;
      readings.push({ sym, c, q, futLtp, oi });
      record[sym] = [ltp, futLtp, oi, Number(q.volume) || 0];
    }
    if (readings.length === 0) return;

    if (this.prevOi && !this.prevOiRejected && baseLooksWrong(readings.map((r) => ({ oi: r.oi, base: this.prevOi!.get(r.sym) ?? 0 })))) {
      this.prevOiRejected = true;
      this.logger.warn(`OI build-up: yesterday's NSE OI (${this.prevOiDay}) does not match Kite's units; measuring from today's first reading instead.`);
    }
    const usePrev = this.prevOi && !this.prevOiRejected;

    const rows: OiRow[] = [];
    for (const { sym, c, q, futLtp, oi } of readings) {
      const h = this.history.get(sym) ?? [];
      const baseOi = usePrev ? this.prevOi!.get(sym) ?? null : h[0]?.oi ?? oi;
      rows.push(buildRow({
        symbol: sym, future: c.future, nearExpiry: c.nearExpiry, lotSize: c.lotSize, today: this.day, minute,
        quote: {
          ltp: Number(q.last_price), prevClose: Number(q.ohlc?.close) || 0, high: Number(q.ohlc?.high) || 0,
          low: Number(q.ohlc?.low) || 0, vwap: Number(q.average_price) || 0, volume: Number(q.volume) || 0, futLtp, oi,
          lowerCircuit: Number(q.lower_circuit_limit) || 0, upperCircuit: Number(q.upper_circuit_limit) || 0,
        },
        baseOi,
        history: h,
      }));
      h.push({ minute, ltp: Number(q.last_price), futLtp, oi, volume: Number(q.volume) || 0 });
      this.history.set(sym, h);
    }
    rows.sort((a, b) => Math.abs(b.oiChgPct ?? 0) - Math.abs(a.oiChgPct ?? 0));
    this.rows = rows;
    this.rowsMinute = minute;
    this.updatedAt = new Date().toISOString();
    this.persist(minute, record);
  }

  private persist(minute: number, record: Record<string, [number, number, number, number]>) {
    try {
      fs.mkdirSync(this.dir(), { recursive: true });
      fs.appendFileSync(path.join(this.dir(), `oi-${this.day}.jsonl`), JSON.stringify({ m: minute, t: hhmm(minute), d: record }) + '\n');
      this.latest = { ...this.board(), status: 'last session' };
      fs.writeFileSync(path.join(this.dir(), 'board-latest.json'), JSON.stringify(this.latest));
    } catch (e: any) {
      this.logger.warn(`OI build-up: could not save the minute: ${e?.message || e}`);
    }
  }

  private readLatest(): OiBoard | null {
    try { return JSON.parse(fs.readFileSync(path.join(this.dir(), 'board-latest.json'), 'utf8')); } catch { return null; }
  }

  /** Today's F&O stocks: every live stock-futures contract per underlying, nearest expiry first. */
  private async loadContracts(kite: any) {
    this.contractsLoading = true;
    const day = this.day;
    try {
      const nse = await getSharedInstruments(kite, 'NSE');
      const nfo = await getSharedInstruments(kite, 'NFO');
      const eq = new Set<string>();
      for (const i of nse) if (i.instrument_type === 'EQ' && i.exchange === 'NSE') eq.add(i.tradingsymbol);
      const byName = new Map<string, Array<{ ts: string; exp: string; lot: number }>>();
      for (const i of nfo) {
        if (i.instrument_type !== 'FUT') continue;
        const name = String(i.name || '').toUpperCase();
        if (!eq.has(name)) continue; // index futures (NIFTY, BANKNIFTY, ...) have no NSE equity row
        const exp = expiryDate(i.expiry);
        if (!exp || exp < day) continue;
        const list = byName.get(name) ?? [];
        list.push({ ts: i.tradingsymbol, exp, lot: Number(i.lot_size) || 1 });
        byName.set(name, list);
      }
      const out = new Map<string, Contract>();
      for (const [name, list] of byName) {
        list.sort((a, b) => a.exp.localeCompare(b.exp));
        out.set(name, { future: list[0].ts, nearExpiry: list[0].exp, lotSize: list[0].lot, keys: list.map((l) => `NFO:${l.ts}`) });
      }
      if (out.size > 0 && this.day === day) {
        this.contracts = out;
        this.logger.log(`OI build-up: ${out.size} F&O stocks, ${Array.from(out.values()).reduce((a, c) => a + c.keys.length, 0)} futures contracts.`);
      }
    } catch (e: any) {
      if (Date.now() - this.lastError > 10 * 60_000) {
        this.lastError = Date.now();
        this.logger.warn(`OI build-up: could not load futures contracts: ${e?.message || e}`);
      }
    } finally {
      this.contractsLoading = false;
    }
  }

  /** Yesterday's closing futures OI from NSE (cached per day). Never falls back to an older day. */
  private async loadPrevOi() {
    this.prevOiLoading = true;
    this.prevOiTried = Date.now();
    const day = this.day;
    const [t] = previousTradingDays(day, 1);
    const file = path.join(this.dir(), `prev-oi-${day}.json`);
    try {
      if (!t) throw new Error('no previous trading day in the calendar');
      let map: Map<string, number> | null = null;
      try {
        const cached = JSON.parse(fs.readFileSync(file, 'utf8')) as { day: string; oi: Record<string, number> };
        if (cached.day === t && Object.keys(cached.oi).length > 0) map = new Map(Object.entries(cached.oi));
      } catch { /* download it */ }
      if (!map) {
        const res = await axios.get(foBhavUrl(t), {
          responseType: 'arraybuffer', timeout: 30_000, headers: { 'User-Agent': UA, Accept: '*/*' }, validateStatus: (s) => s === 200,
        });
        map = parsePrevOi(unzipSingle(Buffer.from(res.data)).toString('utf8'), day);
        if (map.size === 0) throw new Error('no stock futures in the file');
        try {
          fs.mkdirSync(this.dir(), { recursive: true });
          fs.writeFileSync(file, JSON.stringify({ day: t, oi: Object.fromEntries(map) }));
        } catch { /* cache is optional */ }
      }
      if (this.day === day) {
        this.prevOi = map;
        this.prevOiDay = t;
        this.logger.log(`OI build-up: yesterday's (${t}) futures OI loaded for ${map.size} stocks.`);
      }
    } catch (e: any) {
      this.logger.warn(`OI build-up: NSE F&O bhavcopy for ${t ?? '?'} not available yet (${e?.message || e}); retrying in 5 min.`);
    } finally {
      this.prevOiLoading = false;
    }
  }
}
