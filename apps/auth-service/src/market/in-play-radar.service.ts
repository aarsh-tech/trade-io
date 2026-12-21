import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import { BrokerClientFactory } from '../brokers/broker-client.factory';
import { TokenException, toKiteError } from '../brokers/kite-errors';
import { OrderGateway } from '../order-gateway/order-gateway.service';
import { PrismaService } from '../prisma/prisma.service';
import { leverageText, marginInfoFromRow, marginRequest, qtyByCapital } from '../strategy/sip-margin';
import {
  RadarBaseline,
  RadarBoard,
  RadarQuoteSnap,
  RadarRow,
  computeRadarBaseline,
  evaluateRadarStock,
  roundTick,
  stampFirstDetected,
} from './in-play-radar';
import { isTradingDay, istParts } from './market-calendar';
import { OiBuildupService } from './oi-buildup.service';
import { Candle, istDate } from './order-blocks';
import { OrderBlockService } from './order-blocks.service';

export interface ExecuteRadarOrderDto {
  symbol: string;
  side: 'BUY' | 'SELL';
  riskRs: number;
  stopLoss: number;
  targetR?: number;
  brokerAccountId?: string;
}

const TIMER_MS = 10_000;
const QUOTE_BATCH = 400;
const FIRST_SCAN_SEC = 9 * 3600 + 20 * 60 + 8; // 09:20:08 — after 09:20:00 engine entries
const LAST_SCAN_MIN = 15 * 60 + 10;
const EMPTY_COUNTS = { confluence: 0, missed: 0, orbShort: 0, oiConfluence: 0 };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

@Injectable()
export class InPlayRadarService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(InPlayRadarService.name);
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private day = '';
  private status = 'idle';
  private updatedAt = '';
  private lastMinute = -1;
  private lastError = 0;

  private baselines = new Map<string, RadarBaseline>();
  private firstBars = new Map<string, { o: number; h: number; l: number; c: number; v: number }>();
  private todayBars = new Map<string, Candle[]>();
  private curBuckets = new Map<string, { bucketStartSec: number; o: number; h: number; l: number; c: number; startVol: number; lastVol: number }>();
  private firstDetected = new Map<string, string>();
  private latest: RadarBoard | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly factory: BrokerClientFactory,
    private readonly orderGateway: OrderGateway,
    private readonly oiBuildup: OiBuildupService,
    private readonly orderBlocks: OrderBlockService,
  ) {}

  onModuleInit() {
    try {
      this.latest = JSON.parse(fs.readFileSync(path.join(this.dir(), 'board-latest.json'), 'utf8'));
      if (this.latest && this.latest.day === istParts().date) {
        for (const r of [...this.latest.confluenceRows, ...this.latest.missedRows]) {
          if (r.id && r.detectedAt) this.firstDetected.set(r.id, r.detectedAt);
        }
      }
    } catch { /* no prior board yet */ }
    this.timer = setInterval(() => void this.tick(), TIMER_MS);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private dir() {
    return path.join(process.cwd(), 'logs', 'in-play-radar');
  }

  getBoard(): RadarBoard {
    this.rollDay();
    if (this.latest && (this.latest.day === this.day || !isTradingDay() || istParts().minute < 9 * 60 + 20)) {
      return { ...this.latest, status: this.status, stale: this.latest.day !== this.day };
    }
    return this.latest
      ? { ...this.latest, status: this.status, stale: true }
      : { day: this.day, status: this.status, updatedAt: '', stale: false, universe: 0, counts: EMPTY_COUNTS, confluenceRows: [], missedRows: [] };
  }

  private rollDay() {
    const today = istParts().date;
    if (this.day === today) return;
    this.day = today;
    this.lastMinute = -1;
    this.baselines.clear();
    this.firstBars.clear();
    this.todayBars.clear();
    this.curBuckets.clear();
    this.firstDetected.clear();
  }

  private syncBaselinesFromOrderBlocks() {
    const snaps = this.orderBlocks.getStockSnapshots();
    for (const [sym, snap] of snaps) {
      if (this.baselines.has(sym)) continue;
      const base = computeRadarBaseline(snap.c5, snap.day, this.day);
      if (base) this.baselines.set(sym, base);
    }
  }

  private async activeClient(): Promise<any | null> {
    const account = await this.prisma.brokerAccount.findFirst({
      where: { isActive: true, accessToken: { not: null } },
      orderBy: { updatedAt: 'desc' },
    });
    return account?.accessToken ? this.factory.createClient(account) : null;
  }

  private async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      this.rollDay();
      if (!isTradingDay()) {
        this.status = 'market closed';
        return;
      }
      const now = new Date();
      const { minute } = istParts(now);
      const secOfDay = minute * 60 + now.getSeconds();
      if (secOfDay < FIRST_SCAN_SEC) {
        this.status = 'waiting for 09:20 close';
        return;
      }
      if (minute > LAST_SCAN_MIN) {
        this.status = 'session over';
        return;
      }
      if (minute === this.lastMinute) return;

      this.syncBaselinesFromOrderBlocks();
      if (this.baselines.size === 0) {
        this.status = 'waiting for baselines';
        return;
      }

      const client = await this.activeClient();
      if (!client) {
        this.status = 'no connected broker account';
        return;
      }
      const kite = client['kite'] || client;
      const keys = Array.from(this.baselines.keys()).map((s) => `NSE:${s}`);
      const quotes: Record<string, any> = {};
      for (let i = 0; i < keys.length; i += QUOTE_BATCH) {
        Object.assign(quotes, await kite.getQuote(keys.slice(i, i + QUOTE_BATCH)));
      }

      this.lastMinute = minute;
      const nowSec = Math.floor(now.getTime() / 1000);
      const oiBoard = this.oiBuildup.getBoard();
      const oiMap = new Map(oiBoard.rows.map((r) => [r.symbol, r]));
      const bucketSec = Math.floor(nowSec / 300) * 300;
      const firstOpenMin = 9 * 60 + 20;

      const confluenceRows: RadarRow[] = [];
      const missedRows: RadarRow[] = [];

      for (const [sym, base] of this.baselines) {
        const q = quotes[`NSE:${sym}`];
        if (!q || !(Number(q.last_price) > 0)) continue;
        const ltp = Number(q.last_price);
        const open = Number(q.ohlc?.open) || ltp;
        const high = Number(q.ohlc?.high) || ltp;
        const low = Number(q.ohlc?.low) || ltp;
        const vwap = Number(q.average_price) || ltp;
        const volume = Number(q.volume) || 0;

        // Capture opening 5m candle around 09:20:08 before later bars overwrite day high/low
        if (minute <= firstOpenMin + 1 && !this.firstBars.has(sym) && volume > 0) {
          const fb = { o: open, h: high, l: low, c: ltp, v: volume };
          this.firstBars.set(sym, fb);
          const list = this.todayBars.get(sym) ?? [];
          if (list.length === 0) {
            list.push({ t: bucketSec - 300, o: fb.o, h: fb.h, l: fb.l, c: fb.c, v: fb.v });
            this.todayBars.set(sym, list);
          }
        }

        // Maintain rolling completed 5-minute candles from minute quotes (zero extra Kite history calls)
        let cur = this.curBuckets.get(sym);
        if (!cur) {
          cur = { bucketStartSec: bucketSec, o: ltp, h: ltp, l: ltp, c: ltp, startVol: volume, lastVol: volume };
          this.curBuckets.set(sym, cur);
        } else if (cur.bucketStartSec !== bucketSec) {
          const list = this.todayBars.get(sym) ?? [];
          if (istDate(cur.bucketStartSec) === this.day) {
            list.push({
              t: cur.bucketStartSec,
              o: cur.o,
              h: cur.h,
              l: cur.l,
              c: cur.c,
              v: Math.max(0, cur.lastVol - cur.startVol),
            });
            this.todayBars.set(sym, list);
          }
          cur = { bucketStartSec: bucketSec, o: ltp, h: ltp, l: ltp, c: ltp, startVol: cur.lastVol, lastVol: volume };
          this.curBuckets.set(sym, cur);
        } else {
          if (ltp > cur.h) cur.h = ltp;
          if (ltp < cur.l) cur.l = ltp;
          cur.c = ltp;
          cur.lastVol = volume;
        }

        const oi = oiMap.get(sym);
        const snap: RadarQuoteSnap = {
          symbol: sym,
          ltp,
          open,
          high,
          low,
          vwap,
          volume,
          firstBar: this.firstBars.get(sym) ?? null,
          todayC5: this.todayBars.get(sym) ?? [],
          oi: oi
            ? {
                buildup: oi.buildup,
                oiChangePct: oi.oiChgPct ?? 0,
                oiChange15mPct: oi.oiChg15mPct,
                lotSize: oi.lotSize,
              }
            : null,
        };

        const evaluated = evaluateRadarStock(base, snap, minute);
        if (evaluated.confluence) confluenceRows.push(evaluated.confluence);
        missedRows.push(...evaluated.missed);
      }

      stampFirstDetected(confluenceRows, this.firstDetected);
      stampFirstDetected(missedRows, this.firstDetected);

      const sortByScore = (a: RadarRow, b: RadarRow) => b.score - a.score || b.rvol - a.rvol;
      confluenceRows.sort(sortByScore);
      missedRows.sort(sortByScore);

      this.updatedAt = now.toISOString();
      this.status = 'live';
      this.latest = {
        day: this.day,
        status: this.status,
        updatedAt: this.updatedAt,
        stale: false,
        universe: this.baselines.size,
        counts: {
          confluence: confluenceRows.length,
          missed: missedRows.length,
          orbShort: confluenceRows.filter((r) => r.setupKind === 'ORB_SHORT').length,
          oiConfluence: confluenceRows.filter((r) => r.setupKind === 'OI_CONFLUENCE_SHORT' || r.setupKind === 'OI_CONFLUENCE_LONG').length,
        },
        confluenceRows: confluenceRows.slice(0, 60),
        missedRows: missedRows.slice(0, 60),
      };

      try {
        fs.mkdirSync(this.dir(), { recursive: true });
        fs.writeFileSync(path.join(this.dir(), 'board-latest.json'), JSON.stringify(this.latest));
      } catch { /* non-fatal cache write */ }
    } catch (e: any) {
      if (toKiteError(e) instanceof TokenException) {
        this.status = 'waiting for Zerodha login';
        return;
      }
      this.status = 'error';
      if (Date.now() - this.lastError > 5 * 60_000) {
        this.lastError = Date.now();
        this.logger.warn(`InPlayRadar scan error: ${e?.message || e}`);
      }
    } finally {
      this.busy = false;
    }
  }

  /**
   * 1-Click Dynamic-Risk Bracket Execution (MARKET entry via OrderGateway -> confirm fill -> Broker SL + Target).
   * Never places orphaned SL/Target orders if the entry order fails or stays unfilled.
   */
  async executeBracket(userId: string, dto: ExecuteRadarOrderDto) {
    const symbol = String(dto.symbol || '').toUpperCase().trim();
    if (!/^[A-Z0-9&-]{1,20}$/.test(symbol)) throw new BadRequestException('Invalid symbol');
    if (dto.side !== 'BUY' && dto.side !== 'SELL') throw new BadRequestException('Side must be BUY or SELL');
    const riskRs = Number(dto.riskRs);
    if (!Number.isFinite(riskRs) || riskRs < 50 || riskRs > 100_000) {
      throw new BadRequestException('Risk per trade must be between ₹50 and ₹1,00,000');
    }
    const stopLossRef = Number(dto.stopLoss);
    if (!Number.isFinite(stopLossRef) || stopLossRef <= 0) {
      throw new BadRequestException('Valid stop-loss price is required');
    }
    const targetR = dto.targetR === undefined || dto.targetR === null ? 2.5 : Number(dto.targetR);
    if (!Number.isFinite(targetR) || targetR < 0 || targetR > 15) {
      throw new BadRequestException('Target R must be between 0 and 15');
    }

    const account = dto.brokerAccountId
      ? await this.prisma.brokerAccount.findFirst({ where: { id: dto.brokerAccountId, userId, isActive: true } })
      : await this.prisma.brokerAccount.findFirst({
          where: { userId, isActive: true, accessToken: { not: null } },
          orderBy: { updatedAt: 'desc' },
        });
    if (!account?.accessToken) {
      throw new NotFoundException('No connected active broker account found');
    }

    const client = this.factory.createClient(account);
    const kite = client['kite'] || client;
    const key = `NSE:${symbol}`;
    const [ltps, tickRaw, marginsRaw] = await Promise.all([
      client.getLTP([key]),
      client.getTickSize(symbol, 'NSE').catch(() => 0.05),
      kite.getMargins ? kite.getMargins().catch(() => null) : client.getMargins().catch(() => null),
    ]);
    const tick = Number(tickRaw) > 0 ? Number(tickRaw) : 0.05;
    const ltp = Number(ltps?.[key]);
    if (!(ltp > 0)) throw new BadRequestException(`Could not read live LTP for ${symbol}`);

    const sign = dto.side === 'BUY' ? 1 : -1;
    if (dto.side === 'BUY' ? stopLossRef >= ltp : stopLossRef <= ltp) {
      throw new BadRequestException(
        dto.side === 'BUY'
          ? `Stop-loss ₹${stopLossRef} must be below live LTP ₹${ltp.toFixed(2)} for a BUY.`
          : `Stop-loss ₹${stopLossRef} must be above live LTP ₹${ltp.toFixed(2)} for a SELL.`,
      );
    }

    const freeCash = Number(
      marginsRaw?.equity?.available?.live_balance ??
      marginsRaw?.equity?.available?.cash ??
      marginsRaw?.equity?.net ??
      0,
    );
    if (!(freeCash > 0)) throw new BadRequestException('Insufficient free Zerodha equity margin');

    let leverage = 4;
    let levSource: 'ZERODHA' | 'FALLBACK' = 'FALLBACK';
    try {
      const mReq = marginRequest(symbol, dto.side, ltp, tick);
      const rows = await (kite.orderMargins ? kite.orderMargins([{
        exchange: 'NSE', tradingsymbol: mReq.symbol, transaction_type: mReq.side,
        variety: 'regular', product: 'MIS', order_type: 'LIMIT', quantity: mReq.qty, price: mReq.price,
      }]) : Promise.resolve([]));
      const info = marginInfoFromRow(mReq, rows?.[0]);
      if (info.kind === 'BLOCKED') throw new BadRequestException(info.reason);
      if (info.kind === 'OK') { leverage = info.leverage; levSource = 'ZERODHA'; }
    } catch (err: any) {
      if (err instanceof BadRequestException) throw err;
    }

    const stopDist = Math.abs(ltp - stopLossRef);
    const qtyByRisk = Math.floor(riskRs / stopDist);
    const qtyByCap = qtyByCapital(freeCash, leverage, ltp);
    const qty = Math.min(qtyByRisk, qtyByCap);
    if (qty < 1) {
      throw new BadRequestException(
        `Calculated qty is 0 (risk allows ${qtyByRisk}, free cash ₹${freeCash.toFixed(0)} at ${leverageText(leverage, levSource)} allows ${qtyByCap}).`,
      );
    }

    // 1. Place MARKET Entry through OrderGateway (kill switch, limits, DB Order record)
    const entryPlaced = await this.orderGateway.place(
      userId,
      account.id,
      { symbol, exchange: 'NSE', side: dto.side, qty, product: 'MIS', orderType: 'MARKET', tag: 'RADAR', intent: 'ENTRY' },
      { estimatedPrice: ltp },
    );

    // 2. Poll up to 3s for COMPLETE fill before arming SL & Target
    let fillPrice = 0;
    let lastStatus = 'UNKNOWN';
    let rejectionReason = '';
    for (let attempt = 0; attempt < 6; attempt++) {
      await sleep(500);
      const orders = await client.getOrders().catch(() => []);
      const snap = orders.find((o: any) => String(o.orderId) === String(entryPlaced.orderId));
      if (!snap) continue;
      lastStatus = String(snap.status || '').toUpperCase();
      if (lastStatus === 'COMPLETE') {
        fillPrice = Number(snap.avgPrice) > 0 ? Number(snap.avgPrice) : ltp;
        break;
      }
      if (lastStatus === 'REJECTED' || lastStatus === 'CANCELLED') {
        rejectionReason = snap.statusMessage || lastStatus;
        break;
      }
    }

    if (!(fillPrice > 0)) {
      throw new BadRequestException(
        `Entry order ${entryPlaced.orderId} did not fill (${rejectionReason || lastStatus}) — no SL/Target orders were placed.`,
      );
    }

    // 3. Place exact tick-snapped Broker SL and optional Target LIMIT
    const exitSide: 'BUY' | 'SELL' = dto.side === 'BUY' ? 'SELL' : 'BUY';
    const slPrice = roundTick(fillPrice - sign * stopDist, tick);
    const slLimitCollar = roundTick(slPrice * (exitSide === 'BUY' ? 1.005 : 0.995), tick);
    const slPlaced = await this.orderGateway.place(
      userId,
      account.id,
      {
        symbol,
        exchange: 'NSE',
        side: exitSide,
        qty,
        product: 'MIS',
        orderType: 'SL',
        triggerPrice: slPrice,
        price: slLimitCollar,
        tag: 'RADAR_SL',
        intent: 'PROTECTIVE',
      },
      { estimatedPrice: slPrice },
    );

    let targetOrderId: string | null = null;
    let targetPrice: number | null = null;
    if (targetR > 0) {
      targetPrice = roundTick(fillPrice + sign * targetR * Math.abs(fillPrice - slPrice), tick);
      const tgtPlaced = await this.orderGateway.place(
        userId,
        account.id,
        {
          symbol,
          exchange: 'NSE',
          side: exitSide,
          qty,
          product: 'MIS',
          orderType: 'LIMIT',
          price: targetPrice,
          tag: 'RADAR_TGT',
          intent: 'EXIT',
        },
        { estimatedPrice: targetPrice },
      );
      targetOrderId = tgtPlaced.orderId;
    }

    return {
      symbol,
      side: dto.side,
      qty,
      fillPrice,
      entryOrderId: entryPlaced.orderId,
      slPrice,
      slOrderId: slPlaced.orderId,
      targetPrice,
      targetOrderId,
      actualRiskRs: Number((Math.abs(fillPrice - slPrice) * qty).toFixed(2)),
      leverageText: leverageText(leverage, levSource),
    };
  }
}
