import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { StrategyType, SubscriptionPlan, SubscriptionStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { UsersService } from '../users/users.service';
import {
  ACTIVE_STRATEGY_TYPES,
  EffectiveEntitlement,
  NO_GUARANTEED_RETURNS_POLICY,
  PLAN_BY_ID,
  SUBSCRIPTION_PLANS,
  resolveEffectiveEntitlement,
} from './subscription.plans';
import { UpdateUserSubscriptionDto } from './dto/subscription.dto';

@Injectable()
export class SubscriptionService {
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  private readonly userSubSelect = {
    id: true,
    email: true,
    name: true,
    role: true,
    isActive: true,
    subscriptionPlan: true,
    subscriptionStatus: true,
    subscriptionStartsAt: true,
    subscriptionExpiresAt: true,
    maxLiveStrategies: true,
    allowedStrategies: true,
    allowLiveTrading: true,
    allowScanners: true,
    subscriptionNotes: true,
    riskAcceptedAt: true,
  } as const;

  async getEntitlement(userId: string): Promise<EffectiveEntitlement> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: this.userSubSelect,
    });
    if (!user) throw new NotFoundException('User not found');
    return resolveEffectiveEntitlement(user);
  }

  async getMySubscription(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: this.userSubSelect,
    });
    if (!user) throw new NotFoundException('User not found');

    const entitlement = resolveEffectiveEntitlement(user);
    const liveStrategiesCount = await this.prisma.strategy.count({
      where: {
        userId,
        isPaperTrade: false,
        OR: [{ isActive: true }, { autoStart: true }],
      },
    });
    const totalStrategiesCount = await this.prisma.strategy.count({
      where: { userId },
    });

    return {
      entitlement,
      usage: {
        liveStrategiesUsed: liveStrategiesCount,
        totalStrategiesCount,
      },
      serverStaticIp: (process.env.PUBLIC_STATIC_IP || '15.135.45.92').trim(),
      plans: this.getPublicPlans(),
      policy: NO_GUARANTEED_RETURNS_POLICY,
    };
  }

  getPublicPlans() {
    return SUBSCRIPTION_PLANS.filter((p) => !p.hiddenFromPublic);
  }

  getPolicy() {
    return NO_GUARANTEED_RETURNS_POLICY;
  }

  async acknowledgeRiskPolicy(userId: string) {
    const now = new Date();
    await this.prisma.user.update({
      where: { id: userId },
      data: { riskAcceptedAt: now },
    });
    UsersService.invalidateAuthCache(userId);
    return { riskAcceptedAt: now.toISOString(), policyVersion: NO_GUARANTEED_RETURNS_POLICY.version };
  }

  private isStrategyTypePermitted(entitlement: EffectiveEntitlement, strategyType: StrategyType): boolean {
    if (entitlement.isOwnerBypass || entitlement.plan === SubscriptionPlan.UNLIMITED) return true;
    if (!entitlement.allowedStrategies || entitlement.allowedStrategies.length === 0) return true;
    return entitlement.allowedStrategies.includes(strategyType);
  }

  async assertCanCreateStrategy(
    userId: string,
    strategyType: StrategyType,
    isPaperTrade: boolean,
  ): Promise<EffectiveEntitlement> {
    const entitlement = await this.getEntitlement(userId);
    if (entitlement.isOwnerBypass || entitlement.plan === SubscriptionPlan.UNLIMITED) {
      return entitlement;
    }

    if (!isPaperTrade) {
      if (!entitlement.isActive || !entitlement.allowLiveTrading) {
        throw new ForbiddenException(
          `Live strategy creation requires an active Single Strategy, Pro, or Elite plan (current plan: ${entitlement.planName}, status: ${entitlement.status}). Switch to Paper Mode or upgrade your subscription.`,
        );
      }
      if (!this.isStrategyTypePermitted(entitlement, strategyType)) {
        throw new ForbiddenException(
          `Your ${entitlement.planName} plan does not include ${strategyType}. Contact your administrator to enable this strategy.`,
        );
      }
    }

    return entitlement;
  }

  async assertCanUpdateStrategy(
    userId: string,
    strategyType: StrategyType,
    isPaperTrade: boolean,
  ): Promise<EffectiveEntitlement> {
    return this.assertCanCreateStrategy(userId, strategyType, isPaperTrade);
  }

  /**
   * Enforces subscription gating on starting a LIVE strategy (manual start, auto-start, or enabling autoStart).
   * Paper trading remains usable on PAPER / TRIAL plans; stopping & squaring off open trades is NEVER blocked.
   */
  async assertCanStartStrategy(
    userId: string,
    strategyId: string,
    strategyType: StrategyType,
    isPaperTrade: boolean,
  ): Promise<EffectiveEntitlement> {
    const entitlement = await this.getEntitlement(userId);
    if (entitlement.isOwnerBypass || entitlement.plan === SubscriptionPlan.UNLIMITED) {
      return entitlement;
    }

    // Paper mode is allowed on active plans (FREE / PAPER / SINGLE_STRATEGY / PRO / ELITE)
    if (isPaperTrade) {
      if (!entitlement.isActive) {
        throw new ForbiddenException(
          `Your subscription (${entitlement.planName}) is ${entitlement.status}. Please renew your subscription to start strategies.`,
        );
      }
      return entitlement;
    }

    if (!entitlement.isActive) {
      throw new ForbiddenException(
        `Your ${entitlement.planName} subscription has ${entitlement.status.toLowerCase()}. Renew your monthly plan to execute live trades (open positions can still be manually squared off).`,
      );
    }

    if (!entitlement.allowLiveTrading || entitlement.maxLiveStrategies === 0) {
      throw new ForbiddenException(
        `Live automated execution is locked on ${entitlement.planName}. Upgrade to Single Strategy (₹999/mo) or Pro to trade live.`,
      );
    }

    if (!this.isStrategyTypePermitted(entitlement, strategyType)) {
      throw new ForbiddenException(
        `${strategyType} is not included in your current ${entitlement.planName} subscription (${entitlement.allowedStrategies.join(', ') || 'none'}).`,
      );
    }

    if (entitlement.maxLiveStrategies > 0) {
      const otherActiveCount = await this.prisma.strategy.count({
        where: {
          userId,
          id: { not: strategyId },
          isPaperTrade: false,
          OR: [{ isActive: true }, { autoStart: true }],
        },
      });
      if (otherActiveCount >= entitlement.maxLiveStrategies) {
        throw new ForbiddenException(
          `Plan limit reached: ${entitlement.planName} allows ${entitlement.maxLiveStrategies} active/auto-start live strateg${entitlement.maxLiveStrategies === 1 ? 'y' : 'ies'} at once. Stop or disarm another live strategy first, or upgrade your plan.`,
        );
      }
    }

    return entitlement;
  }

  async assertCanUseScanners(userId: string): Promise<void> {
    const entitlement = await this.getEntitlement(userId);
    if (entitlement.isOwnerBypass || entitlement.plan === SubscriptionPlan.UNLIMITED) return;
    if (!entitlement.isActive || !entitlement.allowScanners) {
      throw new ForbiddenException(
        `Live market scanners require Starter Paper (₹499/mo) or a paid execution plan (current: ${entitlement.planName} / ${entitlement.status}).`,
      );
    }
  }

  async adminUpdateSubscription(targetUserId: string, dto: UpdateUserSubscriptionDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: { id: true, email: true, role: true },
    });
    if (!user) throw new NotFoundException('User not found');

    const def = PLAN_BY_ID.get(dto.plan) ?? PLAN_BY_ID.get(SubscriptionPlan.PAPER)!;
    const now = new Date();

    let expiresAt: Date | null | undefined = undefined;
    if (dto.plan === SubscriptionPlan.UNLIMITED) {
      expiresAt = null;
    } else if (dto.expiresAt !== undefined) {
      expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
    } else if (dto.durationDays !== undefined) {
      expiresAt = new Date(now.getTime() + dto.durationDays * 24 * 60 * 60 * 1000);
    } else if (dto.plan !== SubscriptionPlan.FREE) {
      expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    } else {
      expiresAt = null;
    }

    const validStrategies = (dto.allowedStrategies ?? []).filter((s) =>
      ACTIVE_STRATEGY_TYPES.includes(s),
    );

    const updated = await this.prisma.user.update({
      where: { id: targetUserId },
      data: {
        subscriptionPlan: dto.plan,
        subscriptionStatus:
          dto.plan === SubscriptionPlan.UNLIMITED
            ? SubscriptionStatus.ACTIVE
            : (dto.status ?? SubscriptionStatus.ACTIVE),
        subscriptionStartsAt: now,
        subscriptionExpiresAt: expiresAt,
        maxLiveStrategies: dto.maxLiveStrategies ?? def.maxLiveStrategies,
        allowedStrategies: dto.plan === SubscriptionPlan.UNLIMITED ? [] : validStrategies,
        allowLiveTrading: dto.allowLiveTrading ?? def.allowLiveTrading,
        allowScanners: dto.allowScanners ?? def.allowScanners,
        ...(dto.notes !== undefined && { subscriptionNotes: dto.notes }),
      },
      select: this.userSubSelect,
    });

    UsersService.invalidateAuthCache(targetUserId);

    return {
      user: updated,
      entitlement: resolveEffectiveEntitlement(updated),
    };
  }
}
