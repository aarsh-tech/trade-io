import * as fs from 'fs';
import * as path from 'path';
import { Injectable, Logger } from '@nestjs/common';
import { BrokerClientFactory } from '../brokers/broker-client.factory';
import { IBrokerClient, OrderMarginParams, OrderParams } from '../brokers/interfaces/broker-client.interface';
import { withKiteRetry } from '../brokers/kite-errors';
import { emitStrategyUpdate } from '../common/events';
import { loadResumableLogs, persistExecutionLogs, pushEngineLog } from '../common/utils/engine-log';
import { DEFAULT_MAX_ORDER_QTY, getFreezeLimit } from '../order-gateway/order-rules';
import { OrderGateway } from '../order-gateway/order-gateway.service';
import { PrismaService } from '../prisma/prisma.service';
import { StockIronCondorConfig } from './dto/strategy.dto';
import { getIstDateStr, getIstHhmm } from './emavwap-signals';
import { daysToNextEvent, getNseEventCalendar, isSymbolBlockedByEventOrBan, NseEventCalendar, addCalendarDays } from './nse-events';
import { roundToInstrumentTick } from './smart-stock-picker';
import {
  calendarDaysBetween,
  computeDailyIndicators,
  computeScaledLots,
  CondorExitReason,
  CondorLegs,
  DailyBar,
  DailyIndicators,
  DepthQuote,
  estimateCondorMarginPerLot,
  estimateCondorRoundTripCharges,
  evaluateCondorExit,
  evaluateLegLiquidity,
  isCondorCandidate,
  OpenCondorPosition,
  OptionContractRef,
  resolveCondorConfig,
  selectCondorStrikes,
} from './stock-iron-condor-signals';

const IST_DATE_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
const POLL_MS = 5_000;
const ENTRY_SCAN_INTERVAL_MS = 3 * 60_000;
const FILL_TIMEOUT_MS = 18_000;
const FILL_POLL_MS = 1_000;
const TERMINAL_ORDER_STATUSES = new Set(['COMPLETE', 'REJECTED', 'CANCELLED']);
const STATE_DIR = path.join(process.cwd(), 'logs', 'condor-state');

function parseHhmmMinutes(hhmm: string, fallback: number): number {
  if (!/^\d{2}:\d{2}$/.test(hhmm)) return fallback;
  return Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

interface PersistedCondorState {
  openCondors: OpenCondorPosition[];
  cooldownUntil: Record<string, string>;
  realizedPnl: number;
  monthlyPnl: Record<string, number>;
}

interface DailyScanCache {
  day: string;
  nseTokens: Map<string, number>;
  nfoByUnderlying: Map<string, OptionContractRef[]>;
  indicators: Map<string, DailyIndicators>;
  rankedSymbols: { symbol: string; ind: DailyIndicators }[];
}

interface EngineState {
  strategyId: string;
  executionId: string;
  userId: string;
  brokerAccountId: string | null;
  isPaperTrade: boolean;
  config: ReturnType<typeof resolveCondorConfig>;
  running: boolean;
  timer: NodeJS.Timeout | null;
  tickInFlight: boolean;
  lastEntryScanAt: number;
  logs: string[];
  persisted: PersistedCondorState;
  dailyCache: DailyScanCache | null;
  nseCal: NseEventCalendar | null;
  maxOrderQtyCap: number;
}

@Injectable()
export class StockIronCondorEngine {
  private readonly logger = new Logger(StockIronCondorEngine.name);
  private readonly states = new Map<string, EngineState>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly factory: BrokerClientFactory,
    private readonly gateway: OrderGateway,
  ) {}

  isRunning(strategyId: string): boolean {
    return this.states.get(strategyId)?.running === true;
  }

  getLogs(strategyId: string): string[] {
    return this.states.get(strategyId)?.logs || [];
  }

  getState(strategyId: string) {
    const s = this.states.get(strategyId);
    if (!s) return null;
    const today = getIstDateStr(new Date());
    const ym = today.slice(0, 7);
    const effectiveCap = Math.max(s.config.maxCapital * 0.5, s.config.maxCapital + s.persisted.realizedPnl);
    const usedMargin = s.persisted.openCondors.reduce((acc, p) => acc + p.marginBlockedRs, 0);
    return {
      strategyId: s.strategyId,
      executionId: s.executionId,
      stateType: s.persisted.openCondors.length > 0 ? 'ACTIVE_POSITION' : 'SCANNING',
      isPositionalNrml: true,
      openCount: s.persisted.openCondors.length,
      maxPositions: s.config.maxPositions,
      openCondors: s.persisted.openCondors,
      realizedPnl: Math.round(s.persisted.realizedPnl),
      monthPnl: Math.round(s.persisted.monthlyPnl[ym] || 0),
      effectiveCapital: Math.round(effectiveCap),
      usedMargin: Math.round(usedMargin),
      cooldownUntil: s.persisted.cooldownUntil,
    };
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────────

  async start(strategyId: string): Promise<{ executionId: string }> {
    const existing = this.states.get(strategyId);
    if (existing?.running) {
      return { executionId: existing.executionId };
    }

    const strategy = await this.prisma.strategy.findUnique({
      where: { id: strategyId },
      include: { brokerAccount: true },
    });
    if (!strategy) throw new Error(`Strategy ${strategyId} not found`);

    const rawCfg = JSON.parse(strategy.config || '{}') as Partial<StockIronCondorConfig>;
    const cfg = resolveCondorConfig(rawCfg);

    const exec = await this.prisma.strategyExecution.create({
      data: { strategyId, status: 'RUNNING', logs: '[]' },
    });
    await this.prisma.strategy.update({ where: { id: strategyId }, data: { isActive: true } });

    const userRow = await this.prisma.user.findUnique({
      where: { id: strategy.userId },
      select: { maxOrderQty: true },
    });

    const persisted = this.loadPersistedState(strategyId);
    const logs = await loadResumableLogs(this.prisma, strategyId);

    const st: EngineState = {
      strategyId,
      executionId: exec.id,
      userId: strategy.userId,
      brokerAccountId: strategy.brokerAccountId,
      isPaperTrade: strategy.isPaperTrade,
      config: cfg,
      running: true,
      timer: null,
      tickInFlight: false,
      lastEntryScanAt: 0,
      logs,
      persisted,
      dailyCache: null,
      nseCal: null,
      maxOrderQtyCap: userRow?.maxOrderQty || DEFAULT_MAX_ORDER_QTY,
    };
    this.states.set(strategyId, st);

    this.log(
      st,
      `🦅 Stock Iron Condor started (${strategy.isPaperTrade ? 'PAPER' : 'LIVE'}, NRML) | Cap ₹${cfg.maxCapital.toLocaleString('en-IN')} | Book ₹${cfg.bookProfitPerLot}/lot & rotate | ${cfg.otmPct}% OTM + ${cfg.wingPct}% wing | Open: ${persisted.openCondors.length}/${cfg.maxPositions}`,
    );

    if (!strategy.isPaperTrade && persisted.openCondors.length > 0 && strategy.brokerAccount) {
      await this.reconcileWithBrokerPositions(st, this.factory.createClient(strategy.brokerAccount));
    }

    await this.runTick(st);
    st.timer = setInterval(() => {
      if (!st.running || st.tickInFlight) return;
      this.runTick(st).catch((e) => this.log(st, `⚠️ Tick error: ${e?.message || e}`));
    }, POLL_MS);

    return { executionId: exec.id };
  }

  async stop(strategyId: string): Promise<void> {
    const st = this.states.get(strategyId);
    if (st) {
      st.running = false;
      if (st.timer) {
        clearInterval(st.timer);
        st.timer = null;
      }
      this.log(st, `⏹ Stopped (open positional condors retained in state: ${st.persisted.openCondors.length})`);
      this.savePersistedState(st);
      await persistExecutionLogs(this.prisma, st.executionId, st.logs, true).catch(() => {});
    }
    await this.prisma.strategy.update({ where: { id: strategyId }, data: { isActive: false, autoStart: false } }).catch(() => {});
  }

  /** Manual Square-Off (closes all open Iron Condors in strict Short-Legs-First order). */
  async squareOff(strategyId: string): Promise<{ closed: number }> {
    const st = this.states.get(strategyId);
    if (!st || st.persisted.openCondors.length === 0) return { closed: 0 };

    const client = await this.resolveBrokerClient(st);
    const today = getIstDateStr(new Date());
    let closed = 0;

    for (let i = st.persisted.openCondors.length - 1; i >= 0; i--) {
      const pos = st.persisted.openCondors[i];
      const quotes = client ? await this.safeDepthQuotes(client, [pos]) : {};
      const ok = await this.closeCondorPosition(st, client, pos, 'MANUAL_SQUAREOFF', today, quotes);
      if (ok) closed++;
    }
    return { closed };
  }

  // ── Main Loop ────────────────────────────────────────────────────────────────

  private async runTick(st: EngineState) {
    if (!st.running || st.tickInFlight) return;
    st.tickInFlight = true;
    try {
      const now = new Date();
      const mins = getIstHhmm(now);
      const today = getIstDateStr(now);

      if (mins < 9 * 60 + 15 || mins >= 15 * 60 + 29) return;

      const client = await this.resolveBrokerClient(st);
      if (!client) {
        if (st.lastEntryScanAt === 0) {
          this.log(st, '⚠️ No connected broker account available for market data.');
          st.lastEntryScanAt = Date.now();
        }
        return;
      }

      if (!st.nseCal || st.nseCal.day !== today) {
        st.nseCal = await getNseEventCalendar(today);
        if (st.nseCal) {
          this.log(st, `📅 NSE Events/Ban loaded: ${st.nseCal.banSymbols.size} banned stocks, ${st.nseCal.eventsBySymbol.size} event symbols`);
        }
      }

      // 1. Monitor every open Iron Condor every 5 seconds
      if (st.persisted.openCondors.length > 0) {
        await this.monitorOpenCondors(st, client, today);
      }

      // 2. Scan for new entries every 3 minutes (or right after a close freed a slot)
      const startMin = parseHhmmMinutes(st.config.entryStartTime, 9 * 60 + 30);
      const cutoffMin = parseHhmmMinutes(st.config.entryCutoffTime, 15 * 60 + 15);
      const needsSlot = st.persisted.openCondors.length < st.config.maxPositions;
      const scanDue = Date.now() - st.lastEntryScanAt >= ENTRY_SCAN_INTERVAL_MS;

      if (needsSlot && scanDue && mins >= startMin && mins <= cutoffMin) {
        st.lastEntryScanAt = Date.now();
        await this.scanAndEnterCondors(st, client, today);
      }
    } finally {
      st.tickInFlight = false;
    }
  }

  private async monitorOpenCondors(st: EngineState, client: IBrokerClient, today: string) {
    const condors = st.persisted.openCondors;
    if (condors.length === 0) return;

    const eqSymbols = [...new Set(condors.map((c) => `NSE:${c.symbol}`))];
    const eqQuotes = await withKiteRetry(() => client.getLTP(eqSymbols)).catch(() => ({} as Record<string, number>));

    for (let i = condors.length - 1; i >= 0; i--) {
      const pos = condors[i];
      if (pos.status === 'CLOSING') continue;

      const spot = eqQuotes[`NSE:${pos.symbol}`] || pos.entrySpot;
      const quotes = await this.safeDepthQuotes(client, [pos]);
      const closeCost = this.computeCloseCostPerShare(pos, quotes);
      if (closeCost === null) continue;

      const dtEv = daysToNextEvent(st.nseCal, pos.symbol, today);
      const decision = evaluateCondorExit(pos, spot, closeCost, today, dtEv, st.config);
      if (decision.shouldExit && decision.reason) {
        this.log(
          st,
          `🔔 Exit trigger on ${pos.symbol} (${decision.reason}): spot ₹${spot.toFixed(2)}, est net ₹${Math.round(decision.estNetRs)}`,
        );
        await this.closeCondorPosition(st, client, pos, decision.reason, today, quotes);
      }
    }
  }

  private async scanAndEnterCondors(st: EngineState, client: IBrokerClient, today: string) {
    const ym = today.slice(0, 7);
    const curMonthPnl = st.persisted.monthlyPnl[ym] || 0;
    if (st.config.monthlyLossLimitRs > 0 && curMonthPnl <= -st.config.monthlyLossLimitRs) {
      this.log(st, `🛑 Monthly loss limit reached (₹${Math.round(curMonthPnl)} <= -₹${st.config.monthlyLossLimitRs}); paused until next month.`);
      return;
    }

    if (!st.dailyCache || st.dailyCache.day !== today) {
      await this.warmDailyUniverseCache(st, client, today);
    }
    const cache = st.dailyCache;
    if (!cache || cache.rankedSymbols.length === 0) return;

    const effectiveCap = Math.max(st.config.maxCapital * 0.5, st.config.maxCapital + st.persisted.realizedPnl);
    let usedMargin = st.persisted.openCondors.reduce((a, x) => a + x.marginBlockedRs, 0);

    // Also inspect live available margin when running live
    let liveAvailableMargin = effectiveCap - usedMargin;
    if (!st.isPaperTrade) {
      try {
        const m = await client.getMargins();
        const avail = Number(m?.equity?.net ?? m?.equity?.available?.live_balance ?? 0);
        if (Number.isFinite(avail) && avail > 0) liveAvailableMargin = avail;
      } catch { /* fallback to effectiveCap - usedMargin */ }
    }

    for (const cand of cache.rankedSymbols) {
      if (st.persisted.openCondors.length >= st.config.maxPositions) break;
      const sym = cand.symbol;

      if (st.persisted.openCondors.some((p) => p.symbol === sym)) continue;
      const coolUntil = st.persisted.cooldownUntil[sym];
      if (coolUntil && coolUntil > today) continue;

      const evCheck = isSymbolBlockedByEventOrBan(st.nseCal, sym, today, st.config.preEvBlockDays);
      if (evCheck.blocked) {
        continue;
      }

      const contracts = cache.nfoByUnderlying.get(sym);
      if (!contracts || contracts.length < 4) continue;

      const ltpMap = await withKiteRetry(() => client.getLTP([`NSE:${sym}`])).catch(() => ({} as Record<string, number>));
      const spot = ltpMap[`NSE:${sym}`] || cand.ind.close;
      if (!(spot > 0)) continue;

      const legs = selectCondorStrikes(
        contracts,
        spot,
        today,
        st.config.minDte,
        st.config.maxDte,
        st.config.otmPct,
        st.config.wingPct,
      );
      if (!legs) continue;

      // Enforce per-order qty cap (OrderGateway / Zerodha freeze cap)
      const freezeCap = Math.min(st.maxOrderQtyCap, getFreezeLimit(legs.cShort.tradingsymbol));
      if (legs.lotSize > freezeCap) continue;

      const legSymbols = [
        `NFO:${legs.cBuy.tradingsymbol}`,
        `NFO:${legs.pBuy.tradingsymbol}`,
        `NFO:${legs.cShort.tradingsymbol}`,
        `NFO:${legs.pShort.tradingsymbol}`,
      ];
      const depth = await this.fetchOptionDepth(client, legSymbols);

      const cBuyLiq = evaluateLegLiquidity(depth[legSymbols[0]], st.config.maxSpreadPct, st.config.minWingRs);
      const pBuyLiq = evaluateLegLiquidity(depth[legSymbols[1]], st.config.maxSpreadPct, st.config.minWingRs);
      const cShortLiq = evaluateLegLiquidity(depth[legSymbols[2]], st.config.maxSpreadPct, st.config.minWingRs);
      const pShortLiq = evaluateLegLiquidity(depth[legSymbols[3]], st.config.maxSpreadPct, st.config.minWingRs);
      if (!cBuyLiq.ok || !pBuyLiq.ok || !cShortLiq.ok || !pShortLiq.ok) continue;

      const cBuyPx = roundToInstrumentTick(depth[legSymbols[0]].ask || cBuyLiq.mid, legs.cBuy.tickSize);
      const pBuyPx = roundToInstrumentTick(depth[legSymbols[1]].ask || pBuyLiq.mid, legs.pBuy.tickSize);
      const cShortPx = roundToInstrumentTick(depth[legSymbols[2]].bid || cShortLiq.mid, legs.cShort.tickSize);
      const pShortPx = roundToInstrumentTick(depth[legSymbols[3]].bid || pShortLiq.mid, legs.pShort.tickSize);

      const netCreditPerShare = (cShortPx - cBuyPx) + (pShortPx - pBuyPx);
      if (netCreditPerShare * legs.lotSize < st.config.minCreditRs) continue;

      let marginPerLot = estimateCondorMarginPerLot(legs, netCreditPerShare);
      if (!st.isPaperTrade && client.getBasketMargins) {
        try {
          const basket = await client.getBasketMargins([
            { exchange: 'NFO', symbol: legs.cBuy.tradingsymbol, side: 'BUY', product: 'NRML', orderType: 'LIMIT', qty: legs.lotSize, price: cBuyPx },
            { exchange: 'NFO', symbol: legs.pBuy.tradingsymbol, side: 'BUY', product: 'NRML', orderType: 'LIMIT', qty: legs.lotSize, price: pBuyPx },
            { exchange: 'NFO', symbol: legs.cShort.tradingsymbol, side: 'SELL', product: 'NRML', orderType: 'LIMIT', qty: legs.lotSize, price: cShortPx },
            { exchange: 'NFO', symbol: legs.pShort.tradingsymbol, side: 'SELL', product: 'NRML', orderType: 'LIMIT', qty: legs.lotSize, price: pShortPx },
          ]);
          if (basket.initialTotal > 0) marginPerLot = basket.initialTotal;
        } catch (e: any) {
          this.log(st, `⚠️ Basket margin check skipped for ${sym}: ${e?.message}`);
        }
      }

      if (marginPerLot > st.config.maxMarginPerTrade) continue;
      if (marginPerLot > liveAvailableMargin) continue;

      const maxLotsByCap = Math.min(st.config.maxLots, Math.floor(freezeCap / legs.lotSize));
      const lots = computeScaledLots(effectiveCap, usedMargin, marginPerLot, st.config.scaleLots, maxLotsByCap);
      if (lots <= 0) continue;

      const totalMargin = marginPerLot * lots;
      if (totalMargin > liveAvailableMargin) continue;

      const entered = await this.enterCondorHedgeFirst(st, client, sym, spot, legs, lots, totalMargin, {
        cBuyPx,
        pBuyPx,
        cShortPx,
        pShortPx,
      }, today);

      if (entered) {
        usedMargin += totalMargin;
        liveAvailableMargin -= totalMargin;
        // Force refresh scan timer immediately after filling
        if (st.persisted.openCondors.length >= st.config.maxPositions) break;
      }
    }
  }

  // ── Hedge-First Entry & Short-First Exit ─────────────────────────────────────

  private async enterCondorHedgeFirst(
    st: EngineState,
    client: IBrokerClient,
    symbol: string,
    spot: number,
    legs: CondorLegs,
    lots: number,
    marginBlockedRs: number,
    prices: { cBuyPx: number; pBuyPx: number; cShortPx: number; pShortPx: number },
    today: string,
  ): Promise<boolean> {
    const qty = legs.lotSize * lots;
    const tick = legs.cShort.tickSize || 0.05;
    const cBuyLimit = roundToInstrumentTick(prices.cBuyPx + tick * 2, legs.cBuy.tickSize);
    const pBuyLimit = roundToInstrumentTick(prices.pBuyPx + tick * 2, legs.pBuy.tickSize);
    const cShortLimit = roundToInstrumentTick(Math.max(tick, prices.cShortPx - tick * 2), legs.cShort.tickSize);
    const pShortLimit = roundToInstrumentTick(Math.max(tick, prices.pShortPx - tick * 2), legs.pShort.tickSize);

    if (st.isPaperTrade) {
      const creditPerShare = (prices.cShortPx - prices.cBuyPx) + (prices.pShortPx - prices.pBuyPx);
      const pos: OpenCondorPosition = {
        id: `IC_${symbol}_${Date.now()}`,
        symbol,
        expiry: legs.expiry,
        entryDate: today,
        entrySpot: spot,
        lotSize: legs.lotSize,
        lots,
        qty,
        cShortSym: legs.cShort.tradingsymbol,
        cShortStrike: legs.cShort.strike,
        cBuySym: legs.cBuy.tradingsymbol,
        cBuyStrike: legs.cBuy.strike,
        pShortSym: legs.pShort.tradingsymbol,
        pShortStrike: legs.pShort.strike,
        pBuySym: legs.pBuy.tradingsymbol,
        pBuyStrike: legs.pBuy.strike,
        entryNetCreditPerShare: creditPerShare,
        entryBuyValueRs: (prices.cBuyPx + prices.pBuyPx) * qty,
        entrySellValueRs: (prices.cShortPx + prices.pShortPx) * qty,
        marginBlockedRs,
        tickSize: tick,
        status: 'OPEN',
      };
      for (const leg of [
        { sym: pos.cBuySym, side: 'BUY' as const, px: prices.cBuyPx },
        { sym: pos.pBuySym, side: 'BUY' as const, px: prices.pBuyPx },
        { sym: pos.cShortSym, side: 'SELL' as const, px: prices.cShortPx },
        { sym: pos.pShortSym, side: 'SELL' as const, px: prices.pShortPx },
      ]) {
        await this.gateway.recordEngineOrder({
          userId: st.userId,
          accountId: st.brokerAccountId,
          strategyId: st.strategyId,
          executionId: st.executionId,
          symbol: leg.sym,
          exchange: 'NFO',
          side: leg.side,
          orderType: 'LIMIT',
          product: 'NRML',
          qty,
          price: leg.px,
          status: 'COMPLETE',
          isPaper: true,
        });
      }
      st.persisted.openCondors.push(pos);
      this.savePersistedState(st);
      this.log(
        st,
        `✅ [PAPER] Opened ${symbol} Iron Condor (${lots} lot / ${qty} qty): Short ${pos.pShortStrike}PE/${pos.cShortStrike}CE | Hedge ${pos.pBuyStrike}PE/${pos.cBuyStrike}CE | Net credit ₹${Math.round(creditPerShare * qty)} | Target book ₹${st.config.bookProfitPerLot * lots}`,
      );
      return true;
    }

    // LIVE: Step 1 — BUY both protection wings first
    let cBuyOrderId: string | null = null;
    let pBuyOrderId: string | null = null;
    let cBuyFill = 0;
    let pBuyFill = 0;

    try {
      const [cRes, pRes] = await Promise.all([
        this.placeNfoLimit(st, legs.cBuy.tradingsymbol, 'BUY', qty, cBuyLimit, 'ENTRY'),
        this.placeNfoLimit(st, legs.pBuy.tradingsymbol, 'BUY', qty, pBuyLimit, 'ENTRY'),
      ]);
      cBuyOrderId = cRes.orderId;
      pBuyOrderId = pRes.orderId;

      const [cDone, pDone] = await Promise.all([
        this.waitForFill(client, cBuyOrderId),
        this.waitForFill(client, pBuyOrderId),
      ]);
      if (!cDone.filled || !pDone.filled) {
        throw new Error(`Buy wing(s) did not fill (CE=${cDone.status}, PE=${pDone.status})`);
      }
      cBuyFill = cDone.avgPrice || cBuyLimit;
      pBuyFill = pDone.avgPrice || pBuyLimit;
    } catch (err: any) {
      this.log(st, `⚠️ ${symbol} buy wing failed (${err?.message}); rolling back wings.`);
      await this.unwindUnfilledOrOpenOrder(client, st, legs.cBuy.tradingsymbol, 'BUY', qty, cBuyOrderId, cBuyLimit);
      await this.unwindUnfilledOrOpenOrder(client, st, legs.pBuy.tradingsymbol, 'BUY', qty, pBuyOrderId, pBuyLimit);
      return false;
    }

    // LIVE: Step 2 — SELL both short legs after wings are COMPLETE
    let cShortOrderId: string | null = null;
    let pShortOrderId: string | null = null;
    try {
      const [csRes, psRes] = await Promise.all([
        this.placeNfoLimit(st, legs.cShort.tradingsymbol, 'SELL', qty, cShortLimit, 'ENTRY'),
        this.placeNfoLimit(st, legs.pShort.tradingsymbol, 'SELL', qty, pShortLimit, 'ENTRY'),
      ]);
      cShortOrderId = csRes.orderId;
      pShortOrderId = psRes.orderId;

      const [csDone, psDone] = await Promise.all([
        this.waitForFill(client, cShortOrderId),
        this.waitForFill(client, pShortOrderId),
      ]);
      if (!csDone.filled || !psDone.filled) {
        throw new Error(`Short leg(s) did not fill (CE=${csDone.status}, PE=${psDone.status})`);
      }

      const cShortFill = csDone.avgPrice || cShortLimit;
      const pShortFill = psDone.avgPrice || pShortLimit;
      const creditPerShare = (cShortFill - cBuyFill) + (pShortFill - pBuyFill);

      const pos: OpenCondorPosition = {
        id: `IC_${symbol}_${Date.now()}`,
        symbol,
        expiry: legs.expiry,
        entryDate: today,
        entrySpot: spot,
        lotSize: legs.lotSize,
        lots,
        qty,
        cShortSym: legs.cShort.tradingsymbol,
        cShortStrike: legs.cShort.strike,
        cBuySym: legs.cBuy.tradingsymbol,
        cBuyStrike: legs.cBuy.strike,
        pShortSym: legs.pShort.tradingsymbol,
        pShortStrike: legs.pShort.strike,
        pBuySym: legs.pBuy.tradingsymbol,
        pBuyStrike: legs.pBuy.strike,
        entryNetCreditPerShare: creditPerShare,
        entryBuyValueRs: (cBuyFill + pBuyFill) * qty,
        entrySellValueRs: (cShortFill + pShortFill) * qty,
        marginBlockedRs,
        tickSize: tick,
        status: 'OPEN',
      };
      st.persisted.openCondors.push(pos);
      this.savePersistedState(st);
      this.log(
        st,
        `✅ [LIVE] Opened ${symbol} Iron Condor (${lots} lot / ${qty} qty): Short ${pos.pShortStrike}PE/${pos.cShortStrike}CE | Hedge ${pos.pBuyStrike}PE/${pos.cBuyStrike}CE | Net credit ₹${Math.round(creditPerShare * qty)}`,
      );
      return true;
    } catch (err: any) {
      this.log(st, `🚨 ${symbol} short leg fill error (${err?.message}); closing shorts first then wings.`);
      await this.unwindUnfilledOrOpenOrder(client, st, legs.cShort.tradingsymbol, 'SELL', qty, cShortOrderId, cShortLimit);
      await this.unwindUnfilledOrOpenOrder(client, st, legs.pShort.tradingsymbol, 'SELL', qty, pShortOrderId, pShortLimit);
      await this.placeExitLimit(st, client, legs.cBuy.tradingsymbol, 'SELL', qty, Math.max(tick, cBuyFill * 0.8));
      await this.placeExitLimit(st, client, legs.pBuy.tradingsymbol, 'SELL', qty, Math.max(tick, pBuyFill * 0.8));
      return false;
    }
  }

  private async closeCondorPosition(
    st: EngineState,
    client: IBrokerClient | null,
    pos: OpenCondorPosition,
    reason: CondorExitReason | 'MANUAL_SQUAREOFF',
    today: string,
    quotes: Record<string, DepthQuote>,
  ): Promise<boolean> {
    pos.status = 'CLOSING';
    const tick = pos.tickSize || 0.05;

    const qCs = quotes[`NFO:${pos.cShortSym}`];
    const qPs = quotes[`NFO:${pos.pShortSym}`];
    const qCb = quotes[`NFO:${pos.cBuySym}`];
    const qPb = quotes[`NFO:${pos.pBuySym}`];

    const csAsk = roundToInstrumentTick((qCs?.ask || qCs?.ltp || tick) + tick * 2, tick);
    const psAsk = roundToInstrumentTick((qPs?.ask || qPs?.ltp || tick) + tick * 2, tick);
    const cbBid = roundToInstrumentTick(Math.max(tick, (qCb?.bid || qCb?.ltp || tick) - tick * 2), tick);
    const pbBid = roundToInstrumentTick(Math.max(tick, (qPb?.bid || qPb?.ltp || tick) - tick * 2), tick);

    let csFill = csAsk;
    let psFill = psAsk;
    let cbFill = cbBid;
    let pbFill = pbBid;

    if (st.isPaperTrade || !client) {
      for (const leg of [
        { sym: pos.cShortSym, side: 'BUY' as const, px: csFill },
        { sym: pos.pShortSym, side: 'BUY' as const, px: psFill },
        { sym: pos.cBuySym, side: 'SELL' as const, px: cbFill },
        { sym: pos.pBuySym, side: 'SELL' as const, px: pbFill },
      ]) {
        await this.gateway.recordEngineOrder({
          userId: st.userId,
          accountId: st.brokerAccountId,
          strategyId: st.strategyId,
          executionId: st.executionId,
          symbol: leg.sym,
          exchange: 'NFO',
          side: leg.side,
          orderType: 'LIMIT',
          product: 'NRML',
          qty: pos.qty,
          price: leg.px,
          status: 'COMPLETE',
          isPaper: true,
        });
      }
    } else {
      // Short legs MUST close first before dropping protective wings
      try {
        const [csDone, psDone] = await Promise.all([
          this.placeExitLimit(st, client, pos.cShortSym, 'BUY', pos.qty, csAsk),
          this.placeExitLimit(st, client, pos.pShortSym, 'BUY', pos.qty, psAsk),
        ]);
        if (!csDone.filled || !psDone.filled) {
          pos.status = 'OPEN';
          this.log(st, `🚨 ${pos.symbol} short exit incomplete — keeping wings open for protection!`);
          return false;
        }
        csFill = csDone.avgPrice || csAsk;
        psFill = psDone.avgPrice || psAsk;

        const [cbDone, pbDone] = await Promise.all([
          this.placeExitLimit(st, client, pos.cBuySym, 'SELL', pos.qty, cbBid),
          this.placeExitLimit(st, client, pos.pBuySym, 'SELL', pos.qty, pbBid),
        ]);
        cbFill = cbDone.avgPrice || cbBid;
        pbFill = pbDone.avgPrice || pbBid;
      } catch (err: any) {
        pos.status = 'OPEN';
        this.log(st, `🚨 ${pos.symbol} close failed (${err?.message}); keeping state OPEN for retry.`);
        return false;
      }
    }

    const exitDebit = (csFill - cbFill) + (psFill - pbFill);
    const grossRs = (pos.entryNetCreditPerShare - exitDebit) * pos.qty;
    const totalBuy = pos.entryBuyValueRs + (csFill + psFill) * pos.qty;
    const totalSell = pos.entrySellValueRs + (cbFill + pbFill) * pos.qty;
    const charges = estimateCondorRoundTripCharges(totalBuy, totalSell);
    const netRs = grossRs - charges;

    const ym = today.slice(0, 7);
    st.persisted.realizedPnl += netRs;
    st.persisted.monthlyPnl[ym] = (st.persisted.monthlyPnl[ym] || 0) + netRs;
    st.persisted.cooldownUntil[pos.symbol] = addCalendarDays(today, st.config.cooldownDays);
    st.persisted.openCondors = st.persisted.openCondors.filter((x) => x.id !== pos.id);
    this.savePersistedState(st);

    // Allow immediate re-scan for rotation into next stock
    st.lastEntryScanAt = 0;
    this.log(
      st,
      `💰 Closed ${pos.symbol} (${reason}) | Net ₹${Math.round(netRs)} (Gross ₹${Math.round(grossRs)}, Chg ₹${Math.round(charges)}) | Cooldown until ${st.persisted.cooldownUntil[pos.symbol]}`,
    );
    return true;
  }

  // ── Broker Helpers ───────────────────────────────────────────────────────────

  private async placeNfoLimit(
    st: EngineState,
    symbol: string,
    side: 'BUY' | 'SELL',
    qty: number,
    price: number,
    intent: 'ENTRY' | 'EXIT',
  ) {
    const params: OrderParams = {
      symbol,
      exchange: 'NFO',
      side,
      orderType: 'LIMIT',
      product: 'NRML',
      qty,
      price,
      intent,
    };
    return this.gateway.place(st.userId, st.brokerAccountId!, params, {
      strategyId: st.strategyId,
      executionId: st.executionId,
      estimatedPrice: price,
    });
  }

  private async placeExitLimit(
    st: EngineState,
    client: IBrokerClient,
    symbol: string,
    side: 'BUY' | 'SELL',
    qty: number,
    price: number,
  ) {
    const res = await this.placeNfoLimit(st, symbol, side, qty, price, 'EXIT');
    return this.waitForFill(client, res.orderId);
  }

  private async waitForFill(
    client: IBrokerClient,
    orderId: string,
  ): Promise<{ filled: boolean; status: string; avgPrice: number }> {
    const deadline = Date.now() + FILL_TIMEOUT_MS;
    while (Date.now() < deadline) {
      try {
        const ord = await client.getOrder(orderId);
        const status = String(ord.status || '').toUpperCase();
        if (status === 'COMPLETE') {
          return { filled: true, status, avgPrice: Number(ord.avgPrice) || Number(ord.price) || 0 };
        }
        if (TERMINAL_ORDER_STATUSES.has(status)) {
          return { filled: false, status, avgPrice: Number(ord.avgPrice) || 0 };
        }
      } catch { /* retry poll */ }
      await sleep(FILL_POLL_MS);
    }
    return { filled: false, status: 'TIMEOUT', avgPrice: 0 };
  }

  private async unwindUnfilledOrOpenOrder(
    client: IBrokerClient,
    st: EngineState,
    symbol: string,
    originalSide: 'BUY' | 'SELL',
    qty: number,
    orderId: string | null,
    refPrice: number,
  ) {
    if (!orderId) return;
    try {
      const ord = await client.getOrder(orderId);
      const status = String(ord.status || '').toUpperCase();
      if (!TERMINAL_ORDER_STATUSES.has(status)) {
        await client.cancelOrder(orderId).catch(() => {});
      }
      const filledQty = Number(ord.filledQty) || 0;
      if (filledQty > 0) {
        const closeSide = originalSide === 'BUY' ? 'SELL' : 'BUY';
        const px = roundToInstrumentTick(
          closeSide === 'SELL' ? Math.max(0.05, refPrice * 0.8) : refPrice * 1.2,
          0.05,
        );
        await this.placeNfoLimit(st, symbol, closeSide, filledQty, px, 'EXIT').catch(() => {});
      }
    } catch { /* best effort */ }
  }

  private async fetchOptionDepth(client: IBrokerClient, symbols: string[]): Promise<Record<string, DepthQuote>> {
    if (client.getDepthQuotes) {
      return withKiteRetry(() => client.getDepthQuotes!(symbols)).catch(() => ({} as Record<string, DepthQuote>));
    }
    const ltp = await withKiteRetry(() => client.getLTP(symbols)).catch(() => ({} as Record<string, number>));
    const out: Record<string, DepthQuote> = {};
    for (const s of symbols) {
      const p = ltp[s] || 0;
      out[s] = { ltp: p, bid: p, ask: p, bidQty: p > 0 ? 1 : 0, askQty: p > 0 ? 1 : 0, oi: 0 };
    }
    return out;
  }

  private async safeDepthQuotes(client: IBrokerClient, condors: OpenCondorPosition[]): Promise<Record<string, DepthQuote>> {
    const syms: string[] = [];
    for (const c of condors) {
      syms.push(`NFO:${c.cShortSym}`, `NFO:${c.pShortSym}`, `NFO:${c.cBuySym}`, `NFO:${c.pBuySym}`);
    }
    return this.fetchOptionDepth(client, syms);
  }

  private computeCloseCostPerShare(pos: OpenCondorPosition, quotes: Record<string, DepthQuote>): number | null {
    const qCs = quotes[`NFO:${pos.cShortSym}`];
    const qPs = quotes[`NFO:${pos.pShortSym}`];
    const qCb = quotes[`NFO:${pos.cBuySym}`];
    const qPb = quotes[`NFO:${pos.pBuySym}`];
    if (!qCs?.ltp || !qPs?.ltp || !qCb?.ltp || !qPb?.ltp) return null;
    const csPx = qCs.ask > 0 ? qCs.ask : qCs.ltp;
    const psPx = qPs.ask > 0 ? qPs.ask : qPs.ltp;
    const cbPx = qCb.bid > 0 ? qCb.bid : qCb.ltp;
    const pbPx = qPb.bid > 0 ? qPb.bid : qPb.ltp;
    return (csPx - cbPx) + (psPx - pbPx);
  }

  // ── Universe & History Warmup (Once Per Day) ─────────────────────────────────

  private async warmDailyUniverseCache(st: EngineState, client: IBrokerClient, today: string) {
    this.log(st, '🔎 Scanning NFO stock universe & computing 20-day indicators...');
    try {
      const [nseList, nfoList] = await Promise.all([
        withKiteRetry(() => client.getInstruments('NSE')),
        withKiteRetry(() => client.getInstruments('NFO')),
      ]);

      const nseTokens = new Map<string, number>();
      for (const inst of nseList) {
        if (inst.segment === 'NSE' && inst.instrument_type === 'EQ' && inst.tradingsymbol && inst.instrument_token) {
          nseTokens.set(String(inst.tradingsymbol).toUpperCase(), Number(inst.instrument_token));
        }
      }

      const idxSet = new Set(['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY', 'NIFTYNXT50', 'INDIA VIX']);
      const nfoByUnderlying = new Map<string, OptionContractRef[]>();
      for (const inst of nfoList) {
        const type = String(inst.instrument_type || '').toUpperCase();
        const name = String(inst.name || '').toUpperCase().trim();
        if ((type !== 'CE' && type !== 'PE') || !name || idxSet.has(name)) continue;
        const expiry = inst.expiry ? IST_DATE_FMT.format(new Date(inst.expiry)) : '';
        if (!expiry) continue;
        const ref: OptionContractRef = {
          tradingsymbol: String(inst.tradingsymbol),
          name,
          expiry,
          strike: Number(inst.strike),
          instrumentType: type as 'CE' | 'PE',
          lotSize: Number(inst.lot_size) || 0,
          tickSize: Number(inst.tick_size) || 0.05,
        };
        if (!(ref.strike > 0) || !(ref.lotSize > 0)) continue;
        if (!nfoByUnderlying.has(name)) nfoByUnderlying.set(name, []);
        nfoByUnderlying.get(name)!.push(ref);
      }

      // Quick equity snapshot to prioritize liquid F&O names before fetching 35d daily history
      const fnoNames = [...nfoByUnderlying.keys()].filter((sym) => nseTokens.has(sym));
      const indicators = new Map<string, DailyIndicators>();
      const ranked: { symbol: string; ind: DailyIndicators }[] = [];

      const fromDate = new Date(Date.parse(`${addCalendarDays(today, -65)}T09:00:00+05:30`));
      const toDate = new Date();

      for (const sym of fnoNames) {
        if (!st.running) break;
        const token = nseTokens.get(sym)!;
        await sleep(360); // Respect Kite historical rate limit (3 req/s)
        try {
          const raw = await withKiteRetry(() => client.getHistoricalData(String(token), 'NSE', 'day', fromDate, toDate));
          const bars: DailyBar[] = (raw || [])
            .map((r: any) => ({
              date: IST_DATE_FMT.format(new Date(r.date)),
              open: Number(r.open),
              high: Number(r.high),
              low: Number(r.low),
              close: Number(r.close),
              volume: Number(r.volume) || 0,
            }))
            .filter((b) => b.date < today || getIstHhmm(new Date()) >= 15 * 60)
            .sort((a, b) => a.date.localeCompare(b.date));

          const ind = computeDailyIndicators(bars);
          if (!ind) continue;
          indicators.set(sym, ind);
          if (isCondorCandidate(ind, st.config).ok) {
            ranked.push({ symbol: sym, ind });
          }
        } catch { /* skip symbol on transient history failure */ }
      }

      ranked.sort((a, b) => b.ind.avgVal20Cr - a.ind.avgVal20Cr);
      st.dailyCache = { day: today, nseTokens, nfoByUnderlying, indicators, rankedSymbols: ranked };
      this.log(
        st,
        `📊 Universe ready: ${ranked.length}/${fnoNames.length} liquid F&O blue chips pass ATR/RSI filter (top: ${ranked.slice(0, 6).map((r) => r.symbol).join(', ') || 'none'})`,
      );
    } catch (err: any) {
      this.log(st, `⚠️ Daily universe warmup failed: ${err?.message || err}`);
    }
  }

  private async reconcileWithBrokerPositions(st: EngineState, client: IBrokerClient) {
    try {
      const positions = await withKiteRetry(() => client.getPositions());
      const netMap = new Map<string, number>();
      for (const p of positions) {
        if (String(p.product || '').toUpperCase() === 'NRML') {
          netMap.set(p.symbol, Number(p.qty) || 0);
        }
      }
      const retained: OpenCondorPosition[] = [];
      for (const pos of st.persisted.openCondors) {
        const csQty = netMap.get(pos.cShortSym) || 0;
        const psQty = netMap.get(pos.pShortSym) || 0;
        if (csQty === 0 && psQty === 0) {
          this.log(st, `♻ Reconcile: ${pos.symbol} NRML legs already flat on Kite — cleared from open condors.`);
        } else {
          retained.push(pos);
        }
      }
      if (retained.length !== st.persisted.openCondors.length) {
        st.persisted.openCondors = retained;
        this.savePersistedState(st);
      }
    } catch (err: any) {
      this.log(st, `⚠️ Position reconcile failed: ${err?.message}`);
    }
  }

  private async resolveBrokerClient(st: EngineState): Promise<IBrokerClient | null> {
    if (st.brokerAccountId) {
      const acc = await this.prisma.brokerAccount.findUnique({ where: { id: st.brokerAccountId } });
      if (acc?.accessToken) return this.factory.createClient(acc);
    }
    const anyAcc = await this.prisma.brokerAccount.findFirst({
      where: { userId: st.userId, isActive: true, accessToken: { not: null } },
      orderBy: { updatedAt: 'desc' },
    });
    return anyAcc ? this.factory.createClient(anyAcc) : null;
  }

  // ── Persistence & Logging ────────────────────────────────────────────────────

  private stateFilePath(strategyId: string): string {
    return path.join(STATE_DIR, `${strategyId.replace(/[^A-Za-z0-9_-]/g, '')}.json`);
  }

  private loadPersistedState(strategyId: string): PersistedCondorState {
    try {
      const raw = fs.readFileSync(this.stateFilePath(strategyId), 'utf8');
      const j = JSON.parse(raw);
      return {
        openCondors: Array.isArray(j.openCondors) ? j.openCondors : [],
        cooldownUntil: j.cooldownUntil && typeof j.cooldownUntil === 'object' ? j.cooldownUntil : {},
        realizedPnl: Number(j.realizedPnl) || 0,
        monthlyPnl: j.monthlyPnl && typeof j.monthlyPnl === 'object' ? j.monthlyPnl : {},
      };
    } catch {
      return { openCondors: [], cooldownUntil: {}, realizedPnl: 0, monthlyPnl: {} };
    }
  }

  private savePersistedState(st: EngineState) {
    try {
      fs.mkdirSync(STATE_DIR, { recursive: true });
      fs.writeFileSync(this.stateFilePath(st.strategyId), JSON.stringify(st.persisted, null, 2));
    } catch (e: any) {
      this.logger.warn(`Failed saving condor state for ${st.strategyId}: ${e?.message}`);
    }
  }

  private log(st: EngineState, message: string) {
    pushEngineLog(st.logs, message);
    this.logger.log(`[${st.strategyId}] ${message}`);
    emitStrategyUpdate(st.strategyId, st.logs, () => this.getState(st.strategyId));
  }
}
