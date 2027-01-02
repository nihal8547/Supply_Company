import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ChatAgent } from '../ai/chats.js';
import { DailyAgents } from '../ai/daily.js';
import { aiReady } from '../ai/provider.js';
import { aiHeld } from '../ai/setup.js';
import { settings } from '../common/links.js';
import { addDays, today } from '../common/scope.js';
import { systemCtx } from '../common/system.js';
import { withPortal } from '../crm/portal-link.js';
import { config } from '../config.js';
import { Db, Prisma, type Tx } from '../db.js';
import { SalesDocuments } from '../sales/documents.js';
import { customerParty, dueSoon, enqueue, enqueueDocument, Messages, openInvoices, type SendDoc } from './messages.js';
import { notify } from './notify.js';
import { repeatInvoices, repeatJournals } from './repeat.js';
import { ownerReport } from './report.js';
import { rule } from './rules.js';
import { date, fill, money, template } from './text.js';

const EVENTS: Record<string, Exclude<SendDoc, 'statement'>> = { 'quotation.approved': 'quotation', 'sales_order.approved': 'sales_order', 'invoice.posted': 'invoice', 'payment_received.posted': 'payment_received', 'purchase_order.approved': 'purchase_order' };
/** Something older is news to nobody: WhatsApp was set up later, or the server stood still for days. */
const FRESH = 48 * 3_600_000;

/**
 * Everything that happens without a person: turns events into messages, sends the queue, and does the daily work. Several
 * servers can run it side by side, because rows are locked while someone works on them and a job is written down before it runs.
 */
@Injectable()
export class Worker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('Worker');
  private timers: NodeJS.Timeout[] = [];
  private busy = new Set<string>();
  private stopped = false;
  constructor(private readonly db: Db, private readonly messages: Messages, private readonly sales: SalesDocuments, private readonly chats: ChatAgent, private readonly agents: DailyAgents) {}

  onApplicationBootstrap() {
    if (!config.worker) return;
    const every = (name: string, ms: number, f: () => Promise<void>) => this.timers.push(setInterval(() => {
      if (this.stopped || this.busy.has(name)) return;
      this.busy.add(name);
      f().catch((e) => this.log.error(`${name}: ${(e as Error).message}`)).finally(() => this.busy.delete(name));
    }, ms).unref());
    every('messages', 3_000, () => this.tick());
    // Apart from the messages, because reading a chat takes a while and nothing else should wait for it.
    every('agents', 5_000, async () => aiReady() && !aiHeld() ? this.each(await this.db.withWork(), (id) => this.chats.tick(id)) : undefined);
    every('daily work', 5 * 60_000, () => this.daily());
  }
  async onModuleDestroy() {
    this.stopped = true;
    this.timers.forEach(clearInterval);
    for (let i = 0; i < 50 && this.busy.size; i++) await new Promise((r) => setTimeout(r, 100));
  }

  /** One company's trouble must not hold up the others. */
  private async each(ids: string[], f: (id: string) => Promise<unknown>) {
    const list = [...ids];
    await Promise.all(Array.from({ length: 5 }, async () => {
      for (let id = list.pop(); id && !this.stopped; id = list.pop()) await f(id).catch((e) => this.log.error(`Company ${id}: ${(e as Error).message}`));
    }));
  }

  async tick() {
    await this.each(await this.db.withWork(), async (id) => { await this.events(id); await this.messages.sendDue(id); });
  }

  /** Turns what happened into messages. An event and its message are saved together, so neither is lost or doubled. */
  async events(companyId: string) {
    for (let n = 0; n < 100; n++) {
      const more = await this.db.tenant(companyId, async (tx) => {
        const [row] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM outbox_events WHERE processed_at IS NULL AND attempts < 8 ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED`;
        if (!row) return false;
        const e = await tx.outbox_events.findUniqueOrThrow({ where: { id: row.id } });
        await tx.$executeRaw`SAVEPOINT event`;
        try {
          if (Date.now() - e.created_at.getTime() < FRESH) await this.event(tx, companyId, e);
          await tx.outbox_events.update({ where: { id: e.id }, data: { processed_at: new Date() } });
        } catch (x) {
          await tx.$executeRaw`ROLLBACK TO SAVEPOINT event`;
          this.log.error(`Event ${e.id} ${e.event_type}: ${(x as Error).message}`);
          await tx.outbox_events.update({ where: { id: e.id }, data: { attempts: { increment: 1 }, last_error: (x as Error).message.slice(0, 500) } });
        }
        return true;
      });
      if (!more) return;
    }
  }
  private async event(tx: Tx, companyId: string, e: { event_type: string; payload: unknown; idempotency_key: string; created_by: string | null }) {
    const p = e.payload as { id: string; number?: string; date?: string };
    if (e.event_type === 'cheque.bounced') {
      const c = await tx.cheques.findUnique({ where: { id: p.id } });
      if (c) await notify(tx, companyId, { kind: 'cheque_bounced', title: `Cheque ${c.cheque_number} was returned by the bank`, link: `/cheques/${c.id}`, needs: 'cheques:view' });
      return;
    }
    const me = await systemCtx(tx, companyId);
    if (!me.modules.has('whatsapp') || !(await tx.whatsapp_numbers.count({ where: { deleted_at: null } }))) return;
    if (e.event_type === 'day.closed') return ownerReport(tx, companyId, p.id);
    const type = EVENTS[e.event_type];
    if (!type) return;
    // The receipt of a van sale is given by hand, and its invoice is sent anyway.
    if (type === 'payment_received' && (await tx.payments_received.count({ where: { id: p.id, vehicle_id: { not: null } } }))) return;
    const { mode } = await rule(tx, type);
    if (mode !== 'off') await enqueueDocument(tx, companyId, type, p.id, { key: `event:${e.idempotency_key}`, created_by: null, ask: mode === 'ask' ? 'Every message of this kind is checked first' : null });
  }

  async daily() {
    const companies = await this.db.platform((tx) => tx.companies.findMany({ where: { status: 'active' }, select: { id: true } }));
    await this.each(companies.map((c) => c.id), (id) => this.company(id));
  }
  /** The day's work of one company, by its own clock. */
  async company(companyId: string, now = new Date()) {
    await this.messages.recover(companyId);
    const { timezone, hour } = await this.db.tenant(companyId, async (tx) => { const { timezone } = await settings(tx); return { timezone, hour: Number(new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', hourCycle: 'h23' }).format(now)) }; });
    const day = today(timezone);
    await this.once(companyId, 'quotation_expiry', day, async (tx) => {
      if ((await rule(tx, 'quotation_expiry')).mode === 'off') return;
      const old = await tx.quotations.findMany({ where: { status: { in: ['approved', 'sent'] }, valid_until: { lt: day }, deleted_at: null }, select: { id: true } });
      const ids = old.map((q) => q.id);
      if (!ids.length) return;
      await tx.quotations.updateMany({ where: { id: { in: ids } }, data: { status: 'expired' } });
      await tx.follow_ups.updateMany({ where: { quotation_id: { in: ids }, status: 'scheduled', is_auto: true }, data: { status: 'stopped', notes: 'The quotation expired' } });
    });
    if (hour >= 6) {
      await this.once(companyId, 'recurring_invoices', day, async (tx) => repeatInvoices(tx, await systemCtx(tx, companyId), this.sales, day));
      await this.once(companyId, 'recurring_journals', day, async (tx) => repeatJournals(tx, await systemCtx(tx, companyId), day));
    }
    await this.followUps(companyId, now);
    const trouble = (e: Error) => this.log.error(`Company ${companyId}, morning agents: ${e.message}`);
    if (hour >= 7) {
      if (await this.first(companyId, 'stock_agents', day)) await this.agents.stock(companyId, day).catch(trouble);
      if (await this.first(companyId, 'accounts_agent', day)) await this.agents.books(companyId, day).catch(trouble);
    }
    if (hour >= 9) await this.once(companyId, 'payment_due_soon', day, (tx) => this.soon(tx, companyId, day));
    if (hour >= 9) await this.once(companyId, 'payment_reminders', day, (tx) => this.reminders(tx, companyId, day));
    if (hour >= 23) await this.once(companyId, 'day_not_closed', day, (tx) => this.notClosed(tx, companyId, day));
    await this.once(companyId, 'cleaning', day, async (tx) => {
      await tx.notifications.deleteMany({ where: { created_at: { lt: addDays(now, -90) } } });
      await tx.outbox_events.deleteMany({ where: { processed_at: { lt: addDays(now, -90) } } });
      // What stopped in the middle, such as when the server was restarted.
      await tx.agent_runs.updateMany({ where: { status: 'running', created_at: { lt: addDays(now, -1) } }, data: { status: 'failed', error: 'Stopped before it was finished', finished_at: now } });
      await tx.agent_actions.updateMany({ where: { status: 'working', updated_at: { lt: addDays(now, -1) } }, data: { status: 'proposed', decided_by: null, decided_at: null } });
      await tx.agent_actions.updateMany({ where: { status: 'proposed', created_at: { lt: addDays(now, -14) } }, data: { status: 'dismissed' } });
      await tx.saved_requests.deleteMany({ where: { created_at: { lt: addDays(now, -1) } } });
      await tx.job_runs.deleteMany({ where: { ran_on: { lt: addDays(day, -60) } } });
    });
  }
  /** True for the first server that asks on this day. The work itself runs outside, because agents take longer than a transaction may. */
  private first(companyId: string, job: string, day: Date) {
    return this.db.tenant(companyId, async (tx) => (await tx.$executeRaw`INSERT INTO job_runs (company_id, job, ran_on) VALUES (${companyId}::uuid, ${job}, ${day}::date) ON CONFLICT DO NOTHING`) > 0);
  }
  private async once(companyId: string, job: string, day: Date, f: (tx: Tx) => Promise<unknown>) {
    await this.db.tenant(companyId, async (tx) => {
      const first = await tx.$executeRaw`INSERT INTO job_runs (company_id, job, ran_on) VALUES (${companyId}::uuid, ${job}, ${day}::date) ON CONFLICT DO NOTHING`;
      if (first) await f(tx);
    }, 120_000).catch((e) => this.log.error(`Company ${companyId}, ${job}: ${(e as Error).message}`));
  }

  private async usable(tx: Tx, companyId: string) {
    const me = await systemCtx(tx, companyId);
    return me.modules.has('whatsapp') && (await tx.whatsapp_numbers.count({ where: { deleted_at: null } })) > 0;
  }
  private async followUps(companyId: string, now: Date) {
    await this.db.tenant(companyId, async (tx) => {
      const due = await tx.follow_ups.findMany({ where: { is_auto: true, status: 'scheduled', due_at: { lte: now }, deleted_at: null, message_queue: { none: {} } }, take: 100 });
      if (!due.length || !(await this.usable(tx, companyId))) return;
      const { mode } = await rule(tx, 'quotation_followup');
      for (const f of due) {
        const m = mode === 'off' || !f.quotation_id ? null : await enqueueDocument(tx, companyId, 'quotation', f.quotation_id, { key: `follow_up:${f.id}`, purpose: 'quotation_followup', follow_up_id: f.id, ask: mode === 'ask' ? `Follow-up ${f.attempt}: no answer yet` : null });
        if (!m) await tx.follow_ups.update({ where: { id: f.id }, data: { status: 'stopped', notes: mode === 'off' ? 'Follow-ups are switched off' : 'The quotation is no longer open' } });
      }
    });
  }
  /** The day had business and nobody counted the cash. */
  private async notClosed(tx: Tx, companyId: string, day: Date) {
    if (!(await systemCtx(tx, companyId)).modules.has('day_closing')) return;
    if (await tx.day_closings.count({ where: { closing_date: { gte: day }, deleted_at: null } })) return;
    const posted = { status: 'posted', deleted_at: null };
    const business = (await tx.invoices.count({ where: { ...posted, doc_date: day } })) || (await tx.payments_received.count({ where: { ...posted, payment_date: day } })) || (await tx.payments_made.count({ where: { ...posted, payment_date: day } })) || (await tx.expenses.count({ where: { ...posted, expense_date: day } }));
    if (business) await notify(tx, companyId, { kind: 'day_not_closed', title: `${date(day)} is not closed yet`, body: 'Count the cash and close the day, so the daily report can go out.', link: '/day-closing', needs: 'day_closing:create' });
  }
  /** One message per customer about the invoices that fall due in a few days. */
  private async soon(tx: Tx, companyId: string, day: Date) {
    const r = await rule(tx, 'payment_due_soon');
    if (r.mode === 'off' || !(await this.usable(tx, companyId))) return;
    const s = await settings(tx);
    const until = addDays(day, r.before_days);
    const company = (await tx.companies.findFirstOrThrow({ select: { name: true } })).name;
    // Only what reaches the mark today: each invoice is named once.
    for (const { customer_id } of await tx.invoices.groupBy({ by: ['customer_id'], where: { status: 'posted', deleted_at: null, is_disputed: false, due_date: until, doc_date: { lt: day }, amount_paid: { lt: tx.invoices.fields.total } } })) {
      if (await tx.payment_claims.count({ where: { customer_id, status: 'open' } })) continue; // they say they paid; staff look first
      if (await tx.follow_ups.count({ where: { customer_id, promised_on: { gte: day }, deleted_at: null } })) continue;
      const open = await dueSoon(tx, customer_id, until, until);
      const party = await customerParty(tx, customer_id);
      const { list, balance } = lines(open, s);
      await enqueue(tx, companyId, { key: `due_soon:${customer_id}:${day.toISOString().slice(0, 10)}`, purpose: 'payment_due_soon', party, body: await withPortal(tx, 'payment_due_soon', party, fill(await template(tx, 'payment_due_soon', party.language), { customer: party.name, list, balance, company })), subject: `Payment due soon - ${company}`, ask: r.mode === 'ask' ? `${balance} is due on ${date(until)}` : null });
    }
  }
  /** One message per customer with everything that is late, never one per invoice. */
  private async reminders(tx: Tx, companyId: string, day: Date) {
    const r = await rule(tx, 'payment_reminder');
    if (r.mode === 'off' || !(await this.usable(tx, companyId))) return;
    const s = await settings(tx);
    const late = await tx.invoices.groupBy({ by: ['customer_id'], where: { status: 'posted', deleted_at: null, is_disputed: false, due_date: { lt: addDays(day, -r.after_days + 1) }, amount_paid: { lt: tx.invoices.fields.total } } });
    const company = (await tx.companies.findFirstOrThrow({ select: { name: true } })).name;
    for (const { customer_id } of late) {
      if (await tx.message_queue.count({ where: { customer_id, purpose: 'payment_reminder', created_at: { gt: addDays(day, -r.every_days + 1) }, status: { not: 'cancelled' } } })) continue;
      if (await tx.payment_claims.count({ where: { customer_id, status: 'open' } })) continue; // they say they paid; staff look first
      if (await tx.follow_ups.count({ where: { customer_id, promised_on: { gte: day }, deleted_at: null } })) continue;
      const open = await openInvoices(tx, customer_id, day);
      if (!open.length) continue;
      const party = await customerParty(tx, customer_id);
      const { list, balance } = lines(open, s);
      await enqueue(tx, companyId, { key: `reminder:${customer_id}:${day.toISOString().slice(0, 10)}`, purpose: 'payment_reminder', party, body: await withPortal(tx, 'payment_reminder', party, fill(await template(tx, 'payment_reminder', party.language), { customer: party.name, list, balance, company })), subject: `Payment reminder - ${company}`, ask: r.mode === 'ask' ? `${open.length} unpaid ${open.length === 1 ? 'invoice' : 'invoices'}, ${balance}` : null });
    }
  }
}

/** Open invoices as a list for a message, with their sum. */
function lines(open: { number: string; total: Prisma.Decimal; amount_paid: Prisma.Decimal; currency: string; due_date: Date | null }[], s: { currency: string; decimals: number }) {
  const list = open.slice(0, 20).map((i) => `• ${i.number}: ${money(i.total.minus(i.amount_paid), s.currency, s.decimals)} (${date(i.due_date)})`).join('\n') + (open.length > 20 ? `\n… +${open.length - 20}` : '');
  return { list, balance: money(open.reduce((n, i) => n.plus(i.total).minus(i.amount_paid), new Prisma.Decimal(0)), s.currency, s.decimals) };
}
