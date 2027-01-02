import { Injectable, Logger } from '@nestjs/common';
import { OrderParams } from '../brokers/interfaces/broker-client.interface';
import { BrokerClientFactory } from '../brokers/broker-client.factory';
import { Instrument } from '../brokers/instrument-store';
import { withKiteRetry } from '../brokers/kite-errors';
import { emitStrategyUpdate } from '../common/events';
import { loadResumableLogs, persistExecutionLogs, pushEngineLog } from '../common/utils/engine-log';
import { expiryDate } from '../market/oi-buildup';
import { FullTick, TickerService } from '../market/ticker.service';
import { OrderGateway } from '../order-gateway/order-gateway.service';
import { legCharges, orderBrokerage, segmentOf } from '../orders/charges';
import { PrismaService } from '../prisma/prisma.service';
import { getCompletedBrokerExitDetails, isSafeToExit, safeCancelPendingOrders } from './broker-position-guard';
import { OptionScalperConfig } from './dto/strategy.dto';
import { formatHhmm, parseSquareOffHhmm } from './square-off-time';
import { Candle, filterClosedCandles, getIstDateStr, getIstHhmm } from './emavwap-signals';
import {
  ArmedXoverState,
  ChainStrikeQuote,
  computeDynamicOptionSl,
  computeSessionLevels,
  detectEmaVwapXover,
  detectTrapReclaim,
  detectTrendPullback,
  evaluateArmedXoverBreakout,
  evaluateOptionChainGate,
  evaluateOptionExecutionGate,
  evaluateSrRoomGate,
  evaluateSrTargetAction,
  extractChainOiWalls,
  IndexScalperSpec,
  resolveIndexScalperSpec,
  ScalperSignal,
  shouldExitOn5mEma,
  SrRoomGateResult,
} from './option-scalper-signals';
import { findOpenPosition, PositionUnknownError, protectionNotice, recoverTodaysTrades } from './position-recovery';
import { logSignal } from './signal-logger';
import { roundToInstrumentTick } from './smart-stock-picker';

const IST_DATE_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });

function parseHhmmToMinutes(hhmm: string | undefined, fallbackMin: number): number {
  if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return fallbackMin;
  return Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
}

interface WatchedOptionContract {
  symbol: string;
  key: string;
  token: number;
  strike: number;
  optionType: 'CE' | 'PE';
  lotSize: number;
  tickSize: number;
}

interface ScalperState {
  strategyId: string;
  executionId: string;
  config: OptionScalperConfig;
  spec: IndexScalperSpec;
  userId: string;
  brokerAccountId: string;
  isPaperTrade: boolean;

  futureSymbol: string | null;
  futureKey: string | null;
  futureToken: number | null;
  activeExpiry: string | null;
  contractLotSize: number;

  watchedContracts: WatchedOptionContract[];
  watchedCenterStrike: number | null;
  baselineOi: Map<string, number>;
  oiHistory: Map<string, { atMs: number; oi: number }[]>;
  straddleHistory: { atMs: number; value: number }[];
  lastSkipLogKey: string;
  lastSkipLogAt: number;

  bars5m: Candle[];
  bars1m: Candle[];
  lastEval5mMs: number;
  lastEval1mMs: number;
  armedXover: ArmedXoverState | null;

  // Active position state
  entryTriggered: 'LONG' | null;
  signalSide: 'CE' | 'PE' | null;
  setupName: string | null;
  entrySignalBarMs: number | null;
  futEntryPrice: number | null;
  futRiskPts: number;
  futStopLossPrice: number | null;
  futPeakFavPts: number;
  futBeTrailed: boolean;
  optionSymbol: string | null;
  optionKey: string | null;
  optionTickSize: number;
  entryPrice: number | null;
  entryTimeMs: number | null;
  executedQty: number;
  stopLossPrice: number | null;
  targetPrice: number | null;
  initialRiskPts: number;
  peakOptionPrice: number;
  isBreakevenTrailed: boolean;
  isProfitLocked: boolean;
  srTargetLevel: number | null;
  srTargetLabel: string | null;
  srTargetSource: 'FUT' | 'SPOT' | null;
  srTouchBufferPts: number;
  srTouched: boolean;
  entryOrderId: string | null;
  slOrderId: string | null;
  lastBrokerSlModifyMs: number;
  currentLtp: number;
  currentPnlRs: number;
  currentPnlPct: number;

  tradesPlacedToday: number;
  lossesToday: number;
  winsToday: number;
  dailyRealizedPnlRs: number;
  cooldownUntilMs: number;

  isBusyTick: boolean;
  isPlacingTrade: boolean;
  isExiting: boolean;
  lastEmitMs: number;
  lastPnlLogMs: number;
  lastDbPersistMs: number;
  lastPersistedLogCount: number;
  logs: string[];
  unsubFullTicks?: () => void;
}

@Injectable()
export class OptionScalperEngine {
  private readonly logger = new Logger(OptionScalperEngine.name);
  private readonly running = new Map<string, ScalperState>();
  private readonly timers = new Map<string, ReturnType<typeof setInterval>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly factory: BrokerClientFactory,
    private readonly tickerService: TickerService,
    private readonly orderGateway: OrderGateway,
  ) {}

  isRunning(strategyId: string): boolean {
    return this.running.has(strategyId);
  }

  getLogs(strategyId: string): string[] {
    return this.running.get(strategyId)?.logs ?? [];
  }

  getState(strategyId: string) {
    const s = this.running.get(strategyId);
    if (!s) return null;
    return {
      strategyId: s.strategyId,
      executionId: s.executionId,
      symbol: s.spec.spotSymbol,
      futureSymbol: s.futureSymbol,
      activeExpiry: s.activeExpiry,
      entryTriggered: s.entryTriggered,
      signalSide: s.signalSide,
      setupName: s.setupName,
      optionSymbol: s.optionSymbol,
      entryPrice: s.entryPrice,
      stopLossPrice: s.stopLossPrice,
      targetPrice: s.targetPrice,
      executedQty: s.executedQty,
      currentLtp: s.currentLtp,
      pnlRs: Number(s.currentPnlRs.toFixed(2)),
      pnlPct: Number(s.currentPnlPct.toFixed(2)),
      tradesPlacedToday: s.tradesPlacedToday,
      dailyRealizedPnlRs: Number(s.dailyRealizedPnlRs.toFixed(2)),
      stateType: s.entryTriggered ? 'ACTIVE_POSITION' : 'SCANNING_CHAIN',
    };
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

    const rawCfg = JSON.parse(strategy.config || '{}') as Partial<OptionScalperConfig>;
    const spec = resolveIndexScalperSpec(rawCfg.symbol || 'NIFTY 50');
    const config: OptionScalperConfig = {
      symbol: spec.spotSymbol,
      exchange: spec.spotExchange,
      instrumentType: 'INDEX',
      product: rawCfg.product === 'NRML' ? 'NRML' : 'MIS',
      lots: Math.max(1, Number(rawCfg.lots || 1)),
      stopLossRs: Number(rawCfg.stopLossRs || (spec.id === 'SENSEX' ? 1500 : 1200)),
      targetRs: Number(rawCfg.targetRs || (spec.id === 'SENSEX' ? 2250 : 1800)),
      maxTradesPerDay: Math.max(1, Number(rawCfg.maxTradesPerDay || (spec.id === 'SENSEX' ? 2 : 1))),
      maxLossesPerDay: Math.max(1, Number(rawCfg.maxLossesPerDay || (spec.id === 'SENSEX' ? 2 : 1))),
      moneyness: rawCfg.moneyness === 'ATM' ? 'ATM' : 'ITM',
      minPremium: rawCfg.minPremium !== undefined ? Number(rawCfg.minPremium) : 80,
      maxPremium: rawCfg.maxPremium !== undefined ? Number(rawCfg.maxPremium) : (spec.id === 'SENSEX' ? 1200 : 400),
      allowExpiryDay: rawCfg.allowExpiryDay === true,
      enableTrendPullback: rawCfg.enableTrendPullback !== false,
      enableArmedXover: rawCfg.enableArmedXover === true,
      enableTrapReclaim: rawCfg.enableTrapReclaim === true,
      enableChainFilter: rawCfg.enableChainFilter !== false,
      enableDepthGate: rawCfg.enableDepthGate !== false,
      enableSrTargetGate: rawCfg.enableSrTargetGate !== false,
      exitMode: rawCfg.exitMode === 'SCALP' ? 'SCALP' : 'RUNNER',
      enableDynamicSl: rawCfg.enableDynamicSl !== false,
      riskRewardRatio: rawCfg.riskRewardRatio ? Number(rawCfg.riskRewardRatio) : 1.5,
      maxSpreadPts: rawCfg.maxSpreadPts ? Number(rawCfg.maxSpreadPts) : spec.defaultMaxSpreadPts,
      adxThreshold: rawCfg.adxThreshold ? Number(rawCfg.adxThreshold) : 22,
      minRvol: rawCfg.minRvol ? Number(rawCfg.minRvol) : 0.9,
      enableBreakevenTrail: rawCfg.enableBreakevenTrail !== false,
      stagnationMinutes: rawCfg.stagnationMinutes !== undefined ? Number(rawCfg.stagnationMinutes) : 20,
      enableMiddayChopFilter: rawCfg.enableMiddayChopFilter === true,
      middayDeadZoneStart: rawCfg.middayDeadZoneStart || '12:15',
      middayDeadZoneEnd: rawCfg.middayDeadZoneEnd || '13:15',
      startTime: rawCfg.startTime || '09:45',
      entryCutoffTime: rawCfg.entryCutoffTime || '13:45',
      squareOffTime: rawCfg.squareOffTime || '15:05',
    };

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
      isPaper: Boolean(strategy.isPaperTrade),
      brokerAccount,
    });

    const state: ScalperState = {
      strategyId,
      executionId: execution.id,
      config,
      spec,
      userId: strategy.userId,
      brokerAccountId: brokerAccount.id,
      isPaperTrade: Boolean(strategy.isPaperTrade),
      futureSymbol: null,
      futureKey: null,
      futureToken: null,
      activeExpiry: null,
      contractLotSize: spec.id === 'SENSEX' ? 20 : 65,
      watchedContracts: [],
      watchedCenterStrike: null,
      baselineOi: new Map(),
      oiHistory: new Map(),
      straddleHistory: [],
      lastSkipLogKey: '',
      lastSkipLogAt: 0,
      bars5m: [],
      bars1m: [],
      lastEval5mMs: 0,
      lastEval1mMs: 0,
      armedXover: null,
      entryTriggered: null,
      signalSide: null,
      setupName: null,
      entrySignalBarMs: null,
      futEntryPrice: null,
      futRiskPts: 0,
      futStopLossPrice: null,
      futPeakFavPts: 0,
      futBeTrailed: false,
      optionSymbol: null,
      optionKey: null,
      optionTickSize: 0.05,
      entryPrice: null,
      entryTimeMs: null,
      executedQty: 0,
      stopLossPrice: null,
      targetPrice: null,
      initialRiskPts: 0,
      peakOptionPrice: 0,
      isBreakevenTrailed: false,
      isProfitLocked: false,
      srTargetLevel: null,
      srTargetLabel: null,
      srTargetSource: null,
      srTouchBufferPts: spec.id === 'SENSEX' ? 10 : 3,
      srTouched: false,
      entryOrderId: null,
      slOrderId: null,
      lastBrokerSlModifyMs: 0,
      currentLtp: 0,
      currentPnlRs: 0,
      currentPnlPct: 0,
      tradesPlacedToday: day.trades,
      lossesToday: day.realizedPnlRs < 0 ? 1 : 0,
      winsToday: day.realizedPnlRs > 0 ? 1 : 0,
      dailyRealizedPnlRs: day.realizedPnlRs,
      cooldownUntilMs: 0,
      isBusyTick: false,
      isPlacingTrade: false,
      isExiting: false,
      lastEmitMs: 0,
      lastPnlLogMs: 0,
      lastDbPersistMs: 0,
      lastPersistedLogCount: resumedLogs.length,
      logs: resumedLogs,
    };

    this.running.set(strategyId, state);
    this.log(
      state,
      `▶ Index Option Chain Scalper started — ${spec.spotSymbol} (${spec.optExchange}) | Mode: ${state.isPaperTrade ? 'PAPER' : 'LIVE'} | Chain ΔOI: ${config.enableChainFilter ? 'ON' : 'OFF'} | 5-Lvl Depth Gate: ${config.enableDepthGate ? `ON (max spread ${config.maxSpreadPts})` : 'OFF'} | Selective mode: 0 trades on chop days is normal.`,
    );

    if (day.trades > 0 || day.realizedPnlRs !== 0) {
      this.log(state, `📊 Recovered today's state: ${day.trades}/${config.maxTradesPerDay} trades | Realized P&L: ₹${day.realizedPnlRs.toFixed(2)}`);
    }

    // Recover any open position before checking trade cap
    const recovered = await this.recoverOpenPosition(state, brokerAccount);
    if (!recovered && state.tradesPlacedToday >= config.maxTradesPerDay) {
      this.log(state, `⛔ Daily trade limit (${config.maxTradesPerDay}) already reached today. Stopping cleanly.`);
      await this.persistLogs(state, true);
      await this.stopWithStatus(strategyId, 'COMPLETED');
      return { executionId: execution.id };
    }

    // Subscribe to Kite full-mode tick stream
    state.unsubFullTicks = this.tickerService.registerFullTickListener((acctId, batch) => {
      if (acctId !== state.brokerAccountId) return;
      this.onFullTicks(state, batch);
    });

    await this.bootstrapInstrumentsAndChain(state, brokerAccount);
    await this.persistLogs(state, true);

    const timer = setInterval(() => {
      void this.onMinuteTick(strategyId).catch((e) => this.logger.error(e));
    }, 15_000);
    this.timers.set(strategyId, timer);

    void this.onMinuteTick(strategyId).catch((e) => this.logger.error(e));
    return { executionId: execution.id };
  }

  async stop(strategyId: string, opts?: { keepAutoStart?: boolean }): Promise<void> {
    const timer = this.timers.get(strategyId);
    if (timer) {
      clearInterval(timer);
      this.timers.delete(strategyId);
    }
    const state = this.running.get(strategyId);
    if (state) {
      state.unsubFullTicks?.();
      this.log(state, '⏹ Index Option Chain Scalper stopped.');
      await this.persistLogs(state, true);
      this.running.delete(strategyId);
      await this.prisma.strategyExecution
        .updateMany({ where: { id: state.executionId, status: 'RUNNING' }, data: { status: 'STOPPED', stoppedAt: new Date() } })
        .catch(() => {});
    }
    await this.prisma.strategy
      .update({
        where: { id: strategyId },
        data: { isActive: false, ...(opts?.keepAutoStart ? {} : { autoStart: false }) },
      })
      .catch(() => {});
  }

  private async stopWithStatus(strategyId: string, status: 'COMPLETED' | 'STOPPED'): Promise<void> {
    const timer = this.timers.get(strategyId);
    if (timer) {
      clearInterval(timer);
      this.timers.delete(strategyId);
    }
    const state = this.running.get(strategyId);
    if (state) {
      state.unsubFullTicks?.();
      await this.persistLogs(state, true);
      this.running.delete(strategyId);
      await this.prisma.strategyExecution
        .updateMany({ where: { id: state.executionId, status: 'RUNNING' }, data: { status, stoppedAt: new Date() } })
        .catch(() => {});
    }
    await this.prisma.strategy
      .update({ where: { id: strategyId }, data: { isActive: false } })
      .catch(() => {});
  }

  async squareOff(strategyId: string): Promise<{ closed: boolean; message: string }> {
    const state = this.running.get(strategyId);
    if (!state || !state.entryTriggered || !state.optionSymbol) {
      return { closed: false, message: 'No active position' };
    }
    const ltp = this.currentOptionLtp(state) || state.entryPrice || 0;
    await this.exitPosition(state, 'MANUAL_SQUAREOFF', ltp);
    return { closed: true, message: 'Squared off' };
  }

  // ── Bootstrap instruments, futures, and ATM±4 chain ────────────────────────

  private async bootstrapInstrumentsAndChain(state: ScalperState, brokerAccount: any): Promise<void> {
    try {
      const client = this.factory.createClient(brokerAccount);
      const today = IST_DATE_FMT.format(new Date());
      const instruments = (await withKiteRetry(() => client.getInstruments(state.spec.optExchange))) as Instrument[];

      const futures = instruments
        .filter((i) => i.name === state.spec.rootName && i.instrument_type === 'FUT' && expiryDate(i.expiry) >= today)
        .sort((a, b) => expiryDate(a.expiry).localeCompare(expiryDate(b.expiry)));

      const nearFut = futures[0];
      if (!nearFut) {
        this.log(state, `⚠️ Could not resolve near-month ${state.spec.rootName} future on ${state.spec.optExchange}.`);
        return;
      }

      state.futureSymbol = nearFut.tradingsymbol;
      state.futureKey = `${state.spec.optExchange}:${nearFut.tradingsymbol}`;
      state.futureToken = nearFut.instrument_token;
      state.contractLotSize = Math.max(1, Number(nearFut.lot_size || state.contractLotSize));

      const expiries = Array.from(
        new Set(
          instruments
            .filter((i) => i.name === state.spec.rootName && (i.instrument_type === 'CE' || i.instrument_type === 'PE'))
            .map((i) => expiryDate(i.expiry))
            .filter((d) => d && d >= today),
        ),
      ).sort();

      let chosenExpiry = expiries[0] || '';
      if (!state.config.allowExpiryDay && chosenExpiry === today && expiries.length > 1) {
        chosenExpiry = expiries[1];
        this.log(state, `📅 Today (${today}) is expiry day; rolling to next expiry ${chosenExpiry} (allowExpiryDay=OFF).`);
      }
      state.activeExpiry = chosenExpiry;

      // Determine current spot/future reference to center ATM±4 strikes
      const quotes = await withKiteRetry(() => client.getLTP([state.spec.spotKey, state.futureKey!])).catch(() => ({} as Record<string, number>));
      const spotLtp = quotes[state.spec.spotKey] || quotes[state.futureKey!] || 0;

      if (spotLtp > 0 && chosenExpiry) {
        await this.refreshWatchedChain(state, instruments, spotLtp);
      } else {
        await this.tickerService.subscribeFullSymbols(state.brokerAccountId, [state.spec.spotKey, state.futureKey]);
      }

      // Warm up 5m and 1m futures bars
      await this.refreshFuturesCandles(state, client);
      this.log(
        state,
        `🔌 Subscribed Kite FULL mode: ${state.futureKey} | Expiry: ${state.activeExpiry || 'n/a'} | Lot: ${state.contractLotSize} | Watched chain strikes: ${state.watchedContracts.length / 2} (ATM±4)`,
      );
    } catch (err: any) {
      this.log(state, `⚠️ Bootstrap warning: ${err?.message || err}`);
    }
  }

  private async refreshWatchedChain(state: ScalperState, instruments: Instrument[], spotPrice: number): Promise<void> {
    if (!state.activeExpiry || spotPrice <= 0) return;
    const step = state.spec.strikeStep;
    const atm = Math.round(spotPrice / step) * step;
    if (state.watchedCenterStrike !== null && Math.abs(atm - state.watchedCenterStrike) < step * 2) return;

    const minStrike = atm - step * 4;
    const maxStrike = atm + step * 4;
    const matches = instruments
      .filter(
        (i) =>
          i.name === state.spec.rootName &&
          (i.instrument_type === 'CE' || i.instrument_type === 'PE') &&
          expiryDate(i.expiry) === state.activeExpiry &&
          Number(i.strike) >= minStrike &&
          Number(i.strike) <= maxStrike,
      )
      .sort((a, b) => Number(a.strike) - Number(b.strike));

    state.watchedContracts = matches.map((m) => ({
      symbol: m.tradingsymbol,
      key: `${state.spec.optExchange}:${m.tradingsymbol}`,
      token: m.instrument_token,
      strike: Number(m.strike),
      optionType: m.instrument_type as 'CE' | 'PE',
      lotSize: Math.max(1, Number(m.lot_size || state.contractLotSize)),
      tickSize: Number(m.tick_size || 0.05),
    }));
    state.watchedCenterStrike = atm;

    const fullKeys = [state.spec.spotKey];
    if (state.futureKey) fullKeys.push(state.futureKey);
    if (state.optionKey) fullKeys.push(state.optionKey);
    for (const c of state.watchedContracts) fullKeys.push(c.key);
    await this.tickerService.subscribeFullSymbols(state.brokerAccountId, fullKeys);
  }

  private async refreshFuturesCandles(state: ScalperState, client: any): Promise<void> {
    if (!state.futureSymbol) return;
    const now = new Date();
    const from5m = new Date(now.getTime() - 6 * 24 * 3600_000);
    const from1m = new Date(now.getTime() - 24 * 3600_000);

    const [raw5m, raw1m] = await Promise.all([
      withKiteRetry(() => client.getHistoricalData(state.futureSymbol!, state.spec.optExchange, '5minute', from5m, now)).catch(() => []),
      withKiteRetry(() => client.getHistoricalData(state.futureSymbol!, state.spec.optExchange, 'minute', from1m, now)).catch(() => []),
    ]);

    const mapBar = (r: any): Candle => ({
      date: new Date(r.date),
      open: Number(r.open),
      high: Number(r.high),
      low: Number(r.low),
      close: Number(r.close),
      volume: Number(r.volume || 0),
    });

    if (Array.isArray(raw5m) && raw5m.length > 0) {
      state.bars5m = filterClosedCandles(raw5m.map(mapBar), now, 5);
    }
    if (Array.isArray(raw1m) && raw1m.length > 0) {
      state.bars1m = filterClosedCandles(raw1m.map(mapBar), now, 1);
    }
  }

  // ── Real-time tick handler (OI baseline + straddle + position SL/target/trail) ──

  private onFullTicks(state: ScalperState, batch: Map<string, FullTick>): void {
    const now = Date.now();
    for (const c of state.watchedContracts) {
      const ft = batch.get(c.key);
      if (ft && ft.oi !== null && ft.oi > 0) {
        if (!state.baselineOi.has(c.key)) state.baselineOi.set(c.key, ft.oi);
        let arr = state.oiHistory.get(c.key);
        if (!arr) {
          arr = [];
          state.oiHistory.set(c.key, arr);
        }
        const last = arr[arr.length - 1];
        if (!last || now - last.atMs >= 60_000) {
          arr.push({ atMs: now, oi: ft.oi });
          if (arr.length > 30) arr.shift();
        }
      }
    }

    // Track ATM straddle rolling history (at most once per 15s)
    const spotTick = this.tickerService.getFullQuote(state.brokerAccountId, state.spec.spotKey);
    const spotPrice = spotTick?.ltp ?? this.tickerService.getFullQuote(state.brokerAccountId, state.futureKey || '')?.ltp ?? 0;
    if (spotPrice > 0) {
      const atm = Math.round(spotPrice / state.spec.strikeStep) * state.spec.strikeStep;
      const atmCe = state.watchedContracts.find((c) => c.strike === atm && c.optionType === 'CE');
      const atmPe = state.watchedContracts.find((c) => c.strike === atm && c.optionType === 'PE');
      if (atmCe && atmPe) {
        const ceQ = this.tickerService.getFullQuote(state.brokerAccountId, atmCe.key);
        const peQ = this.tickerService.getFullQuote(state.brokerAccountId, atmPe.key);
        if (ceQ && peQ && ceQ.ltp > 0 && peQ.ltp > 0) {
          const last = state.straddleHistory[state.straddleHistory.length - 1];
          if (!last || now - last.atMs >= 15_000) {
            state.straddleHistory.push({ atMs: now, value: ceQ.ltp + peQ.ltp });
            if (state.straddleHistory.length > 30) state.straddleHistory.shift();
          }
        }
      }
    }

    if (state.entryTriggered && state.optionKey && !state.isExiting) {
      const optTick = batch.get(state.optionKey) ?? this.tickerService.getFullQuote(state.brokerAccountId, state.optionKey);
      if (optTick && optTick.ltp > 0) {
        void this.monitorActivePosition(state, optTick.ltp, now);
      }
    }
  }

  private currentOptionLtp(state: ScalperState): number {
    if (!state.optionKey) return 0;
    return this.tickerService.getFullQuote(state.brokerAccountId, state.optionKey)?.ltp ?? state.currentLtp ?? 0;
  }

  // ── 15-second / minute evaluation cycle ───────────────────────────────────

  private async onMinuteTick(strategyId: string): Promise<void> {
    const state = this.running.get(strategyId);
    if (!state || state.isBusyTick) return;
    state.isBusyTick = true;

    try {
      const now = new Date();
      const todayIst = getIstDateStr(now);
      const mins = getIstHhmm(now);

      // Mandatory intraday square-off (per-strategy squareOffTime, default 15:05, max 15:15 IST)
      const squareOffMin = parseSquareOffHhmm(state.config);
      if (mins >= squareOffMin) {
        if (state.entryTriggered) {
          await this.exitPosition(state, `EOD_SQUAREOFF_${formatHhmm(squareOffMin).replace(':', '')}`, this.currentOptionLtp(state) || state.entryPrice || 0);
        }
        this.log(state, `🕒 ${formatHhmm(squareOffMin)} IST session ended cleanly.`);
        await this.stopWithStatus(strategyId, 'COMPLETED');
        return;
      }

      const brokerAccount = await this.prisma.brokerAccount.findUnique({ where: { id: state.brokerAccountId } });
      if (!brokerAccount?.accessToken) return;
      const client = this.factory.createClient(brokerAccount);

      // Re-center watched chain if spot moved
      const spotTick = this.tickerService.getFullQuote(state.brokerAccountId, state.spec.spotKey);
      if (spotTick && spotTick.ltp > 0) {
        const instruments = (await client.getInstruments(state.spec.optExchange)) as Instrument[];
        await this.refreshWatchedChain(state, instruments, spotTick.ltp);
      }

      // If in position, monitor Option catastrophe/S-R/scalp + (in RUNNER mode) Futures 1m SL & 5m EMA(15) close
      if (state.entryTriggered) {
        const ltp = this.currentOptionLtp(state);
        if (ltp > 0) await this.monitorActivePosition(state, ltp, Date.now());
        if (state.entryTriggered && state.config.exitMode !== 'SCALP' && state.signalSide && state.entryPrice) {
          await this.refreshFuturesCandles(state, client);
          const exitRefLtp = ltp > 0 ? ltp : state.currentLtp || state.entryPrice;

          // Futures 1m close SL + +1.5R Futures BE tracking
          const last1m = state.bars1m[state.bars1m.length - 1];
          if (last1m && last1m.date.getTime() > state.lastEval1mMs && state.futEntryPrice && state.futStopLossPrice) {
            state.lastEval1mMs = last1m.date.getTime();
            if (state.signalSide === 'CE') {
              if (last1m.close <= state.futStopLossPrice) {
                const isBe = state.futStopLossPrice >= state.futEntryPrice;
                this.log(state, `🛑 Futures ${isBe ? 'BE' : 'SL'} hit: 1m Close ${last1m.close.toFixed(1)} <= ${state.futStopLossPrice.toFixed(1)}`);
                await this.exitPosition(state, isBe ? 'FUT_BE_HIT' : 'FUT_SL_HIT', exitRefLtp);
                await this.persistLogs(state);
                return;
              }
              state.futPeakFavPts = Math.max(state.futPeakFavPts, last1m.high - state.futEntryPrice);
              if (!state.futBeTrailed && state.futRiskPts > 0 && state.futPeakFavPts >= state.futRiskPts * 1.5) {
                state.futBeTrailed = true;
                state.futStopLossPrice = Math.max(state.futStopLossPrice, state.futEntryPrice + state.futRiskPts * 0.25);
                this.log(state, `🛡 Futures BE (+1.5R reached): Fut SL moved to ${state.futStopLossPrice.toFixed(1)}`);
              }
            } else {
              if (last1m.close >= state.futStopLossPrice) {
                const isBe = state.futStopLossPrice <= state.futEntryPrice;
                this.log(state, `🛑 Futures ${isBe ? 'BE' : 'SL'} hit: 1m Close ${last1m.close.toFixed(1)} >= ${state.futStopLossPrice.toFixed(1)}`);
                await this.exitPosition(state, isBe ? 'FUT_BE_HIT' : 'FUT_SL_HIT', exitRefLtp);
                await this.persistLogs(state);
                return;
              }
              state.futPeakFavPts = Math.max(state.futPeakFavPts, state.futEntryPrice - last1m.low);
              if (!state.futBeTrailed && state.futRiskPts > 0 && state.futPeakFavPts >= state.futRiskPts * 1.5) {
                state.futBeTrailed = true;
                state.futStopLossPrice = Math.min(state.futStopLossPrice, state.futEntryPrice - state.futRiskPts * 0.25);
                this.log(state, `🛡 Futures BE (+1.5R reached): Fut SL moved to ${state.futStopLossPrice.toFixed(1)}`);
              }
            }
          }

          const last5m = state.bars5m[state.bars5m.length - 1];
          if (state.entryTriggered && last5m && last5m.date.getTime() > state.lastEval5mMs) {
            state.lastEval5mMs = last5m.date.getTime();
            const rNow = state.initialRiskPts > 0 ? (exitRefLtp - state.entryPrice) / state.initialRiskPts : 0;
            const emaExit = shouldExitOn5mEma(state.signalSide, state.bars5m, todayIst, rNow, state.entrySignalBarMs, false);
            if (emaExit.exit) {
              this.log(state, `📉 Runner Exit Triggered: ${emaExit.reason}`);
              await this.exitPosition(state, 'RUNNER_EMA15_EXIT', exitRefLtp);
              await this.persistLogs(state);
              return;
            }
          }
        }
        await this.persistLogs(state);
        return;
      }

      // Stop if daily limits reached (or 1 winning trade booked in Runner mode)
      if (
        state.tradesPlacedToday >= state.config.maxTradesPerDay ||
        state.lossesToday >= (state.config.maxLossesPerDay ?? 2) ||
        (state.config.exitMode !== 'SCALP' && state.winsToday >= 1)
      ) {
        this.log(state, `🏁 Daily limit reached (trades ${state.tradesPlacedToday}/${state.config.maxTradesPerDay}, wins ${state.winsToday}, losses ${state.lossesToday}). Completing session.`);
        await this.stopWithStatus(strategyId, 'COMPLETED');
        return;
      }

      if (Date.now() < state.cooldownUntilMs || state.isPlacingTrade) return;

      const startMin = parseHhmmToMinutes(state.config.startTime, 9 * 60 + 45);
      const cutoffMin = Math.min(
        parseHhmmToMinutes(state.config.entryCutoffTime, 13 * 60 + 45),
        parseSquareOffHhmm(state.config),
      );
      if (mins < startMin || mins >= cutoffMin) return;

      if (state.config.enableMiddayChopFilter === true) {
        const dzStart = parseHhmmToMinutes(state.config.middayDeadZoneStart, 12 * 60 + 15);
        const dzEnd = parseHhmmToMinutes(state.config.middayDeadZoneEnd, 13 * 60 + 15);
        if (mins >= dzStart && mins < dzEnd) return;
      }

      await this.refreshFuturesCandles(state, client);

      // Evaluate signals on newly completed bars only
      let signal: ScalperSignal | null = null;
      const last5m = state.bars5m[state.bars5m.length - 1];
      const last1m = state.bars1m[state.bars1m.length - 1];

      if (state.config.enableTrendPullback !== false && last5m && last5m.date.getTime() > state.lastEval5mMs) {
        state.lastEval5mMs = last5m.date.getTime();
        signal = detectTrendPullback(state.bars5m, todayIst, {
          adxThreshold: state.config.adxThreshold,
          minRvol: state.config.minRvol,
        });
        if (!signal) {
          signal = detectEmaVwapXover(state.bars5m, todayIst, 1.15);
        }
        if (state.config.enableArmedXover === true) {
          const armedStep = evaluateArmedXoverBreakout(state.bars5m, todayIst, state.armedXover, 6, 1.15);
          state.armedXover = signal ? null : armedStep.armed;
          if (!signal && armedStep.signal) {
            signal = armedStep.signal;
          }
          if (state.armedXover && !signal) {
            this.log(
              state,
              `🎯 Armed 5m Xover Level: ${state.armedXover.side} > ${state.armedXover.level.toFixed(1)} (waiting for breakout bar ${state.armedXover.barsElapsed}/6)`,
            );
          }
        } else {
          state.armedXover = null;
        }
      }

      if (!signal && state.config.enableTrapReclaim === true && last1m && last1m.date.getTime() > state.lastEval1mMs) {
        state.lastEval1mMs = last1m.date.getTime();
        signal = detectTrapReclaim(state.bars1m, state.bars5m, todayIst, {
          minRvol: Math.max(1.15, state.config.minRvol ?? 1.15),
        });
      }

      if (!signal) {
        await this.persistLogs(state);
        return;
      }

      await this.evaluateAndEnter(state, client, signal, spotTick?.ltp ?? signal.futuresPrice);
    } finally {
      state.isBusyTick = false;
    }
  }

  private async evaluateAndEnter(state: ScalperState, client: any, signal: ScalperSignal, spotPrice: number): Promise<void> {
    const nowMs = Date.now();
    const rollingCutMs = nowMs - 15 * 60_000;
    const chainQuotes: ChainStrikeQuote[] = [];
    for (const c of state.watchedContracts) {
      const ft = this.tickerService.getFullQuote(state.brokerAccountId, c.key);
      if (!ft) continue;
      // Prefer 15-minute rolling OI baseline so midday reversals don't stay locked to morning OI buildup
      const hist = state.oiHistory.get(c.key);
      const rollPt = hist ? [...hist].reverse().find((x) => x.atMs <= rollingCutMs) ?? hist[0] : null;
      chainQuotes.push({
        symbol: c.symbol,
        strike: c.strike,
        optionType: c.optionType,
        ltp: ft.ltp,
        oi: ft.oi,
        baselineOi: rollPt?.oi ?? state.baselineOi.get(c.key) ?? ft.oi,
        volume: ft.volume,
        bestBid: ft.bestBid,
        bestAsk: ft.bestAsk,
        spread: ft.spread,
        askDepth3Qty: ft.askDepth3Qty,
        bidDepth3Qty: ft.bidDepth3Qty,
        imb5: ft.imb5,
        receivedAt: ft.receivedAt,
      });
    }

    // 1. Option Chain Confirmation Gate
    if (state.config.enableChainFilter !== false) {
      const threeMinAgo = nowMs - 3 * 60_000;
      const prevStraddle = [...state.straddleHistory].reverse().find((x) => x.atMs <= threeMinAgo)?.value ?? state.straddleHistory[0]?.value ?? null;
      const chainRes = evaluateOptionChainGate(signal.side, spotPrice, chainQuotes, prevStraddle, {
        strikeStep: state.spec.strikeStep,
        nowMs,
      });
      if (!chainRes.passed) {
        this.logSkipped(state, `⏭️ Skipped ${signal.setup} (${signal.side}) — ${chainRes.reason}`, signal, { gate: 'CHAIN', reason: chainRes.reason });
        return;
      }
      this.log(state, `🔎 ${signal.reason} | ${chainRes.reason}`);
    } else {
      this.log(state, `🔎 ${signal.reason}`);
    }

    // 1b. Market-Level Support/Resistance Room Check (PDH/PDL/ORH/ORL + Max-OI Wall)
    let srRes: SrRoomGateResult | null = null;
    if (state.config.enableSrTargetGate !== false) {
      const todayIst = getIstDateStr(new Date());
      const sessionLvls = computeSessionLevels(state.bars5m, todayIst);
      const oiWalls = extractChainOiWalls(chainQuotes, spotPrice, nowMs);
      const srLvls = signal.setup === 'TREND_PULLBACK' || signal.setup === 'EMA_VWAP_XOVER'
        ? { orHigh: null, orLow: null, pdHigh: signal.side === 'CE' ? sessionLvls.pdHigh : null, pdLow: signal.side === 'PE' ? sessionLvls.pdLow : null, ...oiWalls }
        : { ...sessionLvls, ...oiWalls };
      if (srLvls.pdLow && Math.abs(signal.futuresPrice - srLvls.pdLow) <= 5) srLvls.pdLow = null;
      if (srLvls.pdHigh && Math.abs(srLvls.pdHigh - signal.futuresPrice) <= 5) srLvls.pdHigh = null;
      const minRoomPts = Math.max(state.spec.id === 'SENSEX' ? 35 : 12, signal.atr14 * 0.65);
      srRes = evaluateSrRoomGate(signal.side, signal.futuresPrice, spotPrice, srLvls, minRoomPts);
      if (!srRes.passed) {
        this.logSkipped(state, `⏭️ Skipped ${signal.setup} (${signal.side}) — ${srRes.reason}`, signal, { gate: 'SR_ROOM', reason: srRes.reason });
        return;
      }
      this.log(state, `🧱 ${srRes.reason}`);
    }

    // 2. Strike Selection (ATM or 1-step ITM)
    const step = state.spec.strikeStep;
    const atm = Math.round(spotPrice / step) * step;
    const targetStrike = state.config.moneyness === 'ATM' ? atm : signal.side === 'CE' ? atm - step : atm + step;
    const contract =
      state.watchedContracts.find((c) => c.strike === targetStrike && c.optionType === signal.side) ??
      state.watchedContracts.find((c) => c.strike === atm && c.optionType === signal.side);

    if (!contract) {
      this.logSkipped(state, `⏭️ Skipped ${signal.side} — no watched contract around strike ${targetStrike}`, signal, { gate: 'STRIKE' });
      return;
    }

    const orderQty = Math.max(1, state.config.lots) * contract.lotSize;
    const optQuote = chainQuotes.find((q) => q.symbol === contract.symbol);

    // 3. 5-Level Option Depth & Spread Execution Gate
    if (state.config.enableDepthGate !== false) {
      const execRes = evaluateOptionExecutionGate(optQuote, {
        orderQty,
        maxSpreadPts: state.config.maxSpreadPts ?? state.spec.defaultMaxSpreadPts,
        minPremium: state.config.minPremium,
        maxPremium: state.config.maxPremium,
        nowMs,
      });
      if (!execRes.passed) {
        this.logSkipped(state, `⏭️ Skipped ${contract.symbol} — ${execRes.reason}`, signal, { gate: 'DEPTH', reason: execRes.reason, symbol: contract.symbol });
        return;
      }
      this.log(state, `📘 ${contract.symbol} ${execRes.reason}`);
    }

    const refPrice = optQuote?.bestAsk && optQuote.bestAsk > 0 ? optQuote.bestAsk : optQuote?.ltp ?? 0;
    if (refPrice <= 0) return;

    // 4. Stop-Loss Sizing: Futures-anchored (1.0× ATR) + Hard Option Cap in RUNNER; ATR Option SL in SCALP
    let slPts = Math.max(contract.tickSize * 4, state.config.stopLossRs / orderQty);
    let tgtPts = Math.max(slPts, state.config.targetRs / orderQty);
    if (state.config.exitMode === 'SCALP' && state.config.enableDynamicSl !== false) {
      const dyn = computeDynamicOptionSl(
        state.spec.id,
        signal.atr14,
        orderQty,
        state.config.stopLossRs,
        contract.tickSize,
        state.config.riskRewardRatio ?? 1.5,
      );
      if (!dyn.passed) {
        this.logSkipped(state, `⏭️ Skipped ${contract.symbol} — ${dyn.reason}`, signal, { gate: 'DYNAMIC_SL', reason: dyn.reason, symbol: contract.symbol });
        return;
      }
      slPts = dyn.slPts;
      tgtPts = dyn.targetPts;
      this.log(state, `📐 ${dyn.reason}`);
    } else if (state.config.exitMode !== 'SCALP') {
      this.log(state, `🛡️ Runner Risk: Futures SL 1.0×ATR (${signal.atr14.toFixed(1)} pts) | Hard Option Cap ₹${state.config.stopLossRs} (-${slPts.toFixed(1)} pts)`);
    }

    await this.enterPosition(state, client, contract, signal, refPrice, orderQty, srRes, slPts, tgtPts);
  }

  private logSkipped(state: ScalperState, message: string, signal: ScalperSignal, meta: Record<string, any>): void {
    const key = `${signal.setup}:${signal.side}:${meta.gate}:${meta.reason || ''}`;
    const now = Date.now();
    if (state.lastSkipLogKey === key && now - state.lastSkipLogAt < 60_000) return;
    state.lastSkipLogKey = key;
    state.lastSkipLogAt = now;
    this.log(state, message);
    logSignal('SETUP', state.strategyId, { accepted: false, setup: signal.setup, side: signal.side, ...meta });
  }

  // ── Entry, Monitoring, Trailing & Exit ────────────────────────────────────

  private async enterPosition(
    state: ScalperState,
    client: any,
    contract: WatchedOptionContract,
    signal: ScalperSignal,
    refPrice: number,
    qty: number,
    srRes: SrRoomGateResult | null,
    slPts: number,
    tgtPts: number,
  ): Promise<void> {
    if (state.isPlacingTrade || state.entryTriggered) return;
    state.isPlacingTrade = true;

    try {
      let fillPrice = roundToInstrumentTick(refPrice, contract.tickSize);
      let entryOrderId = `PAPER_${Date.now().toString(36).toUpperCase()}`;

      if (!state.isPaperTrade) {
        const limitPx = roundToInstrumentTick(refPrice + contract.tickSize * 2, contract.tickSize);
        const placed = await this.orderGateway.place(
          state.userId,
          state.brokerAccountId,
          {
            symbol: contract.symbol,
            exchange: state.spec.optExchange,
            side: 'BUY',
            orderType: 'LIMIT',
            product: state.config.product,
            qty,
            price: limitPx,
            intent: 'ENTRY',
          },
          { strategyId: state.strategyId, executionId: state.executionId, estimatedPrice: limitPx },
        );
        entryOrderId = placed.orderId;

        const filled = await this.waitForOrderFill(client, entryOrderId, 4_000);
        if (!filled.filled) {
          await safeCancelPendingOrders(null, client, [entryOrderId], this.logger);
          this.log(state, `⚠️ Limit entry ${contract.symbol} @ ₹${limitPx} did not fill cleanly (${filled.status}). Cancelled — no chase.`);
          return;
        }
        fillPrice = filled.avgPrice > 0 ? filled.avgPrice : limitPx;
      } else {
        await this.orderGateway.recordEngineOrder({
          userId: state.userId,
          accountId: state.brokerAccountId,
          strategyId: state.strategyId,
          executionId: state.executionId,
          symbol: contract.symbol,
          exchange: state.spec.optExchange,
          side: 'BUY',
          orderType: 'LIMIT',
          product: state.config.product,
          qty,
          price: fillPrice,
          brokerOrderId: entryOrderId,
          status: 'COMPLETE',
          isPaper: true,
        });
      }

      const isRunner = state.config.exitMode !== 'SCALP';
      const slPrice = Math.max(contract.tickSize, roundToInstrumentTick(fillPrice - slPts, contract.tickSize));
      const tgtPrice = isRunner ? null : roundToInstrumentTick(fillPrice + tgtPts, contract.tickSize);

      let slOrderId: string | null = null;
      if (!state.isPaperTrade) {
        try {
          const slTrig = slPrice;
          const slLimit = Math.max(contract.tickSize, roundToInstrumentTick(slTrig - Math.max(1, slPts * 0.15), contract.tickSize));
          const slPlaced = await this.orderGateway.place(
            state.userId,
            state.brokerAccountId,
            {
              symbol: contract.symbol,
              exchange: state.spec.optExchange,
              side: 'SELL',
              orderType: 'SL',
              product: state.config.product,
              qty,
              triggerPrice: slTrig,
              price: slLimit,
              intent: 'PROTECTIVE',
            },
            { strategyId: state.strategyId, executionId: state.executionId, estimatedPrice: slTrig },
          );
          slOrderId = slPlaced.orderId;
        } catch (err: any) {
          this.log(state, `⚠️ Protective SL order warning: ${err?.message || err} (software SL monitoring active)`);
        }
      }

      state.entryTriggered = 'LONG';
      state.signalSide = signal.side;
      state.setupName = signal.setup;
      state.entrySignalBarMs = signal.barTimeMs;
      state.futEntryPrice = signal.futuresPrice;
      state.futRiskPts = signal.atr14;
      state.futStopLossPrice = isRunner
        ? signal.side === 'CE'
          ? signal.futuresPrice - signal.atr14
          : signal.futuresPrice + signal.atr14
        : null;
      state.futPeakFavPts = 0;
      state.futBeTrailed = false;
      state.armedXover = null;
      state.optionSymbol = contract.symbol;
      state.optionKey = contract.key;
      state.optionTickSize = contract.tickSize;
      state.entryPrice = fillPrice;
      state.entryTimeMs = Date.now();
      state.executedQty = qty;
      state.stopLossPrice = slPrice;
      state.targetPrice = tgtPrice;
      state.initialRiskPts = slPts;
      state.peakOptionPrice = fillPrice;
      state.isBreakevenTrailed = false;
      state.isProfitLocked = false;
      state.srTargetLevel = srRes?.nearestTargetLevel ?? null;
      state.srTargetLabel = srRes?.nearestTargetLabel ?? null;
      state.srTargetSource = srRes?.nearestTargetSource ?? null;
      state.srTouchBufferPts = Math.max(state.spec.id === 'SENSEX' ? 10 : 3, signal.atr14 * 0.1);
      state.srTouched = false;
      state.entryOrderId = entryOrderId;
      state.slOrderId = slOrderId;
      state.currentLtp = fillPrice;
      state.currentPnlRs = 0;
      state.currentPnlPct = 0;
      state.tradesPlacedToday++;

      const srNote = state.srTargetLevel ? ` | S/R Target: ${state.srTargetLabel} @ ${state.srTargetLevel.toFixed(1)}` : '';
      const tgtNote = tgtPrice !== null ? `₹${tgtPrice.toFixed(2)} (+${tgtPts.toFixed(1)} pts)` : '5m EMA15 Runner';
      this.log(
        state,
        `✅ ENTERED ${signal.setup} (${signal.side}): ${contract.symbol} | Qty: ${qty} | Entry: ₹${fillPrice.toFixed(2)} | SL: ₹${slPrice.toFixed(2)} (-${slPts.toFixed(1)} pts) | Target: ${tgtNote}${srNote}`,
      );
      logSignal('ENTRY', state.strategyId, {
        setup: signal.setup,
        side: signal.side,
        symbol: contract.symbol,
        qty,
        entryPrice: fillPrice,
        slPrice,
        targetPrice: tgtPrice,
      });
      await this.persistLogs(state, true);
      this.emitState(state, true);
    } finally {
      state.isPlacingTrade = false;
    }
  }

  private async monitorActivePosition(state: ScalperState, ltp: number, nowMs: number): Promise<void> {
    if (!state.entryTriggered || !state.entryPrice || state.isExiting) return;
    state.currentLtp = ltp;
    if (ltp > state.peakOptionPrice) state.peakOptionPrice = ltp;

    const pnlPts = ltp - state.entryPrice;
    state.currentPnlRs = pnlPts * state.executedQty;
    state.currentPnlPct = (pnlPts / state.entryPrice) * 100;

    // 1. Fixed Option Target hit
    if (state.targetPrice && ltp >= state.targetPrice) {
      await this.exitPosition(state, 'TARGET_HIT', ltp);
      return;
    }

    // 1b. Market-Level S/R Target / Trail Tightening
    const rNow = state.initialRiskPts > 0 ? pnlPts / state.initialRiskPts : 0;
    if (state.config.enableSrTargetGate !== false && state.signalSide && state.srTargetLevel !== null && state.srTargetSource) {
      const refKey = state.srTargetSource === 'SPOT' ? state.spec.spotKey : (state.futureKey || state.spec.spotKey);
      const underlyingPrice = this.tickerService.getFullQuote(state.brokerAccountId, refKey)?.ltp ?? 0;
      const srAction = evaluateSrTargetAction(state.signalSide, underlyingPrice, state.srTargetLevel, state.srTouchBufferPts, rNow);
      if (srAction === 'EXIT_AT_SR') {
        await this.exitPosition(state, `SR_TARGET_${state.srTargetLabel || 'LEVEL'}`, ltp);
        return;
      }
      if (srAction === 'TIGHTEN_AT_SR' && !state.srTouched && state.initialRiskPts > 0) {
        state.srTouched = true;
        const tightSl = roundToInstrumentTick(
          Math.max(state.entryPrice + state.initialRiskPts * 0.55, ltp - state.initialRiskPts * 0.25),
          state.optionTickSize,
        );
        if (!state.stopLossPrice || tightSl > state.stopLossPrice) {
          state.stopLossPrice = tightSl;
          this.log(state, `🧱 Market S/R touched (${state.srTargetLabel} @ ${state.srTargetLevel.toFixed(1)}): tightened SL to ₹${tightSl.toFixed(2)}`);
          if (!state.isPaperTrade && state.slOrderId && nowMs - state.lastBrokerSlModifyMs >= 2000) {
            state.lastBrokerSlModifyMs = nowMs;
            void this.modifyBrokerSl(state, tightSl);
          }
        }
      }
    }

    // 2. Hard SL / Trailed SL hit
    if (state.stopLossPrice && ltp <= state.stopLossPrice) {
      await this.exitPosition(state, state.stopLossPrice >= state.entryPrice ? 'TRAIL_SL_HIT' : 'SL_HIT', ltp);
      return;
    }

    // 3. Stagnation & Option Trailing (SCALP mode only — Runner mode relies on Futures 1m SL/BE + 5m EMA15 + Market S/R)
    const isRunner = state.config.exitMode !== 'SCALP';
    if (!isRunner) {
      const stagMin = state.config.stagnationMinutes ?? 20;
      if (stagMin > 0 && state.entryTimeMs && nowMs - state.entryTimeMs >= stagMin * 60_000) {
        if (rNow >= -0.4 && rNow <= 0.4) {
          await this.exitPosition(state, `STAGNATION_${stagMin}M`, ltp);
          return;
        }
      }

      if (state.config.enableBreakevenTrail !== false && state.initialRiskPts > 0) {
        const rGain = (state.peakOptionPrice - state.entryPrice) / state.initialRiskPts;
        let newSl: number | null = null;

        if (!state.isBreakevenTrailed && rGain >= 0.7) {
          state.isBreakevenTrailed = true;
          newSl = roundToInstrumentTick(state.entryPrice + Math.max(state.optionTickSize * 2, state.initialRiskPts * 0.08), state.optionTickSize);
          this.log(state, `🛡 Breakeven locked (+0.7R reached): SL moved to ₹${newSl.toFixed(2)}`);
        }
        if (!state.isProfitLocked && rGain >= 1.25) {
          state.isProfitLocked = true;
          const lockPx = roundToInstrumentTick(state.entryPrice + state.initialRiskPts * 0.4, state.optionTickSize);
          newSl = newSl ? Math.max(newSl, lockPx) : lockPx;
          this.log(state, `🔒 Profit lock (+1.25R reached): SL moved to ₹${newSl.toFixed(2)}`);
        }
        if (state.isProfitLocked) {
          const trailPx = roundToInstrumentTick(state.peakOptionPrice - state.initialRiskPts * 0.75, state.optionTickSize);
          if (state.stopLossPrice && trailPx > state.stopLossPrice + state.optionTickSize * 2) {
            newSl = newSl ? Math.max(newSl, trailPx) : trailPx;
          }
        }

        if (newSl !== null && (!state.stopLossPrice || newSl > state.stopLossPrice)) {
          state.stopLossPrice = newSl;
          if (!state.isPaperTrade && state.slOrderId && nowMs - state.lastBrokerSlModifyMs >= 2000) {
            state.lastBrokerSlModifyMs = nowMs;
            void this.modifyBrokerSl(state, newSl);
          }
        }
      }
    }

    if (nowMs - state.lastPnlLogMs >= 30_000) {
      state.lastPnlLogMs = nowMs;
      this.log(state, `📈 ${state.optionSymbol} LTP ₹${ltp.toFixed(2)} | Unrealized: ₹${state.currentPnlRs.toFixed(2)} (${state.currentPnlPct.toFixed(2)}%) | SL ₹${state.stopLossPrice?.toFixed(2)}`);
    }
    this.emitState(state, false);
  }

  private async modifyBrokerSl(state: ScalperState, triggerPrice: number): Promise<void> {
    try {
      const acct = await this.prisma.brokerAccount.findUnique({ where: { id: state.brokerAccountId } });
      if (!acct?.accessToken || !state.slOrderId) return;
      const client = this.factory.createClient(acct);
      const limitPrice = Math.max(state.optionTickSize, roundToInstrumentTick(triggerPrice - Math.max(1, state.initialRiskPts * 0.15), state.optionTickSize));
      await client.modifyOrder?.(state.slOrderId, { triggerPrice, price: limitPrice, quantity: state.executedQty });
    } catch (err: any) {
      this.logger.warn(`Could not modify SL ${state.slOrderId}: ${err?.message}`);
    }
  }

  private async exitPosition(state: ScalperState, reason: string, refPrice: number): Promise<void> {
    if (state.isExiting || !state.entryTriggered || !state.optionSymbol) return;
    state.isExiting = true;

    try {
      const sym = state.optionSymbol;
      const qty = state.executedQty;
      const entry = state.entryPrice || refPrice;
      let exitPrice = refPrice;

      if (!state.isPaperTrade) {
        const acct = await this.prisma.brokerAccount.findUnique({ where: { id: state.brokerAccountId } });
        if (acct?.accessToken) {
          const client = this.factory.createClient(acct);
          const kite = (client as any).kite;

          // Check if broker protective SL already filled before placing a market exit
          await safeCancelPendingOrders(kite, client, [state.slOrderId], this.logger);
          const check = await isSafeToExit(kite, sym, 'SELL', this.logger, { exchange: state.spec.optExchange, product: state.config.product });
          if (check.safe && check.brokerQty > 0) {
            const exitId = await this.orderGateway.place(
              state.userId,
              state.brokerAccountId,
              {
                symbol: sym,
                exchange: state.spec.optExchange,
                side: 'SELL',
                orderType: 'MARKET',
                product: state.config.product,
                qty: Math.min(qty, check.brokerQty),
                intent: 'EXIT',
              },
              { strategyId: state.strategyId, executionId: state.executionId, estimatedPrice: refPrice },
            );
            const fill = await this.waitForOrderFill(client, exitId.orderId, 4_000);
            if (fill.avgPrice > 0) exitPrice = fill.avgPrice;
          } else {
            const details = await getCompletedBrokerExitDetails(kite, sym, state.slOrderId, null, 'SELL', this.logger);
            if (details.found && details.exitPrice > 0) exitPrice = details.exitPrice;
          }
        }
      } else {
        await this.orderGateway.recordEngineOrder({
          userId: state.userId,
          accountId: state.brokerAccountId,
          strategyId: state.strategyId,
          executionId: state.executionId,
          symbol: sym,
          exchange: state.spec.optExchange,
          side: 'SELL',
          orderType: 'MARKET',
          product: state.config.product,
          qty,
          price: exitPrice,
          brokerOrderId: `PAPER_${Date.now().toString(36).toUpperCase()}_EXIT`,
          status: 'COMPLETE',
          isPaper: true,
        });
      }

      const today = IST_DATE_FMT.format(new Date());
      const seg = segmentOf(state.spec.optExchange, sym, state.config.product);
      const buyChg = legCharges(seg, 'BUY', qty, entry, orderBrokerage(seg, qty * entry), today, state.spec.optExchange);
      const sellChg = legCharges(seg, 'SELL', qty, exitPrice, orderBrokerage(seg, qty * exitPrice), today, state.spec.optExchange);
      const grossPnl = (exitPrice - entry) * qty;
      const netPnl = grossPnl - buyChg - sellChg;

      state.dailyRealizedPnlRs += netPnl;
      if (netPnl < 0) state.lossesToday++;
      else if (netPnl > 0) state.winsToday++;

      this.log(
        state,
        `🏁 ${reason} — ${sym} exit @ ₹${exitPrice.toFixed(2)} (entry ₹${entry.toFixed(2)}) | Gross: ₹${grossPnl.toFixed(2)} | Net (after charges): ₹${netPnl.toFixed(2)}`,
      );
      logSignal('EXIT', state.strategyId, { reason, symbol: sym, entryPrice: entry, exitPrice, qty, grossPnl, netPnl });

      state.entryTriggered = null;
      state.signalSide = null;
      state.setupName = null;
      state.entrySignalBarMs = null;
      state.futEntryPrice = null;
      state.futRiskPts = 0;
      state.futStopLossPrice = null;
      state.futPeakFavPts = 0;
      state.futBeTrailed = false;
      state.optionSymbol = null;
      state.optionKey = null;
      state.entryPrice = null;
      state.entryTimeMs = null;
      state.executedQty = 0;
      state.stopLossPrice = null;
      state.targetPrice = null;
      state.slOrderId = null;
      state.srTargetLevel = null;
      state.srTargetLabel = null;
      state.srTargetSource = null;
      state.srTouched = false;
      state.entryOrderId = null;
      state.currentPnlRs = 0;
      state.currentPnlPct = 0;
      state.cooldownUntilMs = Date.now() + 5 * 60_000;

      await this.persistLogs(state, true);
      this.emitState(state, true);

      if (
        state.tradesPlacedToday >= state.config.maxTradesPerDay ||
        state.lossesToday >= (state.config.maxLossesPerDay ?? 2) ||
        (state.config.exitMode !== 'SCALP' && state.winsToday >= 1)
      ) {
        await this.stopWithStatus(state.strategyId, 'COMPLETED');
      }
    } finally {
      state.isExiting = false;
    }
  }

  private async waitForOrderFill(client: any, orderId: string, timeoutMs: number): Promise<{ filled: boolean; status: string; avgPrice: number }> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const ord = await client.getOrder(orderId);
        const st = String(ord?.status || '').toUpperCase();
        if (st === 'COMPLETE') return { filled: true, status: st, avgPrice: Number(ord.avgPrice || ord.price || 0) };
        if (st === 'REJECTED' || st === 'CANCELLED') return { filled: false, status: st, avgPrice: 0 };
      } catch { /* transient */ }
      await new Promise((r) => setTimeout(r, 400));
    }
    return { filled: false, status: 'TIMEOUT', avgPrice: 0 };
  }

  private async recoverOpenPosition(state: ScalperState, brokerAccount: any): Promise<boolean> {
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

      const entry = pos.avgPrice;
      const riskPts = Math.max(0.5, state.config.stopLossRs / Math.max(1, pos.qty));
      const tgtPts = Math.max(riskPts, state.config.targetRs / Math.max(1, pos.qty));

      state.entryTriggered = 'LONG';
      state.optionSymbol = pos.symbol;
      state.optionKey = `${pos.exchange || state.spec.optExchange}:${pos.symbol}`;
      state.entryPrice = entry;
      state.entryTimeMs = Date.now();
      state.executedQty = pos.qty;
      state.stopLossPrice = pos.slPrice ?? Math.max(0.05, entry - riskPts);
      state.targetPrice = pos.targetPrice ?? entry + tgtPts;
      state.initialRiskPts = riskPts;
      state.peakOptionPrice = entry;
      state.entryOrderId = pos.entryOrderId;
      state.slOrderId = pos.slOrderId;
      state.currentLtp = entry;
      if (state.tradesPlacedToday < 1) state.tradesPlacedToday = 1;

      await this.tickerService.subscribeFullSymbols(state.brokerAccountId, [state.optionKey]);
      this.log(state, `🔁 Adopted open position: ${pos.symbol} x ${pos.qty} @ ₹${entry.toFixed(2)} | ${protectionNotice(pos)}`);
      return true;
    } catch (err: any) {
      if (err instanceof PositionUnknownError) throw err;
      this.logger.warn(`Position recovery skipped: ${err?.message}`);
      return false;
    }
  }

  // ── Logging & WS emission ─────────────────────────────────────────────────

  private log(state: ScalperState, msg: string) {
    pushEngineLog(state.logs, msg);
    this.emitState(state, true);
  }

  private emitState(state: ScalperState, force: boolean) {
    const now = Date.now();
    if (!force && now - state.lastEmitMs < 1_000) return;
    state.lastEmitMs = now;
    emitStrategyUpdate(state.strategyId, state.logs, () => this.getState(state.strategyId));
  }

  private async persistLogs(state: ScalperState, force = false) {
    const now = Date.now();
    if (!force && state.logs.length === state.lastPersistedLogCount && now - state.lastDbPersistMs < 15_000) return;
    state.lastDbPersistMs = now;
    state.lastPersistedLogCount = state.logs.length;
    await persistExecutionLogs(this.prisma, state.executionId, state.logs, force);
  }
}
