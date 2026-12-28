import { Controller, Get, Post, Request, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Public } from '../auth/decorators/public.decorator';
import { SubscriptionService } from './subscription.service';
import { extractReqMeta } from '../audit/audit.service';

@ApiTags('Subscription')
@Controller('subscription')
export class SubscriptionController {
  constructor(private readonly subscriptionService: SubscriptionService) {}

  @Get('plans')
  @Public()
  @ApiOperation({ summary: 'List public subscription plans, pricing, and no-guaranteed-returns policy' })
  getPlans() {
    return {
      success: true,
      data: {
        plans: this.subscriptionService.getPublicPlans(),
        policy: this.subscriptionService.getPolicy(),
        serverStaticIp: (process.env.PUBLIC_STATIC_IP || '15.135.45.92').trim(),
      },
    };
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get authenticated user subscription entitlement, usage, and static IP setup info' })
  async getMe(@Request() req) {
    const data = await this.subscriptionService.getMySubscription(req.user.id);
    return { success: true, data };
  }

  @Post('acknowledge-risk')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Record user acknowledgment of SEBI risk disclosure and No Guaranteed Returns policy' })
  async acknowledgeRisk(@Request() req) {
    const data = await this.subscriptionService.acknowledgeRiskPolicy(req.user.id, extractReqMeta(req));
    return { success: true, data };
  }
}
