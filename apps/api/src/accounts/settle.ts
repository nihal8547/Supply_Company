import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Ctx } from '../auth/context.js';
import { visible } from '../common/scope.js';
import { Prisma, type Tx } from '../db.js';

const D = Prisma.Decimal;
type Dec = Prisma.Decimal;

/**
 * Money works the same way with customers and suppliers: payments and credits are spread over open documents, and
 * what is left can be used later or given back. Only the tables, accounts and direction differ.
 */
export const SIDES = {
  customer: {
    party: 'customer_id', parties: 'customers', docs: 'invoices', doc: 'invoice_id', docName: 'Invoice', docModule: 'invoices', payments: 'payments_received', credits: 'credit_notes', alloc: 'payment_allocations', credit: 'credit_note_id',
    account: 'receivable', pdc: 'pdc_receivable', sign: 1, cheque: 'received', paymentType: 'payment_received', creditType: 'credit_note', refundPayment: 'payment_received_id', refundCredit: 'credit_note_id', paymentName: 'Payment', creditName: 'Credit note',
  },
  supplier: {
    party: 'supplier_id', parties: 'suppliers', docs: 'bills', doc: 'bill_id', docName: 'Bill', docModule: 'bills', payments: 'payments_made', credits: 'supplier_credits', alloc: 'bill_allocations', credit: 'supplier_credit_id',
    account: 'payable', pdc: 'pdc_payable', sign: -1, cheque: 'issued', paymentType: 'payment_made', creditType: 'supplier_credit', refundPayment: 'payment_made_id', refundCredit: 'supplier_credit_id', paymentName: 'Payment', creditName: 'Supplier credit',
  },
} as const;
export type Side = keyof typeof SIDES;
export type Kind = 'payment' | 'credit';
export interface Source { kind: Kind; id: string; number: string; party: string; amount: Dec; posted: boolean }
export interface Share { id: string; amount: string }
export const model = (tx: Tx, t: string) => (tx as any)[t];
const raw = Prisma.raw;
const col = (side: Side, kind: Kind) => (kind === 'payment' ? 'payment_id' : SIDES[side].credit);
const refundCol = (side: Side, kind: Kind) => (kind === 'payment' ? SIDES[side].refundPayment : SIDES[side].refundCredit);

/** Everything that changes what a customer or supplier owes holds their row first, always in this order. */
export const lockParty = (tx: Tx, side: Side, id: string) => tx.$queryRaw`SELECT 1 FROM ${raw(SIDES[side].parties)} WHERE id = ${id}::uuid FOR UPDATE`;

/** What is left of a payment or credit after invoices and refunds. */
export async function unused(tx: Tx, side: Side, s: Pick<Source, 'kind' | 'id' | 'amount'>): Promise<Dec> {
  const used = await model(tx, SIDES[side].alloc).aggregate({ where: { [col(side, s.kind)]: s.id }, _sum: { amount: true } });
  const back = await model(tx, 'refunds').aggregate({ where: { [refundCol(side, s.kind)]: s.id, status: 'posted' }, _sum: { amount: true } });
  return s.amount.minus(used._sum.amount ?? 0).minus(back._sum.amount ?? 0);
}

/** Takes a payment or credit off every document it was used for. */
export async function release(tx: Tx, side: Side, s: Pick<Source, 'kind' | 'id' | 'posted'>) {
  const x = SIDES[side];
  if (s.posted) await tx.$executeRaw`UPDATE ${raw(x.docs)} d SET amount_paid = d.amount_paid - a.amount FROM ${raw(x.alloc)} a WHERE a.${raw(col(side, s.kind))} = ${s.id}::uuid AND d.id = a.${raw(x.doc)}`;
  await model(tx, x.alloc).deleteMany({ where: { [col(side, s.kind)]: s.id } });
}

/** The open documents of a customer or supplier, oldest first, that this person may see. With `of`, as if that payment or credit was not used yet. */
export async function open(tx: Tx, me: Ctx, side: Side, party: string, of?: Pick<Source, 'kind' | 'id' | 'posted'>) {
  const x = SIDES[side];
  const own = new Map<string, Dec>(of?.posted ? (await model(tx, x.alloc).findMany({ where: { [col(side, of.kind)]: of.id } })).map((a: any) => [a[x.doc], a.amount]) : []);
  const rows: { id: string; number: string; doc_date: Date; due_date: Date; total: Dec; amount_paid: Dec; supplier_invoice_number?: string }[] = await model(tx, x.docs).findMany({
    where: { AND: visible({ ...me, ownRecordsOnly: false }, null), [x.party]: party, status: 'posted', OR: [{ amount_paid: { lt: (tx as any)[x.docs].fields.total } }, { id: { in: [...own.keys()] } }] }, orderBy: [{ due_date: 'asc' }, { number: 'asc' }], take: 500,
  });
  return rows.map((r) => ({ id: r.id, number: r.number, doc_date: r.doc_date, due_date: r.due_date, total: r.total, balance: r.total.minus(r.amount_paid).plus(own.get(r.id) ?? 0), reference: r.supplier_invoice_number ?? null }));
}

/** How an amount would be spread, for the form. Saves nothing. */
export async function spread(tx: Tx, me: Ctx, side: Side, party: string, amount: string | Dec, shares: Share[] | 'oldest', of?: Source) {
  const docs = await open(tx, me, side, party, of);
  let left = of ? (await unused(tx, side, of)).plus((await model(tx, SIDES[side].alloc).aggregate({ where: { [col(side, of.kind)]: of.id }, _sum: { amount: true } }))._sum.amount ?? 0) : new D(amount);
  const have = left;
  const list = shares === 'oldest' ? docs.flatMap((d) => { const n = D.min(left, d.balance); left = left.minus(n); return n.gt(0) ? [{ id: d.id, amount: n }] : []; }) : shares.map((s) => ({ id: s.id, amount: new D(s.amount) }));
  if (shares !== 'oldest') left = have.minus(list.reduce((n, l) => n.plus(l.amount), new D(0)));
  const over = list.flatMap((l) => { const d = docs.find((y) => y.id === l.id); return !d || l.amount.gt(d.balance) ? [l.id] : []; });
  return { rows: list, amount: have, used: have.minus(left), left, over };
}

/**
 * Spreads a payment or credit over documents, replacing how it was spread before. `oldest` fills the oldest first.
 * The document rows are locked, so two payments at once can never pay one invoice twice.
 */
export async function allocate(tx: Tx, me: Ctx, side: Side, s: Source, shares: Share[] | 'oldest') {
  const x = SIDES[side];
  await lockParty(tx, side, s.party);
  await release(tx, side, s);
  const have = await unused(tx, side, s);
  if (have.lt(0)) throw new ConflictException('More was given back than this holds');
  let left = have;
  let list: { id: string; amount: Dec }[];
  if (shares === 'oldest') {
    list = (await open(tx, me, side, s.party)).flatMap((d) => { const amount = D.min(left, d.balance); left = left.minus(amount); return amount.gt(0) ? [{ id: d.id, amount }] : []; });
  } else {
    list = shares.map((l) => ({ id: l.id, amount: new D(l.amount) })).filter((l) => l.amount.gt(0));
    if (new Set(list.map((l) => l.id)).size !== list.length) throw new BadRequestException(`A ${x.docName.toLowerCase()} is listed twice`);
    left = have.minus(list.reduce((n, l) => n.plus(l.amount), new D(0)));
    if (left.lt(0)) throw new BadRequestException(`You used ${left.neg()} more than the amount`);
  }
  if (list.length) {
    const ids = list.map((l) => l.id).sort();
    const docs = await tx.$queryRaw<{ id: string; number: string; status: string; party: string; total: Dec; amount_paid: Dec }[]>`SELECT id, number, status, ${raw(x.party)} AS party, total, amount_paid FROM ${raw(x.docs)} WHERE id = ANY (${ids}::uuid[]) AND deleted_at IS NULL ORDER BY id FOR UPDATE`;
    for (const l of list) {
      const d = docs.find((y) => y.id === l.id);
      if (!d || d.party !== s.party) throw new BadRequestException(`Choose a ${x.docName.toLowerCase()} of this ${side}`);
      if (d.status !== 'posted') throw new ConflictException(`${d.number} is ${d.status}`);
      const balance = d.total.minus(d.amount_paid);
      if (l.amount.gt(balance)) throw new ConflictException(`${d.number} has only ${balance} left to pay`);
      if (s.posted) await model(tx, x.docs).update({ where: { id: l.id }, data: { amount_paid: { increment: l.amount } } });
    }
    await model(tx, x.alloc).createMany({ data: list.map((l) => ({ company_id: me.companyId, created_by: me.userId, [col(side, s.kind)]: s.id, [x.doc]: l.id, amount: l.amount })) });
  }
  if (s.kind === 'credit') await model(tx, x.credits).update({ where: { id: s.id }, data: { amount_applied: s.amount.minus(left) } });
  return { used: have.minus(left), left };
}

/** Where an invoice or bill stands on this day: what is open, how it is called, and the days until it is due. */
export function standing(d: { status: string; total: Dec; amount_paid: Dec; due_date: Date }, now: Date) {
  if (d.status !== 'posted') return { state: d.status, balance: null, days_left: null };
  const balance = d.total.minus(d.amount_paid);
  const days_left = Math.round((d.due_date.getTime() - now.getTime()) / 86_400_000);
  return { state: !balance.gt(0) ? 'paid' : days_left < 0 ? 'overdue' : d.amount_paid.gt(0) ? 'partly_paid' : 'unpaid', balance, days_left };
}

/** The payments and credits on an invoice or bill. A draft is a payment someone still has to confirm. */
export async function settlements(tx: Tx, me: Ctx, side: Side, id: string) {
  const x = SIDES[side];
  const rows = await model(tx, x.alloc).findMany({ where: { [x.doc]: id }, orderBy: { created_at: 'asc' }, include: { [x.payments]: true, [x.credits]: true } });
  return rows.map((r: any) => {
    const p = r[x.payments];
    const c = r[x.credits];
    const module = p ? x.payments : x.credits;
    return { type: p ? x.paymentType : x.creditType, id: me.permissions.has(`${module}:view`) ? (p ?? c).id : null, number: (p ?? c).number, date: p ? p.payment_date : c.doc_date, method: p?.method ?? null, status: (p ?? c).status, amount: r.amount };
  });
}

/** Payments that someone still has to confirm, on any of these invoices. */
export async function toConfirm(tx: Tx, me: Ctx, invoices: string[]) {
  if (!invoices.length || !me.permissions.has('payments_received:view')) return [];
  const rows = await tx.payment_allocations.findMany({ where: { invoice_id: { in: invoices }, payments_received: { status: 'draft', deleted_at: null } }, include: { payments_received: { select: { id: true, number: true, payment_date: true, method: true, reference: true, notes: true } }, invoices: { select: { id: true, number: true } } } });
  return rows.map((r) => ({ ...r.payments_received!, amount: r.amount, invoice: r.invoices }));
}
/** A document that is going to be void: it must hold no credits, and waiting payments no longer point to it. */
export async function detach(tx: Tx, side: Side, id: string) {
  const x = SIDES[side];
  const c = await model(tx, x.credits).findFirst({ where: { [x.doc]: id, status: { not: 'void' }, deleted_at: null }, select: { number: true } });
  if (c) throw new ConflictException(`${x.creditName} ${c.number} belongs to it. Void or delete that first.`);
  await model(tx, x.alloc).deleteMany({ where: { [x.doc]: id, [x.payments]: { status: 'draft' } } });
}

/** Advances and credits that were not used yet, for all parties or one. Amounts are what the company owes them back. */
export async function credits(tx: Tx, side: Side, party?: string | string[]) {
  const x = SIDES[side];
  const only = (t: string) => (party ? Prisma.sql`AND ${raw(`${t}.${x.party}`)} = ANY (${[party].flat()}::uuid[])` : Prisma.empty);
  const part = (table: string, amount: string, alloc: string, refund: string) => Prisma.sql`
    SELECT s.${raw(x.party)} AS party, sum(s.${raw(amount)}) - coalesce(sum(a.used), 0) - coalesce(sum(r.back), 0) AS amount FROM ${raw(table)} s
      LEFT JOIN (SELECT ${raw(alloc)} AS id, sum(amount) AS used FROM ${raw(x.alloc)} WHERE ${raw(alloc)} IS NOT NULL GROUP BY 1) a ON a.id = s.id
      LEFT JOIN (SELECT ${raw(refund)} AS id, sum(amount) AS back FROM refunds WHERE ${raw(refund)} IS NOT NULL AND status = 'posted' GROUP BY 1) r ON r.id = s.id
    WHERE s.status = 'posted' AND s.deleted_at IS NULL ${only('s')} GROUP BY 1`;
  return tx.$queryRaw<{ party: string; amount: Dec }[]>`
    SELECT party, sum(amount) AS amount FROM (${part(x.payments, 'amount', 'payment_id', x.refundPayment)} UNION ALL ${part(x.credits, 'total', x.credit, x.refundCredit)}) t GROUP BY party HAVING sum(amount) <> 0`;
}

/** A ledger line that was matched with the bank statement stays as it is until the match is taken off. */
export async function notReconciled(tx: Tx, type: string, id: string) {
  const n = await tx.bank_transactions.count({ where: { deleted_at: null, journal_lines: { journals: { source_type: type, source_id: id } } } });
  if (n) throw new ConflictException('This is matched with a bank statement line. Take off the match in Banking first.');
}

/** The cash or bank account money goes through. Cash never lands in a bank account by mistake, nor the other way round. */
export async function moneyAccount(tx: Tx, method: string, chosen?: string | null) {
  const kinds = method === 'cash' ? ['cash', 'petty_cash', 'van_cash'] : ['bank'];
  const a = chosen
    ? await tx.bank_accounts.findFirst({ where: { id: chosen, deleted_at: null, is_active: true } })
    : await tx.bank_accounts.findFirst({ where: { kind: kinds[0], deleted_at: null, is_active: true }, orderBy: { created_at: 'asc' } });
  const wrong = (message: string) => new BadRequestException({ message, fields: [{ field: 'bank_account_id', message }] });
  if (!a) throw wrong('Choose an account');
  if (!kinds.includes(a.kind)) throw wrong(method === 'cash' ? 'Choose a cash account' : 'Choose a bank account');
  return a;
}
