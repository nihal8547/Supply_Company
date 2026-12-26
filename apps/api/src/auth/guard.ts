import { CanActivate, ExecutionContext, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import { Inside } from '../ai/inside.js';
import { RateLimiter } from '../common/rate-limit.js';
import { config } from '../config.js';
import { audit } from '../common/audit.js';
import { Db, type Tx } from '../db.js';
import { MODULE_BY_KEY, perm } from '../modules.registry.js';
import { loadAccess } from './access.js';
import { ACCESS, SAVES_NOTHING, type Access, type AuthedRequest, type Ctx } from './context.js';
import { SessionService } from './sessions.js';

/** Which company platform support has open. */
const SUPPORT = 'support';
const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

@Injectable()
export class AccessGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly db: Db, private readonly sessions: SessionService, private readonly limiter: RateLimiter, private readonly inside: Inside) {}

  async canActivate(c: ExecutionContext) {
    const req = c.switchToHttp().getRequest<AuthedRequest>();
    const res = c.switchToHttp().getResponse<Response>();
    const access = this.reflector.getAllAndOverride<Access | undefined>(ACCESS, [c.getHandler(), c.getClass()]);
    if (!access) throw new ForbiddenException('This route has no access rule');
    const ai = this.inside.find(req);
    if (ai) {
      // The AI works with the rights of the person it helps, on business records only: no sign-in, platform or other AI routes.
      if ((access.kind !== 'perm' && access.kind !== 'member') || req.path.startsWith('/api/v1/ai/')) throw new ForbiddenException('Not for the AI');
      req.identity = req.ctx = ai;
      return this.allowed(ai, access);
    }

    const unsafe = UNSAFE.has(req.method);
    const ip = req.ip ?? 'unknown';
    if (access.kind === 'machine') { await this.limiter.hit('machine', 6000, 60); return true; }
    // One address can be a whole office, so it gets plenty. Whoever is not signed in gets far less.
    await this.limiter.hit(`ip:${ip}`, 3000, 60);
    const stranger = () => this.limiter.hit(`stranger:${ip}`, 300, 60);
    if (unsafe) this.checkOrigin(req);
    if (access.kind === 'public') { await stranger(); return true; }

    const token = this.sessions.tokenFrom(req);
    const found = token ? await this.sessions.find(token, ip) : null;
    if (!found) { await stranger(); throw new UnauthorizedException('Please sign in'); }
    const { identity, companyId, companyActive } = found;
    req.identity = identity;

    // Reads and writes are counted apart, so a busy screen cannot use up the right to save.
    const write = unsafe && !this.reflector.get<boolean | undefined>(SAVES_NOTHING, c.getHandler());
    const quota = await this.limiter.hit(`user:${identity.userId}:${write ? 'w' : 'r'}`, write ? 60 : 300, 60);
    res.setHeader('X-RateLimit-Remaining', quota.remaining);

    // A platform admin who opened a company that allowed it. The cookie only names the company; the permission is looked up every time.
    const supportFor = identity.isPlatformAdmin ? String(req.headers['x-support-company'] ?? (req.cookies as Record<string, unknown> | undefined)?.[SUPPORT] ?? '') : '';
    if (access.kind === 'signed-in') {
      if (supportFor && (await this.supportAllowed(supportFor, req.method))) req.ctx = await this.db.tenant(supportFor, (tx) => loadAccess(tx, identity, supportFor, true));
      if (companyId && companyActive) req.ctx = await this.db.tenant(companyId, (tx) => loadAccess(tx, identity, companyId));
      return true;
    }
    if (identity.mustChangePassword) throw new ForbiddenException({ message: 'Change your password first', code: 'PASSWORD_CHANGE_REQUIRED' });
    if (access.kind === 'platform') {
      // A company user learns nothing about the platform area, not even that it exists.
      if (!identity.isPlatformAdmin) throw new NotFoundException();
      return true;
    }

    const target = supportFor || companyId;
    if (!target || (identity.isPlatformAdmin && !(await this.supportAllowed(target, req.method)))) throw new ForbiddenException(supportFor && unsafe ? 'Support can only look, not change anything' : 'No access to this company');
    if (!supportFor && !companyActive) throw new ForbiddenException({ message: 'This company account is suspended', code: 'COMPANY_SUSPENDED' });

    const ctx = await this.db.tenant(target, async (tx) => {
      const c = await loadAccess(tx, identity, target, !!supportFor);
      if (c.support) await this.recordSupport(tx, c);
      return c;
    });
    req.ctx = ctx;
    return this.allowed(ctx, access);
  }

  private allowed(ctx: Ctx, access: Access) {
    if (access.kind !== 'perm') return true;
    if (!ctx.modules.has(access.module)) {
      throw new NotFoundException({ message: `${MODULE_BY_KEY.get(access.module)?.name ?? 'This page'} is switched off`, code: 'MODULE_OFF' });
    }
    if (!ctx.permissions.has(perm(access.module, access.action)) && !access.or?.some((p) => ctx.permissions.has(p) && ctx.modules.has(p.split(':')[0]!))) throw new ForbiddenException('You do not have permission to do this');
    return true;
  }

  /** The company can see in its own audit log when support looked at its data (one entry an hour). */
  private async recordSupport(tx: Tx, ctx: Ctx) {
    const recent = await tx.audit_logs.findFirst({ where: { action: 'support_view', user_id: ctx.userId, created_at: { gt: new Date(Date.now() - 3_600_000) } }, select: { id: true } });
    if (!recent) await audit(tx, ctx, 'support_view', 'company', ctx.companyId, `Platform support (${ctx.userName}) viewed this company`);
  }

  private async supportAllowed(companyId: string, method: string) {
    if (method !== 'GET' || !/^[0-9a-f-]{36}$/i.test(companyId)) return false;
    return this.db.platform(async (tx) => !!(await tx.support_access.findFirst({ where: { company_id: companyId, revoked_at: null, expires_at: { gt: new Date() } } })));
  }

  /** Cookies travel on cross-site requests, so a write must come from our own site or carry a bearer token. */
  private checkOrigin(req: AuthedRequest) {
    if (req.headers.authorization?.startsWith('Bearer ')) return;
    const origin = req.headers.origin;
    if (origin ? origin !== config.webOrigin : req.headers['x-requested-with'] !== 'webbea') throw new ForbiddenException('Request blocked: unknown origin');
  }
}
