import { ConflictException, HttpException } from '@nestjs/common';
import { postJournal } from '../accounts/books.controller.js';
import type { Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { link } from '../common/links.js';
import { nextNumber } from '../common/numbers.js';
import { addDays } from '../common/scope.js';
import type { Tx } from '../db.js';
import { openDay } from '../ledger/ledger.js';
import type { DocInput, SalesDocuments } from '../sales/documents.js';
import { randomUUID } from 'node:crypto';
import { notify } from './notify.js';

export type Period = 'day' | 'week' | 'month' | 'year';
/** The first date of the row "start, start + n, start + 2n …" that is after `after`. A missing 31st becomes the last day of that month only. */
export function nextDate(start: Date, period: Period, every: number, after: Date): Date {
  const at = (k: number) => {
    if (period === 'day' || period === 'week') return addDays(start, k * every * (period === 'week' ? 7 : 1));
    const months = k * every * (period === 'year' ? 12 : 1);
    const first = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + months, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(start.getUTCDate(), last)));
  };
  const span = (after.getTime() - start.getTime()) / 86_400_000 / (every * { day: 1, week: 7, month: 31, year: 366 }[period]);
  let k = Math.max(0, Math.floor(span));
  while (at(k) <= after) k++;
  return at(k);
}

/** Runs `make` for a plan that is due. What fails is undone, written on the plan and told to people; it is tried again the next day. */
async function attempt(tx: Tx, me: Ctx, make: () => Promise<string>, fail: (message: string) => Promise<unknown>) {
  await tx.$executeRaw`SAVEPOINT plan`;
  try { return await make(); } catch (e) {
    if (!(e instanceof HttpException) && !/locked|closed/.test((e as Error).message)) throw e;
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT plan`;
    await fail(e instanceof HttpException ? e.message : 'The day is closed or the month is locked');
    return null;
  }
}

export async function repeatInvoices(tx: Tx, me: Ctx, sales: SalesDocuments, now: Date) {
  if (!me.modules.has('invoices') || !me.modules.has('recurring_invoices')) return;
  const due = await tx.recurring_invoices.findMany({ where: { is_active: true, deleted_at: null, next_run_on: { lte: now } }, include: { invoices: { include: { invoice_items: { orderBy: { line_no: 'asc' } } } } }, take: 200 });
  for (const r of due) {
    if (r.ends_on && r.ends_on < now) { await tx.recurring_invoices.update({ where: { id: r.id }, data: { is_active: false } }); continue; }
    const t = r.invoices;
    await attempt(tx, me, async () => {
      if (t.deleted_at || t.status === 'void') throw new ConflictException(`${t.number} was withdrawn. Choose another invoice to repeat.`);
      const lines = t.invoice_items.flatMap((l) => (l.item_id && l.unit_id ? [{ item_id: l.item_id, unit_id: l.unit_id, description: l.description, quantity: l.quantity.toString(), unit_price: l.unit_price.toString(), discount_percent: l.discount_percent.toString(), tax_rate_id: l.tax_rate_id }] : []));
      const doc = await sales.create(tx, me, 'invoice', { customer_id: t.customer_id, branch_id: t.branch_id, salesman_id: t.salesman_id, notes: t.notes, terms: t.terms, warehouse_id: t.warehouse_id, customer_reference: null, lines } as DocInput);
      await link(tx, me, 'invoice', t.id, 'invoice', doc.id);
      if (r.auto_submit) await sales.submitIn(tx, me, 'invoice', doc.id);
      const next = nextDate(r.starts_on, r.period as Period, r.every_n, now);
      await tx.recurring_invoices.update({ where: { id: r.id }, data: { last_run_on: now, last_invoice_id: doc.id, last_error: null, next_run_on: next, ...(r.ends_on && next > r.ends_on && { is_active: false }) } });
      return doc.number;
    }, async (message) => {
      await tx.recurring_invoices.update({ where: { id: r.id }, data: { last_error: message } });
      await notify(tx, me.companyId, { kind: 'recurring_failed', title: `The recurring invoice “${r.name ?? t.number}” could not be made`, body: message, link: '/recurring-invoices', needs: 'recurring_invoices:view' });
    });
  }
}

export async function repeatJournals(tx: Tx, me: Ctx, now: Date) {
  if (!me.modules.has('recurring_journals')) return;
  const due = await tx.recurring_journals.findMany({ where: { is_active: true, deleted_at: null, next_run_on: { lte: now } }, include: { journals: { include: { journal_lines: true } } }, take: 200 });
  for (const r of due) {
    if (r.ends_on && r.ends_on < now) { await tx.recurring_journals.update({ where: { id: r.id }, data: { is_active: false } }); continue; }
    const t = r.journals;
    await attempt(tx, me, async () => {
      if (t.deleted_at) throw new ConflictException(`${t.number} was deleted. Choose another journal to repeat.`);
      const id = randomUUID();
      const j = await tx.journals.create({ data: { id, company_id: me.companyId, created_by: me.userId, number: await nextNumber(tx, 'journal'), journal_date: await openDay(tx, now), memo: t.memo, source_type: 'manual', source_id: id, status: 'draft' } });
      await tx.journal_lines.createMany({ data: t.journal_lines.map(({ id: _i, journal_id: _j, created_at: _c, updated_at: _u, ...l }) => ({ ...l, journal_id: id })) });
      await audit(tx, me, 'create', 'journal', id, `Made journal ${j.number} from ${t.number}`);
      if (r.auto_submit) await postJournal(tx, me, id);
      const next = nextDate(r.starts_on, r.period as Period, r.every_n, now);
      await tx.recurring_journals.update({ where: { id: r.id }, data: { last_run_on: now, last_journal_id: id, last_error: null, next_run_on: next, ...(r.ends_on && next > r.ends_on && { is_active: false }) } });
      return j.number;
    }, async (message) => {
      await tx.recurring_journals.update({ where: { id: r.id }, data: { last_error: message } });
      await notify(tx, me.companyId, { kind: 'recurring_failed', title: `The recurring journal “${r.name ?? t.number}” could not be made`, body: message, link: '/recurring-journals', needs: 'recurring_journals:view' });
    });
  }
}
