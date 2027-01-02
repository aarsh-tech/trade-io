import { Injectable, ConflictException, NotFoundException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';
import { resolveEffectiveEntitlement } from '../subscription/subscription.plans';

const AUTH_USER_CACHE_TTL_MS = 30_000;
const AUTH_USER_CACHE_MAX = 1000;

@Injectable()
export class UsersService {
  private static authCache = new Map<string, { user: any; expiresAt: number }>();

  static invalidateAuthCache(userId: string): void {
    UsersService.authCache.delete(userId);
  }

  constructor(private prisma: PrismaService) {}

  async create(data: { email: string; name: string; password: string }) {
    const exists = await this.prisma.user.findUnique({ where: { email: data.email } });
    if (exists) throw new ConflictException('Email already registered');

    const passwordHash = await bcrypt.hash(data.password, 12);
    return this.prisma.user.create({
      data: { email: data.email, name: data.name, passwordHash },
      select: { id: true, email: true, name: true, role: true, isActive: true, twoFaEnabled: true, createdAt: true },
    });
  }

  async findByEmail(email: string) {
    return this.prisma.user.findUnique({ where: { email } });
  }

  async findById(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true, name: true, role: true, isActive: true, twoFaEnabled: true, totpSecret: true, createdAt: true },
    });
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  async updateTotpSecret(userId: string, secret: string) {
    return this.prisma.user.update({
      where: { id: userId },
      data: { totpSecret: secret },
    });
  }

  /** Cached auth projection for JwtStrategy (30s TTL, invalidated on profile/status/password changes). */
  async findAuthUserById(id: string) {
    const now = Date.now();
    const cached = UsersService.authCache.get(id);
    if (cached && cached.expiresAt > now) {
      return cached.user;
    }
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isActive: true,
        twoFaEnabled: true,
        createdAt: true,
        subscriptionPlan: true,
        subscriptionStatus: true,
        billingCycle: true,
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
        staticIpMode: true,
        assignedStaticIp: true,
        proxyUrlEnc: true,
        staticIpLabel: true,
      },
    });
    if (!user) throw new NotFoundException('User not found');
    const { proxyUrlEnc: _omitProxy, ...safeUser } = user;
    const enriched = {
      ...safeUser,
      entitlement: resolveEffectiveEntitlement(user),
    };
    if (UsersService.authCache.size >= AUTH_USER_CACHE_MAX) {
      const oldest = UsersService.authCache.keys().next().value;
      if (oldest) UsersService.authCache.delete(oldest);
    }
    UsersService.authCache.set(id, { user: enriched, expiresAt: now + AUTH_USER_CACHE_TTL_MS });
    return enriched;
  }

  async enableTwoFa(userId: string) {
    UsersService.invalidateAuthCache(userId);
    return this.prisma.user.update({
      where: { id: userId },
      data: { twoFaEnabled: true },
      select: { id: true, email: true, name: true, twoFaEnabled: true },
    });
  }

  async disableTwoFa(userId: string) {
    UsersService.invalidateAuthCache(userId);
    return this.prisma.user.update({
      where: { id: userId },
      data: { twoFaEnabled: false, totpSecret: null },
      select: { id: true, email: true, name: true, twoFaEnabled: true },
    });
  }

  async update(id: string, data: { email?: string; name?: string }) {
    if (data.email) {
      const exists = await this.prisma.user.findUnique({ where: { email: data.email } });
      if (exists && exists.id !== id) throw new ConflictException('Email already in use');
    }

    UsersService.invalidateAuthCache(id);
    return this.prisma.user.update({
      where: { id },
      data,
      select: { id: true, email: true, name: true, twoFaEnabled: true, createdAt: true },
    });
  }

  async updatePassword(userId: string, currentPass: string, newPass: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    const isValid = await bcrypt.compare(currentPass, user.passwordHash);
    if (!isValid) throw new ConflictException('Incorrect current password');

    const passwordHash = await bcrypt.hash(newPass, 12);
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash },
    });
    UsersService.invalidateAuthCache(userId);

    return { success: true };
  }

  async validatePassword(user: { passwordHash: string }, password: string): Promise<boolean> {
    return bcrypt.compare(password, user.passwordHash);
  }
}
