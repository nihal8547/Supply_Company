import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, NotFoundException, Param, Patch, Post, Query, type Type } from '@nestjs/common';
import { z } from 'zod';
import { model } from '../accounts/settle.js';
import { Allow, Me, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { columns, Id, optionalText, page, sorted, Zod } from '../common/http.js';
import { settings } from '../common/links.js';
import { addDays, contains, day, today, visible } from '../common/scope.js';
import { Db, type Tx } from '../db.js';
import { nextDate, type Period } from './repeat.js';

const planInput = z.strictObject({ template_id: z.uuid('Choose what to repeat'), name: optionalText(120), period: z.enum(['day', 'week', 'month', 'year']), every_n: z.int().min(1).max(60).default(1), starts_on: z.iso.date(), ends_on: z.iso.date().nullish(), auto_submit: z.boolean(), is_active: z.boolean().default(true) })
  .refine((p) => !p.ends_on || p.ends_on >= p.starts_on, { message: 'The end must be after the start', path: ['ends_on'] });
type PlanInput = z.infer<typeof planInput>;
const planList = page.extend({ status: z.enum(['active', 'paused', 'problem']).optional() });
const KINDS = {
  invoice: { module: 'recurring_invoices', path: 'recurring-invoices', template: 'template_invoice_id', source: 'invoices', last: 'last_invoice_id', status: 'posted', words: 'invoice' },
  journal: { module: 'recurring_journals', path: 'recurring-journals', template: 'template_journal_id', source: 'journals', last: 'last_journal_id', status: 'posted', words: 'journal' },
} as const;

/** Plans that make an invoice or a journal again and again, from one that exists. */
function planRoutes(kind: keyof typeof KINDS): Type {
  const x = KINDS[kind];
  @Controller(x.path)
  class Routes {
    constructor(readonly db: Db) {}
    private seen = (me: Ctx) => (kind === 'invoice' ? { invoices: { AND: visible(me) } } : {});
    @Allow(x.module, 'view') @Get()
    list(@Me() me: Ctx, @Query(new Zod(planList)) q: z.infer<typeof planList>) {
      return this.db.tenant(me.companyId, async (tx) => {
        const source = kind === 'invoice' ? { OR: [{ number: contains(q.q ?? '') }, { customers: { name: contains(q.q ?? '') } }] } : { OR: [{ number: contains(q.q ?? '') }, { memo: contains(q.q ?? '') }] };
        const where = { AND: [{ deleted_at: null }, this.seen(me), ...(q.q ? [{ OR: [{ name: contains(q.q) }, { [x.source]: source }] }] : [])], ...(q.status === 'active' && { is_active: true }), ...(q.status === 'paused' && { is_active: false }), ...(q.status === 'problem' && { last_error: { not: null } }) };
        const rows = await model(tx, x.module).findMany({ where, orderBy: sorted<object>(q.sort, columns('name', 'next_run_on', 'last_run_on', 'starts_on', 'is_active'), [{ is_active: 'desc' }, { next_run_on: 'asc' }]), skip: (q.page - 1) * q.size, take: q.size, include: this.include });
        return { total: await model(tx, x.module).count({ where }), rows: rows.map((r: any) => this.plain(r)) };
      });
    }
    private include = kind === 'invoice' ? { invoices: { select: { number: true, total: true, currency: true, customers: { select: { name: true } } } } } : { journals: { select: { number: true, memo: true, journal_lines: { select: { debit: true } } } } };
    private plain(r: any) {
      const { [x.source]: t, company_id: _c, ...p } = r;
      return { ...p, template_id: p[x.template], template_number: t.number, ...(kind === 'invoice' ? { party: t.customers.name, amount: t.total, currency: t.currency } : { memo: t.memo, amount: t.journal_lines.reduce((n: number, l: any) => l.debit.plus(n), 0) }), title: p.name ?? (kind === 'invoice' ? t.customers.name : (t.memo ?? t.number)) };
    }
    private async load(tx: Tx, me: Ctx, id: string, lock = false): Promise<any> {
      if (lock) await model(tx, x.module).updateMany({ where: { id }, data: { updated_at: new Date() } });
      const p = await model(tx, x.module).findFirst({ where: { AND: [{ id, deleted_at: null }, this.seen(me)] }, include: this.include });
      if (!p) throw new NotFoundException('Not found');
      return p;
    }
    /** The document that is copied counts for its own day, so one from today is not made a second time today. */
    private since(t: any, now: Date): Date { const own: Date | undefined = t?.[kind === 'invoice' ? 'doc_date' : 'journal_date']; return own && own >= now ? own : addDays(now, -1); }
    /** The next dates while someone fills in the form. */
    @Allow(x.module, 'view') @Get('dates')
    dates(@Me() me: Ctx, @Query(new Zod(z.strictObject({ period: z.enum(['day', 'week', 'month', 'year']), every_n: z.coerce.number().int().min(1).max(60), starts_on: z.iso.date(), template_id: z.uuid().optional() }))) q: { period: Period; every_n: number; starts_on: string; template_id?: string }) {
      return this.db.tenant(me.companyId, async (tx) => {
        const start = day(q.starts_on);
        const t = q.template_id ? await model(tx, x.source).findFirst({ where: { id: q.template_id, ...(kind === 'invoice' && { AND: visible(me) }) } }) : null;
        let after = this.since(t, today((await settings(tx)).timezone));
        return Array.from({ length: 4 }, () => (after = nextDate(start, q.period, q.every_n, after)));
      });
    }
    @Allow(x.module, 'view') @Get(':id')
    one(@Me() me: Ctx, @Param('id', Id) id: string) {
      return this.db.tenant(me.companyId, async (tx) => {
        const p = this.plain(await this.load(tx, me, id));
        const last = p[x.last] ? await model(tx, x.source).findUnique({ where: { id: p[x.last] }, select: { id: true, number: true, status: true } }) : null;
        return { ...p, last_document: last, history: await tx.audit_logs.findMany({ where: { entity_type: x.module, entity_id: id }, orderBy: { created_at: 'desc' }, take: 30, select: { id: true, action: true, summary: true, user_name: true, created_at: true } }) };
      });
    }
    @Allow(x.module, 'create') @Post() create(@Me() me: Ctx, @Body(new Zod(planInput)) b: PlanInput) { return this.save(me, null, b); }
    @Allow(x.module, 'edit') @Patch(':id') edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(planInput)) b: PlanInput) { return this.save(me, id, b); }
    private save(me: Ctx, id: string | null, { template_id, ...b }: PlanInput) {
      return this.db.tenant(me.companyId, async (tx) => {
        const before = id ? await this.load(tx, me, id, true) : null;
        const t = await model(tx, x.source).findFirst({ where: { id: template_id, deleted_at: null, status: { notIn: ['void', 'cancelled'] }, ...(kind === 'invoice' ? { AND: visible(me), is_van_sale: false } : { source_type: 'manual', reverses_id: null }) } });
        if (!t) throw new BadRequestException(`Choose the ${x.words} to repeat`);
        const now = today((await settings(tx)).timezone);
        const made = before?.last_run_on ?? null;
        const from = made && made >= now ? made : before ? addDays(now, -1) : this.since(t, now);
        const next = nextDate(day(b.starts_on), b.period, b.every_n, from);
        if (b.is_active && b.ends_on && next > day(b.ends_on)) throw new ConflictException('With these dates nothing would be made any more');
        const data = { ...b, starts_on: day(b.starts_on), ends_on: b.ends_on ? day(b.ends_on) : null, next_run_on: next, [x.template]: template_id, last_error: null };
        const p = before ? await model(tx, x.module).update({ where: { id: before.id }, data }) : await model(tx, x.module).create({ data: { ...data, company_id: me.companyId, created_by: me.userId } });
        await audit(tx, me, before ? 'update' : 'create', x.module, p.id, `${before ? 'Changed' : 'Added'} the recurring ${x.words} from ${t.number}`, { after: { ...b, template_id } });
        return { id: p.id, next_run_on: p.next_run_on };
      });
    }
    @Allow(x.module, 'edit') @Post(':id/pause') @HttpCode(200)
    pause(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(z.strictObject({ active: z.boolean() }))) b: { active: boolean }) {
      return this.db.tenant(me.companyId, async (tx) => {
        const p = await this.load(tx, me, id, true);
        const now = today((await settings(tx)).timezone);
        // After a pause it goes on from today. What was missed is not made afterwards.
        const next = b.active ? nextDate(p.starts_on, p.period, p.every_n, p.last_run_on && p.last_run_on >= now ? p.last_run_on : addDays(now, -1)) : p.next_run_on;
        if (b.active && p.ends_on && next > p.ends_on) throw new ConflictException('This plan has ended. Change its end date first.');
        await model(tx, x.module).update({ where: { id }, data: { is_active: b.active, next_run_on: next, last_error: null } });
        await audit(tx, me, 'update', x.module, id, b.active ? 'Started again' : 'Paused');
        return { ok: true };
      });
    }
    @Allow(x.module, 'delete') @Delete(':id')
    remove(@Me() me: Ctx, @Param('id', Id) id: string) {
      return this.db.tenant(me.companyId, async (tx) => {
        await this.load(tx, me, id, true);
        await model(tx, x.module).update({ where: { id }, data: { deleted_at: new Date(), is_active: false } });
        await audit(tx, me, 'delete', x.module, id, `Deleted the recurring ${x.words}`);
        return { ok: true };
      });
    }
  }
  Object.defineProperty(Routes, 'name', { value: `${x.module}Controller` });
  return Routes;
}
export const RecurringControllers = [planRoutes('invoice'), planRoutes('journal')];
