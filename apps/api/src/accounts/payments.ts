import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import type { Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { columns, optionalText, page, sorted, text } from '../common/http.js';
import { history, letterhead, settings } from '../common/links.js';
import { nextNumber } from '../common/numbers.js';
import { contains, day, salesperson, today, visibleCustomers } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';
import { openDay, post, reverse } from '../ledger/ledger.js';
import { amount } from '../purchases/costing.js';
import { fxFor, keepRate, moneyOf } from '../purchases/fx.js';
import { allocate, lockParty, foreignOf, model, moneyAccount, notReconciled, open, partOf, release, SIDES, spread, unused, unusedForeign, type Side, type Source } from './settle.js';

const D = Prisma.Decimal;
export const positive = amount.refine((v) => Number(v) > 0, 'More than 0');
const share = z.strictObject({ id: z.uuid(), amount });
export const shares = z.strictObject({ allocations: z.union([z.literal('oldest'), z.array(share).max(500)]) });
export const paymentInput = z.strictObject({
  party_id: z.uuid('Choose who paid'), payment_date: z.iso.date().optional(), method: z.enum(['cash', 'cheque', 'bank', 'card']), amount: positive, bank_account_id: z.uuid().nullish(), reference: optionalText(100), notes: optionalText(2000),
  /** For a supplier in another currency: `amount` is in that currency, this is what the bank took. Empty: at the last rate. */
  bank_amount: positive.nullish(),
  /** Who the payment counts for. Empty: the salesperson of the customer. */
  salesman_id: z.uuid().nullish(),
  cheque: z.strictObject({ number: text(40), bank_name: text(100), due_on: z.iso.date() }).nullish(),
  allocations: z.union([z.literal('oldest'), z.array(share).max(500)]).default([]),
  /** A draft waits for someone to confirm that the money came. */
  draft: z.boolean().default(false),
  /** Made by the app that sends it, so a repeated send is not a second payment. */
  client_ref: z.string().max(60).nullish(),
  /** The "customer says it is paid" mark that this payment answers. */
  claim_id: z.uuid().nullish(),
});
export const spreadInput = z.strictObject({ party_id: z.uuid(), amount, allocations: z.union([z.literal('oldest'), z.array(share).max(500)]), of: z.uuid().optional() });
export type SpreadInput = z.infer<typeof spreadInput>;
export const openQuery = z.strictObject({ party: z.uuid(), of: z.uuid().optional() });
export type Find = (tx: Tx) => Promise<Source>;
export type PaymentInput = z.infer<typeof paymentInput>;
export const paymentList = page.extend({ status: z.enum(['draft', 'posted', 'void', 'unused']).optional(), method: z.enum(['cash', 'cheque', 'bank', 'card', 'opening']).optional(), party_id: z.uuid().optional(), salesman_id: z.uuid().optional(), from: z.iso.date().optional(), to: z.iso.date().optional() });
export const refundInput = z.strictObject({ amount: positive, method: z.enum(['cash', 'bank', 'card']), bank_account_id: z.uuid().nullish(), refund_date: z.iso.date().optional(), reference: optionalText(100), /** What reached the bank, for a supplier in another currency. */ bank_amount: positive.nullish() });
type Row = { id: string; number: string; status: string; amount: Prisma.Decimal; payment_date: Date; method: string; cheque_id: string | null; bank_account_id: string | null; currency: string; foreign_amount?: Prisma.Decimal | null; [k: string]: any };

@Injectable()
export class Payments {
  constructor(private readonly db: Db) {}

  /** People limited to their own records see what they collected and their own customers' payments. */
  private seen(me: Ctx, side: Side) {
    return { deleted_at: null, ...(me.ownRecordsOnly && { OR: [{ created_by: me.userId }, ...(side === 'customer' ? [{ collected_by: me.userId }, { salesman_id: me.userId }, { customers: { salesman_id: me.userId } }] : [])] }) };
  }
  async load(tx: Tx, me: Ctx, side: Side, id: string, lock = false): Promise<Row> {
    if (lock) await tx.$queryRaw`SELECT 1 FROM ${Prisma.raw(SIDES[side].payments)} WHERE id = ${id}::uuid FOR UPDATE`;
    const p = await model(tx, SIDES[side].payments).findFirst({ where: { AND: [{ id }, this.seen(me, side)] } });
    if (!p) throw new NotFoundException('Payment not found');
    return p;
  }
  private source = (side: Side, p: Row): Source => ({ kind: 'payment', id: p.id, number: p.number, party: p[SIDES[side].party], amount: p.amount, posted: p.status === 'posted', date: p.payment_date, foreign: p.foreign_amount ?? null });

  list(me: Ctx, side: Side, q: z.infer<typeof paymentList>) {
    const x = SIDES[side];
    return this.db.tenant(me.companyId, async (tx) => {
      const left = q.status === 'unused' ? (await tx.$queryRaw<{ id: string }[]>`SELECT p.id FROM ${Prisma.raw(x.payments)} p WHERE p.status = 'posted' AND p.amount > coalesce((SELECT sum(${Prisma.raw(x.used)}) FROM ${Prisma.raw(x.alloc)} a WHERE a.payment_id = p.id), 0) + coalesce((SELECT sum(amount) FROM refunds r WHERE r.${Prisma.raw(x.refundPayment)} = p.id AND r.status = 'posted'), 0)`).map((r) => r.id) : null;
      const where = {
        AND: [this.seen(me, side)], ...(left ? { id: { in: left } } : { status: q.status }), method: q.method, [x.party]: q.party_id, ...(side === 'customer' && { salesman_id: q.salesman_id }), payment_date: { gte: q.from ? day(q.from) : undefined, lte: q.to ? day(q.to) : undefined },
        ...(q.q && { OR: [{ number: contains(q.q) }, { reference: contains(q.q) }, { [x.parties]: { name: contains(q.q) } }, { cheques: { cheque_number: contains(q.q) } }] }),
      };
      const rows: Row[] = await model(tx, x.payments).findMany({
        where, orderBy: sorted<object>(q.sort, { ...columns('number', 'payment_date', 'method', 'amount', 'status'), party: (d) => ({ [x.parties]: { name: d } }) }, [{ payment_date: 'desc' }, { created_at: 'desc' }]), skip: (q.page - 1) * q.size, take: q.size,
        include: { [x.parties]: { select: { name: true } }, bank_accounts: { select: { name: true } }, cheques: { select: { cheque_number: true, status: true, due_on: true } }, [x.alloc]: { select: { amount: true, ...(side === 'supplier' && { difference: true, foreign_amount: true }) } }, refunds: { where: { status: 'posted' }, select: { amount: true, foreign_amount: true } } },
      });
      const total = (xs: { amount: Prisma.Decimal; difference?: Prisma.Decimal }[]) => xs.reduce((n, y) => n.plus(y.amount).plus(y.difference ?? 0), new D(0));
      const foreign = (xs: { foreign_amount?: Prisma.Decimal | null }[]) => xs.reduce((n, y) => n.plus(y.foreign_amount ?? 0), new D(0));
      return {
        total: await model(tx, x.payments).count({ where }),
        rows: rows.map((r) => ({ id: r.id, number: r.number, payment_date: r.payment_date, method: r.method, amount: r.amount, status: r.status, reference: r.reference, party: r[x.parties].name, account: r.bank_accounts?.name ?? null, cheque: r.cheques, unused: r.status === 'posted' ? r.amount.minus(total(r[x.alloc])).minus(total(r.refunds)) : '0', currency: r.currency, foreign_amount: r.foreign_amount ?? null, foreign_unused: r.foreign_amount && r.status === 'posted' ? r.foreign_amount.minus(foreign(r[x.alloc])).minus(foreign(r.refunds)) : null })),
      };
    });
  }

  one(me: Ctx, side: Side, id: string) { return this.db.tenant(me.companyId, async (tx) => ({ ...(await this.full(tx, me, side, id)), company: await letterhead(tx, me) })); }
  async full(tx: Tx, me: Ctx, side: Side, id: string) {
    const x = SIDES[side];
    const p = await this.load(tx, me, side, id);
    const party = await model(tx, x.parties).findUniqueOrThrow({ where: { id: p[x.party] }, select: { id: true, name: true, phone: true, email: true, tax_number: true, ...(side === 'customer' ? { name_ar: true, document_language: true } : { address: true }) } });
    const account = p.bank_account_id ? await tx.bank_accounts.findUnique({ where: { id: p.bank_account_id }, select: { name: true } }) : null;
    const allocations: any[] = await model(tx, x.alloc).findMany({ where: { payment_id: id }, include: { [x.docs]: { select: { number: true, total: true, original_total: true, doc_date: true, ...(side === 'supplier' && { foreign_total: true }) } } }, orderBy: { created_at: 'asc' } });
    const collector = p.collected_by ? await tx.users.findUnique({ where: { id: p.collected_by }, select: { name: true } }) : null;
    return {
      ...p, party, account: account?.name ?? null, collector: collector?.name ?? null, salesman: p.salesman_id ? ((await tx.users.findUnique({ where: { id: p.salesman_id }, select: { name: true } }))?.name ?? null) : null, cheque: p.cheque_id ? await tx.cheques.findUnique({ where: { id: p.cheque_id } }) : null, unused: p.status === 'posted' ? await unused(tx, side, this.source(side, p)) : '0', foreign_unused: p.status === 'posted' ? await unusedForeign(tx, this.source(side, p)) : null,
      allocations: allocations.map((a) => ({ id: a[x.doc], amount: a.amount, foreign_amount: a.foreign_amount ?? null, ...a[x.docs] })), refunds: await tx.refunds.findMany({ where: { [x.refundPayment]: id }, orderBy: { created_at: 'asc' }, select: { id: true, number: true, refund_date: true, method: true, amount: true, foreign_amount: true, bank_amount: true, status: true } }),
      history: await history(tx, x.paymentType, id),
    };
  }
  /** What can be paid, for the payment form. `of` is the payment or credit whose use is being changed. */
  open(me: Ctx, side: Side, party: string, of?: Find) { return this.db.tenant(me.companyId, async (tx) => open(tx, me, side, party, await of?.(tx))); }
  spread(me: Ctx, side: Side, b: SpreadInput, of?: Find) { return this.db.tenant(me.companyId, async (tx) => spread(tx, me, side, b.party_id, b.amount, b.allocations, await of?.(tx))); }
  find = (me: Ctx, side: Side, id?: string): Find | undefined => (id ? async (tx) => this.source(side, await this.load(tx, me, side, id)) : undefined);
  /** The currency and last rate of a supplier who is paid in another currency. */
  currency(me: Ctx, party: string) { return this.db.tenant(me.companyId, async (tx) => { const s = await tx.suppliers.findFirst({ where: { id: party } }); return s ? moneyOf(tx, s, await settings(tx)) : { currency: null, exchange_rate: null }; }); }
  options(me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => ({ accounts: await tx.bank_accounts.findMany({ where: { deleted_at: null, is_active: true, kind: { not: 'van_cash' } }, orderBy: { created_at: 'asc' }, select: { id: true, name: true, kind: true } }) }));
  }

  save(me: Ctx, side: Side, id: string | null, b: PaymentInput) { return this.db.tenant(me.companyId, (tx) => this.saveIn(tx, me, side, id, b)); }
  async saveIn(tx: Tx, me: Ctx, side: Side, id: string | null, b: PaymentInput) {
    const x = SIDES[side];
    if (!id && b.client_ref && side === 'customer') {
      const again = await tx.payments_received.findFirst({ where: { client_ref: b.client_ref } });
      if (again) return { id: again.id, number: again.number };
    }
    const before = id ? await this.load(tx, me, side, id, true) : null;
    if (before && before.status !== 'draft') throw new ConflictException('Only a draft can be changed. Void this payment instead.');
    const party = await model(tx, x.parties).findFirst({ where: { id: b.party_id, deleted_at: null, ...(side === 'customer' && { AND: visibleCustomers(me) }) } });
    if (!party) throw new BadRequestException(`Choose a ${side}`);
    const s = await settings(tx);
    const payment_date = b.payment_date ? day(b.payment_date) : await openDay(tx, today(s.timezone));
    const fx = side === 'supplier' && (await foreignOf(tx, side, party.id)) ? await fxFor(tx, party, s, b.bank_amount ? new D(b.bank_amount).div(b.amount).toFixed(8) : null, payment_date) : null;
    if (b.bank_amount && !fx) throw new BadRequestException('This supplier is paid in your own currency');
    for (const [field, value, decimals] of [['amount', b.amount, fx?.decimals ?? s.decimals], ['bank_amount', b.bank_amount, s.decimals]] as const) if (value && new D(value).decimalPlaces() > decimals) throw new BadRequestException({ message: 'Some fields need attention', fields: [{ field, message: `At most ${decimals} decimals` }] });
    /** What leaves the bank, in the company's currency. */
    const paid = fx ? new D(b.bank_amount ?? fx.rate.mul(b.amount).toDecimalPlaces(s.decimals, D.ROUND_HALF_UP)) : new D(b.amount);
    if (paid.lte(0)) throw new BadRequestException({ message: 'Some fields need attention', fields: [{ field: 'bank_amount', message: 'More than 0' }] });
    if (fx && b.bank_amount) await keepRate(tx, me, fx.currency, payment_date, fx.rate);
    if ((b.method === 'cheque') !== !!b.cheque) throw new BadRequestException(b.cheque ? 'Only a cheque payment has cheque details' : 'Enter the cheque details');
    if (b.cheque && !me.modules.has('cheques')) throw new BadRequestException('Cheques is turned off. Record it as a bank transfer once the bank pays it.');
    const account = b.method === 'cheque' ? (b.bank_account_id ? await moneyAccount(tx, 'bank', b.bank_account_id) : null) : await moneyAccount(tx, b.method, b.bank_account_id);
    const cheque = b.cheque && { direction: x.cheque, cheque_number: b.cheque.number, bank_name: b.cheque.bank_name, due_on: day(b.cheque.due_on), amount: paid, [x.party]: party.id, bank_account_id: account?.id ?? null };
    let cheque_id = before?.cheque_id ?? null;
    if (cheque_id && !cheque) { await model(tx, x.payments).update({ where: { id }, data: { cheque_id: null } }); await tx.cheques.delete({ where: { id: cheque_id } }); cheque_id = null; }
    else if (cheque_id && cheque) await model(tx, 'cheques').update({ where: { id: cheque_id }, data: cheque });
    else if (cheque) cheque_id = (await model(tx, 'cheques').create({ data: { ...cheque, company_id: me.companyId, created_by: me.userId } })).id;
    const data = { [x.party]: party.id, payment_date, method: b.method, amount: paid, currency: fx?.currency ?? s.currency, ...(side === 'supplier' && { exchange_rate: fx?.rate ?? 1, foreign_amount: fx ? b.amount : null }), bank_account_id: account?.id ?? null, cheque_id, reference: b.reference, notes: b.notes, status: 'draft', ...(side === 'customer' && { salesman_id: me.ownRecordsOnly ? me.userId : (b.salesman_id ?? before?.salesman_id ?? party.salesman_id ?? null) }) };
    if (side === 'customer' && !me.ownRecordsOnly && b.salesman_id && b.salesman_id !== before?.salesman_id) await salesperson(tx, b.salesman_id);
    let p: Row = before
      ? await model(tx, x.payments).update({ where: { id }, data })
      : await model(tx, x.payments).create({ data: { ...data, company_id: me.companyId, created_by: me.userId, number: await nextNumber(tx, x.paymentType), ...(side === 'customer' && { collected_by: me.userId, client_ref: b.client_ref ?? null }) } });
    await allocate(tx, me, side, this.source(side, p), b.allocations);
    if (side === 'customer' && !p.salesman_id) { // nobody was chosen and the customer has nobody: it counts for whoever sold the first invoice it pays
      const paid = await tx.payment_allocations.findFirst({ where: { payment_id: p.id, invoices: { salesman_id: { not: null } } }, orderBy: { invoices: { doc_date: 'asc' } }, select: { invoices: { select: { salesman_id: true } } } });
      if (paid?.invoices) p = await tx.payments_received.update({ where: { id: p.id }, data: { salesman_id: paid.invoices.salesman_id } });
    }
    if (side === 'customer' && b.claim_id) {
      const { count } = await tx.payment_claims.updateMany({ where: { id: b.claim_id, customer_id: party.id, status: 'open' }, data: { payment_id: p.id } });
      if (!count) throw new ConflictException('Someone already handled this payment message. Reload the page.');
    }
    await audit(tx, me, before ? 'update' : 'create', x.paymentType, p.id, `${before ? 'Changed' : 'Entered'} payment ${p.number}`, { before, after: p });
    if (!b.draft) await this.postIn(tx, me, side, p);
    return { id: p.id, number: p.number };
  }

  post(me: Ctx, side: Side, id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const p = await this.load(tx, me, side, id, true);
      if (p.status !== 'draft') throw new ConflictException('This payment was already recorded');
      await this.postIn(tx, me, side, p);
      return { ok: true };
    });
  }
  private async postIn(tx: Tx, me: Ctx, side: Side, p: Row) {
    const x = SIDES[side];
    const list: any[] = await model(tx, x.alloc).findMany({ where: { payment_id: p.id } });
    await release(tx, me, side, { ...this.source(side, p), posted: false });
    const done: Row = await model(tx, x.payments).update({ where: { id: p.id }, data: { status: 'posted' } });
    await allocate(tx, me, side, this.source(side, done), list.map((a) => ({ id: a[x.doc], amount: (a.foreign_amount ?? a.amount).toString() })));
    const money = p.method === 'cheque' ? x.pdc : (await tx.bank_accounts.findUniqueOrThrow({ where: { id: p.bank_account_id! } })).account_id;
    await post(tx, me, { date: p.payment_date, memo: `Payment ${p.number}`, type: x.paymentType, id: p.id }, [{ account: money, debit: p.amount.mul(x.sign) }, { account: x.account, credit: p.amount.mul(x.sign), [x.party]: p[x.party] }]);
    if (side === 'customer') await tx.payment_claims.updateMany({ where: { payment_id: p.id, status: 'open' }, data: { status: 'confirmed', decided_by: me.userId, decided_at: new Date() } });
    await audit(tx, me, 'post', x.paymentType, p.id, `Recorded payment ${p.number}`);
    await tx.outbox_events.create({ data: { company_id: me.companyId, created_by: me.userId, event_type: `${x.paymentType}.posted`, payload: { id: p.id, number: p.number }, idempotency_key: `${x.paymentType}:${p.id}:posted` } });
  }

  allocate(me: Ctx, side: Side, id: string, b: z.infer<typeof shares>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const p = await this.load(tx, me, side, id, true);
      if (p.status !== 'posted') throw new ConflictException(`This payment is ${p.status}`);
      const r = await allocate(tx, me, side, this.source(side, p), b.allocations);
      await audit(tx, me, 'update', SIDES[side].paymentType, id, `Used ${r.used} of payment ${p.number} for ${SIDES[side].docs}`);
      return r;
    });
  }
  /** Only the notes and reference of a recorded payment can change. */
  edit(me: Ctx, side: Side, id: string, b: { reference?: string | null; notes?: string | null }) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = await this.load(tx, me, side, id, true);
      if (before.status !== 'posted') throw new ConflictException('This payment is not recorded yet');
      const after = await model(tx, SIDES[side].payments).update({ where: { id }, data: b });
      await audit(tx, me, 'update', SIDES[side].paymentType, id, `Changed notes of payment ${before.number}`, { before, after });
      return { ok: true };
    });
  }

  void(me: Ctx, side: Side, id: string, reason: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const p = await this.load(tx, me, side, id, true);
      if (p.status !== 'posted') throw new ConflictException('Only a recorded payment can be voided');
      if (p.cheque_id) {
        const c = await tx.cheques.findUniqueOrThrow({ where: { id: p.cheque_id } });
        if (c.status === 'cleared') throw new ConflictException('The cheque was cleared. Mark it as bounced in Cheques instead.');
        await tx.cheques.update({ where: { id: c.id }, data: { status: 'cancelled' } });
      }
      await this.cancel(tx, me, side, p, reason);
      await audit(tx, me, 'void', SIDES[side].paymentType, id, `Voided payment ${p.number}: ${reason}`);
      return { ok: true };
    });
  }
  /** Takes back a payment: the invoices are open again and the ledger is reversed. */
  async cancel(tx: Tx, me: Ctx, side: Side, p: Row, reason: string) {
    const x = SIDES[side];
    await lockParty(tx, side, p[x.party]);
    if (p.van_settlement_id && p.method !== 'cheque') throw new ConflictException('This money was handed over with a van settlement. Give it back with a refund instead, or void the settlement first.');
    if (await tx.refunds.count({ where: { [x.refundPayment]: p.id, status: 'posted' } })) throw new ConflictException('Part of this payment was given back. Void that refund first.');
    await notReconciled(tx, x.paymentType, p.id);
    await release(tx, me, side, this.source(side, p));
    await model(tx, x.payments).update({ where: { id: p.id }, data: { status: 'void', void_reason: reason } });
    // The message of the customer is open again, because nobody has the money.
    if (side === 'customer') await tx.payment_claims.updateMany({ where: { payment_id: p.id }, data: { payment_id: null, status: 'open', decided_by: null, decided_at: null } });
    await reverse(tx, me, x.paymentType, p.id, p.payment_date, `Void payment ${p.number}`);
  }
  remove(me: Ctx, side: Side, id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const p = await this.load(tx, me, side, id, true);
      if (p.status !== 'draft') throw new ConflictException('Only a draft can be deleted. Void it instead.');
      await release(tx, me, side, { ...this.source(side, p), posted: false });
      if (side === 'customer') await tx.payment_claims.updateMany({ where: { payment_id: id }, data: { payment_id: null, status: 'open', decided_by: null, decided_at: null } });
      await model(tx, SIDES[side].payments).update({ where: { id }, data: { deleted_at: new Date() } });
      await audit(tx, me, 'delete', SIDES[side].paymentType, id, `Deleted draft payment ${p.number}`);
      return { ok: true };
    });
  }

  /** Gives back what is left of an advance or credit. */
  async refund(tx: Tx, me: Ctx, side: Side, s: Source, b: z.infer<typeof refundInput>) {
    const x = SIDES[side];
    await lockParty(tx, side, s.party);
    if (!s.posted) throw new ConflictException(`${s.number} is not posted`);
    const { decimals, timezone } = await settings(tx);
    const home = await unused(tx, side, s);
    const left = (await unusedForeign(tx, s)) ?? home;
    if (new D(b.amount).gt(left)) throw new ConflictException(`Only ${left} is left to give back`);
    const account = await moneyAccount(tx, b.method, b.bank_account_id);
    const refund_date = b.refund_date ? day(b.refund_date) : await openDay(tx, today(timezone));
    // What the books held for it, and what the bank really got: the rest is an exchange difference.
    const amount = s.foreign ? partOf(s, new D(b.amount), left, home, decimals) : new D(b.amount);
    const banked = s.foreign ? new D(b.bank_amount ?? amount) : amount;
    const r = await tx.refunds.create({ data: { company_id: me.companyId, created_by: me.userId, number: await nextNumber(tx, 'refund'), refund_date, method: b.method, amount, ...(s.foreign && { foreign_amount: b.amount, bank_amount: banked }), bank_account_id: account.id, reference: b.reference, [x.party]: s.party, [s.kind === 'payment' ? x.refundPayment : x.refundCredit]: s.id } });
    if (s.kind === 'credit') await model(tx, x.credits).update({ where: { id: s.id }, data: { amount_applied: { increment: amount } } });
    await post(tx, me, { date: refund_date, memo: `Refund ${r.number} of ${s.number}`, type: 'refund', id: r.id }, [{ account: x.account, debit: r.amount.mul(x.sign), [x.party]: s.party }, { account: account.account_id, credit: banked.mul(x.sign) }, { account: 'exchange', debit: s.foreign ? amount.minus(banked) : 0 }]);
    await audit(tx, me, 'create', s.kind === 'payment' ? x.paymentType : x.creditType, s.id, `Gave back ${b.amount} of ${s.number} as ${r.number}`);
    return { id: r.id, number: r.number };
  }
  refundPayment(me: Ctx, side: Side, id: string, b: z.infer<typeof refundInput>) {
    return this.db.tenant(me.companyId, async (tx) => this.refund(tx, me, side, this.source(side, await this.load(tx, me, side, id, true)), b));
  }
  voidRefund(me: Ctx, side: Side, id: string, reason: string) {
    const x = SIDES[side];
    return this.db.tenant(me.companyId, async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM refunds WHERE id = ${id}::uuid FOR UPDATE`;
      const r = await tx.refunds.findFirst({ where: { id, [x.party]: { not: null } } });
      if (!r) throw new NotFoundException('Refund not found');
      if (r.status !== 'posted') throw new ConflictException('This refund is already void');
      const credit = (r as any)[x.refundCredit] as string | null;
      const module = credit ? x.credits : x.payments;
      if (!me.permissions.has(`${module}:approve`)) throw new NotFoundException('Refund not found');
      await notReconciled(tx, 'refund', id);
      await tx.refunds.update({ where: { id }, data: { status: 'void', void_reason: reason } });
      if (credit) await model(tx, x.credits).update({ where: { id: credit }, data: { amount_applied: { decrement: r.amount } } });
      await reverse(tx, me, 'refund', id, r.refund_date, `Void refund ${r.number}`);
      await audit(tx, me, 'void', credit ? x.creditType : x.paymentType, credit ?? (r as any)[x.refundPayment], `Voided refund ${r.number}: ${reason}`);
      return { ok: true };
    });
  }
}
