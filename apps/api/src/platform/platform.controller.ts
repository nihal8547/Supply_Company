import { Body, ConflictException, Controller, Delete, Get, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { PlatformAdmin, Who, type Identity } from '../auth/context.js';
import { hashPassword, temporaryPassword } from '../auth/passwords.js';
import { columns, Id, optionalText, page, sorted, text, Zod } from '../common/http.js';
import { Db, Prisma, type Tx } from '../db.js';
import { MODULE_BY_KEY, MODULES, SECTORS } from '../modules.registry.js';
import { noted } from './log.js';
import { provisionCompany } from './provision.js';

export const GCC = ['QAR', 'SAR', 'AED', 'KWD', 'BHD', 'OMR'] as const;
const sector = z.string().refine((s) => s in SECTORS, 'Unknown sector');
const createCompany = z.strictObject({
  name: text(150), sector: sector.default('general'), currency: z.enum(GCC).default('QAR'), plan_id: z.uuid(),
  owner_name: text(120), owner_email: z.email().max(200).toLowerCase(), ends_on: z.iso.date().nullish(),
});
const updateCompany = z.strictObject({ name: text(150).optional(), status: z.enum(['active', 'suspended']).optional(), plan_id: z.uuid().optional(), /** The last paid day. Nothing stops by itself after it. */ ends_on: z.iso.date().nullish() });
const listCompanies = page.extend({ status: z.enum(['active', 'suspended']).optional(), plan_id: z.uuid().optional(), ends: z.enum(['soon', 'over']).optional() });
const DAY = 86_400_000;
export const dateOnly = (add = 0) => new Date(new Date(Date.now() + add * DAY).toISOString().slice(0, 10));
/** Paid until a day that is near, or over. */
export const ending = (kind: 'soon' | 'over') => ({ subscriptions: { ends_on: kind === 'over' ? { lt: dateOnly() } : { gte: dateOnly(), lte: dateOnly(30) } } });
const plan = z.strictObject({
  name: text(80), module_keys: z.array(z.string().refine((k) => MODULE_BY_KEY.has(k), 'Unknown module')).max(100),
  max_users: z.int().min(1).max(10_000), max_whatsapp_numbers: z.int().min(0).max(100), monthly_ai_budget: z.number().min(0).max(1_000_000), is_active: z.boolean(),
});
const branding = z.strictObject({
  product_name: text(60), primary_color: z.string().regex(/^#[0-9a-f]{6}$/i, 'Use a colour like #0f766e'),
  logo_url: z.url({ protocol: /^https$/ }).max(500).nullish(), support_email: optionalText(200),
});

@PlatformAdmin()
@Controller('platform')
export class PlatformController {
  constructor(private readonly db: Db) {}

  @Get('options')
  options() {
    return { sectors: Object.entries(SECTORS).map(([key, s]) => ({ key, name: s.name })), currencies: GCC, modules: MODULES.filter((m) => !m.core).map((m) => ({ key: m.key, name: m.name, group: m.group })) };
  }

  @Get('companies')
  companies(@Query(new Zod(listCompanies)) q: z.infer<typeof listCompanies>) {
    const has = (o: object) => ({ users: { some: { is_owner: true, ...o } } });
    const like = { contains: q.q, mode: 'insensitive' as const };
    const where: Prisma.companiesWhereInput = { status: q.status, AND: [q.q ? { OR: [{ name: like }, has({ name: like }), has({ email: like })] } : {}, q.plan_id ? { subscriptions: { plan_id: q.plan_id } } : {}, q.ends ? ending(q.ends) : {}] };
    return this.db.platform(async (tx) => {
      const rows = await tx.companies.findMany({
        where, skip: (q.page - 1) * q.size, take: q.size,
        orderBy: sorted<Prisma.companiesOrderByWithRelationInput>(q.sort, { ...columns('name', 'status', 'created_at'), plan: (d) => ({ subscriptions: { plans: { name: d } } }), ends_on: (d) => ({ subscriptions: { ends_on: d } }), users: (d) => ({ users: { _count: d } }) }, [{ created_at: 'desc' }]) as Prisma.companiesOrderByWithRelationInput[],
        select: {
          id: true, name: true, sector: true, status: true, created_at: true,
          subscriptions: { select: { ends_on: true, plans: { select: { id: true, name: true, max_users: true } } } },
          users: { where: { is_owner: true }, select: { name: true, email: true, last_login_at: true } },
          support_access: { where: { revoked_at: null, expires_at: { gt: new Date() } }, select: { expires_at: true, reason: true }, orderBy: { expires_at: 'desc' }, take: 1 },
          _count: { select: { users: { where: { deleted_at: null, status: 'active' } } } },
        },
      });
      return {
        total: await tx.companies.count({ where }),
        rows: rows.map(({ subscriptions, users, support_access, _count, ...c }) => ({ ...c, plan: subscriptions?.plans ?? null, ends_on: subscriptions?.ends_on ?? null, owner: users[0] ?? null, support: support_access[0] ?? null, user_count: _count.users })),
      };
    });
  }

  @Post('companies')
  async create(@Who() who: Identity, @Body(new Zod(createCompany)) b: z.infer<typeof createCompany>) {
    const temporary_password = temporaryPassword();
    const password_hash = await hashPassword(temporary_password);
    const id = await this.db.platform(async (tx) => {
      await this.plan(tx, b.plan_id);
      if (await tx.users.findFirst({ where: { email: { equals: b.owner_email, mode: 'insensitive' } } })) throw new ConflictException('This email already has an account');
      const company = await tx.companies.create({ data: { name: b.name, sector: b.sector } });
      await this.db.enterCompany(tx, company.id);
      await provisionCompany(tx, company, b.currency, b.plan_id);
      if (b.ends_on) await tx.subscriptions.update({ where: { company_id: company.id }, data: { ends_on: new Date(b.ends_on) } });
      await tx.users.create({ data: { company_id: company.id, name: b.owner_name, email: b.owner_email, password_hash, is_owner: true, must_change_password: true } });
      await noted(tx, who, 'create', company, `Created ${company.name} for ${b.owner_email}`);
      return company.id;
    });
    return { id, owner_email: b.owner_email, temporary_password };
  }

  @Patch('companies/:id')
  update(@Who() who: Identity, @Param('id', Id) id: string, @Body(new Zod(updateCompany)) { plan_id, ends_on, ...data }: z.infer<typeof updateCompany>) {
    return this.db.platform(async (tx) => {
      const before = await tx.companies.findUnique({ where: { id }, include: { subscriptions: { include: { plans: true } } } });
      if (!before) throw new NotFoundException();
      const did: string[] = [];
      if (plan_id && plan_id !== before.subscriptions?.plan_id) did.push(`plan ${before.subscriptions?.plans.name} to ${(await this.plan(tx, plan_id)).name}`);
      if (ends_on !== undefined && ends_on !== (before.subscriptions?.ends_on?.toISOString().slice(0, 10) ?? null)) did.push(ends_on ? `paid until ${ends_on}` : 'no end date');
      if (data.name && data.name !== before.name) did.push(`name to ${data.name}`);
      if (data.status && data.status !== before.status) did.push(data.status === 'active' ? 'activated' : 'suspended');
      if (!did.length) return { ok: true };
      await tx.subscriptions.update({ where: { company_id: id }, data: { plan_id, ends_on: ends_on && new Date(ends_on) } });
      await tx.companies.update({ where: { id }, data: { ...data, updated_at: new Date() } });
      await this.db.enterCompany(tx, id);
      await noted(tx, who, data.status && data.status !== before.status ? data.status : 'update', { id, name: before.name }, `${before.name}: ${did.join(', ')}`, true);
      return { ok: true };
    });
  }

  private async plan(tx: Tx, id: string) {
    const p = await tx.plans.findUnique({ where: { id } });
    if (!p?.is_active) throw new NotFoundException('This plan is not available');
    return p;
  }

  @Get('plans')
  plans() {
    return this.db.platform((tx) => tx.plans.findMany({ orderBy: { created_at: 'asc' }, include: { _count: { select: { subscriptions: true } } } }));
  }
  @Post('plans')
  createPlan(@Who() who: Identity, @Body(new Zod(plan)) data: z.infer<typeof plan>) {
    return this.db.platform(async (tx) => { const p = await tx.plans.create({ data }); await noted(tx, who, 'create', null, `Added the plan ${p.name}`); return p; });
  }
  @Patch('plans/:id')
  updatePlan(@Who() who: Identity, @Param('id', Id) id: string, @Body(new Zod(plan.partial())) data: Partial<z.infer<typeof plan>>) {
    return this.db.platform(async (tx) => { const p = await tx.plans.update({ where: { id }, data: { ...data, updated_at: new Date() } }); await noted(tx, who, 'update', null, `Changed the plan ${p.name}`); return p; });
  }
  @Delete('plans/:id')
  removePlan(@Who() who: Identity, @Param('id', Id) id: string) {
    return this.db.platform(async (tx) => {
      const p = await tx.plans.findUnique({ where: { id }, include: { _count: { select: { subscriptions: true } } } });
      if (!p) throw new NotFoundException();
      if (p._count.subscriptions) throw new ConflictException('Companies use this plan. Move them to another plan first, or stop offering it.');
      if ((await tx.plans.count({ where: { is_active: true, id: { not: id } } })) === 0) throw new ConflictException('Keep at least one plan that can be chosen');
      await tx.plans.delete({ where: { id } });
      await noted(tx, who, 'delete', null, `Deleted the plan ${p.name}`);
      return { ok: true };
    });
  }

  @Get('usage')
  usage() {
    const from = new Date();
    from.setUTCDate(1);
    from.setUTCHours(0, 0, 0, 0);
    return this.db.platform(async (tx) => {
      const rows = await tx.usage_records.groupBy({ by: ['company_id', 'metric'], where: { usage_date: { gte: from } }, _sum: { quantity: true, cost: true } });
      const names = await tx.companies.findMany({ select: { id: true, name: true } });
      const name = new Map(names.map((c) => [c.id, c.name]));
      return rows.map((r) => ({ company_id: r.company_id, company: name.get(r.company_id), metric: r.metric, quantity: r._sum.quantity, cost: r._sum.cost }));
    });
  }

  @Get('branding')
  branding() {
    return this.db.platform((tx) => tx.platform_settings.findUnique({ where: { id: 1 } }));
  }
  @Patch('branding')
  setBranding(@Who() who: Identity, @Body(new Zod(branding)) data: z.infer<typeof branding>) {
    return this.db.platform(async (tx) => { const s = await tx.platform_settings.update({ where: { id: 1 }, data: { ...data, updated_at: new Date() } }); await noted(tx, who, 'update', null, 'Changed the branding'); return s; });
  }
}
