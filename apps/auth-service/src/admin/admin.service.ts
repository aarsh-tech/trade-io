import {
  Injectable,
  ConflictException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateUserDto } from './dto/admin.dto';
import { Role } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import { UsersService } from '../users/users.service';
import { AuditService } from '../audit/audit.service';
import { resolveEffectiveEntitlement } from '../subscription/subscription.plans';
import { decrypt } from '../common/utils/crypto';
import { maskProxyUrl, testKiteProxy } from '../brokers/kite-relay';

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async listUsers() {
    const users = await this.prisma.user.findMany({
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        twoFaEnabled: true,
        createdAt: true,
        updatedAt: true,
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
        _count: {
          select: {
            refreshTokens: true,
            brokerAccounts: true,
            strategies: true,
          },
        },
        refreshTokens: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            expiresAt: true,
            createdAt: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const now = new Date();
    const formatted = users.map((u) => {
      const latestToken = u.refreshTokens[0];
      const hasActiveSession = Boolean(latestToken && latestToken.expiresAt > now);
      let maskedProxy: string | null = null;
      if (u.proxyUrlEnc) {
        try {
          maskedProxy = maskProxyUrl(decrypt(u.proxyUrlEnc));
        } catch {
          maskedProxy = '***';
        }
      }
      return {
        id: u.id,
        name: u.name,
        email: u.email,
        role: u.role,
        isActive: u.isActive,
        twoFaEnabled: u.twoFaEnabled,
        createdAt: u.createdAt,
        updatedAt: u.updatedAt,
        sessionCount: u._count.refreshTokens,
        brokerAccountsCount: u._count.brokerAccounts,
        strategiesCount: u._count.strategies,
        hasActiveSession,
        lastActiveAt: latestToken ? latestToken.createdAt : null,
        maskedProxy,
        entitlement: resolveEffectiveEntitlement(u, now),
      };
    });

    const totalUsers = formatted.length;
    const activeUsers = formatted.filter((u) => u.isActive).length;
    const totalAdmins = formatted.filter((u) => u.role === Role.ADMIN).length;
    const activeSessions = formatted.filter((u) => u.hasActiveSession).length;

    return {
      stats: {
        totalUsers,
        activeUsers,
        totalAdmins,
        activeSessions,
      },
      users: formatted,
    };
  }

  async createUser(dto: CreateUserDto) {
    const existing = await this.prisma.user.findUnique({
      where: { email: dto.email.toLowerCase().trim() },
    });
    if (existing) {
      throw new ConflictException('A user with this email address already exists');
    }

    const clearPassword =
      dto.password && dto.password.trim().length >= 6
        ? dto.password.trim()
        : randomBytes(6).toString('hex'); // 12-char secure random alphanumeric password

    const passwordHash = await bcrypt.hash(clearPassword, 12);

    const newUser = await this.prisma.user.create({
      data: {
        email: dto.email.toLowerCase().trim(),
        name: dto.name.trim(),
        passwordHash,
        role: dto.role || Role.USER,
        isActive: true,
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        createdAt: true,
      },
    });

    return {
      user: newUser,
      temporaryPassword: clearPassword,
    };
  }

  async updateStatus(userId: string, isActive: boolean, currentAdminId: string) {
    if (userId === currentAdminId && !isActive) {
      throw new BadRequestException('You cannot deactivate your own admin account');
    }

    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    if (!isActive) {
      // Immediate force-logout: invalidate all active sessions
      await this.prisma.refreshToken.deleteMany({ where: { userId } }).catch(() => {});
    }

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { isActive },
      select: { id: true, email: true, name: true, role: true, isActive: true },
    });
    UsersService.invalidateAuthCache(userId);
    void this.audit.log({
      userId,
      actorId: currentAdminId,
      action: isActive ? 'ACCOUNT_ACTIVATED' : 'ACCOUNT_SUSPENDED',
      target: updated.email,
    });

    return updated;
  }

  async updateRole(userId: string, role: Role, currentAdminId: string) {
    if (userId === currentAdminId && role !== Role.ADMIN) {
      throw new BadRequestException('You cannot demote your own admin account');
    }

    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: { role },
      select: { id: true, email: true, name: true, role: true, isActive: true },
    });
    UsersService.invalidateAuthCache(userId);
    void this.audit.log({
      userId,
      actorId: currentAdminId,
      action: 'ROLE_UPDATED',
      target: role,
    });

    return updated;
  }

  async resetPassword(userId: string, customNewPassword?: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const clearPassword =
      customNewPassword && customNewPassword.trim().length >= 6
        ? customNewPassword.trim()
        : randomBytes(6).toString('hex');

    const passwordHash = await bcrypt.hash(clearPassword, 12);

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        passwordHash,
        resetToken: null,
        resetExpires: null,
      },
    });

    // Invalidate old sessions so user must log in with the new password
    await this.prisma.refreshToken.deleteMany({ where: { userId } }).catch(() => {});
    void this.audit.log({ userId, action: 'PASSWORD_RESET_BY_ADMIN' });

    return {
      success: true,
      newPassword: clearPassword,
    };
  }

  async revokeSessions(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    await this.prisma.refreshToken.deleteMany({ where: { userId } }).catch(() => {});
    void this.audit.log({ userId, action: 'AUTH_ALL_SESSIONS_REVOKED' });

    return {
      success: true,
      message: 'All active sessions for this user have been terminated.',
    };
  }

  async testUserProxy(proxyUrl?: string, userId?: string) {
    let targetUrl = (proxyUrl || '').trim();
    if (!targetUrl && userId) {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { proxyUrlEnc: true, assignedStaticIp: true },
      });
      if (!user) throw new NotFoundException('User not found');
      if (!user.proxyUrlEnc) {
        throw new BadRequestException('No proxy URL is configured for this user yet.');
      }
      targetUrl = decrypt(user.proxyUrlEnc);
    }
    if (!targetUrl) {
      throw new BadRequestException('Enter a proxy URL or test an already configured user proxy.');
    }
    return {
      ...(await testKiteProxy(targetUrl)),
      maskedProxy: maskProxyUrl(targetUrl),
    };
  }

  async deleteUser(userId: string, currentAdminId: string) {
    if (userId === currentAdminId) {
      throw new BadRequestException('You cannot delete your own admin account');
    }

    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    await this.prisma.user.delete({ where: { id: userId } });

    return {
      success: true,
      message: 'User deleted successfully',
    };
  }
}
