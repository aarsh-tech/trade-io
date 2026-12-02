import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BrokerClientFactory } from '../brokers/broker-client.factory';
import {
  completedCustomBars,
  CustomConfig,
  evaluateCustomEntries,
  evaluateRuleGroup,
  validateCustomConfig,
} from './custom-strategy.rules';

/** Read-only draft validation and candle replay. Never saves or starts a strategy. */
@Injectable()
export class CustomStrategyPreviewService {
  constructor(
    private prisma: PrismaService,
    private factory: BrokerClientFactory,
  ) {}
  async preview(
    userId: string,
    body: { config?: string; brokerAccountId?: string; symbol?: string },
  ) {
    if (
      !body ||
      typeof body.config !== 'string' ||
      body.config.length > 64000 ||
      typeof body.brokerAccountId !== 'string' ||
      typeof body.symbol !== 'string'
    )
      throw new BadRequestException('Provide config, broker and symbol');
    let config: CustomConfig;
    try {
      config = JSON.parse(body.config);
    } catch {
      throw new BadRequestException('Invalid config JSON');
    }
    const errors = validateCustomConfig(config);
    if (errors.length) throw new BadRequestException(errors);
    if (!config.symbols.includes(body.symbol))
      throw new BadRequestException(
        'Preview symbol must belong to the strategy',
      );
    const account = await this.prisma.brokerAccount.findFirst({
      where: { id: body.brokerAccountId, userId, isActive: true },
    });
    if (!account) throw new NotFoundException('Connected broker not found');
    const now = Date.now();
    const client = this.factory.createClient(account);
    const instruments = await client.getInstruments('NSE');
    if (
      !instruments.some(
        (i: any) =>
          (i.tradingsymbol ?? i.symbol) === body.symbol &&
          (i.instrument_type ?? i.instrumentType) === 'EQ',
      )
    )
      throw new BadRequestException('Preview requires an NSE equity');
    const raw = await client.getHistoricalData(
      body.symbol,
      'NSE',
      config.timeframe === 5 ? '5minute' : '15minute',
      new Date(now - 14 * 86400000),
      new Date(now),
    );
    const bars = completedCustomBars(raw, config.timeframe, now);
    if (!bars.length || bars.length > 5000)
      throw new BadRequestException('No usable candle history');
    const result = evaluateCustomEntries(bars, config);
    const recent = [];
    for (let i = Math.max(0, bars.length - 50); i < bars.length; i++) {
      const evaluated = evaluateCustomEntries(bars.slice(0, i + 1), config);
      if (evaluated.matched || evaluated.conflict)
        recent.push({
          candle: new Date(bars[i].at).toISOString(),
          side: evaluated.side,
          conflict: evaluated.conflict,
        });
    }
    return {
      version: config.version,
      symbol: body.symbol,
      timeframe: config.timeframe,
      checkedAt: new Date(now).toISOString(),
      candle: new Date(bars[bars.length - 1].at).toISOString(),
      ...result,
      exits: {
        long: config.longExit ? evaluateRuleGroup(bars, config.longExit) : null,
        short: config.shortExit
          ? evaluateRuleGroup(bars, config.shortExit)
          : null,
      },
      evaluatedCandles: Math.min(50, bars.length),
      recentMatches: recent,
      note: 'Condition checks only. Matches are not trades: session, position and risk filters are not simulated. No orders were placed. This is not a backtest.',
    };
  }
}
