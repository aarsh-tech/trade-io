import { Injectable, Logger, OnModuleInit, OnModuleDestroy, Inject, forwardRef } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PositionFlattener } from '../order-gateway/position-flattener.service';
import { Breakout15MinEngine } from './breakout15min.engine';
import { EmaVwapCrossoverEngine } from './emavwap.engine';
import { StocksInPlayEngine } from './stocks-in-play.engine';
import { OptionScalperEngine } from './option-scalper.engine';
import { StockIronCondorEngine } from './stock-iron-condor.engine';
import { RiskService } from '../risk/risk.service';
import { isTradingDay, closedReason } from '../market/market-calendar';
import { sendAlert } from '../common/utils/alert';
import { buildDailySummary, readSignalRows } from './daily-summary';
import { getIstDateStr } from './emavwap-signals';
import { istDayStart } from './position-recovery';
import { SubscriptionService } from '../subscription/subscription.service';
import { DEFAULT_SQUARE_OFF_HHMM, MAX_INTRADAY_SQUARE_OFF_HHMM, formatHhmm, parseSquareOffHhmm } from './square-off-time';
import * as fs from 'fs';
import * as path from 'path';

/** The end-of-day summary goes out from this IST time (after the 15:30 auto-stop), once a day. */
const DAILY_SUMMARY_HHMM = 15 * 60 + 35;

/**
 * MarketSchedulerService
 * ─────────────────────
 * Runs every 1 s. At exactly 09:15 IST it auto-starts every strategy
 * that has `autoStart = true` and is not already running.
 * At 15:05–15:25 IST it enforces intraday RMS safety square-off.
 * At 15:30 IST it stops all running strategies so they don't poll after market close.
 */
@Injectable()
export class MarketSchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MarketSchedulerService.name);
  private timer: NodeJS.Timeout | null = null;
  private destroyed = false;

  /**
   * Tracks the IST date string (e.g. "Mon Apr 28 2026") of the last
   * auto-start run so we fire it at most once per trading day even
   * though the detection window is 09:15 – 09:16 (two ticks).
   */
  private lastAutoStartDate: string | null = null;
  /** Last pre-market Stocks-in-Play baseline attempt (epoch ms) and the IST day it succeeded. */
  private lastBaselinePrewarm = 0;
  private baselinePrewarmedDay: string | null = null;

  /**
   * Tracks the IST date string of the last auto-stop run.
   */
  private lastAutoStopDate: string | null = null;

  /**
   * Tracks the last minute when enforceEodSquareOff ran so it runs once per minute.
   */
  private lastEodMinute: number = -1;

  /**
   * Timestamp of the last RMS daily loss check.
   */
  private lastLossCheckTime: number = 0;

  /** Process start time; boot reconciliation waits a few seconds for tickers/DB to settle. */
  private readonly bootAt = Date.now();
  private bootReconciled = false;

  /**
   * Strategy IDs that the user explicitly stopped during the current
   * server session.  The scheduler will not restart these until the
   * next calendar day (i.e. the next auto-start cycle).
   */
  private readonly manuallyStoppedToday = new Set<string>();

  /** IST day (YYYY-MM-DD) whose end-of-day summary was handled (also marked on disk, so a restart does not send it twice). */
  private summarySentDay: string | null = null;

  /** Pre-open auto-start of the OI short build-up strategies (08:50-09:07): last attempt and the day it last ran. */
  private lastPreOpenStartTry = 0;
  private preOpenDay: string | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly flattener: PositionFlattener,
    private readonly breakoutEngine: Breakout15MinEngine,
    private readonly emaVwapEngine: EmaVwapCrossoverEngine,
    private readonly stocksInPlayEngine: StocksInPlayEngine,
    private readonly optionScalperEngine: OptionScalperEngine,
    private readonly stockIronCondorEngine: StockIronCondorEngine,
    @Inject(forwardRef(() => RiskService))
    private readonly riskService: RiskService,
    private readonly subscriptionService: SubscriptionService,
  ) { }

  onModuleInit() {
    this.logger.log('Market Scheduler initialised — will auto-start strategies at 09:15:01 IST sharp');
    // Mid-session restarts are handled by reconcileOnBoot() once the process has settled
    this.scheduleNextTick(1_000);
  }

  onModuleDestroy() {
    this.destroyed = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private scheduleNextTick(delayMs: number) {
    if (this.destroyed) return;
    this.timer = setTimeout(() => {
      this.checkAndAct()
        .catch((e) => this.logger.error(e))
        .finally(() => this.scheduleNextTick(this.nextDelayMs()));
    }, delayMs);
  }

  /** Run every 1s during active trading windows (and boot recovery); back off to 30s overnight/holidays. */
  private nextDelayMs(): number {
    if (!this.bootReconciled) return 1_000;
    const now = new Date();
    if (!isTradingDay(now)) return 30_000;
    const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
    const ist = new Date(utcMs + 330 * 60000);
    const hhmm = ist.getHours() * 60 + ist.getMinutes();
    if (hhmm >= 8 * 60 + 28 && hhmm <= 15 * 60 + 40) return 1_000;
    return 30_000;
  }

  /**
   * Called by StrategyController whenever the user manually stops a
   * strategy so the scheduler won't immediately re-start it.
   */
  notifyManualStop(strategyId: string) {
    this.manuallyStoppedToday.add(strategyId);
    this.logger.log(`Scheduler: strategy ${strategyId} marked as manually stopped — will not auto-restart today`);
  }

  /**
   * Called whenever a user connects or renews their broker session so any armed
   * strategies are started immediately without waiting for the next check tick.
   */
  async triggerImmediateAutoStart() {
    if (!isTradingDay()) {
      this.logger.log(`MarketScheduler: immediate auto-start skipped — market closed today (${closedReason()})`);
      return;
    }
    this.logger.log('MarketScheduler: Immediate auto-start requested (broker session updated)');
    await this.autoStartStrategies();
  }

  // ── Core scheduler loop ──────────────────────────────────────────────────────

  private async checkAndAct() {
    const now = new Date();
    // Deterministic IST calculation using UTC offset (UTC+5:30 = 330 mins)
    const utcMs = now.getTime() + (now.getTimezoneOffset() * 60000);
    const ist = new Date(utcMs + (330 * 60000));
    const day = ist.getDay(); // 0 = Sunday, 6 = Saturday

    // ── Boot reconciliation (once per process, ~5s after start) ─────────────────
    if (!this.bootReconciled && Date.now() - this.bootAt >= 5_000) {
      this.bootReconciled = true;
      await this.reconcileOnBoot(ist, day);
    }

    // Skip auto-start/auto-stop on weekends and exchange holidays
    if (!isTradingDay(now)) {
      return;
    }

    const h = ist.getHours();
    const m = ist.getMinutes();
    const hhmm = h * 60 + m;

    const MARKET_OPEN = 9 * 60 + 15; // 09:15
    const MARKET_CLOSE = 15 * 60 + 30; // 15:30

    // ── Continuous RMS Daily Loss Watchdog (Every 15s during market hours) ─────────
    if (hhmm >= MARKET_OPEN && hhmm <= MARKET_CLOSE) {
      if (now.getTime() - this.lastLossCheckTime > 15_000) {
        this.lastLossCheckTime = now.getTime();
        this.monitorDailyLosses().catch((e) => this.logger.error(`RMS loss monitor error: ${e?.message}`));
      }
    }

    // ── Pre-market: Stocks-in-Play volume baselines (~600 history calls, 3+ min at Kite's 3/s) ──────────
    // Must be ready for the 09:20 scan; the strategy itself only starts at 09:15. Retried every 2 minutes
    // (e.g. until the user has logged in to Kite today).
    if (hhmm >= 8 * 60 + 30 && hhmm < MARKET_OPEN && this.baselinePrewarmedDay !== ist.toDateString() && now.getTime() - this.lastBaselinePrewarm >= 120_000) {
      this.lastBaselinePrewarm = now.getTime();
      const dayKey = ist.toDateString();
      this.prewarmStocksInPlay()
        .then((ok) => { if (ok) this.baselinePrewarmedDay = dayKey; })
        .catch((e) => this.logger.warn(`Stocks-in-Play baseline prewarm failed: ${e?.message || e}`));
    }

    // ── Pre-open: OI short build-up strategies send their order in the 09:00-09:07 auction ───────────
    // Retried every minute so a Kite login just before 09:00 still makes it; running strategies are skipped.
    if (hhmm >= 8 * 60 + 50 && hhmm < 9 * 60 + 7 && now.getTime() - this.lastPreOpenStartTry >= 60_000) {
      this.lastPreOpenStartTry = now.getTime();
      const todayKey = ist.toDateString();
      if (this.preOpenDay !== todayKey) {
        this.preOpenDay = todayKey;
        this.manuallyStoppedToday.clear(); // yesterday's manual stops (a stop also clears autoStart in the DB)
      }
      await this.autoStartStrategies(false, true);
    }

    // ── Auto-start at Market Open ─────────────────────────────────────────────
    // Fires once per IST day for all strategies with autoStart=true (or still active from before a
    // restart). The session-wide window (not just 09:15-09:16) makes a late start or a restart
    // idempotent: per-strategy guards in autoStartStrategies() skip anything already running,
    // stopped, or completed today.
    if (hhmm >= MARKET_OPEN && hhmm < 15 * 60 + 25) {
      const todayKey = ist.toDateString();
      if (this.lastAutoStartDate !== todayKey) {
        this.lastAutoStartDate = todayKey;
        this.manuallyStoppedToday.clear();
        this.logger.log('🔔 Market session — auto-starting configured strategies for today...');
        await this.autoStartStrategies(true);
      }
    }

    // ── 14:30 – 15:25 IST Intraday Square-Off & Safety Net Window (Runs once per minute) ───
    // Each strategy respects its own squareOffTime (default 15:05, max 15:15); the global broker
    // flattener waits if any active strategy on that account has a later squareOffTime (up to 15:15),
    // and enforces a hard sweep from 15:16 onward so Zerodha's 15:20 MIS RMS never triggers.
    if (hhmm >= 14 * 60 + 30 && hhmm <= 15 * 60 + 25) {
      if (this.lastEodMinute !== hhmm) {
        this.lastEodMinute = hhmm;
        await this.enforceEodSquareOff(hhmm);
      }
    }

    // ── Auto-stop at exactly 15:30:00 IST sharp ──────────────────────────────
    if (hhmm >= MARKET_CLOSE && hhmm <= MARKET_CLOSE + 1) {
      const todayKey = ist.toDateString();
      if (this.lastAutoStopDate !== todayKey) {
        this.lastAutoStopDate = todayKey;
        await this.autoStopStrategies();
      }
    }

    // ── Optional webhook summary (15:35, once a day; late after a restart, but not after 22:00) ──
    if (hhmm >= DAILY_SUMMARY_HHMM && hhmm < 22 * 60) {
      const dayStr = getIstDateStr(now);
      if (this.summarySentDay !== dayStr) {
        this.summarySentDay = dayStr;
        this.sendDailySummary(dayStr).catch((e) => this.logger.error(`Daily summary failed: ${e?.message || e}`));
      }
    }
  }

  /** Builds the day's summary from the signal log and sends it to the alert channels, unless already sent today. */
  private async sendDailySummary(day: string) {
    const dir = path.join(process.cwd(), 'logs', 'daily-summary');
    const marker = path.join(dir, `${day}.sent`);
    if (fs.existsSync(marker)) return;
    if (!process.env.ALERT_WEBHOOK_URL) return; // nowhere to send it
    const runs = await this.prisma.strategyExecution.findMany({
      where: { startedAt: { gte: istDayStart() } },
      select: { strategy: { select: { id: true, name: true, isPaperTrade: true } } },
    });
    const seen = new Map<string, { id: string; name: string; isPaper: boolean }>();
    for (const r of runs) if (r.strategy && !seen.has(r.strategy.id)) seen.set(r.strategy.id, { id: r.strategy.id, name: r.strategy.name, isPaper: r.strategy.isPaperTrade });
    const text = buildDailySummary(day, readSignalRows(day), Array.from(seen.values()));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(marker, new Date().toISOString());
    await sendAlert(text);
    this.logger.log(`📊 Daily summary sent for ${day}`);
  }

  // ── Boot recovery ───────────────────────────────────────────────────────────

  /**
   * Runs once after a (re)start. During the trading session it re-starts every strategy that was
   * still active when the process died (engine.start re-adopts open broker positions), then closes
   * any execution/isActive flag left dangling so the UI never shows a dead strategy as running.
   * A user stop clears isActive/autoStart in the DB, so manually stopped strategies stay stopped.
   */
  private async reconcileOnBoot(ist: Date, day: number) {
    try {
      const hhmm = ist.getHours() * 60 + ist.getMinutes();
      const inSession = isTradingDay() && hhmm >= 9 * 60 + 15 && hhmm < 15 * 60 + 25;
      if (!isTradingDay()) {
        this.logger.log(`Boot recovery: market closed today (${closedReason()}) — not resuming strategies`);
      }
      if (inSession) {
        this.lastAutoStartDate = ist.toDateString();
        this.logger.log('♻ Boot recovery: resuming strategies that were active before restart...');
        await this.autoStartStrategies(true);
      }

      const strategies = await this.prisma.strategy.findMany({
        select: { id: true, type: true, name: true, isActive: true },
      });
      const deadIds: string[] = [];
      const deadActiveIds: string[] = [];
      for (const strategy of strategies) {
        const engine = this.getEngine(strategy.type as string);
        if (engine?.isRunning(strategy.id)) continue;
        deadIds.push(strategy.id);
        if (strategy.isActive) {
          deadActiveIds.push(strategy.id);
          this.logger.warn(`Boot recovery: "${strategy.name}" could not be resumed — marked inactive`);
        }
      }
      if (deadIds.length > 0) {
        await this.prisma.strategyExecution.updateMany({
          where: { strategyId: { in: deadIds }, status: 'RUNNING' },
          data: { status: 'STOPPED', stoppedAt: new Date() },
        });
      }
      if (deadActiveIds.length > 0) {
        await this.prisma.strategy.updateMany({
          where: { id: { in: deadActiveIds } },
          data: { isActive: false },
        });
      }
    } catch (err: any) {
      this.logger.error(`Boot recovery error: ${err?.message}`);
    }
  }

  // ── Auto-start all strategies marked autoStart=true ──────────────────────────

  /** Loads the Stocks-in-Play baselines with the first armed strategy's broker session. True when ready. */
  private async prewarmStocksInPlay(): Promise<boolean> {
    const strategies = await this.prisma.strategy.findMany({
      where: { type: 'STOCKS_IN_PLAY', autoStart: true } as any,
      include: { brokerAccount: true },
    });
    const account = strategies.map((s: any) => s.brokerAccount).find((a: any) => a?.accessToken);
    if (!account) return false; // nothing armed or no session yet: checked again in 2 minutes
    return this.stocksInPlayEngine.prewarmBaselines(account);
  }

  /** preOpenOnly: just the Stocks-in-Play OI setup (it must be running before the 09:00 pre-open session). */
  private async autoStartStrategies(includeActive = false, preOpenOnly = false) {
    try {
      const all = await this.prisma.strategy.findMany({
        where: (includeActive ? { OR: [{ autoStart: true }, { isActive: true }] } : { autoStart: true }) as any,
        include: { brokerAccount: true },
      });
      const strategies = preOpenOnly ? all.filter((s: any) => s.type === 'STOCKS_IN_PLAY' && this.setupOf(s.config) === 'OI') : all;

      if (strategies.length === 0) {
        if (!preOpenOnly) this.logger.log('Auto-start: no strategies configured for auto-start');
        return;
      }

      for (const strategy of strategies) {
        const engine = this.getEngine(strategy.type as string);
        if (!engine) continue;

        if (engine.isRunning(strategy.id)) {
          if (!preOpenOnly) this.logger.log(`Auto-start: ${strategy.name} already running — skipped`);
          continue;
        }

        // Skip strategies that the user manually stopped this session
        if (this.manuallyStoppedToday.has(strategy.id)) {
          this.logger.log(`Auto-start: ${strategy.name} was manually stopped today — skipped`);
          continue;
        }

        // Check today's latest execution status from DB
        const todayMidnight = new Date();
        todayMidnight.setHours(0, 0, 0, 0);

        const latestExecToday = await this.prisma.strategyExecution.findFirst({
          where: {
            strategyId: strategy.id,
            startedAt: { gte: todayMidnight },
          },
          orderBy: { startedAt: 'desc' },
        }).catch(() => null);

        if (latestExecToday) {
          if (latestExecToday.status === 'COMPLETED') {
            this.logger.log(`Auto-start: ${strategy.name} was marked COMPLETED today (target/trade limit reached) — skipping auto-start`);
            continue;
          }
          if (latestExecToday.status === 'STOPPED') {
            this.logger.log(`Auto-start: ${strategy.name} was marked STOPPED today — skipping auto-start`);
            continue;
          }
        }

        // Check if strategy's maxTradesPerDay was already reached in DB today
        let maxTrades = 1;
        try {
          const cfg = JSON.parse(strategy.config || '{}');
          if (cfg.maxTradesPerDay) maxTrades = Number(cfg.maxTradesPerDay);
        } catch { }

        const todayCompletedOrdersCount = await this.prisma.order.count({
          where: {
            strategyId: strategy.id,
            createdAt: { gte: todayMidnight },
            status: 'COMPLETE',
            side: 'BUY',
          },
        }).catch(() => 0);

        // A strategy still flagged active was running when the process died: never skip it on the trade
        // cap here — it may hold an open position that the engine must re-adopt (the engine itself
        // completes the strategy if there is nothing to recover).
        if (!strategy.isActive && strategy.type !== 'STOCK_IRON_CONDOR' && todayCompletedOrdersCount >= maxTrades) {
          this.logger.log(`Auto-start: ${strategy.name} already executed ${todayCompletedOrdersCount}/${maxTrades} trades today — skipping auto-start`);
          continue;
        }

        // Ensure there is a valid broker session before starting
        const account = strategy.brokerAccount ?? await this.prisma.brokerAccount.findFirst({
          where: { userId: strategy.userId, isActive: true, accessToken: { not: null } },
        });

        if (!account?.accessToken) {
          this.logger.warn(`Auto-start: ${strategy.name} — no active broker session, skipping`);
          continue;
        }

        // Verify broker session token health via deterministic timestamp
        const nowMs = Date.now();
        const hasFreshExpiry = account.tokenExpiry && new Date(account.tokenExpiry).getTime() > nowMs;

        if (!hasFreshExpiry) {
          this.logger.warn(`Auto-start: ${strategy.name} — broker session token is EXPIRED or not refreshed for today. Please log in to your broker before trading.`);
          continue;
        }

        // Token has valid expiry for today — ensure account tokenHealth is marked HEALTHY
        if (account.tokenHealth !== 'HEALTHY') {
          await this.prisma.brokerAccount.update({
            where: { id: account.id },
            data: { tokenHealth: 'HEALTHY', lastHealthCheckAt: new Date() },
          }).catch(() => {});
          account.tokenHealth = 'HEALTHY';
          this.logger.log(`Auto-start: Verified fresh active session for ${strategy.name}. Status: HEALTHY.`);
        }

        // Verify that the user's Kill Switch is NOT active
        const user = await this.prisma.user.findUnique({
          where: { id: strategy.userId },
          select: { killSwitchActive: true },
        });

        if (user?.killSwitchActive) {
          this.logger.warn(`Auto-start: ${strategy.name} — Kill Switch is ACTIVE for user ${strategy.userId}. Skipped for safety.`);
          continue;
        }

        // Enforce subscription entitlement only on fresh auto-start (still allow boot recovery if strategy.isActive was true so open positions are never orphaned!)
        if (!strategy.isActive) {
          try {
            await this.subscriptionService.assertCanStartStrategy(
              strategy.userId,
              strategy.id,
              strategy.type as any,
              Boolean(strategy.isPaperTrade),
            );
          } catch (subErr: any) {
            this.logger.warn(`Auto-start: ${strategy.name} skipped — ${subErr?.message || 'subscription inactive'}`);
            continue;
          }
        }

        try {
          const { executionId } = await engine.start(strategy.id);
          this.logger.log(`✅ Auto-started "${strategy.name}" (execution: ${executionId})`);
        } catch (err) {
          this.logger.error(`❌ Auto-start failed for "${strategy.name}": ${err.message}`);
        }
      }
    } catch (err) {
      this.logger.error(`Auto-start error: ${err.message}`);
    }
  }

  private setupOf(config: string | null): string | null {
    try {
      return JSON.parse(config || '{}')?.setup ?? null;
    } catch {
      return null;
    }
  }

  // ── Auto-stop all running strategies at market close ─────────────────────────

  private async enforceEodSquareOff(hhmm: number) {
    try {
      // 1. Enforce squareOff on active running strategy engines whose squareOffTime has arrived
      const strategies = await this.prisma.strategy.findMany({
        where: { isActive: true } as any,
      });

      const pendingAccounts = new Set<string>();
      const squaredOffAccounts = new Set<string>();

      for (const strategy of strategies) {
        if (strategy.type === 'STOCK_IRON_CONDOR') continue; // Positional NRML condors hold overnight; T-5/SL/TP handled by engine.
        let cfg: Record<string, any> = {};
        try {
          cfg = JSON.parse(strategy.config || '{}');
        } catch { /* ignore malformed */ }
        const strategySqOff = parseSquareOffHhmm(cfg);

        if (hhmm < strategySqOff) {
          if (strategy.brokerAccountId && hhmm <= MAX_INTRADAY_SQUARE_OFF_HHMM) {
            pendingAccounts.add(strategy.brokerAccountId);
          }
          continue;
        }

        if (strategy.brokerAccountId) squaredOffAccounts.add(strategy.brokerAccountId);
        const engine = this.getEngine(strategy.type as string);
        if (!engine) continue;
        if (!engine.isRunning(strategy.id)) continue;

        try {
          if ((engine as any).squareOff) {
            const state = (engine as any).getState ? (engine as any).getState(strategy.id) : null;
            const hasOpen =
              state &&
              (state.entryTriggered ||
                state.stateType === 'ACTIVE_POSITION' ||
                (Array.isArray(state.positions) && state.positions.length > 0));
            if (hasOpen) {
              this.logger.warn(`⏰ Scheduler enforcing ${formatHhmm(strategySqOff)} IST EOD Square Off for "${strategy.name}"...`);
              await (engine as any).squareOff(strategy.id);
            }
          }
        } catch (err) {
          this.logger.error(`EOD Square-Off enforcement error for "${strategy.name}": ${err.message}`);
        }
      }

      // 2. Broker safety net via the OrderGateway: cancel stray algo orders and flatten any
      //    algo MIS position still open once all active strategies on that account have reached
      //    their squareOffTime (or unconditionally from 15:16 onward as a hard MIS backstop).
      const activeAccounts = await this.prisma.brokerAccount.findMany({
        where: { isActive: true, accessToken: { not: null } },
      });

      for (const account of activeAccounts) {
        if (pendingAccounts.has(account.id) && hhmm <= MAX_INTRADAY_SQUARE_OFF_HHMM) continue;
        if (hhmm < DEFAULT_SQUARE_OFF_HHMM && !squaredOffAccounts.has(account.id)) continue;
        try {
          const res = await this.flattener.flattenAlgoPositions(account, 'EOD SQUARE-OFF');
          if (res.cancelled || res.closed.length || res.failed.length) {
            this.logger.warn(
              `🛡 [RMS Safety Net] Account ${account.id}: cancelled ${res.cancelled}, closed [${res.closed.join(', ')}], FAILED [${res.failed.join(', ')}]`,
            );
          }
        } catch (accErr: any) {
          this.logger.error(`RMS Safety Net account check error (${account.id}): ${accErr?.message}`);
        }
      }
    } catch (err) {
      this.logger.error(`enforceEodSquareOff error: ${err.message}`);
    }
  }

  private async autoStopStrategies() {
    try {
      const strategies = await this.prisma.strategy.findMany({
        where: { isActive: true } as any,
      });

      for (const strategy of strategies) {
        const engine = this.getEngine(strategy.type as string);
        if (!engine) continue;
        if (!engine.isRunning(strategy.id)) continue;

        try {
          await engine.stop(strategy.id);
          // engine.stop() is a user stop and disarms auto-start; market close is a normal day end, so keep it armed.
          if (strategy.autoStart) {
            await this.prisma.strategy.update({ where: { id: strategy.id }, data: { autoStart: true } });
          }
          this.logger.log(`⏹ Auto-stopped "${strategy.name}" at market close`);
        } catch (err) {
          this.logger.error(`Auto-stop failed for "${strategy.name}": ${err.message}`);
        }
      }
    } catch (err) {
      this.logger.error(`Auto-stop error: ${err.message}`);
    }
  }

  // ── RMS Daily Loss Watchdog Helper ──────────────────────────────────────────
  private async monitorDailyLosses() {
    try {
      const activeStrats = await this.prisma.strategy.findMany({
        where: { isActive: true },
        select: { userId: true },
      });
      const uniqueUserIds = Array.from(new Set(activeStrats.map((s) => s.userId)));
      for (const uid of uniqueUserIds) {
        await this.riskService.checkAndEnforceDailyLoss(uid);
      }
    } catch (err: any) {
      this.logger.debug(`RMS monitorDailyLosses notice: ${err?.message}`);
    }
  }

  // ─── Helper ─────────────────────────────────────────────────────────────────

  private getEngine(type: string) {
    if (type === 'BREAKOUT_15MIN') return this.breakoutEngine;
    if (type === 'EMA_VWAP_CROSSOVER') return this.emaVwapEngine;
    if (type === 'STOCKS_IN_PLAY') return this.stocksInPlayEngine;
    if (type === 'STOCK_IRON_CONDOR') return this.stockIronCondorEngine;
    if (type === 'NIFTY_OPTIONS_SCALPER') return this.optionScalperEngine;
    return null;
  }
}
