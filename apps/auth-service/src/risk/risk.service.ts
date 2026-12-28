import {
  Injectable,
  Logger,
  BadRequestException,
  Inject,
  forwardRef,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BrokerClientFactory } from '../brokers/broker-client.factory';
import { OrderGateway } from '../order-gateway/order-gateway.service';
import { PositionFlattener } from '../order-gateway/position-flattener.service';
import { Breakout15MinEngine } from '../strategy/breakout15min.engine';
import { EmaVwapCrossoverEngine } from '../strategy/emavwap.engine';
import { StocksInPlayEngine } from '../strategy/stocks-in-play.engine';
import { OptionScalperEngine } from '../strategy/option-scalper.engine';
import { StockIronCondorEngine } from '../strategy/stock-iron-condor.engine';
import { OrdersService } from '../orders/orders.service';
import { UpdateRiskSettingsDto } from './dto/risk.dto';
import { isKiteAuthError } from '../common/utils/kite-errors';
import { AuditService } from '../audit/audit.service';
import { DEFAULT_MAX_ORDER_QTY, appliesQtyLimits, getFreezeLimit } from '../order-gateway/order-rules';

const IST_DATE_FMT = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
const ENGINE_TAG_RE = /^S[A-Za-z0-9]{1,8}[EXS]$/;

const RISK_STATUS_CACHE_TTL_MS = 4_000;

@Injectable()
export class RiskService {
  private readonly logger = new Logger(RiskService.name);
  private readonly riskStatusCache = new Map<string, { data: any; expiresAt: number }>();
  constructor(
    private readonly prisma: PrismaService,
    private readonly factory: BrokerClientFactory,
    private readonly gateway: OrderGateway,
    private readonly flattener: PositionFlattener,
    private readonly ordersService: OrdersService,
    @Inject(forwardRef(() => Breakout15MinEngine))
    private readonly breakoutEngine: Breakout15MinEngine,
    @Inject(forwardRef(() => EmaVwapCrossoverEngine))
    private readonly emaVwapEngine: EmaVwapCrossoverEngine,
    @Inject(forwardRef(() => StocksInPlayEngine))
    private readonly stocksInPlayEngine: StocksInPlayEngine,
    @Inject(forwardRef(() => OptionScalperEngine))
    private readonly optionScalperEngine: OptionScalperEngine,
    @Inject(forwardRef(() => StockIronCondorEngine))
    private readonly stockIronCondorEngine: StockIronCondorEngine,
    private readonly audit: AuditService,
  ) {}

  /**
   * The limits OrderGateway enforces on a manual entry, for the order ticket's pre-submit preview.
   * DB-only (no broker calls), so the ticket can read it every time it opens.
   * `maxOrderValue` is null when the user has not set one (the gateway then skips that check).
   * `maxOrderQty` and `freezeLimit` are null for NSE/BSE stock orders, which the gateway does not clamp.
   */
  async getOrderLimits(userId: string, symbol?: string, exchange?: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { maxOrderValue: true, maxOrderQty: true, killSwitchActive: true },
    });
    if (!user) throw new BadRequestException('User not found');
    const qtyLimits = appliesQtyLimits(exchange);
    return {
      killSwitchActive: user.killSwitchActive,
      maxOrderQty: qtyLimits ? user.maxOrderQty || DEFAULT_MAX_ORDER_QTY : null,
      maxOrderValue: user.maxOrderValue || null,
      freezeLimit: qtyLimits ? getFreezeLimit(symbol ?? '') : null,
    };
  }

  /**
   * ── LIVE P&L MONITORING & RISK STATUS ────────────────────────────────────
   */
  async getRiskStatus(userId: string) {
    const now = Date.now();
    const cached = this.riskStatusCache.get(userId);
    if (cached && cached.expiresAt > now) {
      return cached.data;
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        maxDailyLoss: true,
        maxOrderValue: true,
        maxOrderQty: true,
        killSwitchActive: true,
        killSwitchTriggeredAt: true,
      },
    });

    if (!user) {
      throw new BadRequestException('User not found');
    }

    // Today's (IST) realized P&L from FIFO fills + charges (algo-only + account total).
    const today = IST_DATE_FMT.format(new Date());
    const dayPnl = await this.ordersService.getDayRealizedPnl(userId);
    const realizedPnl = dayPnl.realizedPnl;
    const algoRealizedPnl = dayPnl.algoPnl;

    // Identify symbols with live algo orders today per broker account so manual positions
    // and CNC holdings do not trigger the automated algo daily-loss kill switch.
    const brokerAccounts = await this.prisma.brokerAccount.findMany({
      where: { userId, isActive: true, accessToken: { not: null } },
    });
    const accountIds = brokerAccounts.map((a) => a.id);
    const algoSymbolsByAccount = new Map<string, Set<string>>();
    if (accountIds.length > 0) {
      const todaysAlgoOrders = await this.prisma.order.findMany({
        where: {
          brokerAccountId: { in: accountIds },
          isPaperTrade: false,
          createdAt: { gte: new Date(`${today}T00:00:00+05:30`) },
        },
        select: { brokerAccountId: true, symbol: true, strategyId: true, tag: true },
      });
      for (const ord of todaysAlgoOrders) {
        if (!ord.brokerAccountId) continue;
        if (!ord.strategyId && !ENGINE_TAG_RE.test(ord.tag ?? '')) continue;
        let set = algoSymbolsByAccount.get(ord.brokerAccountId);
        if (!set) {
          set = new Set<string>();
          algoSymbolsByAccount.set(ord.brokerAccountId, set);
        }
        set.add(ord.symbol);
      }
    }

    // Calculate live unrealized P&L from active broker accounts (account-wide for status bar, algo-only for RMS cap)
    let unrealizedPnl = 0;
    let algoUnrealizedPnl = 0;

    for (const acc of brokerAccounts) {
      const algoSymbols = algoSymbolsByAccount.get(acc.id);
      try {
        const client = this.factory.createClient(acc);
        const positions = await client.getPositions();
        for (const pos of positions) {
          // Kite's position `pnl` is the day's TOTAL for that instrument (realised + unrealised), and a closed
          // position (qty 0) keeps its realised amount there. That amount is already in realizedPnl above, so
          // only open positions contribute, marked to market from their own average and last price.
          const qty = Number(pos.qty || 0);
          if (qty === 0) continue;
          const avg = Number(pos.avgPrice || 0);
          const ltp = Number(pos.ltp || 0);
          const posUnrealized = avg > 0 && ltp > 0 ? (ltp - avg) * qty : Number(pos.pnl || 0);
          unrealizedPnl += posUnrealized;
          if (String(pos.product || '').toUpperCase() !== 'CNC' && algoSymbols?.has(pos.symbol)) {
            algoUnrealizedPnl += posUnrealized;
          }
        }
      } catch (err: any) {
        this.logger.debug(`Could not fetch live positions for account ${acc.id}: ${err.message}`);
      }
    }

    const totalDailyPnl = Number((realizedPnl + unrealizedPnl).toFixed(2));
    const algoDailyPnl = Number((algoRealizedPnl + algoUnrealizedPnl).toFixed(2));
    const maxDailyLoss = user.maxDailyLoss || 5000;
    const lossUsagePct =
      algoDailyPnl < 0
        ? Math.min(100, parseFloat(((Math.abs(algoDailyPnl) / maxDailyLoss) * 100).toFixed(1)))
        : 0;

    const payload = {
      userId,
      killSwitchActive: user.killSwitchActive,
      killSwitchTriggeredAt: user.killSwitchTriggeredAt,
      maxDailyLoss,
      maxOrderValue: user.maxOrderValue || 200000,
      maxOrderQty: user.maxOrderQty || 1800,
      realizedPnl: Number(realizedPnl.toFixed(2)),
      unrealizedPnl: Number(unrealizedPnl.toFixed(2)),
      totalDailyPnl,
      algoRealizedPnl: Number(algoRealizedPnl.toFixed(2)),
      algoUnrealizedPnl: Number(algoUnrealizedPnl.toFixed(2)),
      algoDailyPnl,
      lossUsagePct,
      isLossLimitBreached: algoDailyPnl <= -Math.abs(maxDailyLoss),
    };
    this.riskStatusCache.set(userId, { data: payload, expiresAt: Date.now() + RISK_STATUS_CACHE_TTL_MS });
    return payload;
  }

  /**
   * Periodically called by MarketSchedulerService to check daily loss thresholds
   */
  async checkAndEnforceDailyLoss(userId: string): Promise<boolean> {
    const status = await this.getRiskStatus(userId);
    if (!status.killSwitchActive && status.isLossLimitBreached) {
      this.logger.warn(
        `🚨 [RMS BREACH DETECTED] User ${userId} algo daily loss (₹${status.algoDailyPnl}) exceeded limit of ₹${status.maxDailyLoss}. Triggering automated Emergency Kill Switch!`,
      );
      await this.triggerKillSwitch(
        userId,
        `Automated RMS: Algo daily loss limit ₹${status.maxDailyLoss} exceeded (Algo P&L: ₹${status.algoDailyPnl})`,
      );
      return true;
    }
    return false;
  }

  /**
   * ── EMERGENCY KILL SWITCH ─────────────────────────────────────────────────
   * 1. Cancels all pending/trigger orders on broker
   * 2. Calls squareOff() on all active strategy engines
   * 3. Stops running strategies
   * 4. Marks killSwitchActive = true in DB to block new orders today
   */
  async triggerKillSwitch(userId: string, reason: string = 'Manual emergency shutdown') {
    this.riskStatusCache.delete(userId);
    this.logger.warn(`🛑 [KILL SWITCH INITIATED] For User: ${userId} | Reason: ${reason}`);

    // 1. Flag in database immediately
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        killSwitchActive: true,
        killSwitchTriggeredAt: new Date(),
      },
    });
    void this.audit.log({ userId, action: 'KILL_SWITCH_TRIGGERED', details: reason });

    // 2. Fetch all active strategies for this user
    const strategies = await this.prisma.strategy.findMany({
      where: { userId },
      include: { brokerAccount: true },
    });

    // 3. Square off all running strategies and stop them
    for (const strat of strategies) {
      const engine = this.getEngine(strat.type as string);
      if (engine && engine.isRunning(strat.id)) {
        try {
          if ((engine as any).squareOff) {
            this.logger.warn(`🛑 [KILL SWITCH] Squaring off positions for strategy "${strat.name}"...`);
            await (engine as any).squareOff(strat.id);
          }
          await engine.stop(strat.id);
          this.logger.log(`⏹ [KILL SWITCH] Stopped strategy "${strat.name}"`);
        } catch (err: any) {
          this.logger.error(`Error stopping/squaring off strategy ${strat.name}: ${err?.message}`);
        }
      }
    }

    // 4. Broker clean-up via the gateway: cancel pending algo orders and flatten algo MIS
    //    positions (MARKET, market_protection -1, retried, alerts if still open).
    const brokerAccounts = await this.prisma.brokerAccount.findMany({
      where: { userId, isActive: true, accessToken: { not: null } },
    });

    const failedSymbols: string[] = [];
    for (const acc of brokerAccounts) {
      try {
        const res = await this.flattener.flattenAlgoPositions(acc, 'KILL SWITCH');
        failedSymbols.push(...res.failed);
        this.logger.warn(
          `[KILL SWITCH] Account ${acc.id}: cancelled ${res.cancelled} orders, closed [${res.closed.join(', ')}], skipped [${res.skipped.join(', ')}], FAILED [${res.failed.join(', ')}]`,
        );
      } catch (err: any) {
        this.logger.error(`Kill switch broker cleanup failed for account ${acc.id}: ${err?.message}`);
      }
    }

    return {
      success: true,
      message: `Kill Switch executed. Trading suspended, algo orders cancelled. ${failedSymbols.length ? `WARNING: could not confirm close of ${failedSymbols.join(', ')} — check your broker now. ` : 'Algo positions flattened. '}Reason: ${reason}`,
      triggeredAt: new Date(),
    };
  }

  /**
   * Resets the Kill Switch so trading can be manually resumed
   */
  async resetKillSwitch(userId: string) {
    this.riskStatusCache.delete(userId);
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        killSwitchActive: false,
        killSwitchTriggeredAt: null,
      },
    });

    this.gateway.resetCircuitBreaker(userId);
    this.logger.log(`✅ [KILL SWITCH RESET] Trading safety lock released for user ${userId}`);
    void this.audit.log({ userId, action: 'KILL_SWITCH_RESET' });

    return {
      success: true,
      message: 'Kill Switch has been reset. Trading is re-enabled.',
    };
  }

  /**
   * Update User Risk Settings
   */
  async updateRiskSettings(userId: string, dto: UpdateRiskSettingsDto) {
    this.riskStatusCache.delete(userId);
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(dto.maxDailyLoss !== undefined && { maxDailyLoss: dto.maxDailyLoss }),
        ...(dto.maxOrderValue !== undefined && { maxOrderValue: dto.maxOrderValue }),
        ...(dto.maxOrderQty !== undefined && { maxOrderQty: dto.maxOrderQty }),
      },
      select: {
        id: true,
        maxDailyLoss: true,
        maxOrderValue: true,
        maxOrderQty: true,
        killSwitchActive: true,
      },
    });

    return {
      success: true,
      data: updated,
      message: 'Risk settings updated successfully',
    };
  }

  /**
   * ── PRE-MARKET BROKER SESSION & TOKEN HEALTH CHECKER ─────────────────────
   * Runs at 08:30 AM IST (or on-demand) to verify that broker tokens are alive.
   */
  async checkBrokerSessionHealth(userId?: string) {
    const whereClause: any = { isActive: true, accessToken: { not: null } };
    if (userId) {
      whereClause.userId = userId;
    }

    const accounts = await this.prisma.brokerAccount.findMany({
      where: whereClause,
      include: {
        user: { select: { id: true, email: true, name: true } },
      },
    });

    const results: Array<{
      accountId: string;
      broker: string;
      userId: string;
      userEmail: string;
      tokenHealth: 'HEALTHY' | 'EXPIRED' | 'UNKNOWN';
      message: string;
    }> = [];

    for (const acc of accounts) {
      try {
        const client = this.factory.createClient(acc);
        if (client.getProfile) {
          await client.getProfile();
        } else {
          await client.getMargins();
        }

        await this.prisma.brokerAccount.update({
          where: { id: acc.id },
          data: {
            tokenHealth: 'HEALTHY',
            lastHealthCheckAt: new Date(),
          },
        });

        results.push({
          accountId: acc.id,
          broker: acc.broker,
          userId: acc.userId,
          userEmail: acc.user?.email || '',
          tokenHealth: 'HEALTHY',
          message: 'Broker session token is valid and active.',
        });
      } catch (err: any) {
        // Only a genuine Kite TokenException / HTTP 403 means the session is dead.
        // Network errors, 429s and 5xx are transient: keep the previous health value.
        const isAuthError = isKiteAuthError(err);

        if (isAuthError) {
          await this.prisma.brokerAccount.update({
            where: { id: acc.id },
            data: { tokenHealth: 'EXPIRED', lastHealthCheckAt: new Date() },
          });

          this.logger.warn(
            `⚠️ [Broker Health Check Failed] Account ${acc.id} (${acc.broker}) for ${acc.user?.email}: ${err.message}`,
          );

          results.push({
            accountId: acc.id,
            broker: acc.broker,
            userId: acc.userId,
            userEmail: acc.user?.email || '',
            tokenHealth: 'EXPIRED',
            message: `Broker token expired or invalid: ${err.message}. Please re-login before market open at 09:15 AM IST!`,
          });
        } else {
          await this.prisma.brokerAccount.update({
            where: { id: acc.id },
            data: { lastHealthCheckAt: new Date() },
          });

          this.logger.warn(
            `⚠️ [Broker Health Check Inconclusive] Account ${acc.id} (${acc.broker}) for ${acc.user?.email}: ${err?.message || err} (transient, token status unchanged)`,
          );

          results.push({
            accountId: acc.id,
            broker: acc.broker,
            userId: acc.userId,
            userEmail: acc.user?.email || '',
            tokenHealth: 'UNKNOWN',
            message: `Could not verify broker session (temporary error: ${err?.message || 'unknown'}). Token status left unchanged; will retry.`,
          });
        }
      }
    }

    return results;
  }

  // ── Engine Helper ─────────────────────────────────────────────────────────
  private getEngine(type: string) {
    if (type === 'BREAKOUT_15MIN') return this.breakoutEngine;
    if (type === 'EMA_VWAP_CROSSOVER') return this.emaVwapEngine;
    if (type === 'STOCKS_IN_PLAY') return this.stocksInPlayEngine;
    if (type === 'STOCK_IRON_CONDOR') return this.stockIronCondorEngine;
    if (type === 'NIFTY_OPTIONS_SCALPER') return this.optionScalperEngine;
    return null;
  }
}
