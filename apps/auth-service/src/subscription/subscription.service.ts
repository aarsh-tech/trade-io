import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { StrategyType, SubscriptionPlan, SubscriptionStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { UsersService } from '../users/users.service';
import { AuditService } from '../audit/audit.service';
import {
  ACTIVE_STRATEGY_TYPES,
  APP_PAGE_MODULES,
  AppPageModule,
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
    private readonly audit?: AuditService,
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
    allowAllStrategies: true,
    allowedStrategies: true,
    allowedPages: true,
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

  async acknowledgeRiskPolicy(userId: string, meta?: { ipAddress?: string | null; userAgent?: string | null }) {
    const now = new Date();
    await this.prisma.user.update({
      where: { id: userId },
      data: { riskAcceptedAt: now },
    });
    UsersService.invalidateAuthCache(userId);
    void this.audit?.log({
      userId,
      action: 'RISK_POLICY_ACCEPTED',
      target: NO_GUARANTEED_RETURNS_POLICY.version,
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });
    return { riskAcceptedAt: now.toISOString(), policyVersion: NO_GUARANTEED_RETURNS_POLICY.version };
  }

  isPagePermitted(entitlement: EffectiveEntitlement, page: AppPageModule): boolean {
    if (entitlement.isOwnerBypass || entitlement.plan === SubscriptionPlan.UNLIMITED) return true;
    return entitlement.allowedPages.includes(page);
  }

  isStrategyTypePermitted(entitlement: EffectiveEntitlement, strategyType: StrategyType): boolean {
    if (entitlement.isOwnerBypass || entitlement.plan === SubscriptionPlan.UNLIMITED) return true;
    if (entitlement.allowAllStrategies) return true;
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

    if (!entitlement.isActive) {
      throw new ForbiddenException(
        `Your subscription (${entitlement.planName}) is ${entitlement.status}. Renew your plan to create strategies.`,
      );
    }

    if (!this.isPagePermitted(entitlement, 'STRATEGIES')) {
      throw new ForbiddenException(
        `Your ${entitlement.planName} plan does not include the Strategies module. Contact your administrator to unlock it.`,
      );
    }

    if (!this.isStrategyTypePermitted(entitlement, strategyType)) {
      throw new ForbiddenException(
        `Strategy ${strategyType} is not enabled for your account (${entitlement.planName}). Contact your administrator to grant access to this strategy.`,
      );
    }

    if (!isPaperTrade && (!entitlement.allowLiveTrading || entitlement.maxLiveStrategies === 0)) {
      throw new ForbiddenException(
        `Live strategy creation requires an active Single Strategy (₹999/mo), Pro, or Elite plan (current: ${entitlement.planName}). Switch to Paper Mode or upgrade your subscription.`,
      );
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
   * Enforces subscription gating on starting a strategy (both Paper AND Live check allowedStrategies + module;
   * Live also enforces allowLiveTrading + concurrent maxLiveStrategies). Stopping & squaring off open trades is never blocked.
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

    if (!entitlement.isActive) {
      throw new ForbiddenException(
        `Your ${entitlement.planName} subscription has ${entitlement.status.toLowerCase()}. Renew your monthly plan to start strategies (open positions can still be manually squared off).`,
      );
    }

    if (!this.isPagePermitted(entitlement, 'STRATEGIES')) {
      throw new ForbiddenException(
        `The Strategies module is disabled on your ${entitlement.planName} plan.`,
      );
    }

    if (!this.isStrategyTypePermitted(entitlement, strategyType)) {
      throw new ForbiddenException(
        `${strategyType} is not enabled on your ${entitlement.planName} plan. Contact your administrator to enable this strategy.`,
      );
    }

    if (isPaperTrade) {
      return entitlement;
    }

    if (!entitlement.allowLiveTrading || entitlement.maxLiveStrategies === 0) {
      throw new ForbiddenException(
        `Live automated execution is locked on ${entitlement.planName}. Upgrade to Single Strategy (₹999/mo) or Pro to trade live.`,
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

  async assertCanAccessBrokers(userId: string): Promise<void> {
    const entitlement = await this.getEntitlement(userId);
    if (entitlement.isOwnerBypass || entitlement.plan === SubscriptionPlan.UNLIMITED) return;
    if (!entitlement.isActive || !this.isPagePermitted(entitlement, 'BROKERS')) {
      throw new ForbiddenException(
        `Broker connection and live order routing are locked on your ${entitlement.planName} plan. Upgrade to a Live plan to connect Zerodha.`,
      );
    }
  }

  async assertCanUseScanners(userId: string): Promise<void> {
    const entitlement = await this.getEntitlement(userId);
    if (entitlement.isOwnerBypass || entitlement.plan === SubscriptionPlan.UNLIMITED) return;
    if (!entitlement.isActive || !entitlement.allowScanners || !this.isPagePermitted(entitlement, 'SCANNERS')) {
      throw new ForbiddenException(
        `Live market scanners are not enabled on your current plan (${entitlement.planName} / ${entitlement.status}).`,
      );
    }
  }

  async adminUpdateSubscription(
    targetUserId: string,
    dto: UpdateUserSubscriptionDto,
    actorId?: string,
    meta?: { ipAddress?: string | null; userAgent?: string | null },
  ) {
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
    const validPages =
      dto.allowedPages !== undefined
        ? Array.from(
            new Set([
              'DASHBOARD',
              ...dto.allowedPages.filter((p): p is AppPageModule =>
                (APP_PAGE_MODULES as readonly string[]).includes(p),
              ),
            ]),
          )
        : def.defaultAllowedPages;

    const allowAllStrategies =
      dto.plan === SubscriptionPlan.UNLIMITED ? true : (dto.allowAllStrategies ?? def.allowAllStrategies);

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
        allowAllStrategies,
        allowedStrategies: dto.plan === SubscriptionPlan.UNLIMITED ? [] : validStrategies,
        allowedPages: dto.plan === SubscriptionPlan.UNLIMITED ? [...APP_PAGE_MODULES] : validPages,
        allowLiveTrading: dto.allowLiveTrading ?? def.allowLiveTrading,
        allowScanners: dto.allowScanners ?? def.allowScanners,
        ...(dto.notes !== undefined && { subscriptionNotes: dto.notes }),
      },
      select: this.userSubSelect,
    });

    UsersService.invalidateAuthCache(targetUserId);

    void this.audit?.log({
      userId: targetUserId,
      actorId: actorId ?? targetUserId,
      action: 'SUBSCRIPTION_UPDATED',
      target: dto.plan,
      details: {
        status: updated.subscriptionStatus,
        allowAllStrategies: updated.allowAllStrategies,
        allowedStrategies: updated.allowedStrategies,
        allowedPages: updated.allowedPages,
        allowLiveTrading: updated.allowLiveTrading,
      },
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });

    return {
      user: updated,
      entitlement: resolveEffectiveEntitlement(updated),
    };
  }
}
