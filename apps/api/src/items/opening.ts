import { ConflictException } from '@nestjs/common';
import type { Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { settings } from '../common/links.js';
import { nextNumber } from '../common/numbers.js';
import { day } from '../common/scope.js';
import { Prisma, type Tx } from '../db.js';
import { post, reverse } from '../ledger/ledger.js';
import { fxFor } from '../purchases/fx.js';

export interface Old { party_id: string; number: string; doc_date: string; due_date: string; amount: string; full_amount: string | null }
const D = Prisma.Decimal;
const same = (number: string): Prisma.invoicesWhereInput => ({ is_opening: true, OR: [{ number: `OLD-${number}` }, { number: { startsWith: `OLD-${number}/` } }] });
export const oldInvoiceExists = async (tx: Tx, number: string) => !!(await tx.invoices.count({ where: { ...same(number), status: { not: 'void' } } }));
export const oldBillExists = async (tx: Tx, supplier_id: string, number: string) => !!(await tx.bills.count({ where: { supplier_id, supplier_invoice_number: { equals: number, mode: 'insensitive' }, status: { not: 'void' }, deleted_at: null } }));

/** An invoice from the program used before, with what is still open of it. Nothing is sent, sold or taken from stock. */
export async function oldInvoice(tx: Tx, me: Ctx, o: Old) {
  const s = await settings(tx);
  const c = await tx.customers.findUniqueOrThrow({ where: { id: o.party_id } });
  const total = new D(o.amount);
  // The old number stays readable, and can never be the next number of this program. One that was taken back may come again.
  if (await oldInvoiceExists(tx, o.number)) throw new ConflictException(`Old invoice ${o.number} was already brought over`);
  const used = await tx.invoices.count({ where: same(o.number) });
  const number = `OLD-${o.number}${used ? `/${used + 1}` : ''}`;
  const d = await tx.invoices.create({ data: { company_id: me.companyId, created_by: me.userId, number, customer_id: c.id, salesman_id: c.salesman_id, branch_id: c.branch_id, doc_date: day(o.doc_date), due_date: day(o.due_date), currency: s.currency, subtotal: total, total, status: 'posted', posted_at: new Date(), is_opening: true } });
  await tx.invoice_items.create({ data: { company_id: me.companyId, invoice_id: d.id, line_no: 1, description: text(o), quantity: 1, unit_price: total, line_total: total } });
  await post(tx, me, { date: d.doc_date, memo: `Open amount of old invoice ${o.number}`, type: 'invoice', id: d.id }, [{ account: 'receivable', debit: total, customer_id: c.id }, { account: 'opening_equity', credit: total }]);
  await audit(tx, me, 'create', 'invoice', d.id, `Brought over old invoice ${o.number}`);
  return d.id;
}
export async function oldBill(tx: Tx, me: Ctx, o: Old) {
  if (await oldBillExists(tx, o.party_id, o.number)) throw new ConflictException(`Bill ${o.number} was already entered`);
  const s = await settings(tx);
  // The amount in the file is what the supplier's paper says, so it is in the supplier's currency.
  const fx = await fxFor(tx, await tx.suppliers.findUniqueOrThrow({ where: { id: o.party_id } }), s, null, day(o.doc_date));
  const owed = new D(o.amount);
  const total = fx ? owed.mul(fx.rate).toDecimalPlaces(s.decimals, D.ROUND_HALF_UP) : owed;
  const account = await tx.accounts.findFirstOrThrow({ where: { system_key: 'opening_equity' } });
  const d = await tx.bills.create({ data: { company_id: me.companyId, created_by: me.userId, number: await nextNumber(tx, 'bill'), supplier_invoice_number: o.number, supplier_id: o.party_id, doc_date: day(o.doc_date), due_date: day(o.due_date), currency: fx?.currency ?? s.currency, ...(fx && { exchange_rate: fx.rate, foreign_subtotal: owed, foreign_tax: 0, foreign_total: owed }), subtotal: total, total, status: 'posted', posted_at: new Date(), is_opening: true } });
  await tx.bill_items.create({ data: { company_id: me.companyId, bill_id: d.id, line_no: 1, description: text(o), quantity: 1, unit_price: total, line_total: total, ...(fx && { foreign_price: owed, foreign_total: owed, foreign_tax: 0 }), account_id: account.id } });
  await post(tx, me, { date: d.doc_date, memo: `Open amount of old bill ${o.number}`, type: 'bill', id: d.id }, [{ account: 'payable', credit: total, supplier_id: o.party_id }, { account: 'opening_equity', debit: total }]);
  await audit(tx, me, 'create', 'bill', d.id, `Brought over old bill ${o.number}`);
  return d.id;
}
const text = (o: Old) => `Open amount of ${o.number}${o.full_amount && !new D(o.full_amount).eq(o.amount) ? ` (was ${o.full_amount})` : ''}`;

/** Takes them back while nothing was paid on them. The entries stay in the ledger with their opposite. */
export async function dropOld(tx: Tx, me: Ctx, side: 'invoice' | 'bill', ids: string[]) {
  const where = { where: { id: { in: ids }, status: 'posted' } };
  const rows = side === 'invoice' ? await tx.invoices.findMany(where) : await tx.bills.findMany(where);
  for (const d of rows) {
    if (d.amount_paid.gt(0)) throw new ConflictException(`Something was already paid on ${d.number}`);
    if (side === 'invoice' && (await tx.credit_notes.count({ where: { invoice_id: d.id, status: { not: 'void' }, deleted_at: null } }))) throw new ConflictException(`${d.number} has a credit note`);
    if (side === 'bill' && (await tx.supplier_credits.count({ where: { bill_id: d.id, status: { not: 'void' }, deleted_at: null } }))) throw new ConflictException(`${d.number} has a supplier credit`);
    await reverse(tx, me, side, d.id, d.doc_date, `Import undone: ${d.number}`);
    const data = { status: 'void', void_reason: 'Import undone', voided_at: new Date() };
    if (side === 'invoice') await tx.invoices.update({ where: { id: d.id }, data }); else await tx.bills.update({ where: { id: d.id }, data });
  }
}

export interface Advance { party_id: string; doc_date: string; amount: string; reference: string | null }
const paid = (side: 'customer' | 'supplier', a: Advance) => ({ method: 'opening', status: { not: 'void' }, payment_date: day(a.doc_date), reference: a.reference, ...(side === 'customer' ? { amount: a.amount } : { OR: [{ amount: a.amount }, { foreign_amount: a.amount }] }) });
export const advanceExists = async (tx: Tx, side: 'customer' | 'supplier', a: Advance) =>
  !!(side === 'customer' ? await tx.payments_received.count({ where: { ...paid(side, a), customer_id: a.party_id } }) : await tx.payments_made.count({ where: { ...paid(side, a), supplier_id: a.party_id } }));
/** Money that was paid in advance before the start here. It can be used on invoices like any other payment, but no cash box or bank here took it. */
export async function advance(tx: Tx, me: Ctx, side: 'customer' | 'supplier', a: Advance) {
  const s = await settings(tx);
  const own = { company_id: me.companyId, created_by: me.userId, payment_date: day(a.doc_date), method: 'opening', reference: a.reference, status: 'posted' };
  let p;
  if (side === 'customer') {
    const c = await tx.customers.findUniqueOrThrow({ where: { id: a.party_id } });
    p = await tx.payments_received.create({ data: { ...own, number: await nextNumber(tx, 'payment_received'), customer_id: c.id, amount: a.amount, currency: s.currency, salesman_id: c.salesman_id } });
  } else {
    const fx = await fxFor(tx, await tx.suppliers.findUniqueOrThrow({ where: { id: a.party_id } }), s, null, day(a.doc_date));
    p = await tx.payments_made.create({ data: { ...own, number: await nextNumber(tx, 'payment_made'), supplier_id: a.party_id, currency: fx?.currency ?? s.currency, amount: fx ? new D(a.amount).mul(fx.rate).toDecimalPlaces(s.decimals, D.ROUND_HALF_UP) : a.amount, ...(fx && { exchange_rate: fx.rate, foreign_amount: a.amount }) } });
  }
  const type = side === 'customer' ? 'payment_received' : 'payment_made';
  const sign = side === 'customer' ? 1 : -1;
  await post(tx, me, { date: p.payment_date, memo: `Paid in advance before the start: ${p.number}`, type, id: p.id }, [{ account: 'opening_equity', debit: p.amount.mul(sign) }, { account: side === 'customer' ? 'receivable' : 'payable', credit: p.amount.mul(sign), [`${side}_id`]: a.party_id }]);
  await audit(tx, me, 'create', type, p.id, `Brought over the advance ${p.number}`);
  return p.id;
}
export async function dropAdvances(tx: Tx, me: Ctx, side: 'customer' | 'supplier', ids: string[]) {
  const where = { where: { id: { in: ids }, status: 'posted' } };
  const rows = side === 'customer' ? await tx.payments_received.findMany(where) : await tx.payments_made.findMany(where);
  for (const p of rows) {
    const used = side === 'customer' ? (await tx.payment_allocations.count({ where: { payment_id: p.id } })) + (await tx.refunds.count({ where: { payment_received_id: p.id, status: 'posted' } })) : (await tx.bill_allocations.count({ where: { payment_id: p.id } })) + (await tx.refunds.count({ where: { payment_made_id: p.id, status: 'posted' } }));
    if (used) throw new ConflictException(`${p.number} was already used or given back`);
    await reverse(tx, me, side === 'customer' ? 'payment_received' : 'payment_made', p.id, p.payment_date, `Import undone: ${p.number}`);
    const data = { status: 'void', void_reason: 'Import undone' };
    if (side === 'customer') await tx.payments_received.update({ where: { id: p.id }, data }); else await tx.payments_made.update({ where: { id: p.id }, data });
  }
}
