import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, Patch, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { audit } from '../common/audit.js';
import { Id, text, Zod } from '../common/http.js';
import { RateLimiter } from '../common/rate-limit.js';
import { Db } from '../db.js';
import { GROUPS, LINKS, MODULES, perm } from '../modules.registry.js';
import { Public, SignedIn, Who, type AuthedRequest, type Ctx, type Identity } from './context.js';
import { hashPassword, newPassword, verifyPassword } from './passwords.js';
import { COOKIE, cookieOptions, SessionService } from './sessions.js';

const login = z.strictObject({ email: z.email().max(200), password: z.string().min(1).max(128), token: z.boolean().default(false) });
const change = z.strictObject({ current: z.string().min(1).max(128), password: newPassword });
const profile = z.strictObject({ name: text(120).optional(), language: z.enum(['en', 'ar']).optional() });

const MAX_FAILURES = 5;
const LOCK_MINUTES = 15;

@Controller('auth')
export class AuthController {
  constructor(private readonly db: Db, private readonly sessions: SessionService, private readonly limiter: RateLimiter) {}

  @Public() @Post('login') @HttpCode(200)
  async login(@Body(new Zod(login)) body: z.infer<typeof login>, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const ip = req.ip ?? 'unknown';
    const email = body.email.toLowerCase();
    await this.limiter.hit(`login:ip:${ip}`, 100, 300);
    await this.limiter.hit(`login:email:${createHash('sha256').update(email).digest('hex')}`, 10, 300);

    const user = await this.db.platform((tx) => tx.users.findFirst({ where: { email: { equals: email, mode: 'insensitive' }, deleted_at: null }, include: { companies: true } }));
    const ok = await verifyPassword(user?.password_hash, body.password);
    const locked = !!user?.locked_until && user.locked_until > new Date();
    // One message for every failure: it must not reveal which emails have accounts.
    if (!user || !ok || locked || user.status !== 'active') {
      if (user && !ok && !locked) await this.recordFailure(user);
      throw new UnauthorizedException('Wrong email or password. After several wrong tries the account is locked for 15 minutes.');
    }
    if (user.companies && user.companies.status !== 'active') throw new ForbiddenException({ message: 'This company account is suspended', code: 'COMPANY_SUSPENDED' });

    await this.db.platform((tx) => tx.users.update({ where: { id: user.id }, data: { failed_logins: 0, locked_until: null, last_login_at: new Date() } }));
    const token = await this.sessions.create(user, ip, String(req.headers['user-agent'] ?? ''));
    if (user.company_id) {
      const who = { companyId: user.company_id, userId: user.id, userName: user.name, ip };
      await this.db.tenant(user.company_id, (tx) => audit(tx, who, 'login', 'user', user.id, `${user.name} signed in`));
    }
    else await this.db.platform((tx) => tx.platform_logs.create({ data: { user_id: user.id, user_name: user.name, action: 'login', summary: `${user.name} signed in`, ip } }));
    if (body.token) return { token }; // mobile apps
    res.cookie(COOKIE, token, cookieOptions);
    return { ok: true };
  }

  private async recordFailure(user: { id: string; name: string; company_id: string | null }) {
    const after = await this.db.platform((tx) => tx.users.update({ where: { id: user.id }, data: { failed_logins: { increment: 1 } } }));
    if (after.failed_logins < MAX_FAILURES) return;
    await this.db.platform((tx) => tx.users.update({ where: { id: user.id }, data: { failed_logins: 0, locked_until: new Date(Date.now() + LOCK_MINUTES * 60_000) } }));
    if (user.company_id) {
      const who = { companyId: user.company_id, userId: user.id, userName: user.name, ip: '' };
      await this.db.tenant(user.company_id, (tx) => audit(tx, who, 'locked', 'user', user.id, `${user.name} was locked after ${MAX_FAILURES} wrong passwords`));
    }
  }

  @SignedIn() @Post('logout') @HttpCode(200)
  async logout(@Who() who: Identity, @Res({ passthrough: true }) res: Response) {
    await this.sessions.revoke({ id: who.sessionId });
    res.clearCookie(COOKIE, { ...cookieOptions, maxAge: undefined });
    return { ok: true };
  }

  @SignedIn() @Post('password') @HttpCode(200)
  async password(@Who() who: Identity, @Body(new Zod(change)) body: z.infer<typeof change>) {
    await this.limiter.hit(`password:${who.userId}`, 5, 300);
    const user = await this.db.platform((tx) => tx.users.findUniqueOrThrow({ where: { id: who.userId } }));
    if (!(await verifyPassword(user.password_hash, body.current))) throw new ForbiddenException('The current password is wrong');
    if (body.current === body.password) throw new ForbiddenException('Choose a different password');
    const password_hash = await hashPassword(body.password);
    await this.db.platform((tx) => tx.users.update({ where: { id: who.userId }, data: { password_hash, must_change_password: false } }));
    await this.sessions.revoke({ user_id: who.userId, not: who.sessionId });
    return { ok: true };
  }

  @SignedIn() @Patch('profile')
  async profile(@Who() who: Identity, @Body(new Zod(profile)) body: z.infer<typeof profile>) {
    await this.db.platform((tx) => tx.users.update({ where: { id: who.userId }, data: body }));
    return { ok: true };
  }

  @SignedIn() @Get('sessions')
  async list(@Who() who: Identity) {
    const rows = await this.db.platform((tx) =>
      tx.sessions.findMany({ where: { user_id: who.userId }, orderBy: { created_at: 'desc' }, take: 20, select: { id: true, ip: true, user_agent: true, created_at: true, last_seen_at: true, revoked_at: true, expires_at: true } }),
    );
    return rows.map((r) => ({ ...r, current: r.id === who.sessionId }));
  }

  @SignedIn() @Delete('sessions/:id')
  async end(@Who() who: Identity, @Param('id', Id) id: string) {
    await this.sessions.revoke({ id, user_id: who.userId });
    return { ok: true };
  }

  /** Everything the web and mobile apps need to draw themselves. They make no access decisions of their own. */
  @SignedIn() @Get('me')
  async me(@Who() who: Identity, @Req() req: AuthedRequest) {
    const ctx = req.ctx;
    const branding = await this.db.platform((tx) => tx.platform_settings.findUniqueOrThrow({ where: { id: 1 } }));
    const user = { id: who.userId, name: who.userName, email: who.email, language: who.language, is_platform_admin: who.isPlatformAdmin, is_owner: ctx?.isOwner ?? false, must_change_password: who.mustChangePassword };
    const base = { user, branding: { product_name: branding.product_name, logo_url: branding.logo_url, primary_color: branding.primary_color, support_email: branding.support_email }, support: ctx?.support ?? false };
    if (!ctx || who.mustChangePassword) return { ...base, company: null, sidebar: [], pages: [], modules: [], permissions: [], links: {} };
    const company = await this.db.tenant(ctx.companyId, async (tx) => {
      const c = await tx.companies.findUniqueOrThrow({ where: { id: ctx.companyId } });
      const s = await tx.company_settings.findFirstOrThrow({ include: { currencies: true } });
      // Only the owner is told that the paid time ends.
      const ends = ctx.isOwner ? (await tx.subscriptions.findFirst({ select: { ends_on: true } }))?.ends_on : null;
      return { id: c.id, name: c.name, logo_url: c.logo_url, timezone: s.timezone, paper_size: s.paper_size, currency: s.currencies, plan_ends_on: ends && ends.getTime() < Date.now() + 14 * 86_400_000 ? ends : null };
    });
    return { ...base, company, ...navigation(ctx), can_see_cost: ctx.canSeeCost, approve_limit: ctx.approveLimit };
  }
}

export function navigation(ctx: Ctx) {
  const visible = MODULES.map((x, i) => ({ x, sort: ctx.moduleSort.get(x.key) ?? i }))
    .filter(({ x }) => ctx.permissions.has(perm(x.key, 'view')) && ctx.moduleStates.get(x.key) !== 'hidden')
    .sort((a, b) => a.sort - b.sort);
  const links: Record<string, { key: string; label: string; kind: string; module: string }[]> = {};
  for (const l of LINKS) {
    if (ctx.permissions.has(perm(l.page, 'view')) && ctx.permissions.has(perm(...l.needs))) (links[l.page] ??= []).push({ key: l.key, label: l.label, kind: l.kind, module: l.needs[0] });
  }
  return {
    sidebar: GROUPS.map((g) => ({ ...g, items: visible.filter(({ x }) => x.group === g.key).map(({ x }) => ({ key: x.key, name: x.name, path: x.path, phase: x.phase })) })).filter((g) => g.items.length),
    // Includes hidden pages: they leave the sidebar but still open from a direct link.
    pages: MODULES.filter((x) => ctx.permissions.has(perm(x.key, 'view'))).map((x) => ({ key: x.key, name: x.name, path: x.path, phase: x.phase })),
    modules: [...ctx.modules],
    permissions: [...ctx.permissions],
    links,
  };
}
