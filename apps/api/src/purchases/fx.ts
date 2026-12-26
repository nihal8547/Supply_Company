import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import type { Ctx } from '../auth/context.js';
import { Prisma, type Tx } from '../db.js';

const D = Prisma.Decimal;
type Dec = Prisma.Decimal;
/** What one unit of the supplier's currency is worth in the company's currency. */
export const rate = z.string().trim().regex(/^\d{1,9}(\.\d{1,8})?$/, 'Enter a rate').refine((v) => Number(v) > 0, 'Enter a rate above 0');
/** The currency a supplier sells in, when it is not the company's own. */
export interface Fx { currency: string; rate: Dec; decimals: number }
interface Home { currency: string; decimals: number }

/** The newest rate that was used or entered up to a day. */
export async function lastRate(tx: Tx, currency: string, on?: Date): Promise<Dec | null> {
  const r = await tx.exchange_rates.findFirst({ where: { currency, deleted_at: null, ...(on && { rate_date: { lte: on } }) }, orderBy: { rate_date: 'desc' } }) ?? (on ? await tx.exchange_rates.findFirst({ where: { currency, deleted_at: null }, orderBy: { rate_date: 'asc' } }) : null);
  return r?.rate ?? null;
}
/** The next document of this currency starts from the rate that was used last. */
export async function keepRate(tx: Tx, me: Pick<Ctx, 'companyId' | 'userId'>, currency: string, on: Date, rate: Dec | string) {
  await tx.exchange_rates.upsert({ where: { company_id_currency_rate_date: { company_id: me.companyId, currency, rate_date: on } }, update: { rate }, create: { company_id: me.companyId, created_by: me.userId, currency, rate_date: on, rate } });
}
/** Null for a supplier who sells in the company's currency. */
export async function fxFor(tx: Tx, supplier: { name: string; currency: string | null } | null, home: Home, typed?: string | null, on?: Date): Promise<Fx | null> {
  if (!supplier?.currency || supplier.currency === home.currency) return null;
  const { decimals } = await tx.currencies.findUniqueOrThrow({ where: { code: supplier.currency } });
  const known = typed ? new D(typed) : await lastRate(tx, supplier.currency, on);
  if (!known) { const message = `Enter what 1 ${supplier.currency} is worth in ${home.currency}`; throw new BadRequestException({ message, fields: [{ field: 'exchange_rate', message }] }); }
  return { currency: supplier.currency, rate: known, decimals };
}
/** What a form needs to know of a supplier who sells in another currency. */
export async function moneyOf(tx: Tx, supplier: { currency: string | null }, home: Home) {
  if (!supplier.currency || supplier.currency === home.currency) return { currency: null, exchange_rate: null };
  return { currency: supplier.currency, exchange_rate: await lastRate(tx, supplier.currency) };
}

/** A document with the amounts as they were agreed, in its own currency, for printing and for messages. */
export function agreed<T extends Record<string, any>>(d: T, home: string): T {
  if (!d.currency || d.currency === home) return d;
  // `original` is what a document said before the company itself changed its currency.
  const own = (v: any, foreign: any, original?: any) => foreign ?? original ?? (v == null ? v : new D(v).div(d.exchange_rate ?? 1));
  const total = own(d.total, d.foreign_total, d.original_total), subtotal = own(d.subtotal, d.foreign_subtotal, d.original_subtotal), tax_total = own(d.tax_total, d.foreign_tax, d.original_tax);
  return {
    ...d, ...(d.total !== undefined && { total, subtotal, tax_total, discount_total: d.foreign_total ?? d.original_total ? new D(subtotal).plus(tax_total).minus(total) : own(d.discount_total, null) }),
    ...(d.amount !== undefined && { amount: own(d.amount, d.foreign_amount, d.original_amount) }), ...(d.amount_paid !== undefined && { amount_paid: own(d.amount_paid, d.foreign_total ? d.foreign_paid : null) }),
    ...(d.unused !== undefined && { unused: own(d.unused, d.foreign_unused) }),
    ...(d.lines && { lines: d.lines.map((l: any) => ({ ...l, unit_price: own(l.unit_price, l.foreign_price, l.original_price), line_total: own(l.line_total, l.foreign_total, l.original_total), tax_amount: own(l.tax_amount, l.foreign_tax, l.original_tax) })) }),
    ...(d.allocations && { allocations: d.allocations.map((a: any) => ({ ...a, amount: own(a.amount, a.foreign_amount), total: own(a.total, a.foreign_total, a.original_total) })) }),
    ...(d.refunds && { refunds: d.refunds.map((r: any) => ({ ...r, amount: own(r.amount, r.foreign_amount) })) }),
  };
}
