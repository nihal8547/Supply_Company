import type { Ctx } from '../auth/context.js';
import { nextNumber } from '../common/numbers.js';
import { Prisma, type Tx } from '../db.js';

type Amount = Prisma.Decimal | number | string;
export interface Entry { account: string; debit?: Amount; credit?: Amount; customer_id?: string | null; supplier_id?: string | null; description?: string }

/**
 * Posts one journal. `account` is a system key ("sales") or an account id. Zero lines are dropped, and a
 * negative amount moves to the other side. The database refuses the transaction if the two sides differ.
 */
export async function post(tx: Tx, me: Pick<Ctx, 'companyId' | 'userId'>, j: { date: Date; memo: string; type: string; id: string; reverses?: string }, entries: Entry[]) {
  const lines = entries
    .map((e) => ({ ...e, net: new Prisma.Decimal(e.debit ?? 0).minus(e.credit ?? 0) }))
    .filter((e) => !e.net.isZero());
  if (!lines.length) return null;
  const accounts = await tx.accounts.findMany({ select: { id: true, system_key: true } });
  const id = (a: string) => {
    const found = accounts.find((x) => x.system_key === a || x.id === a);
    if (!found) throw new Error(`Unknown account ${a}`);
    return found.id;
  };
  const journal = await tx.journals.create({
    data: { company_id: me.companyId, created_by: me.userId, number: await nextNumber(tx, 'journal'), journal_date: j.date, memo: j.memo, source_type: j.type, source_id: j.id, reverses_id: j.reverses },
  });
  await tx.journal_lines.createMany({
    data: lines.map((l) => ({
      company_id: me.companyId, journal_id: journal.id, account_id: id(l.account), customer_id: l.customer_id, supplier_id: l.supplier_id, description: l.description,
      debit: l.net.isPositive() ? l.net : 0, credit: l.net.isNegative() ? l.net.neg() : 0,
    })),
  });
  return journal;
}

/** Every posting takes a journal number, so holding that row means nothing is posted until this is done. */
export const holdLedger = (tx: Tx) => tx.$queryRaw`SELECT 1 FROM number_sequences WHERE document_type = 'journal' FOR UPDATE`;

/** The given day, or the first day after it that is still open: a closed day and a locked month take no more entries. */
export async function openDay(tx: Tx, date: Date): Promise<Date> {
  const closed = await tx.day_closings.findFirst({ where: { deleted_at: null }, orderBy: { closing_date: 'desc' }, select: { closing_date: true } });
  const locked = await tx.accounting_periods.findFirst({ where: { status: 'locked' }, orderBy: { ends_on: 'desc' }, select: { ends_on: true } });
  const last = Math.max(+(closed?.closing_date ?? 0), +(locked?.ends_on ?? 0));
  return +date > last ? date : new Date(last + 86_400_000);
}

/** Cancels everything a document posted, with equal and opposite journals, on the same day unless that day is closed. */
export async function reverse(tx: Tx, me: Pick<Ctx, 'companyId' | 'userId'>, type: string, sourceId: string, date: Date, memo: string) {
  date = await openDay(tx, date);
  const journals = await tx.journals.findMany({ where: { source_type: type, source_id: sourceId, reverses_id: null, status: 'posted' }, include: { journal_lines: true } });
  const done = new Set((await tx.journals.findMany({ where: { reverses_id: { in: journals.map((j) => j.id) } }, select: { reverses_id: true } })).map((r) => r.reverses_id));
  for (const j of journals.filter((x) => !done.has(x.id))) {
    await post(tx, me, { date, memo, type, id: sourceId, reverses: j.id }, j.journal_lines.map((l) => ({ account: l.account_id, debit: l.credit, credit: l.debit, customer_id: l.customer_id, supplier_id: l.supplier_id })));
  }
}
