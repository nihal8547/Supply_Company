import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { PlatformAdmin, Who, type Identity } from '../auth/context.js';
import { hashPassword, temporaryPassword } from '../auth/passwords.js';
import { columns, Id, page, sorted, text, Zod } from '../common/http.js';
import { aiReady } from '../ai/provider.js';
import { aiHeld, aiSetup, spent as spentOnAi } from '../ai/setup.js';
import { Db, Prisma, type Tx } from '../db.js';
import { Gateway } from '../messaging/gateway.js';
import { noted } from './log.js';
import { dateOnly, ending } from './platform.controller.js';

const person = z.strictObject({ name: text(120), email: z.email().max(200).toLowerCase() });
const change = z.strictObject({ name: text(120).optional(), status: z.enum(['active', 'blocked']).optional() });
const activity = page.extend({ from: z.iso.date().optional(), to: z.iso.date().optional() });
const monthStart = (back = 0) => { const d = dateOnly(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1)); };
const month = (d: Date) => d.toISOString().slice(0, 7);

@PlatformAdmin()
@Controller('platform')
export class PlatformAdminController {
  constructor(private readonly db: Db, private readonly gateway: Gateway) {}

  /** How the platform does, without a look into anyone's business: only companies, sign-ins, plans and AI cost. */
  @Get('dashboard')
  dashboard() {
    return this.db.platform(async (tx) => {
      const [now, start] = [new Date(), monthStart()];
      const live = { status: 'active' };
      const count = (where: Prisma.companiesWhereInput = {}) => tx.companies.count({ where });
      const seen = (days: number) => ({ sessions: { some: { last_seen_at: { gt: new Date(now.getTime() - days * 86_400_000) } } } });
      const cost = async (gte: Date, lt?: Date) => (await tx.usage_records.aggregate({ where: { usage_date: { gte, lt } }, _sum: { cost: true } }))._sum.cost ?? new Prisma.Decimal(0);
      const brief = { id: true, name: true, status: true, subscriptions: { select: { ends_on: true, plans: { select: { name: true } } } } } as const;
      const paid = await tx.companies.findMany({ where: { ...live, OR: [ending('over'), ending('soon')] }, orderBy: { subscriptions: { ends_on: 'asc' } }, take: 8, select: brief });
      const quiet = await tx.companies.findMany({ where: { ...live, created_at: { lt: new Date(now.getTime() - 14 * 86_400_000) }, NOT: seen(14) }, orderBy: { created_at: 'asc' }, take: 8, select: { id: true, name: true, sessions: { select: { last_seen_at: true }, orderBy: { last_seen_at: 'desc' }, take: 1 } } });
      const full = await tx.$queryRaw<{ id: string; name: string; users: number; max_users: number }[]>`
        SELECT c.id, c.name, count(u.id)::int AS users, p.max_users FROM companies c JOIN subscriptions s ON s.company_id = c.id JOIN plans p ON p.id = s.plan_id
        JOIN users u ON u.company_id = c.id AND u.status = 'active' AND u.deleted_at IS NULL WHERE c.status = 'active' GROUP BY c.id, c.name, p.max_users HAVING count(u.id) >= p.max_users ORDER BY c.name LIMIT 8`;
      const added = await tx.$queryRaw<{ month: string; n: number }[]>`SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS month, count(*)::int AS n FROM companies WHERE created_at >= ${monthStart(5)} GROUP BY 1`;
      const plans = await tx.plans.findMany({ orderBy: { created_at: 'asc' }, select: { id: true, name: true, _count: { select: { subscriptions: { where: { companies: live } } } } } });
      const [spent, before] = [await cost(start), await cost(monthStart(1), start)];
      const near = await spentOnAi(tx);
      const top = await tx.usage_records.groupBy({ by: ['company_id'], where: { usage_date: { gte: start } }, _sum: { cost: true }, orderBy: { _sum: { cost: 'desc' } }, take: 5 });
      const names = new Map((await tx.companies.findMany({ where: { id: { in: top.map((t) => t.company_id) } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
      return {
        companies: { active: await count(live), suspended: await count({ status: 'suspended' }), new: await count({ created_at: { gte: start } }), in_use: await count({ ...live, ...seen(7) }) },
        users: await tx.users.count({ where: { company_id: { not: null }, status: 'active', deleted_at: null, companies: live } }),
        months: Array.from({ length: 6 }, (_, i) => { const m = month(monthStart(5 - i)); return { month: m, added: added.find((a) => a.month === m)?.n ?? 0 }; }),
        plans: plans.map(({ _count, ...p }) => ({ ...p, companies: _count.subscriptions })),
        ai: { month: spent, last_month: before, top: top.filter((t) => t._sum.cost?.gt(0)).map((t) => ({ id: t.company_id, name: names.get(t.company_id), cost: t._sum.cost })) },
        paid: paid.map(({ subscriptions: s, ...c }) => ({ ...c, plan: s?.plans.name, ends_on: s?.ends_on })), quiet: quiet.map(({ sessions, ...c }) => ({ ...c, last_seen_at: sessions[0]?.last_seen_at ?? null })), full,
        // What is not connected yet, so that nobody finds out from a customer.
        services: { messages: this.gateway.ready, ai: aiReady(), /** Held for now, with the reason. */ ai_held: aiHeld() ? (aiSetup().over ? 'limit' : 'problem') : null, ai_near: !aiHeld() && (near.day >= 0.8 * aiSetup().limits.day || near.month >= 0.8 * aiSetup().limits.month) }, recent: await tx.platform_logs.findMany({ orderBy: { created_at: 'desc' }, take: 6, select: { id: true, summary: true, user_name: true, created_at: true } }),
      };
    });
  }

  @Get('companies/:id')
  company(@Param('id', Id) id: string) {
    return this.db.platform(async (tx) => {
      const c = await tx.companies.findUnique({ where: { id }, select: {
        id: true, name: true, name_ar: true, sector: true, status: true, email: true, phone: true, cr_number: true, created_at: true, updated_at: true,
        subscriptions: { select: { starts_on: true, ends_on: true, plans: true } },
        support_access: { where: { revoked_at: null, expires_at: { gt: new Date() } }, select: { expires_at: true, reason: true }, orderBy: { expires_at: 'desc' }, take: 1 },
        users: { where: { deleted_at: null }, orderBy: [{ is_owner: 'desc' }, { name: 'asc' }], select: { id: true, name: true, email: true, is_owner: true, status: true, last_login_at: true, locked_until: true, must_change_password: true } },
      } });
      if (!c) throw new NotFoundException();
      const usage = await tx.$queryRaw<{ month: string; tokens: Prisma.Decimal; cost: Prisma.Decimal }[]>`SELECT to_char(usage_date, 'YYYY-MM') AS month, sum(quantity) AS tokens, sum(cost) AS cost FROM usage_records WHERE company_id = ${id}::uuid AND metric = 'ai' AND usage_date >= ${monthStart(5)}::date GROUP BY 1 ORDER BY 1 DESC`;
      await this.db.enterCompany(tx, id);
      const currency = (await tx.company_settings.findFirst({ select: { currency: true } }))?.currency ?? null;
      const { subscriptions: s, support_access, ...rest } = c;
      const now = new Date();
      return {
        ...rest, users: c.users.map(({ locked_until, ...u }) => ({ ...u, locked: !!locked_until && locked_until > now })), currency, plan: s?.plans ?? null, starts_on: s?.starts_on ?? null, ends_on: s?.ends_on ?? null, support: support_access[0] ?? null, usage,
        used: { users: c.users.filter((u) => u.status === 'active').length, whatsapp_numbers: await tx.whatsapp_numbers.count({ where: { deleted_at: null } }), ai: usage.find((u) => u.month === month(monthStart()))?.cost ?? 0, messages: await tx.message_queue.count({ where: { sent_at: { gte: monthStart() } } }) },
      };
    });
  }

  private async owner(tx: Tx, id: string) {
    const u = await tx.users.findFirst({ where: { company_id: id, is_owner: true, deleted_at: null }, include: { companies: { select: { id: true, name: true } } } });
    if (!u) throw new NotFoundException('This company has no owner');
    return { u, company: u.companies! };
  }
  /** For an email that was typed wrongly, or an owner who hands the company over. */
  @Patch('companies/:id/owner')
  changeOwner(@Who() who: Identity, @Param('id', Id) id: string, @Body(new Zod(person)) b: z.infer<typeof person>) {
    return this.db.platform(async (tx) => {
      const { u, company } = await this.owner(tx, id);
      await this.free(tx, b.email, u.id);
      const moved = b.email !== u.email.toLowerCase();
      await tx.users.update({ where: { id: u.id }, data: { ...b, updated_at: new Date() } });
      // Whoever had the old address keeps nothing: open sessions and links in old emails end.
      if (moved) { await this.signOut(tx, u.id); await tx.password_resets.deleteMany({ where: { user_id: u.id } }); }
      await this.db.enterCompany(tx, id);
      await noted(tx, who, 'owner', company, `${company.name}: owner ${u.name} (${u.email}) is now ${b.name} (${b.email})`, true);
      return { ok: true };
    });
  }
  @Post('companies/:id/reset-owner')
  async resetOwner(@Who() who: Identity, @Param('id', Id) id: string) {
    const temporary_password = temporaryPassword();
    const password_hash = await hashPassword(temporary_password);
    const email = await this.db.platform(async (tx) => {
      const { u, company } = await this.owner(tx, id);
      await this.renew(tx, u.id, password_hash);
      await this.db.enterCompany(tx, id);
      await noted(tx, who, 'reset_password', company, `${company.name}: new temporary password for the owner, ${u.name}`, true);
      return u.email;
    });
    return { email, temporary_password };
  }

  @Get('admins')
  admins(@Who() who: Identity) {
    return this.db.platform(async (tx) => (await tx.users.findMany({ where: { is_platform_admin: true, deleted_at: null }, orderBy: { created_at: 'asc' }, select: { id: true, name: true, email: true, status: true, last_login_at: true, created_at: true } })).map((u) => ({ ...u, you: u.id === who.userId })));
  }
  @Post('admins')
  async addAdmin(@Who() who: Identity, @Body(new Zod(person)) b: z.infer<typeof person>) {
    const temporary_password = temporaryPassword();
    const password_hash = await hashPassword(temporary_password);
    const id = await this.db.platform(async (tx) => {
      await this.free(tx, b.email);
      const u = await tx.users.create({ data: { ...b, password_hash, is_platform_admin: true, must_change_password: true } });
      await noted(tx, who, 'create', null, `Added ${b.name} (${b.email}) as a platform admin`);
      return u.id;
    });
    return { id, email: b.email, temporary_password };
  }
  @Patch('admins/:id')
  changeAdmin(@Who() who: Identity, @Param('id', Id) id: string, @Body(new Zod(change)) b: z.infer<typeof change>) {
    // Nobody can shut out themselves, so one admin always stays.
    if (id === who.userId && b.status === 'blocked') throw new BadRequestException('You cannot block yourself');
    return this.db.platform(async (tx) => {
      const u = await this.admin(tx, id);
      // Two admins who block each other at the same moment: the one who comes second is blocked already.
      await tx.$queryRaw`SELECT 1 FROM users WHERE is_platform_admin ORDER BY id FOR UPDATE`;
      if (!(await tx.users.count({ where: { id: who.userId, status: 'active' } }))) throw new ConflictException('Your own account was blocked');
      await tx.users.update({ where: { id }, data: { ...b, updated_at: new Date() } });
      if (b.status === 'blocked') await this.signOut(tx, id);
      await noted(tx, who, b.status ?? 'update', null, b.status && b.status !== u.status ? `${b.status === 'blocked' ? 'Blocked' : 'Unblocked'} the platform admin ${u.name}` : `Changed the platform admin ${u.name}`);
      return { ok: true };
    });
  }
  @Post('admins/:id/reset-password')
  async resetAdmin(@Who() who: Identity, @Param('id', Id) id: string) {
    if (id === who.userId) throw new BadRequestException('Use “Change password” for your own account');
    const temporary_password = temporaryPassword();
    const password_hash = await hashPassword(temporary_password);
    const email = await this.db.platform(async (tx) => {
      const u = await this.admin(tx, id);
      await this.renew(tx, id, password_hash);
      await noted(tx, who, 'reset_password', null, `New temporary password for the platform admin ${u.name}`);
      return u.email;
    });
    return { email, temporary_password };
  }

  @Get('activity')
  activity(@Query(new Zod(activity)) q: z.infer<typeof activity>) {
    const like = { contains: q.q, mode: 'insensitive' as const };
    const where: Prisma.platform_logsWhereInput = { ...(q.q && { OR: [{ summary: like }, { user_name: like }] }), created_at: { gte: q.from && new Date(q.from), lt: q.to && new Date(Date.parse(q.to) + 86_400_000) } };
    return this.db.platform(async (tx) => ({
      total: await tx.platform_logs.count({ where }),
      rows: await tx.platform_logs.findMany({ where, orderBy: sorted(q.sort, columns('created_at', 'user_name', 'subject'), [{ created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size, select: { id: true, user_name: true, summary: true, ip: true, created_at: true } }),
    }));
  }

  private async admin(tx: Tx, id: string) {
    const u = await tx.users.findFirst({ where: { id, is_platform_admin: true, deleted_at: null } });
    if (!u) throw new NotFoundException();
    return u;
  }
  private async free(tx: Tx, email: string, but?: string) {
    if (await tx.users.findFirst({ where: { email: { equals: email, mode: 'insensitive' }, id: but ? { not: but } : undefined } })) throw new ConflictException('This email already has an account');
  }
  private signOut = (tx: Tx, user_id: string) => tx.sessions.updateMany({ where: { user_id, revoked_at: null }, data: { revoked_at: new Date() } });
  private async renew(tx: Tx, id: string, password_hash: string) {
    await tx.users.update({ where: { id }, data: { password_hash, must_change_password: true, failed_logins: 0, locked_until: null } });
    await tx.password_resets.deleteMany({ where: { user_id: id } });
    await this.signOut(tx, id);
  }
}
