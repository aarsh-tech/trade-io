import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { BrokerClientFactory } from '../brokers/broker-client.factory';
import { OrderParams } from '../brokers/interfaces/broker-client.interface';
import { withKiteRetry } from '../brokers/kite-errors';
import { emitStrategyUpdate } from '../common/events';
import { MAX_ENGINE_LOGS, loadResumableLogs, persistExecutionLogs, pushEngineLog } from '../common/utils/engine-log';
import { OrderUpdateEvent } from '../market/market-tick';
import { TickerService } from '../market/ticker.service';
import { OrderGateway } from '../order-gateway/order-gateway.service';
import { legCharges, orderBrokerage, segmentOf } from '../orders/charges';
import { PrismaService } from '../prisma/prisma.service';
import {
  Candle,
  CprData,
  OpeningRange,
  computeBreakoutLimitEntry,
  computeCprLevels,
  computeDailyAtrFromBars,
  computeOpeningRange,
  computeOptionRiskAndSizing,
  detectBreakout15MinSignal,
  filterClosedCandles,
  getIstDateStr,
  getIstHhmm,
  underlyingRiskBounds,
} from './breakout15min-signals';
import {
  getCompletedBrokerExitDetails,
  getLiveBrokerPosition,
  isSafeToExit,
  normalizeSymbol,
  safeCancelPendingOrders,
} from './broker-position-guard';
import { Breakout15MinConfig } from './dto/strategy.dto';
import { formatHhmm, parseSquareOffHhmm } from './square-off-time';
import {
  PositionUnknownError,
  countTodaysTradesForEntry,
  findOpenPosition,
  protectionNotice,
  recoverTodaysTrades,
} from './position-recovery';
import { logSignal } from './signal-logger';
import { evaluateOptionExecutionGate } from './option-scalper-signals';
import { autoSelectStock, getInstrumentTickSize, roundToInstrumentTick } from './smart-stock-picker';
import { registerSymbolHolder, symbolHeldByOther, unregisterSymbolHolder } from './symbol-claims';

const TICK_INTERVAL_MS = 15_000;
const TICK_STALL_MS = 120_000;
const SL_BREACH_GRACE_MS = 3_000;
const ENTRY_FILL_WAIT_MS = 4_000;
const ENTRY_QUOTE_TIMEOUT_MS = 1_200;
const CLOSED_CANDLE_SETTLE_MS = 2_000;

function parseHhmmMinutes(hhmm: string | undefined, fallbackMin: number): number {
  if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return fallbackMin;
  return Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
}

interface StrategyState {
  strategyId: string;
  executionId: string;
  config: Breakout15MinConfig;
  userId: string;
  brokerAccountId: string;
  isPaperTrade: boolean;

  futureSymbol: string | null;
  futureExchange: string;
  refHigh: number | null;
  refLow: number | null;
  refCandleSet: boolean;
  dailyAtr: number | null;
  cprData: CprData | null;

  entryTriggered: 'LONG' | 'SHORT' | null;
  signalSide: 'CE' | 'PE' | null;
  optionSymbol: string | null;
  optionLotSize: number;
  optionTickSize: number;
  activeProduct: 'MIS' | 'NRML';
  entryOrderId: string | null;
  slOrderId: string | null;
  targetOrderId: string | null;
  stopLossPrice: number | null;
  targetPrice: number | null;
  entryPrice: number | null;
  initialSlPrice: number | null;
  entryFilled: boolean;
  setupTimestamp: number | null;
  setupName: string | null;
  tradesPlacedToday: number;
  dailyLossesCount: number;
  dailyRealizedPnlRs: number;
  logs: string[];

  dynamicAtr?: number;
  lastEma?: number | null;
  lastVwap?: number | null;
  initialRiskPoints?: number;
  isBreakevenTrailed: boolean;
  isProfitLockTrailed: boolean;
  isDynamicTrailingActive: boolean;
  isPartialBooked: boolean;
  highestPriceReached?: number;
  lowestPriceReached?: number;
  currentLtp?: number;
  currentPnlRs?: number;
  currentPnlPct?: number;
  peakPnlRs?: number;
  executedQty?: number;
  lastBrokerSlTrigger?: number;
  lastBrokerSlModifyTime?: number;
  slBreachAt?: number | null;

  lastEvalBarMs: number;
  lastHeartbeatMin: number;
  realtimeActive?: boolean;
  isExiting?: boolean;
  isMonitoringTick?: boolean;
  isProcessingTick?: boolean;
  tickGeneration: number;
  lastTickStartTime?: number;
  isPlacingTrade?: boolean;
  isSyncingOrderPush?: boolean;
  lastTickTime?: number;
  lastPnlLogTime?: number;
  lastEmitTime?: number;
  lastPersistedLogCount?: number;
  tickerUnsubscribe?: () => void;
  orderUnsubscribe?: () => void;
}

@Injectable()
export class Breakout15MinEngine implements OnModuleDestroy {
  private readonly logger = new Logger(Breakout15MinEngine.name);
  private readonly running = new Map<string, StrategyState>();
  private readonly timers = new Map<string, ReturnType<typeof setInterval>>();
  private readonly latestClients = new Map<string, any>();
  private readonly candleCache = new Map<string, { candles: Candle[]; expiresAt: number; closedUntil: number }>();
  private now = (): Date => new Date();

  constructor(
    private readonly prisma: PrismaService,
    private readonly factory: BrokerClientFactory,
    private readonly tickerService: TickerService,
    private readonly orderGateway: OrderGateway,
  ) {}

  onModuleDestroy() {
    for (const [strategyId, timer] of this.timers) {
      clearInterval(timer);
      this.timers.delete(strategyId);
    }
    for (const state of this.running.values()) {
      this.stopRealtimeMonitor(state);
      unregisterSymbolHolder(state.strategyId);
    }
    this.running.clear();
    this.latestClients.clear();
    this.candleCache.clear();
  }

  private async placeOrder(state: StrategyState, params: OrderParams): Promise<string> {
    const placed = await this.orderGateway.place(state.userId, state.brokerAccountId, params, {
      strategyId: state.strategyId,
      executionId: state.executionId,
      estimatedPrice: params.price || state.currentLtp || state.entryPrice || undefined,
    });
    return placed.orderId;
  }

  async start(strategyId: string): Promise<{ executionId: string }> {
    if (this.running.has(strategyId)) return { executionId: this.running.get(strategyId)!.executionId };

    const strategy = await this.prisma.strategy.findUnique({
      where: { id: strategyId },
      include: { brokerAccount: true },
    });
    if (!strategy) throw new Error('Strategy not found');

    let brokerAccount = strategy.brokerAccount;
    if (!brokerAccount) {
      brokerAccount = await this.prisma.brokerAccount.findFirst({
        where: { userId: strategy.userId, isActive: true },
      });
      if (!brokerAccount) throw new Error('No active broker account found');
      await this.prisma.strategy.update({ where: { id: strategyId }, data: { brokerAccountId: brokerAccount.id } });
    }

    const config: Breakout15MinConfig = JSON.parse(strategy.config);
    const resumedLogs = await loadResumableLogs(this.prisma, strategyId);
    await this.prisma.strategyExecution.updateMany({
      where: { strategyId, status: 'RUNNING' },
      data: { status: 'STOPPED', stoppedAt: new Date() },
    });
    const execution = await this.prisma.strategyExecution.create({ data: { strategyId, status: 'RUNNING' } });
    await this.prisma.strategy.update({ where: { id: strategyId }, data: { isActive: true } });

    const day = await recoverTodaysTrades({
      prisma: this.prisma,
      factory: this.factory,
      strategyId,
      isPaper: Boolean((strategy as any).isPaperTrade),
      brokerAccount,
    });

    const isStockOnly = config.instrumentType === 'STOCK' && config.symbol !== 'AUTO';
    const state: StrategyState = {
      strategyId,
      executionId: execution.id,
      config,
      userId: strategy.userId,
      brokerAccountId: brokerAccount.id,
      isPaperTrade: Boolean((strategy as any).isPaperTrade),
      futureSymbol: isStockOnly ? config.symbol : null,
      futureExchange: isStockOnly ? config.exchange : 'NFO',
      refHigh: null,
      refLow: null,
      refCandleSet: false,
      dailyAtr: null,
      cprData: null,
      entryTriggered: null,
      signalSide: null,
      optionSymbol: null,
      optionLotSize: this.getLotSizeForUnderlying(config.symbol),
      optionTickSize: 0.05,
      activeProduct: config.product === 'NRML' ? 'NRML' : 'MIS',
      entryOrderId: null,
      slOrderId: null,
      targetOrderId: null,
      stopLossPrice: null,
      targetPrice: null,
      entryPrice: null,
      initialSlPrice: null,
      entryFilled: false,
      setupTimestamp: null,
      setupName: null,
      tradesPlacedToday: day.trades,
      dailyLossesCount: day.realizedPnlRs < 0 ? 1 : 0,
      dailyRealizedPnlRs: day.realizedPnlRs,
      logs: resumedLogs,
      isBreakevenTrailed: false,
      isProfitLockTrailed: false,
      isDynamicTrailingActive: false,
      isPartialBooked: false,
      lastEvalBarMs: 0,
      lastHeartbeatMin: -1,
      tickGeneration: 0,
    };

    this.running.set(strategyId, state);
    if (!state.isPaperTrade) {
      const idxRoot = this.isIndexConfig(config) ? this.resolveIndexRoot(config.symbol) : null;
      registerSymbolHolder(strategyId, state.brokerAccountId, `15-Min Breakout (${strategy.name})`, (sym) => {
        if (state.optionSymbol && normalizeSymbol(state.optionSymbol) === sym) return true;
        if (idxRoot && (state.entryTriggered || state.isPlacingTrade) && sym === idxRoot) return true;
        if (!state.optionSymbol && state.entryTriggered && state.futureSymbol && normalizeSymbol(state.futureSymbol) === sym) return true;
        return false;
      });
    }

    if (resumedLogs.length > 0) {
      this.log(state, `🔁 Engine reconnected — resuming console (${config.symbol}:${config.exchange}, ${state.isPaperTrade ? 'PAPER' : 'LIVE'})`);
    } else {
      const tf = config.entryTimeframe ?? '5min';
      this.log(
        state,
        `▶ 15-Min Breakout Strategy started — ${config.symbol}:${config.exchange} | Mode: ${state.isPaperTrade ? 'PAPER' : 'LIVE'} | TF: ${tf} | RR: 1:${(config.riskRewardRatio ?? 2.0).toFixed(1)} | BE: +${(config.breakevenTriggerR ?? 1.2).toFixed(1)}R | Traps: ${config.enableTrapReversal !== false ? 'ON' : 'OFF'} | 1-Loss Shield: ${config.maxLossesPerDay ?? 1}`,
      );
    }

    if (day.trades > 0 || day.realizedPnlRs !== 0) {
      this.log(
        state,
        `📊 [STATE RECOVERY] Restored today's state: ${day.trades}/${config.maxTradesPerDay} trades | Realized P&L: ₹${day.realizedPnlRs.toFixed(2)} [${day.source}]`,
      );
    }

    if (await this.recoverOpenPosition(state, brokerAccount)) {
      if (state.tradesPlacedToday < 1) state.tradesPlacedToday = 1;
      await this.persistLogs(state, true);
      const recTimer = setInterval(() => this.runTickGuarded(strategyId), TICK_INTERVAL_MS);
      this.timers.set(strategyId, recTimer);
      void this.runTickGuarded(strategyId);
      return { executionId: execution.id };
    }

    if (state.tradesPlacedToday >= config.maxTradesPerDay) {
      this.log(state, `⛔ Max daily trade cap (${config.maxTradesPerDay}) already reached today. Strategy completed.`);
      await this.persistLogs(state, true);
      await this.stopWithStatus(strategyId, 'COMPLETED', '⛔ Auto-Stopped: Max daily trade cap reached');
      return { executionId: execution.id };
    }

    if (config.enableDailyPnLLock !== false) {
      if (config.targetRs && state.dailyRealizedPnlRs >= config.targetRs) {
        this.log(state, `🎯 Daily target achieved (+₹${state.dailyRealizedPnlRs.toFixed(2)}). Strategy completed.`);
        await this.persistLogs(state, true);
        await this.stopWithStatus(strategyId, 'COMPLETED', '🎯 Auto-Stopped: Daily target reached');
        return { executionId: execution.id };
      }
      if (config.stopLossRs && state.dailyRealizedPnlRs <= -config.stopLossRs) {
        this.log(state, `🛑 Daily max loss limit reached (-₹${Math.abs(state.dailyRealizedPnlRs).toFixed(2)}). Strategy completed.`);
        await this.persistLogs(state, true);
        await this.stopWithStatus(strategyId, 'COMPLETED', '🛑 Auto-Stopped: Daily loss limit reached');
        return { executionId: execution.id };
      }
    }

    await this.persistLogs(state, true);
    const timer = setInterval(() => this.runTickGuarded(strategyId), TICK_INTERVAL_MS);
    this.timers.set(strategyId, timer);

    this.initialCatchup(strategyId)
      .then(() => this.runTickGuarded(strategyId))
      .catch((e) => this.logger.error(`Catch-up error: ${e?.message}`));

    return { executionId: execution.id };
  }

  private runTickGuarded(strategyId: string) {
    const state = this.running.get(strategyId);
    if (!state) return;
    if (state.isProcessingTick) {
      if (state.lastTickStartTime && Date.now() - state.lastTickStartTime > TICK_STALL_MS) {
        state.tickGeneration++;
        state.isProcessingTick = false;
        this.log(state, `⚠️ Tick watchdog reset after ${(TICK_STALL_MS / 1000).toFixed(0)}s stall (gen ${state.tickGeneration}).`);
      } else {
        return;
      }
    }
    void this.tick(strategyId).catch((e) => this.logger.error(`Tick error (${strategyId}): ${e?.message || e}`));
  }

  private async recoverOpenPosition(state: StrategyState, brokerAccount: any): Promise<boolean> {
    try {
      const pos = await findOpenPosition({
        prisma: this.prisma,
        factory: this.factory,
        strategyId: state.strategyId,
        executionId: state.executionId,
        isPaper: state.isPaperTrade,
        brokerAccount,
      });
      if (!pos) return false;

      const isOption =
        pos.exchange === 'NFO' || pos.exchange === 'BFO' || pos.symbol.endsWith('CE') || pos.symbol.endsWith('PE');
      const isLong = pos.side === 'LONG';
      const entry = pos.avgPrice;
      const fallbackRisk = Math.max(0.5, entry * 0.12);
      const sl = pos.slPrice ?? (isLong ? entry - fallbackRisk : entry + fallbackRisk);
      const risk = Math.max(0.5, Math.abs(entry - sl));
      const rr = state.config.riskRewardRatio ?? 2.0;

      state.entryTriggered = pos.side;
      state.optionSymbol = isOption ? pos.symbol : null;
      state.signalSide = isOption ? (pos.symbol.endsWith('PE') ? 'PE' : 'CE') : null;
      if (!isOption) state.futureSymbol = pos.symbol;
      state.activeProduct = pos.product === 'NRML' ? 'NRML' : state.config.product === 'NRML' ? 'NRML' : 'MIS';
      state.optionTickSize = isOption ? 0.05 : getInstrumentTickSize(pos.symbol, entry);
      state.entryPrice = entry;
      state.currentLtp = entry;
      state.currentPnlRs = 0;
      state.currentPnlPct = 0;
      state.peakPnlRs = 0;
      state.executedQty = pos.qty;
      state.config.qty = pos.qty;
      state.entryFilled = true;
      state.entryOrderId = pos.entryOrderId;
      state.slOrderId = pos.slOrderId;
      state.targetOrderId = pos.targetOrderId;
      state.stopLossPrice = sl;
      state.initialSlPrice = sl;
      state.initialRiskPoints = risk;
      state.targetPrice = pos.targetPrice ?? (isLong ? entry + risk * rr : entry - risk * rr);
      state.setupTimestamp = this.now().getTime();
      state.lowestPriceReached = entry;

      this.log(
        state,
        `🔄 [${pos.isPaper ? 'PAPER' : 'POWER'} RECOVERY] Re-adopted ${pos.symbol}: ${pos.qty} qty ${pos.side} @ ₹${entry.toFixed(2)} | SL: ₹${sl.toFixed(2)}${pos.slOrderId ? ` [${pos.slOrderId}]` : ''} | Target: ₹${state.targetPrice.toFixed(2)}`,
      );
      const notice = protectionNotice(pos);
      if (notice) this.log(state, notice);

      const client = brokerAccount?.accessToken ? this.factory.createClient(brokerAccount) : null;
      if (client) this.latestClients.set(state.strategyId, client);
      await this.startRealtimeMonitor(state, client);
      return true;
    } catch (err: any) {
      if (err instanceof PositionUnknownError) {
        await this.stopWithStatus(state.strategyId, 'STOPPED', `🛑 Start aborted: ${err.message}`);
        throw err;
      }
      this.logger.warn(`Position recovery failed for ${state.strategyId}: ${err?.message}`);
      return false;
    }
  }

  async stop(strategyId: string): Promise<void> {
    await this.stopWithStatus(strategyId, 'STOPPED', '⏹ Strategy stopped by user');
  }

  /** Safe shutdown: flattens any open position before cancelling protective orders; preserves autoStart on COMPLETED. */
  private async stopWithStatus(strategyId: string, status: 'COMPLETED' | 'STOPPED', logReason: string): Promise<void> {
    const state = this.running.get(strategyId);
    if (state) {
      this.log(state, logReason);
      let client: any = this.latestClients.get(strategyId) ?? null;
      if (!client && !state.isPaperTrade) {
        try {
          const account = await this.prisma.brokerAccount.findUnique({ where: { id: state.brokerAccountId } });
          if (account?.accessToken) client = this.factory.createClient(account);
        } catch (e: any) {
          this.log(state, `⚠ Could not create broker client during shutdown: ${e?.message || e}`);
        }
      }

      const slIdBefore = state.slOrderId;
      const targetIdBefore = state.targetOrderId;

      if (client && !state.isPaperTrade && state.entryOrderId && !state.entryFilled) {
        await this.cancelBrokerOrderSafe(client, state.entryOrderId);
      }

      let stillOpen = false;
      if (!state.isPaperTrade && state.entryTriggered && state.entryFilled) {
        if (client) {
          this.log(state, `🧯 Position still open on shutdown — squaring off before stopping.`);
          const kite = client?.['kite'] || client;
          const symbol = state.optionSymbol || state.futureSymbol || state.config.symbol;
          try {
            const px = state.currentLtp || state.entryPrice || 0;
            await this.exitPosition(state, client, px, 'FORCE_CLOSE', true);
          } catch (e: any) {
            this.log(state, `❌ Shutdown square-off failed: ${e?.message || e}`);
          }
          stillOpen = !!state.entryTriggered;
          if (!stillOpen) {
            try {
              const finalPos = await getLiveBrokerPosition(kite, symbol, this.logger, this.positionMatch(state));
              stillOpen = !!(finalPos.isOpen && finalPos.netQty !== 0);
            } catch {
              stillOpen = true;
            }
          }
        } else {
          stillOpen = true;
        }
        if (stillOpen) {
          this.log(state, `🚨 POSITION NOT CONFIRMED FLAT. Broker SL stays ACTIVE. Verify manually in Kite if needed.`);
        }
      } else if (state.isPaperTrade && state.entryTriggered) {
        const px = state.currentLtp || state.entryPrice || 0;
        await this.exitPosition(state, null, px, 'FORCE_CLOSE', true);
      }

      this.stopRealtimeMonitor(state);
      unregisterSymbolHolder(strategyId);
      clearInterval(this.timers.get(strategyId));
      this.timers.delete(strategyId);
      this.running.delete(strategyId);
      this.latestClients.delete(strategyId);

      if (client && !state.isPaperTrade && !stillOpen && (slIdBefore || targetIdBefore)) {
        await this.cancelBrokerOrderSafe(client, slIdBefore);
        await this.cancelBrokerOrderSafe(client, targetIdBefore);
      }

      await this.prisma.strategyExecution
        .update({
          where: { id: state.executionId },
          data: { status, stoppedAt: new Date(), logs: JSON.stringify(state.logs.slice(-MAX_ENGINE_LOGS)) },
        })
        .catch(() => {});
      emitStrategyUpdate(state.strategyId, state.logs, () => this.getState(state.strategyId));
    }
    const data = status === 'COMPLETED' ? { isActive: false } : { isActive: false, autoStart: false };
    await this.prisma.strategy.update({ where: { id: strategyId }, data }).catch(() => {});
  }

  isRunning(strategyId: string): boolean {
    return this.running.has(strategyId);
  }

  getLogs(strategyId: string): string[] {
    return this.running.get(strategyId)?.logs || [];
  }

  getState(strategyId: string) {
    const s = this.running.get(strategyId);
    if (!s) return null;
    const isOption = Boolean(s.optionSymbol && (s.optionSymbol.endsWith('CE') || s.optionSymbol.endsWith('PE')));
    const isLong = isOption || s.entryTriggered === 'LONG';
    const ltp = s.currentLtp || s.entryPrice || 0;
    const entry = s.entryPrice || 0;
    const pnlPoints = entry > 0 && ltp > 0 ? (isLong ? ltp - entry : entry - ltp) : 0;
    const currentQty = Math.abs(s.executedQty || s.config.qty);
    const calculatedPnlRs = pnlPoints * currentQty;
    const calculatedPnlPct = entry > 0 ? (pnlPoints / entry) * 100 : 0;

    return {
      entryTriggered: s.entryTriggered,
      tradesToday: s.tradesPlacedToday,
      optionSymbol: s.optionSymbol,
      futureSymbol: s.futureSymbol || s.config.symbol,
      entryPrice: s.entryPrice,
      currentLtp: ltp,
      stopLossPrice: s.stopLossPrice,
      targetPrice: s.targetPrice,
      pnlRs: s.currentPnlRs !== undefined && s.currentPnlRs !== 0 ? s.currentPnlRs : calculatedPnlRs,
      pnlPct: s.currentPnlPct !== undefined && s.currentPnlPct !== 0 ? s.currentPnlPct : calculatedPnlPct,
      peakPnlRs: s.peakPnlRs ?? 0,
      qty: currentQty,
      executedQty: s.executedQty,
      refHigh: s.refHigh,
      refLow: s.refLow,
      dynamicAtr: s.dynamicAtr,
      isBreakevenTrailed: s.isBreakevenTrailed,
      isProfitLockTrailed: s.isProfitLockTrailed,
      isDynamicTrailingActive: s.isDynamicTrailingActive,
      dailyRealizedPnlRs: s.dailyRealizedPnlRs || 0,
      isPaperTrade: s.isPaperTrade,
    };
  }

  async squareOff(strategyId: string): Promise<{ success: boolean; message: string }> {
    const state = this.running.get(strategyId);
    if (!state) return { success: false, message: 'Strategy is not running' };
    if (!state.entryTriggered || state.isExiting) {
      return { success: false, message: state.isExiting ? 'Exit order is already in progress' : 'No active open position to square off' };
    }

    const account = await this.prisma.brokerAccount.findUnique({ where: { id: state.brokerAccountId } });
    const client = account?.accessToken ? this.factory.createClient(account) : null;
    const symbol = state.optionSymbol || state.futureSymbol || state.config.symbol;
    const exchange = this.activeExchange(state, symbol);

    let exitPrice = state.currentLtp || state.entryPrice || 0;
    if (client && !state.isPaperTrade) {
      try {
        const ltpData = await withKiteRetry(() => client['kite'].getLTP([`${exchange}:${symbol}`]), 2);
        exitPrice = ltpData[`${exchange}:${symbol}`]?.last_price || exitPrice;
      } catch {}
    }

    this.log(state, `⚡ Manual Instant Square-Off requested by user @ ₹${exitPrice.toFixed(2)}`);
    await this.exitPosition(state, client, exitPrice, 'FORCE_CLOSE');
    await this.persistLogs(state, true);
    return { success: true, message: `Position squared off at ₹${exitPrice.toFixed(2)}` };
  }

  /**
   * Initializes today's Opening Range, CPR, Daily ATR, and bar cursor on mid-session start.
   * Never creates phantom/retroactive orders (real open positions are restored via recoverOpenPosition).
   */
  private async initialCatchup(strategyId: string) {
    const state = this.running.get(strategyId);
    if (!state) return;

    const now = this.now();
    const hhmm = getIstHhmm(now);
    if (hhmm < 9 * 60 + 30) return;

    const account = await this.prisma.brokerAccount.findUnique({ where: { id: state.brokerAccountId } });
    if (!account?.accessToken) return;
    const client = this.factory.createClient(account);
    this.latestClients.set(strategyId, client);

    try {
      await this.ensureSignalSymbol(state, client);
      if (!state.futureSymbol) return;

      const todayStr = getIstDateStr(now);
      const candles15 = await this.fetchCandlesForSymbol(client, state.futureSymbol, '15minute', now, state.futureExchange);
      const or = computeOpeningRange(candles15, todayStr, 15);
      if (!or) {
        this.log(state, `⏳ Opening 15m range not formed yet for ${state.futureSymbol}.`);
        await this.persistLogs(state, true);
        return;
      }

      state.refHigh = or.high;
      state.refLow = or.low;
      state.refCandleSet = true;
      state.dailyAtr = computeDailyAtrFromBars(candles15, todayStr);
      const prevOhlc = await this.fetchPreviousDayOHLC(client, state.futureSymbol, state.futureExchange, now);
      state.cprData = computeCprLevels(prevOhlc, state.config.cprNarrowThresholdPct ?? 0.18);

      // Advance bar cursor to latest closed candle so mid-session start only evaluates fresh closes going forward
      const { interval, minutes } = this.resolveEntryTimeframe(state.config.entryTimeframe);
      const candlesLower = filterClosedCandles(
        await this.fetchCandlesForSymbol(client, state.futureSymbol, interval, now, state.futureExchange),
        now,
        minutes,
      );
      if (candlesLower.length > 0) {
        state.lastEvalBarMs = candlesLower[candlesLower.length - 1].date.getTime();
      }

      const orAtrInfo = state.dailyAtr ? ` (${((or.range / state.dailyAtr) * 100).toFixed(0)}% of 14D ATR)` : '';
      this.log(state, `📊 [CATCH-UP] ${state.futureSymbol} OR Set — H: ₹${or.high} | L: ₹${or.low} | Range: ₹${or.range.toFixed(1)}${orAtrInfo}`);
      if (state.cprData) {
        this.log(
          state,
          `🎯 CPR: Pivot ₹${state.cprData.pivot.toFixed(1)} | Width ${state.cprData.widthPct.toFixed(3)}% (${state.cprData.isNarrow ? 'NARROW' : state.cprData.isWide ? 'WIDE' : 'NORMAL'})`,
        );
      }
      await this.persistLogs(state, true);
    } catch (err: any) {
      this.log(state, `⚠ Initial catch-up notice: ${err?.message || err}`);
      await this.persistLogs(state, true);
    }
  }

  private async tick(strategyId: string) {
    const state = this.running.get(strategyId);
    if (!state) return;

    const myGen = state.tickGeneration;
    state.isProcessingTick = true;
    state.lastTickStartTime = Date.now();

    try {
      const now = this.now();
      const hhmm = getIstHhmm(now);
      const stale = () => state.tickGeneration !== myGen || !this.running.has(strategyId);

      if (hhmm < 9 * 60 + 15 || hhmm >= 15 * 60 + 30) {
        if (hhmm < 9 * 60 + 15) this.resetDailyState(state);
        return;
      }

      const account = await this.prisma.brokerAccount.findUnique({ where: { id: state.brokerAccountId } });
      if (!account?.accessToken || stale()) return;
      const client = this.factory.createClient(account);
      this.latestClients.set(strategyId, client);
      const kite = client['kite'];
      const { config } = state;
      const todayStr = getIstDateStr(now);

      // 1. EOD mandatory square-off (per-strategy squareOffTime, default 15:05, max 15:15 IST)
      const squareOffHhmm = parseSquareOffHhmm(config);
      if (hhmm >= squareOffHhmm) {
        if (state.entryTriggered) {
          const sym = state.optionSymbol || state.futureSymbol || config.symbol;
          const exch = this.activeExchange(state, sym);
          let ltp = state.currentLtp || state.entryPrice || 0;
          if (!ltp || !state.isPaperTrade) {
            const q = await withKiteRetry(() => kite.getLTP([`${exch}:${sym}`]), 2).catch(() => ({} as Record<string, any>));
            ltp = q[`${exch}:${sym}`]?.last_price || ltp;
          }
          this.log(state, `⏰ ${formatHhmm(squareOffHhmm)} IST Intraday EOD cutoff reached — squaring off ${sym} @ ₹${ltp.toFixed(2)}`);
          await this.exitPosition(state, client, ltp, 'EOD');
        }
        await this.persistLogs(state, true);
        await this.stopWithStatus(strategyId, 'COMPLETED', `🕒 ${formatHhmm(squareOffHhmm)} IST session ended cleanly.`);
        return;
      }

      // 2. If position is open: reconcile broker status + fallback LTP check + manage exits
      if (state.entryTriggered) {
        await this.reconcileOpenPosition(state, client, account, now);
        return;
      }

      // 3. Daily caps / shields before scanning
      if (state.tradesPlacedToday >= config.maxTradesPerDay) {
        this.log(state, `⛔ Max daily trade cap (${config.maxTradesPerDay}) reached.`);
        await this.persistLogs(state, true);
        await this.stopWithStatus(strategyId, 'COMPLETED', '⛔ Auto-Stopped: Max daily trade cap reached');
        return;
      }

      const maxLossesAllowed = config.maxLossesPerDay ?? 1;
      if (state.dailyLossesCount >= maxLossesAllowed) {
        if (hhmm % 30 === 0 && state.lastHeartbeatMin !== hhmm) {
          state.lastHeartbeatMin = hhmm;
          this.log(state, `🛡 [1-LOSS SHIELD ACTIVE] Daily loss cap reached (${state.dailyLossesCount}/${maxLossesAllowed}). Halting new entries.`);
          await this.persistLogs(state);
        }
        return;
      }

      if (hhmm >= 14 * 60 + 45) return;

      // 4. Resolve signal symbol & Opening Range
      await this.ensureSignalSymbol(state, client);
      if (stale() || !state.futureSymbol) return;

      if (!state.refCandleSet) {
        if (hhmm < 9 * 60 + 30) {
          if (hhmm % 5 === 0 && state.lastHeartbeatMin !== hhmm) {
            state.lastHeartbeatMin = hhmm;
            this.log(state, `⏳ Waiting for 09:30 IST 15-min Opening Range on ${state.futureSymbol}...`);
            await this.persistLogs(state);
          }
          return;
        }
        const candles15 = await this.fetchCandlesForSymbol(client, state.futureSymbol, '15minute', now, state.futureExchange);
        if (stale()) return;
        const or = computeOpeningRange(candles15, todayStr, 15);
        if (!or) return;
        state.refHigh = or.high;
        state.refLow = or.low;
        state.refCandleSet = true;
        state.dailyAtr = computeDailyAtrFromBars(candles15, todayStr);
        const prevOhlc = await this.fetchPreviousDayOHLC(client, state.futureSymbol, state.futureExchange, now);
        state.cprData = computeCprLevels(prevOhlc, config.cprNarrowThresholdPct ?? 0.18);
        const orAtrInfo = state.dailyAtr ? ` (${((or.range / state.dailyAtr) * 100).toFixed(0)}% of 14D ATR)` : '';
        this.log(state, `📊 15-Min Opening Range Set — H: ₹${or.high} | L: ₹${or.low} | Range: ₹${or.range.toFixed(1)}${orAtrInfo}`);
        if (state.cprData) {
          this.log(
            state,
            `🎯 CPR: Pivot ₹${state.cprData.pivot.toFixed(1)} | Width ${state.cprData.widthPct.toFixed(3)}% (${state.cprData.isNarrow ? 'NARROW' : state.cprData.isWide ? 'WIDE' : 'NORMAL'})`,
          );
        }
      }

      // 5. Evaluate latest completed candle
      const { interval, minutes } = this.resolveEntryTimeframe(config.entryTimeframe);
      const rawCandles = await this.fetchCandlesForSymbol(client, state.futureSymbol, interval, now, state.futureExchange, true);
      if (stale()) return;
      const closedCandles = filterClosedCandles(rawCandles, now, minutes);
      if (closedCandles.length < 20) return;

      const latest = closedCandles[closedCandles.length - 1];
      const latestMs = latest.date.getTime();
      if (latestMs <= state.lastEvalBarMs) return;
      state.lastEvalBarMs = latestMs;

      const deadStart = config.enableMiddayChopFilter !== false ? parseHhmmMinutes(config.middayDeadZoneStart, 12 * 60) : null;
      const deadEnd = config.enableMiddayChopFilter !== false ? parseHhmmMinutes(config.middayDeadZoneEnd, 13 * 60) : null;
      const primeCutoff =
        config.primeWindowEndTime && config.primeWindowEndTime !== 'ALL_DAY'
          ? parseHhmmMinutes(config.primeWindowEndTime, squareOffHhmm)
          : squareOffHhmm;
      const entryCutoff = config.entryCutoffTime
        ? parseHhmmMinutes(config.entryCutoffTime, squareOffHhmm)
        : squareOffHhmm;
      const effectiveCutoff = Math.min(primeCutoff, entryCutoff, squareOffHhmm);
      if (hhmm >= effectiveCutoff) {
        await this.persistLogs(state);
        return;
      }
      const isIdx = this.isIndexConfig(config);

      const or: OpeningRange = {
        high: state.refHigh!,
        low: state.refLow!,
        mid: (state.refHigh! + state.refLow!) / 2,
        range: state.refHigh! - state.refLow!,
      };

      const signal = detectBreakout15MinSignal({
        candles: closedCandles,
        todayIst: todayStr,
        openingRange: or,
        dailyAtr: state.dailyAtr,
        cpr: state.cprData,
        isIndex: isIdx,
        trailingEmaPeriod: config.trailingEmaPeriod ?? 15,
        enableOrb: true,
        enableTrapReversal: config.enableTrapReversal !== false,
        enableRetestConfirmation: config.enableRetestConfirmation !== false,
        enableVwapFilter: config.enableVwapFilter !== false,
        enableRsiFilter: config.enableRsiFilter !== false,
        enableCprFilter: config.enableCprFilter !== false,
        enableCprSupportResistance: config.enableCprSupportResistance !== false,
        enableVolumeFilter: config.enableVolumeFilter === true,
        minRvol: config.minRvol ?? 1.1,
        adxMinTrend: config.adxThreshold ?? 22,
        adxMaxTrap: config.adxMaxTrap ?? 25,
        maxOrAtrRatio: config.maxOrAtrRatio ?? 0.55,
        maxOpeningRangePts: config.maxOpeningRangePts,
        trapSlBufferPts: config.trapSlBufferPts,
        orbCutoffHhmm: Math.min(effectiveCutoff, 12 * 60),
        trapCutoffHhmm: Math.min(effectiveCutoff, 13 * 60 + 30),
        deadZoneStartHhmm: deadStart,
        deadZoneEndHhmm: deadEnd,
      });

      if (hhmm % 5 === 0 && state.lastHeartbeatMin !== hhmm) {
        state.lastHeartbeatMin = hhmm;
        this.log(state, `[${state.futureSymbol}] 👀 Scanning ${interval} close ₹${latest.close.toFixed(1)} | OR: ₹${or.low.toFixed(1)}–₹${or.high.toFixed(1)}`);
      }

      if (!signal) {
        await this.persistLogs(state);
        return;
      }

      if (config.enableMarketTrendFilter !== false && !isIdx) {
        const trendCheck = await this.checkMarketTrendAlignment(client, signal.side);
        if (!trendCheck.isAligned) {
          this.log(state, `⏳ Market Filter: ${trendCheck.reason}. Skipping ${signal.setup}.`);
          await this.persistLogs(state);
          return;
        }
      }

      state.dynamicAtr = signal.atr14;
      state.lastEma = signal.emaTrailing;
      state.lastVwap = signal.vwap;
      this.log(state, `🚀 [${signal.setup}] ${signal.reason}`);
      logSignal('SETUP', state.strategyId, { accepted: true, setup: signal.setup, side: signal.side, price: signal.entryPrice });

      await this.placeBreakoutTrade(strategyId, state, client, account, signal);
      await this.persistLogs(state, true);
    } catch (err: any) {
      this.log(state, `❌ Tick error: ${err?.message || err}`);
      await this.persistLogs(state);
    } finally {
      if (state.tickGeneration === myGen) {
        state.isProcessingTick = false;
      }
    }
  }

  private async reconcileOpenPosition(state: StrategyState, client: any, account: any, now: Date) {
    const kite = client?.['kite'];
    const sym = state.optionSymbol || state.futureSymbol || state.config.symbol;
    const exch = this.activeExchange(state, sym);

    if (!state.isPaperTrade && kite?.getPositions) {
      try {
        const brokerStatus = await getLiveBrokerPosition(kite, sym, this.logger, this.positionMatch(state));
        if (!brokerStatus.isOpen && state.entryFilled) {
          this.log(state, `ℹ [BROKER SYNC] ${sym} is flat on Zerodha. Reconciling exit.`);
          await safeCancelPendingOrders(kite, client, [state.slOrderId, state.targetOrderId], this.logger);
          this.stopRealtimeMonitor(state);

          const isOption = !!state.optionSymbol;
          const exitSide: 'BUY' | 'SELL' = isOption || state.entryTriggered === 'LONG' ? 'SELL' : 'BUY';
          const exitDetails = await getCompletedBrokerExitDetails(
            kite,
            sym,
            state.slOrderId,
            state.targetOrderId,
            exitSide,
            this.logger,
            this.positionMatch(state),
          );
          const actualExit = exitDetails.exitPrice > 0 ? exitDetails.exitPrice : state.stopLossPrice || state.entryPrice || 0;
          const qty = exitDetails.filledQty > 0 ? exitDetails.filledQty : state.executedQty || state.config.qty;
          await this.trackOrder(
            state,
            account,
            state.executionId,
            {
              symbol: sym,
              exchange: exch,
              side: exitSide,
              orderType: (exitDetails.orderType as any) || 'SL',
              product: state.activeProduct,
              qty,
              price: actualExit,
            },
            exitDetails.orderId,
            state.strategyId,
          );
          const isLong = isOption || state.entryTriggered === 'LONG';
          const reason = isLong ? (actualExit >= (state.entryPrice || actualExit) ? 'TARGET' : 'SL') : actualExit <= (state.entryPrice || actualExit) ? 'TARGET' : 'SL';
          await this.finalizeClosedTrade(state, actualExit, qty, reason, 'BROKER_SYNC');
          return;
        }
      } catch (e: any) {
        this.logger.debug?.(`Broker sync notice: ${e?.message}`);
      }
    }

    // Fallback price poll + runner 5m EMA exit check
    try {
      const q = await withKiteRetry(() => kite.getLTP([`${exch}:${sym}`]), 2);
      const ltp = q[`${exch}:${sym}`]?.last_price;
      if (ltp > 0) {
        await this.evaluatePositionOnPrice(state, client, ltp, now.getTime());
      }
    } catch {}

    // If runner mode is explicitly enabled, check 5m Futures EMA15 candle-close exit
    if (
      state.entryTriggered &&
      state.config.enableUncappedMomentum === true &&
      state.config.enableEmaVwapTrailing !== false &&
      !state.config.exitExactAtTarget &&
      state.futureSymbol
    ) {
      try {
        const bars5m = filterClosedCandles(
          await this.fetchCandlesForSymbol(client, state.futureSymbol, '5minute', now, state.futureExchange),
          now,
          5,
        );
        if (bars5m.length >= 20) {
          const last = bars5m[bars5m.length - 1];
          const isOption = !!state.optionSymbol;
          const isLong = isOption || state.entryTriggered === 'LONG';
          const ltp = state.currentLtp || state.entryPrice || 0;
          const risk = state.initialRiskPoints || 1;
          const rNow = state.entryPrice ? (isLong ? ltp - state.entryPrice : state.entryPrice - ltp) / risk : 0;
          const emaArr = this.calculateEMA(bars5m, state.config.trailingEmaPeriod || 15);
          const curEma = emaArr[bars5m.length - 1];
          state.lastEma = curEma;
          const futIsLong = state.signalSide
            ? state.signalSide === 'CE'
            : state.optionSymbol
              ? !state.optionSymbol.endsWith('PE')
              : state.entryTriggered === 'LONG';
          if (curEma !== null && rNow >= 0.5 && (futIsLong ? last.close < curEma : last.close > curEma)) {
            this.log(state, `📉 [RUNNER EMA EXIT] Futures 5m close ₹${last.close.toFixed(1)} crossed ${state.config.trailingEmaPeriod || 15}-EMA ₹${curEma.toFixed(1)}. Exiting @ ₹${ltp.toFixed(2)}.`);
            await this.exitPosition(state, client, ltp, 'TARGET');
          }
        }
      } catch {}
    }

    await this.persistLogs(state);
  }

  private async startRealtimeMonitor(state: StrategyState, client: any) {
    if (!state.entryTriggered) return;
    const symbol = state.optionSymbol || state.futureSymbol || state.config.symbol;
    const exchange = this.activeExchange(state, symbol);

    try {
      await this.tickerService.subscribeFullSymbols(state.brokerAccountId, [`${exchange}:${symbol}`]);
      this.log(state, `📡 Live tracking activated for ${exchange}:${symbol}`);
    } catch {
      await this.tickerService.subscribeSymbol(state.brokerAccountId, symbol).catch(() => {});
    }

    state.realtimeActive = true;

    // WebSocket Order Postbacks (no REST getOrders polling on ticks!)
    state.orderUnsubscribe?.();
    state.orderUnsubscribe = this.tickerService.registerOrderListener((accountId, update) => {
      if (accountId !== state.brokerAccountId) return;
      void this.handleOrderPostback(state, client, update);
    });

    state.tickerUnsubscribe?.();
    state.tickerUnsubscribe = this.tickerService.registerListener((ticks) => {
      if (!state.entryTriggered || state.isExiting || state.isMonitoringTick) return;
      const px = ticks[symbol] || ticks[`${exchange}:${symbol}`] || ticks[`NFO:${symbol}`] || ticks[`NSE:${symbol}`] || ticks[`BFO:${symbol}`];
      if (!px || !(px > 0)) return;
      state.isMonitoringTick = true;
      void this.evaluatePositionOnPrice(state, client, px, this.now().getTime()).finally(() => {
        state.isMonitoringTick = false;
      });
    });
  }

  private async handleOrderPostback(state: StrategyState, client: any, update: OrderUpdateEvent) {
    if (state.isSyncingOrderPush || !state.entryTriggered) return;
    const oid = update.orderId;
    if (!oid) return;
    if (oid !== state.entryOrderId && oid !== state.slOrderId && oid !== state.targetOrderId) return;

    state.isSyncingOrderPush = true;
    try {
      const status = String(update.status || '').toUpperCase();
      if (oid === state.slOrderId && status === 'COMPLETE') {
        const fillPx = Number(update.averagePrice) || state.stopLossPrice || state.entryPrice || 0;
        const isLong = !!state.optionSymbol || state.entryTriggered === 'LONG';
        const isProfit = state.entryPrice ? (isLong ? fillPx >= state.entryPrice : fillPx <= state.entryPrice) : false;
        this.log(state, `🛑 [WS POSTBACK] Zerodha SL order (${oid}) filled @ ₹${fillPx.toFixed(2)}`);
        await this.exitPosition(state, client, fillPx, isProfit ? 'TARGET' : 'SL');
      } else if (oid === state.targetOrderId && status === 'COMPLETE') {
        const fillPx = Number(update.averagePrice) || state.targetPrice || state.entryPrice || 0;
        this.log(state, `🎯 [WS POSTBACK] Zerodha Target order (${oid}) filled @ ₹${fillPx.toFixed(2)}`);
        await this.exitPosition(state, client, fillPx, 'TARGET');
      } else if (oid === state.slOrderId && (status === 'REJECTED' || status === 'CANCELLED') && state.entryFilled && !state.isExiting) {
        this.log(state, `🚨 [WS POSTBACK] Protective SL order ${oid} was ${status}: ${update.statusMessage || 'N/A'}. Flattening for safety!`);
        await this.exitPosition(state, client, state.currentLtp || state.entryPrice || 0, 'FORCE_CLOSE');
      }
    } finally {
      state.isSyncingOrderPush = false;
    }
  }

  private async evaluatePositionOnPrice(state: StrategyState, client: any, currentPrice: number, nowMs: number) {
    if (!state.entryTriggered || !state.entryPrice || state.isExiting) return;

    const symbol = state.optionSymbol || state.futureSymbol || state.config.symbol;
    const isOption = !!state.optionSymbol;
    const isLong = isOption || state.entryTriggered === 'LONG';
    const symTickSize = isOption ? state.optionTickSize : getInstrumentTickSize(symbol, state.entryPrice);

    state.lastTickTime = nowMs;
    state.currentLtp = currentPrice;

    const currentQty = Math.abs(state.executedQty || state.config.qty);
    const pnlPoints = isLong ? currentPrice - state.entryPrice : state.entryPrice - currentPrice;
    const pnlRs = pnlPoints * currentQty;
    const pnlPct = (pnlPoints / state.entryPrice) * 100;
    state.currentPnlRs = pnlRs;
    state.currentPnlPct = pnlPct;
    state.peakPnlRs = Math.max(state.peakPnlRs || 0, pnlRs);

    if (isLong) state.highestPriceReached = Math.max(state.highestPriceReached || currentPrice, currentPrice);
    else state.lowestPriceReached = Math.min(state.lowestPriceReached || currentPrice, currentPrice);

    // 1. EOD cutoff
    if (getIstHhmm(new Date(nowMs)) >= parseSquareOffHhmm(state.config)) {
      await this.exitPosition(state, client, currentPrice, 'EOD');
      return;
    }

    // 2. Exact Target/SL rupee mode
    if (state.config.exitExactAtTarget) {
      const exactTgt = state.config.targetRs > 0 ? state.config.targetRs : 500;
      const exactSl = state.config.stopLossRs > 0 ? state.config.stopLossRs : 500;
      if (pnlRs >= exactTgt) {
        this.log(state, `🎯 [EXACT TARGET] +₹${pnlRs.toFixed(2)} >= ₹${exactTgt}. Exiting.`);
        await this.exitPosition(state, client, currentPrice, 'TARGET');
        return;
      }
      if (pnlRs <= -exactSl) {
        this.log(state, `🛑 [EXACT SL] -₹${Math.abs(pnlRs).toFixed(2)} <= -₹${exactSl}. Exiting.`);
        await this.exitPosition(state, client, currentPrice, 'SL');
        return;
      }
    }

    const risk = state.initialRiskPoints || Math.max(0.5, Math.abs(state.entryPrice - (state.stopLossPrice || state.entryPrice)));
    const peakFavPts = isLong
      ? (state.highestPriceReached || currentPrice) - state.entryPrice
      : state.entryPrice - (state.lowestPriceReached || currentPrice);

    // 3. Breakeven Lock (+1.2R default -> lock +0.2R)
    const beTriggerR = state.config.breakevenTriggerR ?? 1.2;
    if (!state.config.exitExactAtTarget && state.config.enableBreakevenTrail !== false && !state.isBreakevenTrailed && peakFavPts >= risk * beTriggerR) {
      const lockPts = risk * 0.2;
      const bePx = roundToInstrumentTick(isLong ? state.entryPrice + lockPts : state.entryPrice - lockPts, symTickSize);
      state.stopLossPrice = this.ratchetSl(state, bePx, isLong);
      state.isBreakevenTrailed = true;
      this.log(state, `🛡 Breakeven Lock (+${beTriggerR.toFixed(1)}R reached): SL moved to ₹${state.stopLossPrice!.toFixed(2)} (+0.2R locked)`);
      await this.updateBrokerSlSafe(client, client?.['kite'], state, symbol);
    }

    // 4. Profit Lock (+1.5R -> lock +0.5R)
    if (!state.config.exitExactAtTarget && !state.isProfitLockTrailed && peakFavPts >= risk * 1.5) {
      state.isProfitLockTrailed = true;
      const lockPx = roundToInstrumentTick(isLong ? state.entryPrice + risk * 0.5 : state.entryPrice - risk * 0.5, symTickSize);
      state.stopLossPrice = this.ratchetSl(state, lockPx, isLong);
      this.log(state, `🔒 Profit Lock (+1.5R reached): SL moved to ₹${state.stopLossPrice!.toFixed(2)} (+0.5R locked)`);
      await this.updateBrokerSlSafe(client, client?.['kite'], state, symbol);
    }

    // 5. Multi-Lot Partial Booking ("Banker & Runner")
    const lotSize = state.optionLotSize || this.getLotSizeForUnderlying(state.config.symbol || '');
    const partialR = state.config.partialBookingR ?? 1.8;
    if (
      state.config.enablePartialBooking !== false &&
      !state.config.exitExactAtTarget &&
      !state.isPartialBooked &&
      peakFavPts >= risk * partialR &&
      currentQty >= 2 * lotSize
    ) {
      const pct = (state.config.partialBookingPct ?? 50) / 100;
      const bookLots = Math.max(1, Math.floor((currentQty / lotSize) * pct));
      const bookQty = bookLots * lotSize;
      const remQty = currentQty - bookQty;
      if (bookQty > 0 && remQty > 0) {
        state.isPartialBooked = true;
        state.executedQty = remQty;
        const exitSide = isLong ? 'SELL' : 'BUY';
        if (state.isPaperTrade) {
          const partialId = `PAPER_PARTIAL_${Date.now().toString(36).toUpperCase()}`;
          const account = await this.prisma.brokerAccount.findUnique({ where: { id: state.brokerAccountId } }).catch(() => null);
          if (account) {
            await this.trackOrder(
              state,
              account,
              state.executionId,
              { symbol, exchange: this.activeExchange(state, symbol), side: exitSide, orderType: 'MARKET', product: state.activeProduct, qty: bookQty, price: currentPrice },
              partialId,
              state.strategyId,
            );
          }
          await this.prisma.order
            .updateMany({ where: { executionId: state.executionId, isPaperTrade: true, status: 'OPEN' }, data: { qty: remQty } })
            .catch(() => {});
        } else if (client) {
          await this.placeOrder(state, {
            symbol,
            exchange: this.activeExchange(state, symbol),
            side: exitSide,
            orderType: 'MARKET',
            product: state.activeProduct,
            qty: bookQty,
            intent: 'EXIT',
          }).catch((e: any) => this.log(state, `⚠ Partial exit error: ${e?.message}`));
          if (state.slOrderId && state.slOrderId !== 'FAILED') {
            await client.modifyOrder?.(state.slOrderId, { quantity: remQty }).catch(() => {});
          }
        }
        const bePx = roundToInstrumentTick(isLong ? state.entryPrice + risk * 0.2 : state.entryPrice - risk * 0.2, symTickSize);
        state.stopLossPrice = this.ratchetSl(state, bePx, isLong);
        this.log(state, `💰 [PARTIAL BOOK] Booked ${bookQty} qty @ ₹${currentPrice.toFixed(2)} (+${partialR}R). Remaining ${remQty} qty SL at ₹${state.stopLossPrice!.toFixed(2)}.`);
        await this.updateBrokerSlSafe(client, client?.['kite'], state, symbol);
      }
    }

    // 6. Target Check (clean 2.0R target by default; uncapped runner only if explicitly enabled)
    if (!state.config.exitExactAtTarget && state.targetPrice) {
      const hitTarget = isLong ? currentPrice >= state.targetPrice : currentPrice <= state.targetPrice;
      if (hitTarget) {
        if (state.config.enableUncappedMomentum === true) {
          if (!state.isDynamicTrailingActive) {
            state.isDynamicTrailingActive = true;
            const lockPx = roundToInstrumentTick(isLong ? state.entryPrice + risk * 1.25 : state.entryPrice - risk * 1.25, symTickSize);
            state.stopLossPrice = this.ratchetSl(state, lockPx, isLong);
            this.log(state, `🚀 Target 1 Hit @ ₹${currentPrice.toFixed(2)}! Runner trailing activated (SL ₹${state.stopLossPrice!.toFixed(2)}).`);
            await this.updateBrokerSlSafe(client, client?.['kite'], state, symbol);
          }
        } else {
          this.log(state, `🎯 Target Hit @ ₹${currentPrice.toFixed(2)} (Target ₹${state.targetPrice.toFixed(2)}) | P&L: +₹${pnlRs.toFixed(2)}`);
          await this.exitPosition(state, client, currentPrice, 'TARGET');
          return;
        }
      }
    }

    // 7. Dynamic Peak Trail (only when uncapped runner is active)
    if (!state.config.exitExactAtTarget && state.isDynamicTrailingActive && state.config.enableTrailingSl !== false) {
      const trailDist = risk * 0.6;
      const cand = roundToInstrumentTick(
        isLong ? (state.highestPriceReached || currentPrice) - trailDist : (state.lowestPriceReached || currentPrice) + trailDist,
        symTickSize,
      );
      const nextSl = this.ratchetSl(state, cand, isLong);
      if (nextSl !== null && nextSl !== state.stopLossPrice) {
        state.stopLossPrice = nextSl;
        await this.updateBrokerSlSafe(client, client?.['kite'], state, symbol);
      }
    }

    // 7.5 Option Stagnation Time-Stop (cuts dead theta-bleeding trades after N min, default 45m)
    const stagMin = state.config.stagnationMinutes ?? (isOption ? 45 : 0);
    if (
      isOption &&
      !state.config.exitExactAtTarget &&
      stagMin > 0 &&
      !state.isPartialBooked &&
      !state.isDynamicTrailingActive &&
      state.setupTimestamp &&
      nowMs - state.setupTimestamp >= stagMin * 60_000
    ) {
      const rNow = pnlPoints / risk;
      if (rNow >= -0.35 && rNow <= 0.35) {
        this.log(state, `⏱ [STAGNATION ${stagMin}M] ${symbol} stuck near entry (${rNow.toFixed(2)}R). Exiting @ ₹${currentPrice.toFixed(2)} to avoid theta bleed.`);
        await this.exitPosition(state, client, currentPrice, 'TARGET');
        return;
      }
    }

    // 8. Stop Loss Check (with 3s grace in live mode so exchange SL-L can fill first)
    const isHitSl = state.stopLossPrice !== null && (isLong ? currentPrice <= state.stopLossPrice : currentPrice >= state.stopLossPrice);
    if (isHitSl) {
      if (!state.isPaperTrade && state.slOrderId && state.slOrderId !== 'FAILED') {
        if (!state.slBreachAt) {
          state.slBreachAt = nowMs;
          return;
        }
        if (nowMs - state.slBreachAt < SL_BREACH_GRACE_MS) return;
      }
      const isProfit = isLong ? currentPrice >= state.entryPrice : currentPrice <= state.entryPrice;
      this.log(state, `${isProfit ? '🎯 Trailing Stop Hit' : '🛑 Stop Loss Hit'} @ ₹${currentPrice.toFixed(2)} (SL ₹${state.stopLossPrice!.toFixed(2)}) | P&L: ₹${pnlRs.toFixed(2)}`);
      await this.exitPosition(state, client, currentPrice, isProfit ? 'TARGET' : 'SL');
      return;
    } else {
      state.slBreachAt = null;
    }

    if (nowMs - (state.lastEmitTime || 0) >= 500) {
      state.lastEmitTime = nowMs;
      emitStrategyUpdate(state.strategyId, state.logs, () => this.getState(state.strategyId));
    }
    if (nowMs - (state.lastPnlLogTime || 0) >= 30_000) {
      state.lastPnlLogTime = nowMs;
      this.log(
        state,
        `📊 [LIVE P&L] ${symbol}: ₹${currentPrice.toFixed(2)} | Entry: ₹${state.entryPrice.toFixed(2)} | SL: ₹${state.stopLossPrice?.toFixed(2)} | Tgt: ₹${state.targetPrice?.toFixed(2)} | P&L: ${pnlRs >= 0 ? '+' : ''}₹${pnlRs.toFixed(2)} (${pnlPct.toFixed(2)}%)`,
      );
      await this.persistLogs(state);
    }
  }

  private stopRealtimeMonitor(state: StrategyState) {
    state.tickerUnsubscribe?.();
    state.tickerUnsubscribe = undefined;
    state.orderUnsubscribe?.();
    state.orderUnsubscribe = undefined;
    state.realtimeActive = false;
  }

  private ratchetSl(state: StrategyState, candidate: number, isLong: boolean): number | null {
    const cur = state.stopLossPrice;
    if (cur === null || cur === undefined || !cur) return candidate;
    return isLong ? Math.max(cur, candidate) : Math.min(cur, candidate);
  }

  private async updateBrokerSlSafe(client: any, kite: any, state: StrategyState, symbol: string) {
    if (state.isPaperTrade || !state.slOrderId || state.slOrderId === 'FAILED' || !state.stopLossPrice) return;
    try {
      const symTick = state.optionSymbol ? state.optionTickSize : getInstrumentTickSize(symbol, state.stopLossPrice);
      const isLong = !!state.optionSymbol || state.entryTriggered === 'LONG';
      const triggerPrice = roundToInstrumentTick(state.stopLossPrice, symTick);
      const limitPrice = roundToInstrumentTick(isLong ? triggerPrice - symTick * 4 : triggerPrice + symTick * 4, symTick);

      if (state.lastBrokerSlTrigger !== undefined && Math.abs(triggerPrice - state.lastBrokerSlTrigger) < symTick) return;
      if (state.lastBrokerSlTrigger !== undefined && (isLong ? triggerPrice < state.lastBrokerSlTrigger : triggerPrice > state.lastBrokerSlTrigger)) return;
      const now = Date.now();
      if (state.lastBrokerSlModifyTime && now - state.lastBrokerSlModifyTime < 2_000) return;

      const k = kite || client?.['kite'] || client;
      let modErr: any = null;
      if (client?.modifyOrder) await client.modifyOrder(state.slOrderId, { triggerPrice, price: limitPrice }).catch((e: any) => { modErr = e; });
      else if (k?.modifyOrder) await k.modifyOrder('regular', state.slOrderId, { trigger_price: triggerPrice, price: limitPrice }).catch((e: any) => { modErr = e; });
      else return;

      state.lastBrokerSlModifyTime = now;
      if (modErr) {
        this.logger.warn(`Broker SL modify failed (will retry): ${modErr.message}`);
        return;
      }
      state.lastBrokerSlTrigger = triggerPrice;
      this.log(state, `🛡 Synced Broker SL (${state.slOrderId}) -> Trigger ₹${triggerPrice.toFixed(2)}`);
    } catch (e: any) {
      this.logger.warn(`Failed to update broker SL: ${e?.message}`);
    }
  }

  private async exitPosition(
    state: StrategyState,
    client: any,
    exitPrice: number,
    reason: 'SL' | 'TARGET' | 'FORCE_CLOSE' | 'EOD',
    skipStopCheck = false,
  ) {
    if (state.isExiting || !state.entryTriggered) return;
    state.isExiting = true;

    const { config } = state;
    const symbol = state.optionSymbol || state.futureSymbol || config.symbol;
    const exchange = this.activeExchange(state, symbol);
    const isOption = !!state.optionSymbol;
    const isLong = isOption || state.entryTriggered === 'LONG';
    const exitSide: 'BUY' | 'SELL' = isLong ? 'SELL' : 'BUY';
    const qty = state.executedQty || config.qty;

    this.stopRealtimeMonitor(state);

    let actualExitPrice = exitPrice;
    let exitOrderId = '';
    let exitOrderType: 'MARKET' | 'LIMIT' | 'SL' = 'MARKET';

    try {
      if (state.isPaperTrade) {
        exitOrderId = `PAPER_EXIT_${Date.now().toString(36).toUpperCase()}`;
        await this.prisma.order
          .updateMany({
            where: { executionId: state.executionId, isPaperTrade: true, status: 'OPEN' },
            data: { status: 'CANCELLED' },
          })
          .catch(() => {});
        const account = await this.prisma.brokerAccount.findUnique({ where: { id: state.brokerAccountId } });
        if (account) {
          await this.trackOrder(
            state,
            account,
            state.executionId,
            { symbol, exchange, side: exitSide, orderType: 'MARKET', product: state.activeProduct, qty, price: actualExitPrice },
            exitOrderId,
            state.strategyId,
          );
        }
      } else {
        const kite = client?.['kite'] || client;
        let alreadyFilled = false;
        let brokerFilledQty = 0;

        if (kite && (state.slOrderId || state.targetOrderId)) {
          try {
            const orders = await withKiteRetry<any[]>(() => kite.getOrders(), 2);
            const slOrd = state.slOrderId && state.slOrderId !== 'FAILED' ? orders.find((o: any) => o.order_id === state.slOrderId) : null;
            const tgtOrd = state.targetOrderId && state.targetOrderId !== 'FAILED' ? orders.find((o: any) => o.order_id === state.targetOrderId) : null;
            if (slOrd && (slOrd.status === 'COMPLETE' || Number(slOrd.filled_quantity) > 0)) {
              const filled = Number(slOrd.filled_quantity) || 0;
              if (Number(slOrd.average_price) > 0) actualExitPrice = Number(slOrd.average_price);
              exitOrderId = state.slOrderId!;
              exitOrderType = 'SL';
              await this.cancelBrokerOrderSafe(client, state.targetOrderId);
              if (filled >= qty) alreadyFilled = true;
              else brokerFilledQty = filled;
            } else if (tgtOrd && (tgtOrd.status === 'COMPLETE' || Number(tgtOrd.filled_quantity) > 0)) {
              const filled = Number(tgtOrd.filled_quantity) || 0;
              if (Number(tgtOrd.average_price) > 0) actualExitPrice = Number(tgtOrd.average_price);
              exitOrderId = state.targetOrderId!;
              exitOrderType = 'LIMIT';
              await this.cancelBrokerOrderSafe(client, state.slOrderId);
              if (filled >= qty) alreadyFilled = true;
              else brokerFilledQty = filled;
            }
          } catch (e: any) {
            this.log(state, `⚠ Order book read notice during exit: ${e?.message}`);
          }
        }

        if (!alreadyFilled) {
          await safeCancelPendingOrders(kite, client, [state.slOrderId, state.targetOrderId], this.logger);
          const remQty = Math.max(1, qty - brokerFilledQty);
          const safety = await isSafeToExit(kite, symbol, exitSide, this.logger, this.positionMatch(state));
          if (!safety.safe) {
            if (safety.unknown) {
              this.log(state, `⚠ Position state unknown; check Kite manually for ${symbol}.`);
            } else {
              this.log(state, `ℹ [AUTO-SYNC] ${symbol} already flat on Zerodha (qty ${safety.brokerQty}). Skipping duplicate exit.`);
            }
          } else if (client) {
            const exitQty = safety.brokerQty ? Math.min(remQty, Math.abs(safety.brokerQty)) : remQty;
            if (exitQty > 0) {
              exitOrderId = await this.placeOrder(state, {
                symbol,
                exchange,
                product: state.activeProduct,
                qty: exitQty,
                side: exitSide,
                orderType: 'MARKET',
                intent: 'EXIT',
              }).catch((e: any) => {
                this.log(state, `❌ Market Exit failed: ${e?.message}`);
                return '';
              });
              if (exitOrderId) {
                const filled = await this.waitForOrderFill(client, exitOrderId, 3_000);
                if (filled.avgPrice > 0) actualExitPrice = filled.avgPrice;
              }
            }
          }
        }

        if (kite?.getPositions) {
          await new Promise((r) => setTimeout(r, 500));
          const finalPos = await getLiveBrokerPosition(kite, symbol, this.logger, this.positionMatch(state));
          if (finalPos.isOpen && finalPos.netQty !== 0) {
            const orphanSide: 'BUY' | 'SELL' = finalPos.netQty > 0 ? 'SELL' : 'BUY';
            const orphanQty = Math.abs(finalPos.netQty);
            this.log(state, `🚨 [FAIL-SAFE] ${orphanQty} orphan units remain on ${symbol} — placing emergency flatten.`);
            await this.placeOrder(state, {
              symbol,
              exchange,
              product: state.activeProduct,
              qty: orphanQty,
              side: orphanSide,
              orderType: 'MARKET',
              intent: 'EXIT',
            }).catch((e: any) => this.log(state, `❌ Emergency flatten failed: ${e?.message}`));
          }
        }

        const account = await this.prisma.brokerAccount.findUnique({ where: { id: state.brokerAccountId } });
        if (account && exitOrderId) {
          await this.trackOrder(
            state,
            account,
            state.executionId,
            { symbol, exchange, side: exitSide, orderType: exitOrderType, product: state.activeProduct, qty, price: actualExitPrice },
            exitOrderId,
            state.strategyId,
          );
        }
      }

      await this.finalizeClosedTrade(state, actualExitPrice, qty, reason, reason, skipStopCheck);
    } catch (e: any) {
      this.log(state, `❌ Exit execution error: ${e?.message || e}`);
    } finally {
      state.isExiting = false;
    }
  }

  private async finalizeClosedTrade(
    state: StrategyState,
    actualExitPrice: number,
    qty: number,
    reason: string,
    tag: string,
    skipStopCheck = false,
  ) {
    const symbol = state.optionSymbol || state.futureSymbol || state.config.symbol;
    const exchange = this.activeExchange(state, symbol);
    const isLong = !!state.optionSymbol || state.entryTriggered === 'LONG';
    const entry = state.entryPrice || actualExitPrice;
    const grossPts = isLong ? actualExitPrice - entry : entry - actualExitPrice;
    const grossRs = grossPts * qty;

    const today = getIstDateStr(this.now());
    const seg = segmentOf(exchange, symbol, state.activeProduct);
    const buyPx = isLong ? entry : actualExitPrice;
    const sellPx = isLong ? actualExitPrice : entry;
    const buyChg = legCharges(seg, 'BUY', qty, buyPx, orderBrokerage(seg, qty * buyPx), today, exchange);
    const sellChg = legCharges(seg, 'SELL', qty, sellPx, orderBrokerage(seg, qty * sellPx), today, exchange);
    const netRs = grossRs - buyChg - sellChg;

    state.dailyRealizedPnlRs = (state.dailyRealizedPnlRs || 0) + netRs;
    if (netRs < 0 || reason === 'SL') state.dailyLossesCount = (state.dailyLossesCount || 0) + 1;

    this.log(
      state,
      `🏁 ${tag} — ${symbol} exit @ ₹${actualExitPrice.toFixed(2)} (entry ₹${entry.toFixed(2)}) | Gross: ${grossRs >= 0 ? '+' : ''}₹${grossRs.toFixed(2)} | Net: ${netRs >= 0 ? '+' : ''}₹${netRs.toFixed(2)} | Today: ₹${state.dailyRealizedPnlRs.toFixed(2)}`,
    );
    logSignal('EXIT', state.strategyId, { reason, symbol, entryPrice: entry, exitPrice: actualExitPrice, qty, grossRs, netRs });

    state.entryTriggered = null;
    state.entryFilled = false;
    state.entryPrice = null;
    state.stopLossPrice = null;
    state.targetPrice = null;
    state.slOrderId = null;
    state.targetOrderId = null;
    state.entryOrderId = null;
    state.optionSymbol = null;
    state.signalSide = null;
    state.isBreakevenTrailed = false;
    state.isProfitLockTrailed = false;
    state.isDynamicTrailingActive = false;
    state.isPartialBooked = false;
    state.executedQty = undefined;
    state.currentPnlRs = 0;
    state.currentPnlPct = 0;
    state.slBreachAt = null;

    emitStrategyUpdate(state.strategyId, state.logs, () => this.getState(state.strategyId));

    if (skipStopCheck) return;

    const { config } = state;
    const targetRs = config.targetRs > 0 ? config.targetRs : 1500;
    const maxLossRs = config.stopLossRs > 0 ? config.stopLossRs : 1000;
    if (config.enableDailyPnLLock !== false) {
      if (state.dailyRealizedPnlRs >= targetRs) {
        await this.stopWithStatus(state.strategyId, 'COMPLETED', `🏆 Daily target achieved (+₹${state.dailyRealizedPnlRs.toFixed(2)} >= ₹${targetRs})`);
        return;
      }
      if (state.dailyRealizedPnlRs <= -maxLossRs) {
        await this.stopWithStatus(state.strategyId, 'COMPLETED', `🛑 Daily loss limit reached (-₹${Math.abs(state.dailyRealizedPnlRs).toFixed(2)} >= ₹${maxLossRs})`);
        return;
      }
    }
    if (state.dailyLossesCount >= (config.maxLossesPerDay ?? 1)) {
      await this.stopWithStatus(state.strategyId, 'COMPLETED', `🛡 1-Loss Shield: daily loss limit (${state.dailyLossesCount}/${config.maxLossesPerDay ?? 1}) reached`);
      return;
    }
    if (state.tradesPlacedToday >= config.maxTradesPerDay) {
      await this.stopWithStatus(state.strategyId, 'COMPLETED', `⛔ Max daily trades (${config.maxTradesPerDay}) completed`);
      return;
    }
    await this.persistLogs(state, true);
  }

  private async placeBreakoutTrade(
    strategyId: string,
    state: StrategyState,
    client: any,
    account: any,
    signal: { side: 'BUY' | 'SELL'; setup: string; entryPrice: number; slPrice: number; riskPts: number },
  ) {
    if (!this.running.has(strategyId) || state.entryTriggered || state.isPlacingTrade) return;
    if (!state.isPaperTrade && getIstHhmm(this.now()) >= 14 * 60 + 45) return;

    state.isPlacingTrade = true;
    try {
      // Strict pre-entry trade cap re-check from DB/broker order book
      const confirmedTrades = await countTodaysTradesForEntry({
        prisma: this.prisma,
        factory: this.factory,
        strategyId: state.strategyId,
        brokerAccountId: state.brokerAccountId,
        isPaper: state.isPaperTrade,
      });
      if (confirmedTrades === null || confirmedTrades >= state.config.maxTradesPerDay) {
        this.log(state, `⛔ Pre-entry trade-cap check blocked entry (confirmed: ${confirmedTrades ?? 'UNKNOWN'}/${state.config.maxTradesPerDay}).`);
        return;
      }
      state.tradesPlacedToday = confirmedTrades;

      const { config } = state;
      const isIndex = this.isIndexConfig(config);
      let capital = Number((config as any).maxCapital || 0);
      if (capital <= 0 && client && !state.isPaperTrade) {
        try {
          const m = await (client['kite']?.getMargins ? client['kite'].getMargins() : client.getMargins?.());
          const cash = m?.equity?.available?.live_balance ?? m?.equity?.available?.cash ?? m?.equity?.net;
          if (cash && Number(cash) > 0) capital = Number(cash);
        } catch {}
      }
      if (capital <= 0) capital = 25_000;

      const rr = config.riskRewardRatio ?? 2.0;

      if (isIndex) {
        const idxRoot = this.resolveIndexRoot(config.symbol);
        if (!state.isPaperTrade) {
          const holder = symbolHeldByOther(state.strategyId, state.brokerAccountId, idxRoot);
          if (holder) {
            this.log(state, `⏭ Skipped ${signal.setup}: ${idxRoot} already held by ${holder}`);
            return;
          }
        }
        const optType = signal.side === 'BUY' ? 'CE' : 'PE';
        const opt = await this.findOptionSymbol(client, state, signal.entryPrice, optType);
        if (!opt) {
          this.log(state, `⏭ Skipped ${signal.setup} (${optType}): no eligible option contract found.`);
          return;
        }
        const quoteKey = `${opt.exchange}:${opt.symbol}`;
        const bidAsk = await this.fetchBidAsk(state, client, quoteKey);
        const ltp = bidAsk?.ask ?? bidAsk?.ltp ?? 0;
        if (!(ltp > 0)) {
          this.log(state, `⏭ Skipped ${opt.symbol}: option quote unavailable.`);
          return;
        }

        const sizing = computeOptionRiskAndSizing({
          optionEntry: ltp,
          underlyingRiskPts: signal.riskPts,
          moneyness: config.moneyness === 'ATM' ? 'ATM' : 'ITM',
          lotSize: opt.lotSize,
          tickSize: opt.tickSize,
          requestedLots: config.lots ?? 1,
          stopLossRs: config.stopLossRs,
          riskRewardRatio: rr,
          capital,
        });
        if (!sizing.passed) {
          this.log(state, `⏭ Skipped ${opt.symbol}: ${sizing.reason}`);
          return;
        }

        // 5-level depth & spread gate when full-mode quotes are streaming
        const fq = this.tickerService.getFullQuote(state.brokerAccountId, quoteKey);
        if (fq && fq.bestBid != null && fq.bestAsk != null) {
          const depthCheck = evaluateOptionExecutionGate(
            {
              symbol: opt.symbol,
              strike: 0,
              optionType: optType,
              ltp: fq.ltp,
              oi: fq.oi,
              baselineOi: fq.oi,
              volume: fq.volume,
              bestBid: fq.bestBid,
              bestAsk: fq.bestAsk,
              spread: fq.spread,
              askDepth3Qty: fq.askDepth3Qty,
              bidDepth3Qty: fq.bidDepth3Qty,
              imb5: fq.imb5,
              receivedAt: fq.receivedAt,
            },
            {
              orderQty: sizing.qty,
              maxSpreadPts: opt.exchange === 'BFO' ? 1.75 : 0.5,
              minPremium: config.minPremium,
              maxPremium: config.maxPremium,
              nowMs: this.now().getTime(),
            },
          );
          if (!depthCheck.passed) {
            this.log(state, `⏭ Skipped ${opt.symbol} — ${depthCheck.reason}`);
            return;
          }
        }

        state.optionLotSize = opt.lotSize;
        state.optionTickSize = opt.tickSize;
        state.config.qty = sizing.qty;
        state.config.lots = sizing.lots;
        state.initialRiskPoints = sizing.slPts;
        state.setupName = signal.setup;
        this.log(state, `⚖ ${sizing.reason} (Capital: ₹${capital.toLocaleString('en-IN')})`);

        await this.executeOrders(strategyId, state, client, account, opt.symbol, opt.exchange, 'BUY', ltp, sizing.slPrice, sizing.targetPrice, bidAsk);
        return;
      }

      // Equity mode
      const eqSym = state.futureSymbol || config.symbol;
      const eqExch = state.futureExchange || config.exchange;
      if (!state.isPaperTrade) {
        const holder = symbolHeldByOther(state.strategyId, state.brokerAccountId, eqSym);
        if (holder) {
          this.log(state, `⏭ Skipped ${eqSym}: held by ${holder}`);
          return;
        }
      }
      const bidAsk = await this.fetchBidAsk(state, client, `${eqExch}:${eqSym}`);
      const entryPx = bidAsk ? (signal.side === 'BUY' ? bidAsk.ask : bidAsk.bid) : signal.entryPrice;
      const tick = getInstrumentTickSize(eqSym, entryPx);
      const { minRisk, maxRisk } = underlyingRiskBounds(entryPx, false);
      const clampedRisk = Math.max(minRisk, Math.min(maxRisk, signal.riskPts));
      const sl = roundToInstrumentTick(signal.side === 'BUY' ? entryPx - clampedRisk : entryPx + clampedRisk, tick);
      const tgt = roundToInstrumentTick(signal.side === 'BUY' ? entryPx + clampedRisk * rr : entryPx - clampedRisk * rr, tick);
      const maxLoss = config.stopLossRs > 0 ? config.stopLossRs : 500;
      const qty = Math.max(1, Math.min(Math.floor(maxLoss / clampedRisk), Math.floor((capital * 0.5 * 5) / entryPx)));
      state.config.qty = qty;
      state.optionTickSize = tick;
      state.initialRiskPoints = clampedRisk;
      state.setupName = signal.setup;

      await this.executeOrders(strategyId, state, client, account, eqSym, eqExch, signal.side, entryPx, sl, tgt, bidAsk);
    } finally {
      state.isPlacingTrade = false;
    }
  }

  private async executeOrders(
    strategyId: string,
    state: StrategyState,
    client: any,
    account: any,
    symbol: string,
    exchange: string,
    side: 'BUY' | 'SELL',
    entry: number,
    sl: number,
    tgt: number,
    bidAsk: { bid: number; ask: number; ltp: number } | null,
  ) {
    const { config, executionId } = state;
    const isOption = exchange === 'NFO' || exchange === 'BFO' || symbol.endsWith('CE') || symbol.endsWith('PE');
    const tick = isOption ? state.optionTickSize : getInstrumentTickSize(symbol, entry);
    const product: 'MIS' | 'NRML' = config.product === 'NRML' ? 'NRML' : 'MIS';
    state.activeProduct = product;

    // Spread guard + marketable LIMIT collar
    let limitPrice = roundToInstrumentTick(side === 'BUY' ? entry * 1.0025 : entry * 0.9975, tick);
    if (bidAsk && bidAsk.bid > 0 && bidAsk.ask > 0) {
      const check = computeBreakoutLimitEntry(bidAsk, side, tick, isOption ? 1.5 : 0.15, isOption ? 0.25 : 0.08);
      if (check?.tooWide) {
        this.log(state, `⏭ Skipped ${symbol}: wide bid-ask spread (${check.spreadPct.toFixed(2)}%)`);
        return;
      }
      if (check) limitPrice = check.limitPrice;
    }

    if (state.isPaperTrade) {
      const entryId = `PAPER_ENTRY_${Date.now().toString(36).toUpperCase()}`;
      const slId = `PAPER_SL_${Date.now().toString(36).toUpperCase()}`;
      const exitSide: 'BUY' | 'SELL' = side === 'BUY' ? 'SELL' : 'BUY';

      this.armPositionState(state, symbol, isOption, side, entry, sl, tgt, config.qty, entryId, slId, null, true);
      await this.trackOrder(state, account, executionId, { symbol, exchange, side, orderType: 'LIMIT', product, qty: config.qty, price: entry }, entryId, strategyId);
      await this.trackOrder(state, account, executionId, { symbol, exchange, side: exitSide, orderType: 'SL', product, qty: config.qty, price: sl, triggerPrice: sl }, slId, strategyId);
      this.log(state, `✅ [PAPER] Entered ${symbol} ${side} ${config.qty} qty @ ₹${entry.toFixed(2)} | SL: ₹${sl.toFixed(2)} | Tgt: ₹${tgt.toFixed(2)}`);
      logSignal('ENTRY', state.strategyId, { symbol, side, qty: config.qty, entryPrice: entry, slPrice: sl, targetPrice: tgt, setup: state.setupName });
      await this.startRealtimeMonitor(state, client);
      return;
    }

    // LIVE ORDER EXECUTION
    if (!this.running.has(strategyId)) return;
    const entryId = await this.placeOrder(state, {
      symbol,
      exchange,
      side,
      orderType: 'LIMIT',
      product,
      qty: config.qty,
      price: limitPrice,
      intent: 'ENTRY',
    });
    await this.trackOrder(state, account, executionId, { symbol, exchange, side, orderType: 'LIMIT', product, qty: config.qty, price: limitPrice }, entryId, strategyId);
    this.log(state, `📋 Live Entry Order placed (LIMIT @ ₹${limitPrice.toFixed(2)}): ${entryId}`);

    const fill = await this.waitForOrderFill(client, entryId, ENTRY_FILL_WAIT_MS);
    if (!fill.filled && fill.filledQty <= 0) {
      await safeCancelPendingOrders(client?.['kite'], client, [entryId], this.logger);
      await new Promise((r) => setTimeout(r, 400));
      const postCancel = await this.readOrderOnce(client, entryId);
      if (!postCancel || postCancel.filledQty <= 0) {
        this.log(state, `⚠️ Entry LIMIT ${entryId} did not fill (${fill.status}). Cancelled cleanly — no chase.`);
        return;
      }
      fill.filledQty = postCancel.filledQty;
      fill.avgPrice = postCancel.avgPrice || limitPrice;
    }

    const executedQty = fill.filledQty > 0 ? fill.filledQty : config.qty;
    const actualEntry = fill.avgPrice > 0 ? fill.avgPrice : entry;
    const isLong = side === 'BUY';
    const exitSide: 'BUY' | 'SELL' = isLong ? 'SELL' : 'BUY';

    let finalSl = sl;
    let finalTgt = tgt;
    if (config.exitExactAtTarget && executedQty > 0) {
      const tgtPts = (config.targetRs || 500) / executedQty;
      const slPts = (config.stopLossRs || 500) / executedQty;
      finalSl = roundToInstrumentTick(isLong ? actualEntry - slPts : actualEntry + slPts, tick);
      finalTgt = roundToInstrumentTick(isLong ? actualEntry + tgtPts : actualEntry - tgtPts, tick);
    } else {
      const risk = Math.max(tick * 4, Math.abs(actualEntry - sl));
      state.initialRiskPoints = risk;
      finalSl = roundToInstrumentTick(isLong ? actualEntry - risk : actualEntry + risk, tick);
      finalTgt = roundToInstrumentTick(isLong ? actualEntry + risk * (config.riskRewardRatio ?? 2.0) : actualEntry - risk * (config.riskRewardRatio ?? 2.0), tick);
    }

    const trig = roundToInstrumentTick(finalSl, tick);
    const slLim = roundToInstrumentTick(isLong ? trig - tick * 4 : trig + tick * 4, tick);
    const placeSl = () =>
      this.placeOrder(state, {
        symbol,
        exchange,
        side: exitSide,
        orderType: 'SL',
        product,
        qty: executedQty,
        triggerPrice: trig,
        price: slLim,
        intent: 'PROTECTIVE',
      });

    let slId = '';
    try {
      slId = await placeSl();
    } catch {
      await new Promise((r) => setTimeout(r, 400));
      slId = await placeSl().catch(() => '');
    }

    this.armPositionState(state, symbol, isOption, side, actualEntry, trig, finalTgt, executedQty, entryId, slId || null, null, true);

    if (!slId) {
      this.log(state, `🚨 Protective SL placement failed — flattening ${symbol} immediately for capital safety.`);
      await this.exitPosition(state, client, actualEntry, 'FORCE_CLOSE');
      return;
    }

    state.lastBrokerSlTrigger = trig;
    state.lastBrokerSlModifyTime = Date.now();
    await this.trackOrder(state, account, executionId, { symbol, exchange, side: exitSide, orderType: 'SL', product, qty: executedQty, price: slLim, triggerPrice: trig }, slId, strategyId);

    if (config.exitExactAtTarget) {
      const tgtId = await this.placeOrder(state, {
        symbol,
        exchange,
        side: exitSide,
        orderType: 'LIMIT',
        product,
        qty: executedQty,
        price: finalTgt,
        intent: 'EXIT',
      }).catch(() => '');
      if (tgtId) {
        state.targetOrderId = tgtId;
        await this.trackOrder(state, account, executionId, { symbol, exchange, side: exitSide, orderType: 'LIMIT', product, qty: executedQty, price: finalTgt }, tgtId, strategyId);
      }
    }

    this.log(state, `✅ [LIVE] Filled ${symbol} ${side} ${executedQty} qty @ ₹${actualEntry.toFixed(2)} | Server SL ₹${trig.toFixed(2)} [${slId}] | Tgt ₹${finalTgt.toFixed(2)}`);
    logSignal('ENTRY', state.strategyId, { symbol, side, qty: executedQty, entryPrice: actualEntry, slPrice: trig, targetPrice: finalTgt, setup: state.setupName });
    await this.startRealtimeMonitor(state, client);
  }

  private armPositionState(
    state: StrategyState,
    symbol: string,
    isOption: boolean,
    side: 'BUY' | 'SELL',
    entry: number,
    sl: number,
    tgt: number,
    qty: number,
    entryOrderId: string | null,
    slOrderId: string | null,
    targetOrderId: string | null,
    entryFilled: boolean,
  ) {
    state.entryTriggered = side === 'BUY' ? 'LONG' : 'SHORT';
    state.optionSymbol = isOption ? symbol : null;
    state.signalSide = isOption ? (symbol.endsWith('PE') ? 'PE' : 'CE') : null;
    state.entryPrice = entry;
    state.stopLossPrice = sl;
    state.initialSlPrice = sl;
    state.targetPrice = tgt;
    state.executedQty = qty;
    state.entryOrderId = entryOrderId;
    state.slOrderId = slOrderId;
    state.targetOrderId = targetOrderId;
    state.entryFilled = entryFilled;
    state.currentLtp = entry;
    state.currentPnlRs = 0;
    state.currentPnlPct = 0;
    state.peakPnlRs = 0;
    state.highestPriceReached = entry;
    state.lowestPriceReached = entry;
    state.tradesPlacedToday += 1;
    state.setupTimestamp = this.now().getTime();
    state.isBreakevenTrailed = false;
    state.isProfitLockTrailed = false;
    state.isDynamicTrailingActive = false;
    state.isPartialBooked = false;
    state.slBreachAt = null;
  }

  private async waitForOrderFill(
    client: any,
    orderId: string,
    timeoutMs: number,
  ): Promise<{ filled: boolean; status: string; filledQty: number; avgPrice: number }> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const ord = await this.readOrderOnce(client, orderId);
      if (ord) {
        if (ord.status === 'COMPLETE') return { filled: true, ...ord };
        if (ord.status === 'REJECTED' || ord.status === 'CANCELLED') return { filled: false, ...ord };
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    const last = await this.readOrderOnce(client, orderId);
    return last ? { filled: last.status === 'COMPLETE', ...last } : { filled: false, status: 'TIMEOUT', filledQty: 0, avgPrice: 0 };
  }

  private async readOrderOnce(client: any, orderId: string): Promise<{ status: string; filledQty: number; avgPrice: number } | null> {
    try {
      const ord = await client.getOrder(orderId);
      const status = String(ord?.status || '').toUpperCase();
      return {
        status,
        filledQty: Number(ord?.filledQty ?? ord?.filled_quantity ?? 0) || 0,
        avgPrice: Number(ord?.avgPrice ?? ord?.average_price ?? ord?.price ?? 0) || 0,
      };
    } catch {
      return null;
    }
  }

  private async fetchBidAsk(
    state: StrategyState,
    client: any,
    key: string,
  ): Promise<{ bid: number; ask: number; ltp: number } | null> {
    const fq = this.tickerService.getFullQuote(state.brokerAccountId, key);
    if (fq && fq.ltp > 0 && this.now().getTime() - fq.receivedAt <= 5_000 && fq.bestBid && fq.bestAsk) {
      return { bid: fq.bestBid, ask: fq.bestAsk, ltp: fq.ltp };
    }
    try {
      const kite = client?.['kite'] || client;
      const qPromise = kite.getQuote ? kite.getQuote([key]) : kite.getLTP([key]);
      const res: any = await Promise.race([
        qPromise,
        new Promise((_, rej) => setTimeout(() => rej(new Error('quote timeout')), ENTRY_QUOTE_TIMEOUT_MS)),
      ]);
      const row = res?.[key];
      const ltp = Number(row?.last_price || 0);
      const bid = Number(row?.depth?.buy?.[0]?.price || ltp);
      const ask = Number(row?.depth?.sell?.[0]?.price || ltp);
      if (ltp > 0) return { bid: bid > 0 ? bid : ltp, ask: ask > 0 ? ask : ltp, ltp };
    } catch {}
    return null;
  }

  private async findOptionSymbol(
    client: any,
    state: StrategyState,
    spotPrice: number,
    type: 'CE' | 'PE',
  ): Promise<{ symbol: string; exchange: string; lotSize: number; tickSize: number } | null> {
    const { config } = state;
    const clean = config.symbol.toUpperCase().replace(/:NSE|:BSE|:NFO|:BFO/g, '').trim();
    const underlying = clean.includes('BANKNIFTY')
      ? 'BANKNIFTY'
      : clean.includes('SENSEX')
        ? 'SENSEX'
        : clean.includes('FINNIFTY')
          ? 'FINNIFTY'
          : clean.includes('MIDCPNIFTY')
            ? 'MIDCPNIFTY'
            : 'NIFTY';

    const exchange = underlying === 'SENSEX' ? 'BFO' : 'NFO';
    const segment = underlying === 'SENSEX' ? 'BFO-OPT' : 'NFO-OPT';
    const instruments = await withKiteRetry<any[]>(() => client.getInstruments(exchange), 2);
    const options = instruments.filter((i: any) => i.name === underlying && i.instrument_type === type && i.segment === segment);
    if (options.length === 0) return null;

    const todayStr = getIstDateStr(this.now());
    const expiries = Array.from(new Set(options.map((i: any) => this.getExpiryStr(i.expiry))))
      .filter((e) => e !== '' && e >= todayStr)
      .sort();
    if (expiries.length === 0) return null;

    let chosenExpiry = expiries[0];
    if (!config.allowExpiryDay && chosenExpiry === todayStr && expiries.length > 1) {
      chosenExpiry = expiries[1];
      this.log(state, `📅 Skipping 0-DTE expiry ${todayStr}; selecting next expiry ${chosenExpiry}.`);
    }

    const chain = options.filter((i: any) => this.getExpiryStr(i.expiry) === chosenExpiry);
    const step = ['NIFTY', 'FINNIFTY'].includes(underlying) ? 50 : underlying === 'MIDCPNIFTY' ? 25 : 100;
    const atmStrike = Math.round(spotPrice / step) * step;
    const moneyness = config.moneyness === 'ATM' ? 'ATM' : 'ITM';
    const preferredStrike = moneyness === 'ITM' ? (type === 'CE' ? atmStrike - step : atmStrike + step) : atmStrike;

    const wrap = (opt: any) => ({
      symbol: opt.tradingsymbol,
      exchange,
      lotSize: Math.max(1, Number(opt.lot_size || this.getLotSizeForUnderlying(underlying))),
      tickSize: Number(opt.tick_size || 0.05),
    });

    const preferred = chain.find((i: any) => Number(i.strike) === preferredStrike) || chain.find((i: any) => Number(i.strike) === atmStrike);

    if (config.minPremium && config.maxPremium) {
      // Order candidates around preferred ITM/ATM strike rather than jumping OTM first
      const candidateStrikes = [
        preferredStrike,
        atmStrike,
        type === 'CE' ? atmStrike - 2 * step : atmStrike + 2 * step,
        type === 'CE' ? atmStrike + step : atmStrike - step,
        type === 'CE' ? atmStrike - 3 * step : atmStrike + 3 * step,
      ];
      const candidates = candidateStrikes
        .map((s) => chain.find((i: any) => Number(i.strike) === s))
        .filter(Boolean);
      if (candidates.length > 0) {
        const quotes = await withKiteRetry<Record<string, any>>(
          () => client['kite'].getLTP(candidates.map((c: any) => `${exchange}:${c.tradingsymbol}`)),
          2,
        ).catch(() => ({} as Record<string, any>));
        for (const opt of candidates) {
          const ltp = quotes[`${exchange}:${opt.tradingsymbol}`]?.last_price;
          if (ltp && ltp >= config.minPremium && ltp <= config.maxPremium) return wrap(opt);
        }
      }
    }

    if (preferred) return wrap(preferred);
    return chain[0] ? wrap(chain[0]) : null;
  }

  private async ensureSignalSymbol(state: StrategyState, client: any) {
    if (state.futureSymbol) return;
    const { config } = state;
    if (this.isIndexConfig(config)) {
      const res = await this.findFutureSymbol(client, config.symbol);
      state.futureSymbol = res.symbol;
      state.futureExchange = res.exchange;
      this.log(state, `🔎 Resolved Signal Future: ${state.futureExchange}:${state.futureSymbol}`);
    } else if (config.symbol === 'AUTO') {
      const pick = await autoSelectStock(client['kite'], config.targetRs, config.stopLossRs, this.logger);
      state.futureSymbol = pick.symbol;
      state.futureExchange = pick.exchange;
      state.config.qty = pick.qty;
      this.log(state, `🎯 Auto-Selected Stock: ${state.futureExchange}:${state.futureSymbol} (Qty: ${state.config.qty})`);
    } else {
      state.futureSymbol = config.symbol;
      state.futureExchange = config.exchange;
    }
  }

  private isIndexConfig(config: Breakout15MinConfig): boolean {
    const clean = (config.symbol || '').toUpperCase().replace(/:NSE|:BSE|:NFO|:BFO/g, '').trim();
    return (
      (config.instrumentType as string) === 'INDEX' ||
      (config.instrumentType as string) === 'OPTION' ||
      clean.includes('NIFTY') ||
      clean.includes('SENSEX')
    );
  }

  private resolveIndexRoot(symbol: string): string {
    const clean = (symbol || '').toUpperCase().replace(/:NSE|:BSE|:NFO|:BFO/g, '').trim();
    if (clean.includes('BANKNIFTY')) return 'BANKNIFTY';
    if (clean.includes('SENSEX')) return 'SENSEX';
    if (clean.includes('FINNIFTY')) return 'FINNIFTY';
    if (clean.includes('MIDCPNIFTY')) return 'MIDCPNIFTY';
    return 'NIFTY';
  }

  private resolveEntryTimeframe(tf?: '1min' | '3min' | '5min'): { interval: string; minutes: number } {
    if (tf === '1min') return { interval: 'minute', minutes: 1 };
    if (tf === '3min') return { interval: '3minute', minutes: 3 };
    return { interval: '5minute', minutes: 5 };
  }

  private activeExchange(state: StrategyState, symbol: string): string {
    if (state.optionSymbol) return symbol.startsWith('SENSEX') ? 'BFO' : 'NFO';
    return state.futureExchange || state.config.exchange;
  }

  private positionMatch(state: StrategyState) {
    return {
      exchange: this.activeExchange(state, state.optionSymbol || state.futureSymbol || state.config.symbol),
      product: state.activeProduct,
    };
  }

  private async cancelBrokerOrderSafe(client: any, orderId: string | null) {
    if (!orderId || orderId.startsWith('PAPER_') || orderId === 'FAILED') return;
    await client?.cancelOrder?.(orderId).catch(() => {});
  }

  private async checkMarketTrendAlignment(client: any, trend: 'BUY' | 'SELL'): Promise<{ isAligned: boolean; reason?: string }> {
    try {
      const kite = client?.['kite'] || client;
      if (!kite?.getQuote) return { isAligned: true };
      const quotes = await kite.getQuote(['NSE:NIFTY 50']).catch(() => null);
      const nifty = quotes?.['NSE:NIFTY 50'];
      if (!nifty?.last_price || !nifty?.ohlc?.open) return { isAligned: true };
      const pct = ((nifty.last_price - nifty.ohlc.open) / nifty.ohlc.open) * 100;
      if (trend === 'BUY' && pct < -0.35) return { isAligned: false, reason: `NIFTY 50 down ${pct.toFixed(2)}%` };
      if (trend === 'SELL' && pct > 0.35) return { isAligned: false, reason: `NIFTY 50 up +${pct.toFixed(2)}%` };
      return { isAligned: true };
    } catch {
      return { isAligned: true };
    }
  }

  private getLotSizeForUnderlying(underlying: string): number {
    const u = (underlying || '').toUpperCase().trim();
    if (u.includes('BANKNIFTY')) return 30;
    if (u.includes('FINNIFTY')) return 65;
    if (u.includes('MIDCPNIFTY')) return 120;
    if (u.includes('SENSEX')) return 20;
    return 65;
  }

  private async findFutureSymbol(client: any, baseSymbol: string): Promise<{ symbol: string; exchange: string }> {
    const clean = baseSymbol.toUpperCase().replace(/:NSE|:BSE|:NFO|:BFO/g, '').trim();
    const isSensex = clean.includes('SENSEX');
    const exchange = isSensex ? 'BFO' : 'NFO';
    const segment = isSensex ? 'BFO-FUT' : 'NFO-FUT';
    const underlying = isSensex
      ? 'SENSEX'
      : clean.includes('BANK')
        ? 'BANKNIFTY'
        : clean.includes('FIN')
          ? 'FINNIFTY'
          : clean.includes('MID')
            ? 'MIDCPNIFTY'
            : clean.includes('NIFTY')
              ? 'NIFTY'
              : clean;

    const instruments = await withKiteRetry<any[]>(() => client.getInstruments(exchange), 2);
    const futures = instruments.filter((i: any) => i.name === underlying && i.instrument_type === 'FUT' && i.segment === segment);
    if (futures.length === 0) throw new Error(`No ${exchange} future for ${baseSymbol}`);
    const todayStr = getIstDateStr(this.now());
    const valid = futures.filter((i: any) => {
      const exp = this.getExpiryStr(i.expiry);
      return exp !== '' && exp >= todayStr;
    });
    const list = (valid.length > 0 ? valid : futures).sort((a: any, b: any) => new Date(a.expiry).getTime() - new Date(b.expiry).getTime());
    return { symbol: list[0].tradingsymbol, exchange };
  }

  private async fetchCandlesForSymbol(
    client: any,
    symbol: string,
    interval: string,
    now: Date,
    exchange = 'NFO',
    closedOnly = false,
  ): Promise<Candle[]> {
    const nowMs = now.getTime();
    const cacheKey = `${exchange}:${symbol}:${interval}`;
    const cached = this.candleCache.get(cacheKey);
    if (cached && nowMs < (closedOnly ? Math.max(cached.expiresAt, cached.closedUntil) : cached.expiresAt)) {
      return cached.candles;
    }

    const istDateStr = getIstDateStr(now);
    const from = new Date(`${istDateStr}T09:15:00.000+05:30`);
    from.setDate(from.getDate() - 20);
    try {
      const data = await withKiteRetry<any[]>(() => client.getHistoricalData(symbol, exchange, interval, from, now), 2);
      const candles = (data || []).map((c: any) => ({
        date: new Date(c.date),
        open: Number(c.open),
        high: Number(c.high),
        low: Number(c.low),
        close: Number(c.close),
        volume: Number(c.volume || 0),
      }));

      const barMs = interval === 'minute' ? 60_000 : interval === '3minute' ? 180_000 : interval === '5minute' ? 300_000 : interval === '15minute' ? 900_000 : 0;
      const lastBoundaryMs = barMs > 0 ? Math.floor(nowMs / barMs) * barMs : 0;
      const nextBoundaryMs = barMs > 0 ? lastBoundaryMs + barMs : nowMs + 60_000;
      const closedUntil = barMs > 0 && nowMs - lastBoundaryMs >= CLOSED_CANDLE_SETTLE_MS ? nextBoundaryMs : 0;
      this.candleCache.set(cacheKey, { candles, expiresAt: Math.min(nowMs + 30_000, nextBoundaryMs), closedUntil });
      return candles;
    } catch (err) {
      if (cached?.candles?.length) return cached.candles;
      throw err;
    }
  }

  private async fetchPreviousDayOHLC(
    client: any,
    symbol: string,
    exchange: string,
    now: Date,
  ): Promise<{ high: number; low: number; close: number } | null> {
    const todayStr = getIstDateStr(now);
    try {
      const daily = await this.fetchCandlesForSymbol(client, symbol, 'day', now, exchange);
      const past = daily.filter((c) => getIstDateStr(c.date) !== todayStr);
      if (past.length > 0) {
        const last = past[past.length - 1];
        return { high: last.high, low: last.low, close: last.close };
      }
    } catch {}
    return null;
  }

  private calculateEMA(candles: Candle[], period: number): (number | null)[] {
    const emas: (number | null)[] = new Array(candles.length).fill(null);
    if (candles.length < period) return emas;
    let sum = 0;
    for (let i = 0; i < period; i++) sum += candles[i].close;
    let prev = sum / period;
    emas[period - 1] = prev;
    const mult = 2 / (period + 1);
    for (let i = period; i < candles.length; i++) {
      prev = (candles[i].close - prev) * mult + prev;
      emas[i] = prev;
    }
    return emas;
  }

  private getExpiryStr(expiry: any): string {
    if (!expiry) return '';
    if (typeof expiry === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(expiry)) return expiry;
    const d = new Date(expiry);
    return isNaN(d.getTime()) ? '' : getIstDateStr(d);
  }

  private log(state: StrategyState, msg: string) {
    const ts = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
    pushEngineLog(state.logs, `[${ts}] ${msg}`);
    this.logger.log(`[${state.executionId}] ${msg}`);
  }

  private async persistLogs(state: StrategyState, force = false) {
    try {
      if (!force && state.logs.length === state.lastPersistedLogCount) return;
      state.lastPersistedLogCount = state.logs.length;
      await persistExecutionLogs(this.prisma, state.executionId, state.logs, force);
      emitStrategyUpdate(state.strategyId, state.logs, () => this.getState(state.strategyId));
    } catch {}
  }

  private async trackOrder(
    state: StrategyState,
    account: any,
    executionId: string,
    params: any,
    brokerOrderId: string,
    strategyId: string,
  ) {
    try {
      const isPaperComplete =
        brokerOrderId.startsWith('PAPER_ENTRY_') ||
        brokerOrderId.startsWith('PAPER_EXIT_') ||
        brokerOrderId.startsWith('PAPER_PARTIAL_');
      await this.orderGateway.recordEngineOrder({
        userId: account.userId,
        accountId: account.id,
        strategyId,
        executionId,
        symbol: params.symbol,
        exchange: params.exchange,
        side: params.side,
        orderType: params.orderType,
        product: params.product,
        qty: params.qty,
        price: params.price ?? null,
        triggerPrice: params.triggerPrice ?? null,
        brokerOrderId,
        status: state.isPaperTrade ? (isPaperComplete ? 'COMPLETE' : 'OPEN') : 'OPEN',
        isPaper: state.isPaperTrade,
      });
    } catch (err: any) {
      this.log(state, `⚠ DB track failed: ${err?.message}`);
    }
  }

  private resetDailyState(state: StrategyState) {
    state.refHigh = null;
    state.refLow = null;
    state.refCandleSet = false;
    state.dailyAtr = null;
    state.cprData = null;
    state.entryTriggered = null;
    state.optionSymbol = null;
    state.signalSide = null;
    state.tradesPlacedToday = 0;
    state.dailyLossesCount = 0;
    state.dailyRealizedPnlRs = 0;
    state.setupTimestamp = null;
    state.entryPrice = null;
    state.initialRiskPoints = undefined;
    state.initialSlPrice = null;
    state.isBreakevenTrailed = false;
    state.isProfitLockTrailed = false;
    state.isDynamicTrailingActive = false;
    state.isPartialBooked = false;
    state.executedQty = undefined;
    state.lastBrokerSlTrigger = undefined;
    state.lastBrokerSlModifyTime = undefined;
    state.highestPriceReached = undefined;
    state.lowestPriceReached = undefined;
    state.lastEvalBarMs = 0;
    state.slBreachAt = null;
    this.stopRealtimeMonitor(state);
  }
}
