import {
  Controller, Get, Post, Delete, Body, Param, Query, UseGuards, Request, Headers,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { BrokersService } from './brokers.service';
import { ConnectBrokerDto } from './dto/broker.dto';
import { sanitizeIdempotencyKey } from './idempotency.store';
import { SubscriptionService } from '../subscription/subscription.service';
import { AuditService, extractReqMeta } from '../audit/audit.service';

@ApiTags('Brokers')
@Controller('brokers')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class BrokersController {
  constructor(
    private readonly brokersService: BrokersService,
    private readonly subscriptionService: SubscriptionService,
    private readonly auditService: AuditService,
  ) {}

  @Get('market-overview')
  @ApiOperation({ summary: 'Get live market overview indices and stocks' })
  async marketOverview(@Request() req) {
    const result = await this.brokersService.getMarketOverview(req.user.id);
    return { success: true, data: result };
  }

  @Get()
  @ApiOperation({ summary: 'List connected broker accounts' })
  async list(@Request() req) {
    const result = await this.brokersService.list(req.user.id);
    return { success: true, data: result };
  }

  @Post('connect')
  @ApiOperation({ summary: 'Connect a new broker account' })
  async connect(@Request() req, @Body() dto: ConnectBrokerDto) {
    await this.subscriptionService.assertCanAccessBrokers(req.user.id);
    const result = await this.brokersService.connect(req.user.id, dto);
    void this.auditService.log({
      userId: req.user.id,
      action: 'BROKER_CONNECTED',
      target: dto.broker,
      details: dto.clientId || undefined,
      ...extractReqMeta(req),
    });
    return { success: true, data: result };
  }

  @Get(':id/holdings')
  @ApiOperation({ summary: 'Get holdings for a specific broker account' })
  async holdings(@Request() req, @Param('id') id: string) {
    const result = await this.brokersService.getHoldings(req.user.id, id);
    return { success: true, data: result };
  }

  @Get(':id/positions')
  @ApiOperation({ summary: 'Get positions for a specific broker account' })
  async positions(@Request() req, @Param('id') id: string) {
    const result = await this.brokersService.getPositions(req.user.id, id);
    return { success: true, data: result };
  }

  @Get(':id/margins')
  @ApiOperation({ summary: 'Get margins/funds for a specific broker account' })
  async margins(@Request() req, @Param('id') id: string) {
    const result = await this.brokersService.getMargins(req.user.id, id);
    return { success: true, data: result };
  }

  @Get(':id/login-url')
  @ApiOperation({ summary: 'Get broker login URL' })
  async loginUrl(@Request() req, @Param('id') id: string) {
    await this.subscriptionService.assertCanAccessBrokers(req.user.id);
    return this.brokersService.getLoginUrl(req.user.id, id);
  }

  @Post(':id/session')
  @ApiOperation({ summary: 'Set active session for a broker account' })
  async setSession(@Request() req, @Param('id') id: string, @Body('requestToken') token: string, @Body('state') state?: string) {
    await this.subscriptionService.assertCanAccessBrokers(req.user.id);
    const res = await this.brokersService.setSession(req.user.id, id, token, state);
    void this.auditService.log({
      userId: req.user.id,
      action: 'BROKER_TOKEN_RENEWED',
      target: id,
      ...extractReqMeta(req),
    });
    return res;
  }

  @Post(':id/orders')
  @ApiOperation({ summary: 'Place an order (send an Idempotency-Key header to make retries and double clicks safe)' })
  async placeOrder(
    @Request() req,
    @Param('id') id: string,
    @Body() orderData: any,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    await this.subscriptionService.assertCanAccessBrokers(req.user.id);
    const result = await this.brokersService.placeOrder(
      req.user.id,
      id,
      orderData,
      sanitizeIdempotencyKey(idempotencyKey),
    );
    void this.auditService.log({
      userId: req.user.id,
      action: 'MANUAL_ORDER_PLACED',
      target: String(orderData?.symbol || id),
      details: { side: orderData?.side, qty: orderData?.qty, orderId: result?.orderId },
      ...extractReqMeta(req),
    });
    return { success: true, data: result };
  }

  @Post(':id/gtt')
  @ApiOperation({ summary: 'Place a GTT order' })
  async placeGtt(@Request() req, @Param('id') id: string, @Body() gttData: any) {
    await this.subscriptionService.assertCanAccessBrokers(req.user.id);
    const result = await this.brokersService.placeGtt(req.user.id, id, gttData);
    return { success: true, data: result };
  }

  @Delete(':id/orders/:orderId')
  @ApiOperation({ summary: 'Request cancellation of an order at an owned broker account' })
  async cancelOrder(@Request() req, @Param('id') id: string, @Param('orderId') orderId: string) {
    await this.subscriptionService.assertCanAccessBrokers(req.user.id);
    await this.brokersService.cancelOrder(req.user.id, id, orderId);
    void this.auditService.log({
      userId: req.user.id,
      action: 'MANUAL_ORDER_CANCELLED',
      target: orderId,
      ...extractReqMeta(req),
    });
    return { success: true, message: 'Cancellation requested' };
  }

  @Get(':id/tick-size')
  @ApiOperation({ summary: 'Get tick size for an instrument' })
  async getTickSize(
    @Request() req,
    @Param('id') id: string,
    @Query('symbol') symbol: string,
    @Query('exchange') exchange: string,
  ) {
    const tickSize = await this.brokersService.getTickSize(req.user.id, id, symbol, exchange || 'NSE');
    return { success: true, data: { tickSize } };
  }


  @Delete(':id')

  @ApiOperation({ summary: 'Disconnect a broker account' })
  async disconnect(@Request() req, @Param('id') id: string) {
    await this.brokersService.disconnect(req.user.id, id);
    return { success: true, message: 'Account disconnected' };
  }
}
