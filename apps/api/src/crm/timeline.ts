import type { Ctx } from '../auth/context.js';
import { inBranch, visible, visibleChats } from '../common/scope.js';
import { Prisma, type Tx } from '../db.js';

export interface Event { kind: string; id: string; at: Date; title: string | null; status: string | null; amount: Prisma.Decimal | null; by: string | null; link: string }
const SIZE = 30;

/** Everything that happened with a customer, newest first, as far as this person may see it. `before` is where the page before ended. */
export async function timeline(tx: Tx, me: Ctx, customer_id: string, q: { before?: string; what?: 'documents' | 'messages' }) {
  const until = q.before ? new Date(q.before) : undefined;
  const take = SIZE + 1;
  const at = { customer_id, created_at: { lt: until } };
  const last = { orderBy: { created_at: 'desc' as const }, take };
  const may = (module: string) => q.what !== 'messages' && me.modules.has(module) && me.permissions.has(`${module}:view`);
  const all: Event[] = [];
  const by = new Map<Event, string | null>();
  const add = (kind: string, link: string, rows: { id: string; created_at: Date; created_by?: string | null; status?: string; number?: string; total?: Prisma.Decimal; amount?: Prisma.Decimal; title?: string | null }[]) => {
    for (const r of rows) { const e: Event = { kind, id: r.id, at: r.created_at, title: r.title ?? r.number ?? null, status: r.status ?? null, amount: r.total ?? r.amount ?? null, by: null, link: `${link}/${r.id}` }; all.push(e); by.set(e, r.created_by ?? null); }
  };
  const mine = (owner: 'salesman_id' | 'assigned_to' | null = 'salesman_id', branch = true) => ({ AND: visible(me, owner, branch) });

  if (may('enquiries')) add('enquiry', '/enquiries', (await tx.enquiries.findMany({ where: { ...at, ...mine('assigned_to', false) }, ...last })).map((r) => ({ ...r, title: `${r.number}: ${r.subject}` })));
  if (may('quotations')) add('quotation', '/quotations', await tx.quotations.findMany({ where: { ...at, ...mine() }, ...last }));
  if (may('sales_orders')) add('sales_order', '/sales-orders', await tx.sales_orders.findMany({ where: { ...at, ...mine() }, ...last }));
  if (may('delivery_notes')) {
    const where = { customer_id, AND: [...visible(me, null, false), inBranch(me)] };
    add('delivery_note', '/delivery-notes', await tx.delivery_notes.findMany({ where: { ...where, created_at: at.created_at }, ...last }));
    // Signing is a moment of its own, often days after the note was written.
    const signed = await tx.delivery_notes.findMany({ where: { ...where, delivered_at: { not: null, lt: until } }, orderBy: { delivered_at: 'desc' }, take });
    add('delivered', '/delivery-notes', signed.map((r) => ({ id: r.id, created_at: r.delivered_at!, title: r.received_by ? `${r.number}: ${r.received_by}` : r.number })));
  }
  if (may('invoices')) add('invoice', '/invoices', await tx.invoices.findMany({ where: { ...at, ...mine() }, ...last }));
  if (may('payments_received')) add('payment', '/payments-received', await tx.payments_received.findMany({ where: { ...at, ...mine() }, ...last }));
  if (may('credit_notes')) add('credit_note', '/credit-notes', await tx.credit_notes.findMany({ where: { ...at, ...mine() }, ...last }));
  if (may('follow_ups')) add('follow_up', '/follow-ups', (await tx.follow_ups.findMany({ where: { ...at, deleted_at: null, ...(me.ownRecordsOnly && { OR: [{ created_by: me.userId }, { customers: { OR: [{ salesman_id: me.userId }, { created_by: me.userId }] } }] }) }, ...last })).map((r) => ({ ...r, title: r.notes })));
  if (q.what !== 'documents' && me.modules.has('inbox') && me.permissions.has('inbox:view')) {
    const rows = await tx.messages.findMany({ where: { created_at: at.created_at, deleted_at: null, conversations: { AND: [{ customer_id }, visibleChats(me)] } }, ...last, include: { conversations: { select: { id: true, channels: { select: { kind: true } } } } } });
    for (const r of rows) all.push({ kind: `${r.conversations.channels.kind}_${r.direction}`, id: r.id, at: r.created_at, title: (r.subject || r.body || r.file_name || '').slice(0, 300) || null, status: null, amount: null, by: r.author_name, link: `/inbox/${r.conversations.id}` });
  }

  all.sort((a, b) => b.at.getTime() - a.at.getTime());
  // Things saved in one step have the same time; a page never ends between them.
  let end = Math.min(SIZE, all.length);
  while (end < all.length && all[end]!.at.getTime() === all[end - 1]!.at.getTime()) end++;
  const rows = all.slice(0, end);
  const people = new Map((await tx.users.findMany({ where: { id: { in: [...new Set(rows.flatMap((r) => by.get(r) ?? []))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  for (const r of rows) r.by ??= people.get(by.get(r) ?? '') ?? null;
  return { rows, next: end < all.length ? rows.at(-1)!.at : null };
}
