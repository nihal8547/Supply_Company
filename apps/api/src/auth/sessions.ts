import { Injectable } from '@nestjs/common';
import type { CookieOptions, Request } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import { config } from '../config.js';
import { Db } from '../db.js';
import type { Identity } from './context.js';

const DAYS = 7;
export const COOKIE = config.production ? '__Host-sid' : 'sid';
export const cookieOptions: CookieOptions = { httpOnly: true, sameSite: 'lax', secure: config.production, path: '/', maxAge: DAYS * 86_400_000 };
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

@Injectable()
export class SessionService {
  constructor(private readonly db: Db) {}

  tokenFrom(req: Request): string | null {
    const h = req.headers.authorization;
    const token = h?.startsWith('Bearer ') ? h.slice(7) : (req.cookies as Record<string, unknown>)?.[COOKIE];
    return typeof token === 'string' && /^[\w-]{43}$/.test(token) ? token : null;
  }

  /** Only the hash is stored: a leaked database cannot be used to sign in. */
  async create(user: { id: string; company_id: string | null }, ip: string, userAgent: string) {
    const token = randomBytes(32).toString('base64url');
    await this.db.platform((tx) =>
      tx.sessions.create({
        data: { user_id: user.id, company_id: user.company_id, token_hash: hash(token), ip, user_agent: userAgent.slice(0, 300), expires_at: new Date(Date.now() + DAYS * 86_400_000) },
      }),
    );
    return token;
  }

  async find(token: string, ip: string) {
    return this.db.platform(async (tx) => {
      const s = await tx.sessions.findUnique({ where: { token_hash: hash(token) }, include: { users: true, companies: { select: { status: true } } } });
      if (!s || s.revoked_at || s.expires_at < new Date() || s.users.status !== 'active' || s.users.deleted_at) return null;
      if (Date.now() - s.last_seen_at.getTime() > 300_000) await tx.sessions.update({ where: { id: s.id }, data: { last_seen_at: new Date() } });
      const u = s.users;
      const identity: Identity = {
        sessionId: s.id, userId: u.id, userName: u.name, email: u.email, language: u.language,
        isPlatformAdmin: u.is_platform_admin, mustChangePassword: u.must_change_password, ip,
      };
      return { identity, companyId: u.company_id, companyActive: s.companies?.status === 'active' };
    });
  }

  revoke(where: { id?: string; user_id?: string; not?: string }) {
    return this.db.platform((tx) =>
      tx.sessions.updateMany({ where: { id: where.id ?? (where.not ? { not: where.not } : undefined), user_id: where.user_id, revoked_at: null }, data: { revoked_at: new Date() } }),
    );
  }
}
