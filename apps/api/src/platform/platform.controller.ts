import { Body, ConflictException, Controller, Get, NotFoundException, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { PlatformAdmin } from '../auth/context.js';
import { hashPassword, temporaryPassword } from '../auth/passwords.js';
import { Id, optionalText, page, text, Zod } from '../common/http.js';
import { Db, type Tx } from '../db.js';
import { MODULE_BY_KEY, MODULES, SECTORS } from '../modules.registry.js';
import { provisionCompany } from './provision.js';

export const GCC = ['QAR', 'SAR', 'AED', 'KWD', 'BHD', 'OMR'] as const;
const sector = z.string().refine((s) => s in SECTORS, 'Unknown sector');
const createCompany = z.strictObject({
  name: text(150), sector: sector.default('general'), currency: z.enum(GCC).default('QAR'), plan_id: z.uuid(),
  owner_name: text(120), owner_email: z.email().max(200).toLowerCase(),
});
const updateCompany = z.strictObject({ name: text(150).optional(), status: z.enum(['active', 'suspended']).optional(), plan_id: z.uuid().optional() });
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
  companies(@Query(new Zod(page)) q: z.infer<typeof page>) {
    const where = q.q ? { name: { contains: q.q, mode: 'insensitive' as const } } : {};
    return this.db.platform(async (tx) => {
      const rows = await tx.companies.findMany({
        where, orderBy: { created_at: 'desc' }, skip: (q.page - 1) * q.size, take: q.size,
        select: {
          id: true, name: true, sector: true, status: true, created_at: true,
          subscriptions: { select: { plans: { select: { id: true, name: true, max_users: true } } } },
          users: { where: { is_owner: true }, select: { name: true, email: true, last_login_at: true } },
          support_access: { where: { revoked_at: null, expires_at: { gt: new Date() } }, select: { expires_at: true, reason: true }, take: 1 },
          _count: { select: { users: { where: { deleted_at: null } } } },
        },
      });
      return {
        total: await tx.companies.count({ where }),
        rows: rows.map(({ subscriptions, users, support_access, _count, ...c }) => ({ ...c, plan: subscriptions?.plans ?? null, owner: users[0] ?? null, support: support_access[0] ?? null, user_count: _count.users })),
      };
    });
  }

  @Post('companies')
  async create(@Body(new Zod(createCompany)) b: z.infer<typeof createCompany>) {
    const temporary_password = temporaryPassword();
    const password_hash = await hashPassword(temporary_password);
    const id = await this.db.platform(async (tx) => {
      await this.plan(tx, b.plan_id);
      if (await tx.users.findFirst({ where: { email: { equals: b.owner_email, mode: 'insensitive' } } })) throw new ConflictException('This email already has an account');
      const company = await tx.companies.create({ data: { name: b.name, sector: b.sector } });
      await this.db.enterCompany(tx, company.id);
      await provisionCompany(tx, company, b.currency, b.plan_id);
      await tx.users.create({ data: { company_id: company.id, name: b.owner_name, email: b.owner_email, password_hash, is_owner: true, must_change_password: true } });
      return company.id;
    });
    return { id, owner_email: b.owner_email, temporary_password };
  }

  @Patch('companies/:id')
  update(@Param('id', Id) id: string, @Body(new Zod(updateCompany)) { plan_id, ...data }: z.infer<typeof updateCompany>) {
    return this.db.platform(async (tx) => {
      if (!(await tx.companies.findUnique({ where: { id } }))) throw new NotFoundException();
      if (plan_id) {
        await this.plan(tx, plan_id);
        await tx.subscriptions.update({ where: { company_id: id }, data: { plan_id } });
      }
      await tx.companies.update({ where: { id }, data });
      return { ok: true };
    });
  }

  private async plan(tx: Tx, id: string) {
    const p = await tx.plans.findUnique({ where: { id } });
    if (!p?.is_active) throw new NotFoundException('This plan is not available');
  }

  @Get('plans')
  plans() {
    return this.db.platform((tx) => tx.plans.findMany({ orderBy: { created_at: 'asc' }, include: { _count: { select: { subscriptions: true } } } }));
  }
  @Post('plans')
  createPlan(@Body(new Zod(plan)) data: z.infer<typeof plan>) {
    return this.db.platform((tx) => tx.plans.create({ data }));
  }
  @Patch('plans/:id')
  updatePlan(@Param('id', Id) id: string, @Body(new Zod(plan.partial())) data: Partial<z.infer<typeof plan>>) {
    return this.db.platform((tx) => tx.plans.update({ where: { id }, data }));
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
  setBranding(@Body(new Zod(branding)) data: z.infer<typeof branding>) {
    return this.db.platform((tx) => tx.platform_settings.update({ where: { id: 1 }, data: { ...data, updated_at: new Date() } }));
  }
}
