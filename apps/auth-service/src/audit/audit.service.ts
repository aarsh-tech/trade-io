import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export interface AuditEntry {
  userId: string;
  actorId?: string | null;
  action: string;
  target?: string | null;
  details?: string | Record<string, any> | null;
  ipAddress?: string | null;
  userAgent?: string | null;
}

export function extractReqMeta(req?: any): { ipAddress: string | null; userAgent: string | null } {
  if (!req) return { ipAddress: null, userAgent: null };
  const xff = req.headers?.['x-forwarded-for'];
  const rawIp = Array.isArray(xff) ? xff[0] : typeof xff === 'string' ? xff.split(',')[0] : req.ip || req.socket?.remoteAddress;
  const ipAddress = rawIp ? String(rawIp).replace(/^::ffff:/, '').trim().slice(0, 64) : null;
  const ua = req.headers?.['user-agent'];
  const userAgent = ua ? String(ua).slice(0, 180) : null;
  return { ipAddress, userAgent };
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Fire-and-forget audit record; never blocks or breaks order routing or auth flows. */
  async log(entry: AuditEntry): Promise<void> {
    try {
      const detailsStr =
        entry.details == null
          ? null
          : typeof entry.details === 'string'
            ? entry.details.slice(0, 500)
            : JSON.stringify(entry.details).slice(0, 500);

      await this.prisma.auditLog.create({
        data: {
          userId: entry.userId,
          actorId: entry.actorId ?? entry.userId,
          action: entry.action,
          target: entry.target ?? null,
          details: detailsStr,
          ipAddress: entry.ipAddress ?? null,
          userAgent: entry.userAgent ?? null,
        },
      });
    } catch (err: any) {
      this.logger.debug(`Audit log skipped (${entry.action}): ${err?.message || err}`);
    }
  }

  async getUserActivity(userId: string, limit = 80) {
    const now = new Date();
    const [sessions, logs] = await Promise.all([
      this.prisma.refreshToken.findMany({
        where: { userId, expiresAt: { gt: now } },
        select: {
          id: true,
          ipAddress: true,
          userAgent: true,
          createdAt: true,
          expiresAt: true,
        },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.auditLog.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: Math.min(Math.max(limit, 1), 200),
      }),
    ]);

    return { sessions, logs };
  }

  async revokeSession(sessionId: string, actorId: string, meta?: { ipAddress?: string | null; userAgent?: string | null }) {
    const token = await this.prisma.refreshToken.findUnique({
      where: { id: sessionId },
      select: { id: true, userId: true, ipAddress: true },
    });
    if (!token) return { revoked: false };

    await this.prisma.refreshToken.delete({ where: { id: sessionId } }).catch(() => {});
    await this.log({
      userId: token.userId,
      actorId,
      action: 'AUTH_SESSION_REVOKED',
      target: sessionId,
      details: token.ipAddress ? `Revoked session from ${token.ipAddress}` : 'Admin revoked single session',
      ipAddress: meta?.ipAddress,
      userAgent: meta?.userAgent,
    });
    return { revoked: true };
  }
}
