import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { JwtService } from '@nestjs/jwt';
import { Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { socketOriginCheck } from '../common/utils/socket-cors';
import { authenticateSocket } from '../common/utils/socket-auth';
import {
  setStrategySubscriberCount,
  strategyEvents,
  syncEmittedLogCursor,
} from '../common/events';
import { PrismaService } from '../prisma/prisma.service';
import { Breakout15MinEngine } from './breakout15min.engine';
import { EmaVwapCrossoverEngine } from './emavwap.engine';
import { StocksInPlayEngine } from './stocks-in-play.engine';
import { OptionScalperEngine } from './option-scalper.engine';
import { StrategyService } from './strategy.service';

@WebSocketGateway({
  cors: {
    origin: socketOriginCheck,
    credentials: true,
  },
  namespace: 'strategy',
  // Tolerate a briefly stalled browser tab or a slow mobile network before declaring the client dead.
  pingInterval: 20000,
  pingTimeout: 30000,
})
export class StrategyGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(StrategyGateway.name);

  // Map socketId -> strategyId subscription
  private socketSubscriptions = new Map<string, string>();
  private roomCounts = new Map<string, number>();

  constructor(
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
    private readonly moduleRef: ModuleRef,
  ) {
    strategyEvents.on('strategy.update', (data: { strategyId: string; logs?: string[]; logsDelta?: string[]; state: any; orders?: any[] }) => {
      this.broadcastStrategyUpdate(data.strategyId, data);
    });
  }

  private adjustRoomCount(strategyId: string, delta: number) {
    const next = Math.max(0, (this.roomCounts.get(strategyId) ?? 0) + delta);
    if (next === 0) this.roomCounts.delete(strategyId);
    else this.roomCounts.set(strategyId, next);
    setStrategySubscriberCount(strategyId, next);
  }

  handleConnection(client: Socket) {
    const userId = authenticateSocket(client, this.jwtService);
    if (!userId) {
      this.logger.warn(`Rejected unauthenticated strategy socket: ${client.id}`);
      client.disconnect(true);
      return;
    }
    client.data.userId = userId;
    this.logger.log(`Client ${client.id} authenticated on strategy gateway`);
  }

  handleDisconnect(client: Socket) {
    const strategyId = this.socketSubscriptions.get(client.id);
    if (strategyId) {
      client.leave(strategyId);
      this.socketSubscriptions.delete(client.id);
      this.adjustRoomCount(strategyId, -1);
    }
    this.logger.log(`Client ${client.id} disconnected from strategy gateway`);
  }

  @SubscribeMessage('subscribe')
  async handleSubscribe(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { strategyId: string },
  ) {
    if (data?.strategyId && typeof data.strategyId === 'string') {
      // Ownership check: only the strategy's owner may join its room
      const owner = await this.prisma.strategy.findUnique({
        where: { id: data.strategyId },
        select: { userId: true },
      });
      if (!owner || owner.userId !== client.data?.userId) {
        this.logger.warn(`Client ${client.id} denied access to strategy room ${data.strategyId}`);
        return { status: 'error', message: 'forbidden' };
      }

      // Leave previous room if any
      const prev = this.socketSubscriptions.get(client.id);
      if (prev && prev !== data.strategyId) {
        client.leave(prev);
        this.adjustRoomCount(prev, -1);
      }

      if (prev !== data.strategyId) {
        client.join(data.strategyId);
        this.socketSubscriptions.set(client.id, data.strategyId);
        this.adjustRoomCount(data.strategyId, 1);
      }
      this.logger.log(`Client ${client.id} subscribed to strategy room: ${data.strategyId}`);

      // Instantly emit the current in-memory engine state & logs so the client doesn't wait
      try {
        const strategy = await this.prisma.strategy.findUnique({
          where: { id: data.strategyId },
          select: { type: true, isActive: true },
        });

        if (strategy) {
          const engine = this.getEngine(strategy.type);
          let logs: string[] = [];
          let state: any = null;
          let orders: any[] = [];

          if (engine) {
            logs = engine.getLogs ? engine.getLogs(data.strategyId) : [];
            state = (engine as any).getState ? (engine as any).getState(data.strategyId) : null;
            if (logs.length > 0) syncEmittedLogCursor(data.strategyId, logs);
          }

          const strategyService = this.moduleRef.get(StrategyService, { strict: false });
          const currentExec = strategyService ? await strategyService.getLatestExecution(data.strategyId) : null;

          if ((!logs || logs.length === 0) && currentExec?.logs) {
            try {
              logs = JSON.parse(currentExec.logs);
            } catch {
              logs = [currentExec.logs];
            }
          }

          if (strategyService && currentExec) {
            orders = await strategyService.getExecutionOrders(currentExec.id);
          }
          if (!orders || orders.length === 0) {
            orders = await this.prisma.order.findMany({
              where: { strategyId: data.strategyId },
              orderBy: { createdAt: 'desc' },
              take: 50,
            });
          }

          client.emit('strategy-event', {
            logs: logs ?? [],
            state,
            orders: orders ?? [],
          });
        }
      } catch (err: any) {
        this.logger.error(`Error sending initial state to client ${client.id}: ${err.message}`);
      }
    }
  }

  private getEngine(type: any) {
    try {
      if (type === 'BREAKOUT_15MIN') return this.moduleRef.get(Breakout15MinEngine, { strict: false });
      if (type === 'EMA_VWAP_CROSSOVER' || type === 'EMA_RSI_OPTIONS' || type === 'DAILY_SCALPER') return this.moduleRef.get(EmaVwapCrossoverEngine, { strict: false });
      if (type === 'STOCKS_IN_PLAY') return this.moduleRef.get(StocksInPlayEngine, { strict: false });
      if (type === 'NIFTY_OPTIONS_SCALPER') return this.moduleRef.get(OptionScalperEngine, { strict: false });
    } catch { }
    return null;
  }

  broadcastStrategyUpdate(strategyId: string, payload: { logs?: string[]; logsDelta?: string[]; state: any; orders?: any[] }) {
    if (this.server && (this.roomCounts.get(strategyId) ?? 0) > 0) {
      const { strategyId: _omit, ...wirePayload } = payload as any;
      this.server.to(strategyId).emit('strategy-event', wirePayload);
    }
  }
}
