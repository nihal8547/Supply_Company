/** A document as it was agreed, in its own currency. The books keep every amount in the company's currency next to it. */
interface Priced { currency?: string | null; exchange_rate?: string | null; total?: string; subtotal?: string; discount_total?: string; tax_total?: string; amount?: string; amount_paid?: string; balance?: string | null; unused?: string; foreign_total?: string | null; foreign_subtotal?: string | null; foreign_tax?: string | null; foreign_amount?: string | null; foreign_paid?: string | null; foreign_balance?: string | null; foreign_unused?: string | null; lines?: object[]; allocations?: object[]; refunds?: object[]; settlements?: object[] }
type Part = Record<string, string | null | undefined>;
export function agreed<T extends object>(doc: T, home: string | undefined): T {
  const d = doc as T & Priced;
  if (!d.currency || d.currency === home) return doc;
  // Made before the company changed its currency: only its PDF still shows the old one.
  if (!d.foreign_total && !d.foreign_amount) return { ...doc, currency: home };
  const own = (v: string | null | undefined, foreign: string | null | undefined) => foreign ?? (v == null ? v : String(Number(v) / Number(d.exchange_rate || 1)));
  const [total, subtotal, tax_total] = [own(d.total, d.foreign_total), own(d.subtotal, d.foreign_subtotal), own(d.tax_total, d.foreign_tax)];
  const each = (rows: object[] | undefined, map: (r: Part) => Part) => rows?.map((r) => ({ ...r, ...map(r as Part) }));
  return {
    ...d, total, subtotal, tax_total, discount_total: d.foreign_subtotal ? String(Number(subtotal) + Number(tax_total) - Number(total)) : own(d.discount_total, null),
    amount: own(d.amount, d.foreign_amount), amount_paid: own(d.amount_paid, d.foreign_total ? d.foreign_paid : null), balance: own(d.balance, d.foreign_balance), unused: own(d.unused, d.foreign_unused),
    lines: each(d.lines, (l) => ({ unit_price: own(l.unit_price, l.foreign_price), line_total: own(l.line_total, l.foreign_total) })),
    allocations: each(d.allocations, (a) => ({ amount: own(a.amount, a.foreign_amount), total: own(a.total, a.foreign_total) })),
    refunds: each(d.refunds, (r) => ({ amount: own(r.amount, r.foreign_amount) })), settlements: each(d.settlements, (r) => ({ amount: own(r.amount, r.foreign_amount) })),
  };
}
