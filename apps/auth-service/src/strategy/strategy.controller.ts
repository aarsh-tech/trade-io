import {
  Controller, Get, Post, Patch, Delete,
  Body, Param, Request, UseGuards, BadRequestException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { StrategyService } from './strategy.service';
import { Breakout15MinEngine } from './breakout15min.engine';
import { EmaVwapCrossoverEngine } from './emavwap.engine';
import { StocksInPlayEngine } from './stocks-in-play.engine';
import { OptionScalperEngine } from './option-scalper.engine';
import { StockIronCondorEngine } from './stock-iron-condor.engine';
import { MarketSchedulerService } from './market-scheduler.service';
import { CreateStrategyDto, UpdateStrategyDto } from './dto/strategy.dto';
import { PrismaService } from '../prisma/prisma.service';
import { OrdersService } from '../orders/orders.service';
import { SubscriptionService } from '../subscription/subscription.service';
import { AuditService, extractReqMeta } from '../audit/audit.service';

@ApiTags('Strategies')
@Controller('strategies')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class StrategyController {
  constructor(
    private readonly strategyService: StrategyService,
    private readonly breakoutEngine: Breakout15MinEngine,
    private readonly emaVwapEngine: EmaVwapCrossoverEngine,
    private readonly stocksInPlayEngine: StocksInPlayEngine,
    private readonly optionScalperEngine: OptionScalperEngine,
    private readonly stockIronCondorEngine: StockIronCondorEngine,
    private readonly scheduler: MarketSchedulerService,
    private readonly prisma: PrismaService,
    private readonly ordersService: OrdersService,
    private readonly subscriptionService: SubscriptionService,
    private readonly auditService: AuditService,
  ) { }

  @Get()
  @ApiOperation({ summary: 'List all strategies for the user' })
  async list(@Request() req) {
    const data = await this.strategyService.list(req.user.id);
    const enriched = data.map((s) => {
      try {
        const engine = this.getEngine(s.type);
        const running = engine ? engine.isRunning(s.id) : false;
        return {
          ...s,
          isActive: running || s.isActive,
        };
      } catch {
        return s;
      }
    });
    return { success: true, data: enriched };
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a single strategy' })
  async get(@Request() req, @Param('id') id: string) {
    const data = await this.strategyService.get(req.user.id, id);
    try {
      const engine = this.getEngine(data.type);
      if (engine && engine.isRunning(id)) {
        data.isActive = true;
      }
    } catch {}
    return { success: true, data };
  }

  @Post()
  @ApiOperation({ summary: 'Create a new strategy' })
  async create(@Request() req, @Body() dto: CreateStrategyDto) {
    const data = await this.strategyService.create(req.user.id, dto);
    void this.auditService.log({
      userId: req.user.id,
      action: 'STRATEGY_CREATED',
      target: `${dto.name} (${dto.type})`,
      details: { isPaperTrade: dto.isPaperTrade ?? true },
      ...extractReqMeta(req),
    });
    return { success: true, data };
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update strategy config' })
  async update(
    @Request() req,
    @Param('id') id: string,
    @Body() dto: UpdateStrategyDto,
  ) {
    const data = await this.strategyService.update(req.user.id, id, dto);
    void this.auditService.log({
      userId: req.user.id,
      action: 'STRATEGY_UPDATED',
      target: data.name,
      details: { type: data.type, isPaperTrade: data.isPaperTrade },
      ...extractReqMeta(req),
    });
    return { success: true, data };
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a strategy' })
  async delete(@Request() req, @Param('id') id: string) {
    await this.strategyService.delete(req.user.id, id);
    void this.auditService.log({
      userId: req.user.id,
      action: 'STRATEGY_DELETED',
      target: id,
      ...extractReqMeta(req),
    });
    return { success: true };
  }

  @Post(':id/start')
  @ApiOperation({ summary: 'Start executing a strategy' })
  async start(@Request() req, @Param('id') id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: req.user.id },
      select: { killSwitchActive: true },
    });
    if (user?.killSwitchActive) {
      throw new BadRequestException('🛑 [RMS KILL SWITCH ACTIVE] Trading is locked for today. Manual strategy start is disabled.');
    }

    const strategy = await this.strategyService.get(req.user.id, id);
    await this.subscriptionService.assertCanStartStrategy(
      req.user.id,
      strategy.id,
      strategy.type as any,
      Boolean(strategy.isPaperTrade),
    );
    const engine = this.getEngine(strategy.type);
    const result = await engine.start(id);
    void this.auditService.log({
      userId: req.user.id,
      action: 'STRATEGY_STARTED',
      target: `${strategy.name} (${strategy.type})`,
      details: { mode: strategy.isPaperTrade ? 'PAPER' : 'LIVE' },
      ...extractReqMeta(req),
    });
    return { success: true, data: result };
  }

  @Post(':id/stop')
  @ApiOperation({ summary: 'Stop a running strategy' })
  async stop(@Request() req, @Param('id') id: string) {
    const strategy = await this.strategyService.get(req.user.id, id);
    const engine = this.getEngine(strategy.type);
    await engine.stop(id);
    // Tell the scheduler not to auto-restart this strategy today
    this.scheduler.notifyManualStop(id);
    void this.auditService.log({
      userId: req.user.id,
      action: 'STRATEGY_STOPPED',
      target: `${strategy.name} (${strategy.type})`,
      ...extractReqMeta(req),
    });
    return { success: true };
  }

  @Post(':id/square-off')
  @ApiOperation({ summary: 'Instantly square off all open positions for this strategy' })
  async squareOff(@Request() req, @Param('id') id: string) {
    const strategy = await this.strategyService.get(req.user.id, id);
    const engine = this.getEngine(strategy.type);
    if ((engine as any).squareOff) {
      const result = await (engine as any).squareOff(id);
      void this.auditService.log({
        userId: req.user.id,
        action: 'STRATEGY_SQUARED_OFF',
        target: `${strategy.name} (${strategy.type})`,
        ...extractReqMeta(req),
      });
      return { success: true, data: result };
    }
    return { success: false, message: 'Square-off not supported for this strategy type' };
  }

  @Patch(':id/auto-start')
  @ApiOperation({ summary: 'Toggle auto-start at market open (09:15 IST)' })
  async setAutoStart(
    @Request() req,
    @Param('id') id: string,
    @Body('autoStart') autoStart: boolean,
  ) {
    const data = await this.strategyService.setAutoStart(req.user.id, id, autoStart);
    void this.auditService.log({
      userId: req.user.id,
      action: 'STRATEGY_AUTOSTART_TOGGLED',
      target: data.name,
      details: { autoStart },
      ...extractReqMeta(req),
    });
    return { success: true, data };
  }

  @Get(':id/status')
  @ApiOperation({ summary: 'Get live strategy status & logs' })
  async status(@Request() req, @Param('id') id: string) {
    const strategy = await this.strategyService.get(req.user.id, id);
    const engine = this.getEngine(strategy.type);
    const isRunning = engine ? engine.isRunning(id) : false;
    let logs = engine ? engine.getLogs(id) : [];
    let state = (engine as any)?.getState ? (engine as any).getState(id) : null;

    const currentExec = await this.strategyService.getLatestExecution(id);

    // The engine's memory is empty after a restart, an auto-stop (daily win/trade cap) or a stop. Fall back to the
    // latest execution's persisted logs in every state, so the console never blanks out while the user is reading it.
    if ((!logs || logs.length === 0) && currentExec?.logs) {
      try {
        logs = JSON.parse(currentExec.logs);
      } catch {
        logs = [currentExec.logs];
      }
    }

    // Always fetch orders: from current execution, or fallback to strategy orders
    let orders: any[] = [];
    if (currentExec) {
      orders = await this.strategyService.getExecutionOrders(currentExec.id);
      // A stopped engine no longer reconciles its own orders. If any still read OPEN, ask the broker for the
      // real status once so a filled entry / stop-loss is not shown as open.
      if (!isRunning && strategy.brokerAccountId && !strategy.isPaperTrade && orders.some((o) => o.status === 'OPEN' || o.status === 'PENDING')) {
        await this.ordersService.refreshOpenOrders(req.user.id);
        orders = await this.strategyService.getExecutionOrders(currentExec.id);
      }
    }
    if (!orders || orders.length === 0) {
      orders = await this.prisma.order.findMany({
        where: { strategyId: id },
        orderBy: { createdAt: 'desc' },
        take: 50,
      });
    }

    const statusData: any = {
      running: isRunning,
      autoStart: (strategy as any).autoStart ?? false,
      logs: logs ?? [],
      state,
      orders: orders ?? [],
    };

    return {
      success: true,
      data: statusData,
    };
  }

  @Get(':id/executions')
  @ApiOperation({ summary: 'Get past execution history' })
  async executions(@Request() req, @Param('id') id: string) {
    const data = await this.strategyService.getExecutions(req.user.id, id);
    return { success: true, data };
  }

  private getEngine(type: any) {
    if (type === 'BREAKOUT_15MIN') return this.breakoutEngine;
    if (type === 'EMA_VWAP_CROSSOVER' || type === 'EMA_RSI_OPTIONS' || type === 'DAILY_SCALPER') return this.emaVwapEngine;
    if (type === 'STOCKS_IN_PLAY') return this.stocksInPlayEngine;
    if (type === 'STOCK_IRON_CONDOR') return this.stockIronCondorEngine;
    if (type === 'NIFTY_OPTIONS_SCALPER') return this.optionScalperEngine;
    // Removed types (EMA-VWAP options, stock options) can still exist as saved rows: they can be deleted, not run.
    throw new BadRequestException(`The ${type} strategy has been removed. Delete this strategy and create a supported one.`);
  }
}
