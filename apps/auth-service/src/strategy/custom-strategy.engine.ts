import {
  BadRequestException,
  Injectable,
  OnModuleDestroy,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { BrokerClientFactory } from '../brokers/broker-client.factory';
import { IBrokerClient } from '../brokers/interfaces/broker-client.interface';
import { isTradingDay } from '../market/market-calendar';
import {
  CustomConfig,
  completedCustomBars,
  evaluateCustomEntries,
  evaluateRuleGroup,
  istDay,
  istMinute,
  validateCustomConfig,
} from './custom-strategy.rules';
import { legCharges, orderBrokerage, segmentOf } from '../orders/charges';

interface Position {
  enteredAt?: number;
  symbol: string;
  qty: number;
  entry: number;
  side: 'LONG' | 'SHORT';
  orderId: string;
  stop: number;
  target: number;
  executionId: string;
}
interface Run {
  id: string;
  userId: string;
  accountId: string;
  executionId: string;
  config: CustomConfig;
  client: IBrokerClient;
  position: Position | null;
  day: string;
  trades: number;
  pnl: number;
  logs: string[];
  checked: Map<string, number>;
  startedAt: number;
  timer?: ReturnType<typeof setInterval>;
  pending?: Promise<void>;
  stopping: boolean;
  evaluations: Record<string, unknown>;
  lastPrice?: number;
}

/** V1 is intentionally paper-only. It never calls a broker's placeOrder method. */
@Injectable()
export class CustomStrategyEngine implements OnModuleDestroy {
  private runs = new Map<string, Run>();
  private starting = new Set<string>();
  constructor(
    private prisma: PrismaService,
    private factory: BrokerClientFactory,
  ) {}
  async onModuleDestroy() {
    for (const r of this.runs.values()) {
      r.stopping = true;
      clearInterval(r.timer);
    }
    await Promise.allSettled([...this.runs.values()].map((r) => r.pending));
  }
  isRunning(id: string) {
    return this.runs.has(id);
  }
  getLogs(id: string) {
    return this.runs.get(id)?.logs ?? [];
  }
  getState(id: string) {
    const r = this.runs.get(id);
    return r
      ? {
          paperOnly: true,
          configVersion: r.config.version,
          position: r.position,
          tradesToday: r.trades,
          dailyRealizedPnlRs: r.pnl,
          evaluations: r.evaluations,
          entryTriggered: r.position?.side ?? null,
          activeSymbol: r.position?.symbol,
          entryPrice: r.position?.entry,
          qty: r.position?.qty,
          positionQty: r.position?.qty,
          stopLossPrice: r.position?.stop,
          targetPrice: r.position?.target,
          currentLtp: r.lastPrice,
        }
      : null;
  }
  async start(id: string) {
    if (this.runs.has(id) || this.starting.has(id))
      throw new BadRequestException('Strategy is already running or starting');
    this.starting.add(id);
    try {
      const s = await this.prisma.strategy.findUnique({
        where: { id },
        include: { brokerAccount: true },
      });
      if (!s || s.type !== 'CUSTOM' || !s.isPaperTrade)
        throw new BadRequestException(
          'Custom strategies support paper mode only',
        );
      const config = JSON.parse(s.config) as CustomConfig;
      const errors = validateCustomConfig(config);
      if (errors.length) throw new BadRequestException(errors);
      if (
        !s.brokerAccount ||
        s.brokerAccount.userId !== s.userId ||
        !s.brokerAccount.isActive
      )
        throw new BadRequestException(
          'Connect your broker for market data before starting',
        );
      const user = await this.prisma.user.findUnique({
        where: { id: s.userId },
      });
      if (!user || user.killSwitchActive)
        throw new BadRequestException('Risk kill switch is active');
      const client = this.factory.createClient(s.brokerAccount);
      // Check symbol existence using the broker instrument catalog, not regex alone.
      const instruments = await client.getInstruments('NSE');
      const equities = new Set(
        instruments
          .filter((i: any) => (i.instrument_type ?? i.instrumentType) === 'EQ')
          .map((i: any) => i.tradingsymbol ?? i.symbol),
      );
      if (config.symbols.some((symbol) => !equities.has(symbol)))
        throw new BadRequestException(
          'Every symbol must be a valid NSE equity',
        );
      const previous = await this.prisma.strategyExecution.findFirst({
        where: { strategyId: id, status: 'RUNNING' },
        orderBy: { startedAt: 'desc' },
      });
      const execution =
        previous ??
        (await this.prisma.strategyExecution.create({
          data: { strategyId: id, status: 'RUNNING' },
        }));
      const run: Run = {
        id,
        userId: s.userId,
        accountId: s.brokerAccountId,
        executionId: execution.id,
        config,
        client,
        position: null,
        day: istDay(Date.now()),
        trades: 0,
        pnl: 0,
        logs: [],
        checked: new Map(),
        startedAt: Date.now(),
        stopping: false,
        evaluations: {},
      };
      // Reconstruct paper exposure and daily caps across all executions, including restarts/manual stops.
      const orders = await this.prisma.order.findMany({
        where: { strategyId: id, isPaperTrade: true, status: 'COMPLETE' },
        orderBy: { createdAt: 'asc' },
      });
      for (const o of orders) {
        const price = o.avgPrice ?? o.price;
        if (!price || !o.brokerOrderId?.startsWith('PAPER_CUSTOM_')) continue;
        if (o.brokerOrderId.endsWith('_E')) {
          if (run.position)
            throw new BadRequestException(
              'Paper order history contains overlapping positions; reconcile before restarting',
            );
          const side = o.side === 'BUY' ? 'LONG' : 'SHORT';
          const distance = (price * config.stopPct) / 100,
            sign = side === 'LONG' ? 1 : -1;
          let saved: any = {};
          try {
            saved = JSON.parse(o.tag ?? '{}');
          } catch {
            /* Old paper records use the validated config. */
          }
          run.position = {
            enteredAt: o.createdAt.getTime(),
            symbol: o.symbol,
            qty: o.filledQty,
            entry: price,
            side,
            orderId: o.brokerOrderId,
            executionId: o.executionId ?? execution.id,
            stop: saved.stop ?? price - sign * distance,
            target: saved.target ?? price + sign * distance * config.targetR,
          };
          if (istDay(o.createdAt.getTime()) === run.day) run.trades++;
        } else if (run.position) {
          if (istDay(o.createdAt.getTime()) === run.day)
            run.pnl += this.profit(run.position, price);
          run.position = null;
        }
      }
      await this.log(
        run,
        `Custom V${config.version} paper simulation started. Completed candles only; fills use fresh quotes. No historical catch-up or live orders.`,
      );
      await this.prisma.strategy.update({
        where: { id },
        data: { isActive: true },
      });
      this.runs.set(id, run);
      run.timer = setInterval(() => this.schedule(run), 15000);
      this.schedule(run);
      return {
        executionId: execution.id,
        paperOnly: true,
        version: config.version,
      };
    } finally {
      this.starting.delete(id);
    }
  }
  private schedule(r: Run) {
    if (r.pending || r.stopping) return;
    r.pending = this.tick(r)
      .catch(async (e) => {
        try {
          await this.log(r, `Waiting: ${e?.message ?? 'data unavailable'}`);
        } catch {
          /* Retry on the next poll when persistence is available. */
        }
      })
      .finally(() => {
        r.pending = undefined;
      });
  }
  private async log(r: Run, message: string) {
    r.logs.push(`[${new Date().toISOString()}] ${message}`);
    r.logs = r.logs.slice(-150);
    await this.prisma.strategyExecution.update({
      where: { id: r.executionId },
      data: { logs: JSON.stringify(r.logs) },
    });
  }
  private profit(p: Position, price: number) {
    const entrySide = p.side === 'LONG' ? 'BUY' : 'SELL',
      exitSide = entrySide === 'BUY' ? 'SELL' : 'BUY';
    const segment = segmentOf('NSE', p.symbol, 'MIS'),
      day = istDay(Date.now());
    const cost = (side: 'BUY' | 'SELL', value: number) =>
      legCharges(
        segment,
        side,
        p.qty,
        value,
        orderBrokerage(segment, p.qty * value),
        day,
        'NSE',
      );
    return (
      (price - p.entry) * p.qty * (p.side === 'LONG' ? 1 : -1) -
      cost(entrySide, p.entry) -
      cost(exitSide, price)
    );
  }
  private async quote(r: Run, symbol: string) {
    const q = (await r.client.getQuotes([`NSE:${symbol}`]))[`NSE:${symbol}`];
    const at = q?.exchangeTs ? new Date(q.exchangeTs).getTime() : NaN;
    if (
      !(q?.ltp > 0) ||
      !Number.isFinite(at) ||
      Math.abs(Date.now() - at) > 60000
    )
      throw new Error(`${symbol}: quote missing or older than 60 seconds`);
    r.lastPrice = q.ltp;
    return q.ltp;
  }
  private async record(r: Run, p: Position, price: number, entry: boolean) {
    const side = (p.side === 'LONG') === entry ? 'BUY' : 'SELL';
    await this.prisma.order.upsert({
      where: {
        brokerAccountId_brokerOrderId: {
          brokerAccountId: r.accountId,
          brokerOrderId: entry ? p.orderId : p.orderId.replace(/_E$/, '_X'),
        },
      },
      update: {},
      create: {
        userId: r.userId,
        brokerAccountId: r.accountId,
        strategyId: r.id,
        executionId: p.executionId,
        symbol: p.symbol,
        exchange: 'NSE',
        side,
        orderType: 'MARKET',
        productType: 'MIS',
        qty: p.qty,
        filledQty: p.qty,
        price,
        avgPrice: price,
        tag: JSON.stringify({
          version: r.config.version,
          stop: p.stop,
          target: p.target,
        }),
        brokerOrderId: entry ? p.orderId : p.orderId.replace(/_E$/, '_X'),
        status: 'COMPLETE',
        isPaperTrade: true,
      },
    });
  }
  private async close(r: Run, price: number, reason: string) {
    const p = r.position;
    if (!p) return;
    await this.record(r, p, price, false);
    r.pnl += this.profit(p, price);
    r.position = null;
    const duration = r.config.timeframe * 60000;
    r.checked.set(
      p.symbol,
      Math.floor(Date.now() / duration) * duration - duration,
    );
    await this.log(
      r,
      `Paper exit ${p.symbol} ${p.qty} @ ${price}: ${reason}. Estimated net day P&L ${r.pnl.toFixed(2)}`,
    );
  }
  private async tick(r: Run) {
    const now = Date.now(),
      minute = istMinute(now),
      day = istDay(now);
    if (r.day !== day) {
      r.day = day;
      r.trades = 0;
      r.pnl = 0;
      r.checked.clear();
    }
    const user = await this.prisma.user.findUnique({ where: { id: r.userId } });
    if (!user) throw new Error('Account unavailable');
    const cap = Math.min(
      r.config.dailyMaxLossRs,
      user.maxDailyLoss ?? Infinity,
    );
    if (r.position) {
      const price = await this.quote(r, r.position.symbol),
        p = r.position;
      const sign = p.side === 'LONG' ? 1 : -1;
      if (
        user.killSwitchActive ||
        !isTradingDay() ||
        minute >= r.config.squareOffTime ||
        this.profit(p, price) + r.pnl <= -cap ||
        sign * (price - p.stop) <= 0 ||
        sign * (price - p.target) >= 0
      ) {
        await this.close(r, price, 'stop / target / session or risk limit');
        return;
      }
      const exit = p.side === 'LONG' ? r.config.longExit : r.config.shortExit;
      const key = `EXIT:${p.symbol}`;
      const duration = r.config.timeframe * 60000;
      if (
        r.config.version === 2 &&
        exit &&
        r.checked.get(key) !== Math.floor(now / duration) * duration - duration
      ) {
        const bars = await this.completedBars(r, p.symbol, now);
        const last = bars[bars.length - 1];
        if (
          last &&
          istDay(last.at) === day &&
          now - last.at - duration <= 120000 &&
          last.at + duration > (p.enteredAt ?? r.startedAt)
        ) {
          r.checked.set(key, last.at);
          const result = evaluateRuleGroup(bars, exit);
          r.evaluations[key] = {
            candle: new Date(last.at).toISOString(),
            ...result,
          };
          if (result.matched)
            await this.close(
              r,
              await this.quote(r, p.symbol),
              'indicator exit conditions matched',
            );
        }
      }
      return;
    }
    if (
      r.stopping ||
      user.killSwitchActive ||
      !isTradingDay() ||
      minute < r.config.startTime ||
      minute >= r.config.endTime ||
      r.trades >= r.config.maxTradesPerDay ||
      r.pnl <= -cap
    )
      return;
    for (const symbol of r.config.symbols) {
      if (r.stopping) return;
      const duration = r.config.timeframe * 60000;
      if (
        r.checked.get(symbol) ===
        Math.floor(now / duration) * duration - duration
      )
        continue;
      const raw = await r.client.getHistoricalData(
        symbol,
        'NSE',
        r.config.timeframe === 5 ? '5minute' : '15minute',
        new Date(now - 14 * 86400000),
        new Date(now),
      );
      const bars = completedCustomBars(raw, r.config.timeframe, now);
      const last = bars[bars.length - 1];
      if (
        !last ||
        bars.some(
          (b) =>
            ![b.at, b.open, b.high, b.low, b.close, b.volume].every(
              Number.isFinite,
            ) ||
            b.close <= 0 ||
            b.volume < 0,
        ) ||
        istDay(last.at) !== day ||
        now - last.at - duration > 120000 ||
        last.at + duration < r.startedAt ||
        r.checked.get(symbol) === last.at
      )
        continue;
      r.checked.set(symbol, last.at);
      const evaluation = evaluateCustomEntries(bars, r.config);
      r.evaluations[symbol] = {
        candle: new Date(last.at).toISOString(),
        ...evaluation,
      };
      await this.log(
        r,
        `${symbol}: ${evaluation.conditions.map((c, i) => `rule ${i + 1} ${!c.ready ? 'warming up' : c.passed ? 'passed' : 'failed'}`).join(', ')}`,
      );
      if (evaluation.conflict)
        await this.log(
          r,
          `${symbol}: both long and short entry groups matched; conflicting signal skipped`,
        );
      if (!evaluation.matched) continue;
      const price = await this.quote(r, symbol),
        distance = (price * r.config.stopPct) / 100;
      const qty = Math.floor(
        Math.min(r.config.riskPerTrade, cap + r.pnl) / distance,
      );
      const sized = Math.min(
        qty,
        Math.floor(
          Math.min(r.config.maxCapital, user.maxOrderValue ?? Infinity) / price,
        ),
        user.maxOrderQty ?? Infinity,
      );
      if (!(sized >= 1)) {
        await this.log(
          r,
          `${symbol}: signal blocked by position sizing limits`,
        );
        continue;
      }
      const currentUser = await this.prisma.user.findUnique({
        where: { id: r.userId },
      });
      if (
        r.stopping ||
        currentUser?.killSwitchActive ||
        istMinute(Date.now()) >= r.config.endTime
      )
        return;
      const side = evaluation.side!;
      const sign = side === 'LONG' ? 1 : -1;
      const p: Position = {
        enteredAt: Date.now(),
        symbol,
        qty: sized,
        entry: price,
        side,
        orderId: `PAPER_CUSTOM_${randomUUID()}_E`,
        executionId: r.executionId,
        stop: price - sign * distance,
        target: price + sign * distance * r.config.targetR,
      };
      await this.record(r, p, price, true);
      r.position = p;
      r.trades++;
      await this.log(
        r,
        `Paper ${p.side} ${symbol} ${p.qty} @ ${price}; stop ${p.stop.toFixed(2)}, target ${p.target.toFixed(2)}`,
      );
      break;
    }
  }
  private async completedBars(r: Run, symbol: string, now: number) {
    const raw = await r.client.getHistoricalData(
      symbol,
      'NSE',
      r.config.timeframe === 5 ? '5minute' : '15minute',
      new Date(now - 14 * 86400000),
      new Date(now),
    );
    return completedCustomBars(raw, r.config.timeframe, now);
  }
  async stop(id: string) {
    const r = this.runs.get(id);
    if (!r) {
      await this.prisma.strategy.update({
        where: { id },
        data: { isActive: false },
      });
      return;
    }
    r.stopping = true;
    try {
      await r.pending;
      if (r.position)
        await this.close(
          r,
          await this.quote(r, r.position.symbol),
          'manual stop',
        );
      await this.log(r, 'Paper strategy stopped');
      await this.prisma.strategyExecution.update({
        where: { id: r.executionId },
        data: { status: 'STOPPED', stoppedAt: new Date() },
      });
      await this.prisma.strategy.update({
        where: { id },
        data: { isActive: false },
      });
      clearInterval(r.timer);
      this.runs.delete(id);
    } catch (e) {
      r.stopping = false;
      throw e;
    }
  }
  async squareOff(id: string) {
    await this.stop(id);
    return { paperOnly: true };
  }
}
