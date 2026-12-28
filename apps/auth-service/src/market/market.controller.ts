import { Controller, Get, Post, Delete, Body, Param, Query, UseGuards, Request } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Public } from '../auth/decorators/public.decorator';
import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import { requireUserId } from './require-user';
import { MarketService } from './market.service';
import { OhlScannerService } from './ohl-scanner.service';
import { ExecuteRadarOrderDto, InPlayRadarService } from './in-play-radar.service';
import { OiBuildupService } from './oi-buildup.service';
import { OrderBlockService } from './order-blocks.service';
import { getMarketSessionInfo } from './market-calendar';
import { SubscriptionService } from '../subscription/subscription.service';

@ApiTags('Market')
@Controller('market')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class MarketController {
  constructor(
    private readonly marketService: MarketService,
    private readonly ohlScannerService: OhlScannerService,
    private readonly inPlayRadar: InPlayRadarService,
    private readonly oiBuildup: OiBuildupService,
    private readonly orderBlocks: OrderBlockService,
    private readonly subscriptionService: SubscriptionService,
  ) { }

  @Get('ohl-stocks')
  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Get Live Open=High and Open=Low stocks with streaming metrics' })
  async getOhlStocks(
    @Query('universe') universe: string = 'fno',
    @Query('tolerance') tolerance: string = '0.05',
    @Query('filter') filter: string = 'all',
    @Request() req: any,
  ) {
    if (req.user?.id) await this.subscriptionService.assertCanUseScanners(req.user.id);
    const tolNum = parseFloat(tolerance) || 0.05;
    const data = await this.ohlScannerService.scan(requireUserId(req), universe, tolNum, filter);
    return { success: true, data };
  }

  @Get('in-play-radar')
  @ApiOperation({ summary: 'Live In-Play Confluence Radar (ORB + OI confluence) and Missed/Secondary FADE setups with dynamic ATR SL levels' })
  async getInPlayRadar(@Request() req: any) {
    await this.subscriptionService.assertCanUseScanners(req.user.id);
    return { success: true, data: this.inPlayRadar.getBoard() };
  }

  @Post('in-play-radar/execute')
  @ApiOperation({ summary: 'Execute a risk-sized manual MIS market order and auto-arm broker SL + target' })
  async executeInPlayRadar(@Request() req: any, @Body() body: ExecuteRadarOrderDto) {
    await this.subscriptionService.assertCanUseScanners(req.user.id);
    return { success: true, data: await this.inPlayRadar.executeBracket(req.user.id, body) };
  }

  @Get('oi-buildup')
  @ApiOperation({ summary: 'Live futures OI build-up of every F&O stock vs yesterday and the last 15 min (refreshed each minute)' })
  async getOiBuildup(@Request() req: any) {
    await this.subscriptionService.assertCanUseScanners(req.user.id);
    return { success: true, data: this.oiBuildup.getBoard() };
  }

  @Get('order-blocks')
  @ApiOperation({ summary: 'F&O stocks at or near an unbroken order block (5m / 15m / daily); candles rescanned every 15 min, prices each minute' })
  async getOrderBlocks(@Request() req: any) {
    await this.subscriptionService.assertCanUseScanners(req.user.id);
    return { success: true, data: this.orderBlocks.getBoard() };
  }

  @Get('order-blocks/chart/:symbol')
  @ApiOperation({ summary: 'Candles and unbroken order blocks of one NSE stock (tf = 5m | 15m | day)' })
  async getOrderBlockChart(@Param('symbol') symbol: string, @Query('tf') tf: string = '15m') {
    return { success: true, data: await this.orderBlocks.getChart(symbol, tf) };
  }

  // ── Market Data ─────────────────────────────────────────────────────────────

  @Get('search')
  @ApiOperation({ summary: 'Search for stocks/instruments' })
  async search(
    @Query('q') q: string,
    @Query('accountId') accountId: string,
    @Request() req: any,
  ) {
    const results = await this.marketService.search(q, req.user?.id, accountId);
    return { success: true, data: results };
  }

  @Get('lot-size')
  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Get dynamic lot size for an instrument or stock symbol' })
  async getLotSize(
    @Query('symbol') symbol: string,
    @Query('accountId') accountId: string,
    @Request() req: any,
  ) {
    const lotSize = await this.marketService.getLotSize(symbol, req.user?.id, accountId);
    return { success: true, symbol, lotSize };
  }

  @Get('session')
  @ApiOperation({ summary: 'Exchange session state (pre-open/open/closed/holiday/weekend) for the UI status bar' })
  session() {
    return { success: true, data: getMarketSessionInfo() };
  }

  @Get('overview')
  @ApiOperation({ summary: 'Get dashboard overview (indices and watchlist)' })
  async overview(@Request() req: any) {
    const data = await this.marketService.getOverview(req.user?.id);
    return { success: true, data };
  }

  @Get('live-prices')
  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Get live LTP for dashboard ticker banner' })
  async livePrices(@Request() req: any) {
    const data = await this.marketService.getLivePrices(requireUserId(req));
    return { success: true, data };
  }

  @Get('fo-stocks')
  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Get active F&O stock list with lot sizes and quotes' })
  async foStocks(@Request() req: any) {
    const data = await this.marketService.getFoStocks(requireUserId(req));
    return { success: true, data };
  }

  @Get('movers')
  @Public()
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Get top gainers and top losers with live quotes' })
  async movers(@Request() req: any) {
    const data = await this.marketService.getMovers(requireUserId(req));
    return { success: true, data };
  }

  @Post('watchlist')
  @ApiOperation({ summary: 'Add symbol to watchlist' })
  async addToWatchlist(@Request() req: any, @Body() body: { symbol: string; exchange?: string }) {
    const data = await this.marketService.addToWatchlist(req.user.id, body.symbol, body.exchange);
    return { success: true, data };
  }

  @Delete('watchlist')
  @ApiOperation({ summary: 'Remove symbol from watchlist' })
  async removeFromWatchlist(@Request() req: any, @Query('symbol') symbol: string, @Query('exchange') exchange?: string) {
    const data = await this.marketService.removeFromWatchlist(req.user.id, symbol, exchange);
    return { success: true, data };
  }
}
