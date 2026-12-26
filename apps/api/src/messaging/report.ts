import { settings } from '../common/links.js';
import type { Tx } from '../db.js';
import { notify } from './notify.js';
import { enqueue } from './messages.js';
import { rule } from './rules.js';
import { date, money, phoneDigits } from './text.js';

/** The closed day as a message: only what was written down when the day was closed, so it never differs from the books. */
export async function reportText(tx: Tx, closingId: string): Promise<string | null> {
  const c = await tx.day_closings.findFirst({ where: { id: closingId, deleted_at: null }, include: { users: { select: { name: true } } } });
  if (!c) return null;
  const s = await settings(tx);
  const company = (await tx.companies.findFirstOrThrow({ select: { name: true } })).name;
  const d = c.summary as Record<string, any>;
  const m = (v: unknown) => money(String(v ?? 0), s.currency, s.decimals);
  const differs = !c.counted_cash.eq(c.expected_cash);
  return [
    `*${company}*`, `Daily report, ${date(c.closing_date)}`, '',
    `Sales: ${m(d.sales)} (${d.invoices} ${d.invoices === 1 ? 'invoice' : 'invoices'})`, ...(Number(d.credit_notes) ? [`Returns: ${m(d.credit_notes)}`] : []), '',
    'Money received', `• Cash: ${m(d.received_cash)}`, `• Bank: ${m(d.received_bank)}`, `• Card: ${m(d.received_card)}`, `• Cheques: ${m(d.received_cheque)}`, '',
    'Money paid', `• Suppliers: ${m(d.paid_suppliers)}`, `• Expenses: ${m(d.expenses)}`, ...(Number(d.refunds) ? [`• Refunds: ${m(d.refunds)}`] : []), '',
    `Cash counted: ${m(c.counted_cash)}`, ...(differs ? [`Difference: ${m(c.counted_cash.minus(c.expected_cash))}${c.difference_reason ? ` (${c.difference_reason})` : ''}`] : []), '',
    `Customers owe: ${m(d.receivable)}`, `We owe suppliers: ${m(d.payable)}`, '', `Closed by ${c.users.name}`,
  ].join('\n');
}
export async function ownerReport(tx: Tx, companyId: string, closingId: string) {
  const r = await rule(tx, 'owner_report');
  const body = await reportText(tx, closingId);
  if (r.mode === 'off' || !body) return;
  const s = await settings(tx);
  if (!r.recipients.length) await notify(tx, companyId, { kind: 'report_nobody', title: 'The daily report was not sent: nobody is chosen to get it', link: '/daily-report', needs: 'daily_report:edit' });
  for (const p of r.recipients) await enqueue(tx, companyId, { key: `report:${closingId}:${phoneDigits(p, s.currency)}`, purpose: 'owner_report', to: phoneDigits(p, s.currency), via: 'whatsapp', body, party: undefined });
}
