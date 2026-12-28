import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as speakeasy from 'speakeasy';
import * as QRCode from 'qrcode';
import { UsersService } from '../users/users.service';
import { PrismaService } from '../prisma/prisma.service';
import { RegisterDto, LoginDto } from './dto/auth.dto';
import { resolveEffectiveEntitlement } from '../subscription/subscription.plans';
import { AuditService } from '../audit/audit.service';
import { randomBytes } from 'crypto';
import * as bcrypt from 'bcryptjs';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private users: UsersService,
    private jwt: JwtService,
    private config: ConfigService,
    private prisma: PrismaService,
    private audit: AuditService,
  ) { }

  async register(dto: RegisterDto) {
    const user = await this.users.create(dto);
    const tokens = await this.generateTokens(user.id, user.email);
    return { user, ...tokens };
  }

  async login(dto: LoginDto, meta?: { ipAddress?: string | null; userAgent?: string | null }) {
    const user = await this.users.findByEmail(dto.email);
    if (!user) throw new UnauthorizedException('Invalid credentials');

    if (user.isActive === false) {
      throw new UnauthorizedException('Your account has been deactivated or suspended. Please contact your administrator.');
    }

    const valid = await this.users.validatePassword(user, dto.password);
    if (!valid) throw new UnauthorizedException('Invalid credentials');

    // 2FA check
    if (user.twoFaEnabled) {
      if (!dto.totpCode) {
        return { requireTotp: true };
      }
      const isValidTotp = speakeasy.totp.verify({
        secret: user.totpSecret!,
        encoding: 'base32',
        token: dto.totpCode,
        window: 1,
      });
      if (!isValidTotp) throw new UnauthorizedException('Invalid 2FA code');
    }

    const tokens = await this.generateTokens(user.id, user.email, meta);
    void this.audit.log({
      userId: user.id,
      action: 'AUTH_LOGIN',
      target: user.email,
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });
    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        isActive: user.isActive,
        twoFaEnabled: user.twoFaEnabled,
        entitlement: resolveEffectiveEntitlement(user),
      },
      ...tokens,
    };
  }

  async refresh(token: string) {
    if (!token) {
      throw new UnauthorizedException('Refresh token is required');
    }

    try {
      const stored = await this.prisma.refreshToken.findUnique({
        where: { token },
      });

      if (!stored || stored.expiresAt < new Date()) {
        if (stored) {
          await this.prisma.refreshToken.deleteMany({ where: { token } }).catch(() => {});
        }
        throw new UnauthorizedException('Refresh token expired or invalid');
      }

      // Allow a 60-second grace period on the rotated refresh token so concurrent requests across tabs/sessions don't get kicked out
      await this.prisma.refreshToken.updateMany({
        where: { token },
        data: { expiresAt: new Date(Date.now() + 60_000) },
      }).catch(() => {});

      // Purge truly expired tokens asynchronously
      this.prisma.refreshToken.deleteMany({
        where: { expiresAt: { lt: new Date() } },
      }).catch(() => {});

      const user = await this.users.findById(stored.userId);
      if (!user || user.isActive === false) {
        throw new UnauthorizedException('Account has been deactivated or not found');
      }
      const tokens = await this.generateTokens(user.id, user.email);
      return { user, ...tokens };
    } catch (err: any) {
      if (err instanceof UnauthorizedException) {
        throw err;
      }
      this.logger.warn(`Token refresh failed: ${err?.message || err}`);
      throw new UnauthorizedException('Refresh token expired or invalid');
    }
  }

  async logout(refreshToken: string, meta?: { ipAddress?: string | null; userAgent?: string | null }) {
    const row = refreshToken
      ? await this.prisma.refreshToken.findUnique({ where: { token: refreshToken }, select: { userId: true } }).catch(() => null)
      : null;
    await this.prisma.refreshToken
      .deleteMany({ where: { token: refreshToken } })
      .catch(() => { }); // ignore if not found
    if (row?.userId) {
      void this.audit.log({
        userId: row.userId,
        action: 'AUTH_LOGOUT',
        ipAddress: meta?.ipAddress,
        userAgent: meta?.userAgent,
      });
    }
    return { message: 'Logged out' };
  }

  async setup2fa(userId: string) {
    const secret = speakeasy.generateSecret({
      name: `Tradeio.site (${userId})`,
      issuer: 'Tradeio.site',
    });

    await this.users.updateTotpSecret(userId, secret.base32);

    const qrCodeUrl = await QRCode.toDataURL(secret.otpauth_url!);
    return { secret: secret.base32, qrCode: qrCodeUrl };
  }

  async verify2fa(userId: string, code: string) {
    const user = await this.users.findById(userId);
    if (!user.totpSecret) throw new BadRequestException('2FA not set up');

    const valid = speakeasy.totp.verify({
      secret: user.totpSecret,
      encoding: 'base32',
      token: code,
      window: 1,
    });
    if (!valid) throw new UnauthorizedException('Invalid 2FA code');

    await this.users.enableTwoFa(userId);
    return { message: '2FA enabled successfully' };
  }

  async disable2fa(userId: string) {
    await this.users.disableTwoFa(userId);
    return { message: '2FA disabled successfully' };
  }

  private async generateTokens(
    userId: string,
    email: string,
    meta?: { ipAddress?: string | null; userAgent?: string | null },
  ) {
    const payload = { sub: userId, email };

    const accessToken = this.jwt.sign(payload, {
      expiresIn: this.config.get('JWT_ACCESS_EXPIRY', '8h'),
    });

    const rawRefresh = randomBytes(40).toString('hex');
    const expiresAt = new Date();
    const refreshExpiry = this.config.get('JWT_REFRESH_EXPIRY', '7d');
    const days = parseInt(refreshExpiry);
    expiresAt.setDate(expiresAt.getDate() + (isNaN(days) ? 7 : days));

    await this.prisma.refreshToken.create({
      data: {
        userId,
        token: rawRefresh,
        expiresAt,
        ...(meta?.ipAddress ? { ipAddress: meta.ipAddress } : {}),
        ...(meta?.userAgent ? { userAgent: meta.userAgent } : {}),
      },
    });

    return { accessToken, refreshToken: rawRefresh };
  }

  async validateAccessToken(payload: { sub: string }) {
    const user = await this.users.findAuthUserById(payload.sub);
    if (!user || user.isActive === false) {
      throw new UnauthorizedException('Account has been deactivated or not found');
    }
    return user;
  }

  async forgotPassword(email: string) {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user) return { success: true }; // Don't leak user existence

    const token = randomBytes(32).toString('hex');
    const expires = new Date(Date.now() + 3600000); // 1 hour

    await this.prisma.user.update({
      where: { id: user.id },
      data: { resetToken: token, resetExpires: expires },
    });

    // In production, send email here. For now, log it.
    const frontendBase = (process.env.FRONTEND_URL?.split(',')[0] || 'https://tradeio.site').replace(/\/$/, '');
    console.log(` Password reset link: ${frontendBase}/reset-password?token=${token}`);

    return { success: true, message: 'If an account exists, a reset link has been sent' };
  }

  // Reset Password
  async resetPassword(token: string, newPass: string) {
    const user = await this.prisma.user.findUnique({
      where: { resetToken: token },
    });

    if (!user || !user.resetExpires || user.resetExpires < new Date()) {
      throw new BadRequestException('Invalid or expired reset token');
    }

    const passwordHash = await bcrypt.hash(newPass, 12);
    await this.prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash,
        resetToken: null,
        resetExpires: null,
      },
    });

    return { success: true, message: 'Password has been reset successfully' };
  }
}

