import { NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import type { Ctx } from '../auth/context.js';
import { settings } from '../common/links.js';
import { day, today, visibleCustomers } from '../common/scope.js';
import { Prisma, type Tx } from '../db.js';
import { foreignOf } from './settle.js';

export type Side = 'customer' | 'supplier';
export const periodInput = z.strictObject({ from: z.iso.date().optional(), to: z.iso.date().optional() });
export interface Period { from?: string | Date | null; to?: string | Date | null }
interface Line { date: Date; kind: string; number: string; debit: Prisma.Decimal; credit: Prisma.Decimal }

/**
 * Every invoice and payment in date order, with a running balance. For a supplier the balance is what the company owes,
 * in the currency of the supplier, so it can be compared with the statement they send.
 */
export async function statement(tx: Tx, side: Side, id: string, p: Period) {
  const [from, to] = [p.from ? day(p.from) : null, p.to ? day(p.to) : null];
  const until = to ?? day('2999-12-31');
  const currency = await foreignOf(tx, side, id);
  const rows = await tx.$queryRaw<Line[]>(currency ? Prisma.sql`
    SELECT * FROM (
      SELECT doc_date AS date, 'bill' AS kind, coalesce(nullif(supplier_invoice_number, ''), number) AS number, foreign_total AS debit, 0::numeric AS credit FROM bills WHERE supplier_id = ${id}::uuid AND status = 'posted'
      UNION ALL SELECT payment_date, 'payment', number, 0, foreign_amount FROM payments_made WHERE supplier_id = ${id}::uuid AND status = 'posted'
      UNION ALL SELECT doc_date, 'supplier_credit', number, 0, foreign_total FROM supplier_credits WHERE supplier_id = ${id}::uuid AND status = 'posted'
      UNION ALL SELECT refund_date, 'refund', number, foreign_amount, 0 FROM refunds WHERE supplier_id = ${id}::uuid AND status = 'posted') t
    WHERE date <= ${until}::date ORDER BY date, kind, number` : side === 'customer' ? Prisma.sql`
    SELECT * FROM (
      SELECT doc_date AS date, 'invoice' AS kind, number, total AS debit, 0::numeric AS credit FROM invoices WHERE customer_id = ${id}::uuid AND status = 'posted'
      UNION ALL SELECT payment_date, 'payment', number, 0, amount FROM payments_received WHERE customer_id = ${id}::uuid AND status = 'posted'
      UNION ALL SELECT doc_date, 'credit_note', number, 0, total FROM credit_notes WHERE customer_id = ${id}::uuid AND status = 'posted'
      UNION ALL SELECT refund_date, 'refund', number, amount, 0 FROM refunds WHERE customer_id = ${id}::uuid AND status = 'posted') t
    WHERE date <= ${until}::date ORDER BY date, kind, number` : Prisma.sql`
    SELECT * FROM (
      SELECT doc_date AS date, 'bill' AS kind, coalesce(nullif(supplier_invoice_number, ''), number) AS number, total AS debit, 0::numeric AS credit FROM bills WHERE supplier_id = ${id}::uuid AND status = 'posted'
      UNION ALL SELECT payment_date, 'payment', number, 0, amount FROM payments_made WHERE supplier_id = ${id}::uuid AND status = 'posted'
      UNION ALL SELECT doc_date, 'supplier_credit', number, 0, total FROM supplier_credits WHERE supplier_id = ${id}::uuid AND status = 'posted'
      UNION ALL SELECT refund_date, 'refund', number, amount, 0 FROM refunds WHERE supplier_id = ${id}::uuid AND status = 'posted'
      UNION ALL SELECT j.journal_date, 'exchange_difference', j.number, l.credit, l.debit FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN accounts a ON a.id = l.account_id WHERE l.supplier_id = ${id}::uuid AND a.system_key = 'payable' AND j.source_type = 'exchange_difference') t
    WHERE date <= ${until}::date ORDER BY date, kind, number`);
  let balance = new Prisma.Decimal(0);
  let opening = balance;
  const lines: (Line & { balance: Prisma.Decimal })[] = [];
  for (const r of rows) {
    balance = balance.plus(r.debit).minus(r.credit);
    if (from && r.date < from) opening = balance;
    else lines.push({ ...r, balance });
  }
  return { currency, opening, closing: balance, lines };
}

/** The same statement as a document that can be printed. */
export async function statementDoc(tx: Tx, me: Ctx, side: Side, id: string, p: Period) {
  const s = await settings(tx);
  const party = side === 'customer'
    ? await tx.customers.findFirst({ where: { id, AND: visibleCustomers(me) }, include: { addresses: { where: { is_default: true }, take: 1 } } }).then((c) => c && { ...c, address: c.addresses[0]?.line1 ?? null })
    : await tx.suppliers.findFirst({ where: { id, deleted_at: null } }).then((c) => c && { ...c, name_ar: null, document_language: null });
  if (!party) throw new NotFoundException(side === 'customer' ? 'Customer not found' : 'Supplier not found');
  const r = await statement(tx, side, id, p);
  const now = today(s.timezone);
  const last = r.lines.at(-1)?.date ?? now;
  return { ...r, currency: r.currency ?? s.currency, side, number: party.code, status: 'posted', doc_date: now, customer: party, from: p.from ? day(p.from) : (r.lines[0]?.date ?? now), to: p.to ? day(p.to) : last > now ? last : now };
}
