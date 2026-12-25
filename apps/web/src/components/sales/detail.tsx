'use client';
import { FileText, Pencil } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useMe } from '../me';
import { Button, Checkbox, Confirm, cx, Dialog, ErrorNote, Fact, Field, Input, linkButton, Loading, Menu, NextStep, RecordHeader, Status, Textarea, useAction, useLoad, words } from '../ui';
import { daysLeft, isOverdue, KINDS, type Doc, type Kind } from './kinds';

export function DocumentDetail({ kind, id, changed }: { kind: Kind; id: string; changed: () => void }) {
  const { t, can, money, date, today } = useMe();
  const router = useRouter();
  const k = KINDS[kind];
  const { data: d, error, reload } = useLoad<Doc>(`${k.path}/${id}`);
  const [ask, setAsk] = useState<'delete' | 'void' | 'cancel' | 'reject' | 'rejected' | 'edit' | null>(null);
  const [message, setMessage] = useState('');
  const { run, busy, error: failed } = useAction();
  if (!d) return <Loading error={error} />;
  const may = (a: string) => can(`${k.module}:${a}`);
  const url = `${k.path}/${id}`;
  const refresh = async () => { await reload(); changed(); };
  const act = (path: string, body: unknown = {}) => run(async () => { setMessage(''); await api('POST', path, body); await refresh(); });
  const mark = (status: string, reason?: string) => api('POST', `${url}/status`, { status, ...(reason && { reason }) }).then(refresh);
  const make = (path: string, to: string) => run(async () => { const r = await api<{ id: string }>('POST', path); router.push(`${to}/${r.id}`); });
  const submit = () => run(async () => { const r = await api<{ status: string; reason: string }>('POST', `${url}/submit`); setMessage(r.status === 'pending_approval' ? `Waiting for approval: ${r.reason}` : ''); await refresh(); });
  const open = kind === 'quotation' ? ['approved', 'sent', 'accepted'] : ['approved', 'partially_delivered', 'delivered'];
  const convertible = open.includes(d.status);
  const discounts = d.lines.some((l) => Number(l.discount_percent) > 0);
  const more = [
    kind === 'quotation' && may('edit') && d.status === 'approved' && <button key="s" onClick={() => run(() => mark('sent'))}>Mark as sent</button>,
    kind === 'quotation' && may('edit') && ['approved', 'sent'].includes(d.status) && <button key="a" onClick={() => run(() => mark('accepted'))}>Mark as accepted</button>,
    kind === 'quotation' && may('edit') && ['approved', 'sent'].includes(d.status) && <button key="r" onClick={() => setAsk('rejected')}>Mark as rejected</button>,
    kind === 'quotation' && may('edit') && ['approved', 'sent', 'rejected', 'expired'].includes(d.status) && <button key="n" onClick={() => make(`${url}/revise`, k.path)}>Make a new version</button>,
    kind === 'quotation' && convertible && can('invoices:create') && can('sales_orders:create') && <button key="i" onClick={() => make(`/invoices/from-quotation/${id}`, '/invoices')}>Convert to invoice</button>,
    may('edit') && d.status === 'pending_approval' && <button key="d" onClick={() => run(() => mark('draft'))}>Take back to draft</button>,
    kind === 'invoice' && may('edit') && d.status === 'posted' && <button key="e" onClick={() => setAsk('edit')}>Change due date or notes</button>,
    kind !== 'invoice' && may('edit') && ['draft', 'approved', 'sent', 'pending_approval'].includes(d.status) && <button key="c" onClick={() => setAsk('cancel')}>{`Cancel this ${k.one}`}</button>,
    kind === 'invoice' && may('delete') && d.status === 'posted' && <button key="v" className="text-red-700" onClick={() => setAsk('void')}>Void this invoice</button>,
    d.status === 'draft' && may('delete') && <button key="x" className="text-red-700" onClick={() => setAsk('delete')}>{t('Delete')}</button>,
  ].filter(Boolean);
  const paid = Number(d.amount_paid ?? 0);
  const [step, primary] = d.status === 'draft' && may('edit') ? [kind === 'invoice' ? 'Post this invoice to charge the customer.' : `Submit this ${k.one} for approval.`, <Button key="p" variant="primary" busy={busy} onClick={submit}>{kind === 'invoice' ? 'Post invoice' : 'Submit for approval'}</Button>]
    : d.status === 'pending_approval' && d.approval ? [`Waiting for approval${d.approval.reason ? `: ${d.approval.reason}` : ''}.`, d.approval.can_decide && <span key="p" className="flex gap-2"><Button variant="primary" busy={busy} onClick={() => act(`/approvals/${d.approval!.id}`, { approve: true })}>Approve</Button><Button busy={busy} onClick={() => setAsk('reject')}>Send back</Button></span>]
    : kind === 'quotation' && convertible && can('sales_orders:create') ? ['Turn this quotation into a sales order when the customer agrees.', <Button key="p" variant="primary" busy={busy} onClick={() => make(`/sales-orders/from-quotation/${id}`, '/sales-orders')}>Convert to sales order</Button>]
    : kind === 'quotation' && convertible && can('invoices:create') ? ['Turn this quotation into an invoice when the customer agrees.', <Button key="p" variant="primary" busy={busy} onClick={() => make(`/invoices/from-quotation/${id}`, '/invoices')}>Convert to invoice</Button>]
    : kind === 'sales_order' && convertible && can('invoices:create') ? ['Make an invoice for what is not billed yet.', <Button key="p" variant="primary" busy={busy} onClick={() => make(`/invoices/from-order/${id}`, '/invoices')}>Make invoice</Button>] : [null, null];
  const c = d.company;
  const fact = (label: string, v: string | null | undefined) => v && <div className="flex justify-end gap-6"><dt className="text-muted">{label}</dt><dd className="w-28 text-end">{v}</dd></div>;
  const ribbon = { draft: 'bg-slate-400', pending_approval: 'bg-amber-600', cancelled: 'bg-red-600', void: 'bg-red-600', rejected: 'bg-red-600' }[d.status as 'draft'] ?? (isOverdue(d, today) ? 'bg-orange-600' : 'bg-emerald-600');
  return (
    <>
      <RecordHeader title={d.number} sub={words(k.one)} onClose={() => router.push(k.path)}>
        {d.status === 'draft' && may('edit') && <Link href={`${url}/edit`} className={linkButton}><Pencil size={14} />{t('Edit')}</Link>}
        <Menu label={<><FileText size={15} />PDF / Print</>}><a href={`/api/v1${url}/pdf?lang=en`} target="_blank" rel="noopener">English</a><a href={`/api/v1${url}/pdf?lang=ar`} target="_blank" rel="noopener">Arabic</a></Menu>
        {!!more.length && <Menu label="More">{more}</Menu>}
      </RecordHeader>
      <div className="min-h-dvh bg-side/60 pb-10">
        {(failed || message) && <div className="px-5 pt-4">{failed ? <ErrorNote error={failed} /> : <p role="status" className="rounded-md bg-amber-50 px-3 py-2 text-amber-900">{message}</p>}</div>}
        {step && <NextStep action={primary}>{step}</NextStep>}
        {d.status === 'draft' && d.approval?.status === 'rejected' && <p className="mx-5 mt-4 rounded-md bg-red-50 px-4 py-3 text-red-800">Sent back by {d.approval.decided_by}: {d.approval.note}</p>}
        {['cancelled', 'void'].includes(d.status) && d.void_reason && <p className="mx-5 mt-4 rounded-md bg-red-50 px-4 py-3 text-red-800">{words(d.status)}: {d.void_reason}</p>}
        <dl className="mx-auto flex max-w-3xl flex-wrap gap-x-10 gap-y-3 px-5 py-5"><Fact label={t('Status')}><DocStatus r={d} />{d.is_disputed && <span className="ms-2 text-red-700">Disputed</span>}</Fact><Fact label="Margin">{d.margin_percent != null && `${Number(d.margin_percent).toFixed(1)}%`}</Fact>{kind === 'invoice' && d.status === 'posted' && <Fact label="Balance due"><b>{money(Number(d.total) - paid, true)}</b></Fact>}
          {d.related.map((r) => <Fact key={r.id} label={words(r.type)}><Link className="text-brand hover:underline" href={`${r.type === 'enquiry' ? '/enquiries' : KINDS[r.type].path}/${r.id}`}>{r.number}</Link> <Status value={r.status} /></Fact>)}</dl>
        <article className="paper" aria-label={`${words(k.one)} ${d.number}`}>
          <div aria-hidden className="ribbon"><span className={ribbon}>{isOverdue(d, today) ? 'Overdue' : d.status === 'pending_approval' ? 'Pending' : words(d.status)}</span></div>
          <div className="flex flex-wrap justify-between gap-6 ps-14 sm:ps-16">
            <div>{c.logo_url && <img src={c.logo_url} alt="" className="mb-3 max-h-14" />}<p className="text-base font-semibold">{c.name}</p><p className="whitespace-pre-line text-muted [unicode-bidi:plaintext] rtl:text-right">{[c.address, [c.phone, c.email].filter(Boolean).join(' · '), c.cr_number && `CR ${c.cr_number}`, c.tax_number && `Tax no. ${c.tax_number}`].filter(Boolean).join('\n')}</p></div>
            <div className="text-end"><p className="text-3xl font-light uppercase">{k.one}</p><p className="font-semibold">{d.number}</p></div>
          </div>
          <div className="mt-10 flex flex-wrap items-end justify-between gap-6">
            <div><p className="text-muted">{kind === 'invoice' ? 'Bill to' : 'To'}</p><Link href={`/customers/${d.customer.id}`} className="font-semibold text-brand hover:underline">{d.customer.name}</Link><p className="whitespace-pre-line text-muted [unicode-bidi:plaintext] rtl:text-right">{[d.customer.address, d.customer.phone, d.customer.tax_number && `Tax no. ${d.customer.tax_number}`].filter(Boolean).join('\n')}</p></div>
            <dl className="space-y-1">{fact('Date', date(d.doc_date))}{fact('Valid until', d.valid_until && date(d.valid_until))}{fact('Due date', d.due_date && date(d.due_date))}{fact('Delivery date', d.delivery_date && date(d.delivery_date))}{fact('Reference', d.customer_reference)}</dl>
          </div>
          <div className="mt-6 overflow-x-auto"><table className="w-full"><thead className="bg-ink text-white"><tr>{['#', 'Item & description', 'Qty', 'Rate', ...(discounts ? ['Discount'] : []), 'Amount'].map((h, i) => <th key={h} scope="col" className={cx('px-3 py-2 font-normal', i < 2 ? 'text-start' : 'text-end')}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line border-b border-line">{d.lines.map((l, i) => <tr key={l.id} className="align-top [&>td]:px-3 [&>td]:py-2.5"><td>{i + 1}</td><td><p>{l.description}</p><p className="text-xs text-muted">{l.sku}</p></td><td className="text-end tabular-nums">{Number(l.quantity)}<p className="text-xs text-muted">{l.unit}</p>{kind === 'sales_order' && Number(l.invoiced_quantity) > 0 && <p className="text-xs whitespace-nowrap text-emerald-700">{Number(l.invoiced_quantity)} invoiced</p>}</td><td className="text-end tabular-nums">{money(l.unit_price)}</td>{discounts && <td className="text-end">{Number(l.discount_percent) ? `${Number(l.discount_percent)}%` : ''}</td>}<td className="text-end tabular-nums">{money(l.line_total)}</td></tr>)}</tbody></table></div>
          <div className="mt-4 flex justify-end"><Totals d={d} paid={paid} /></div>
          {d.notes && <div className="mt-8"><p className="text-muted">Notes</p><p className="whitespace-pre-line">{d.notes}</p></div>}{d.terms && <div className="mt-5"><p className="text-muted">Terms</p><p className="whitespace-pre-line">{d.terms}</p></div>}
        </article>
        <section className="mx-auto max-w-3xl px-5 pt-8 sm:px-0"><h2 className="font-semibold">History</h2><ul className="mt-3 space-y-3 border-s border-line ps-5">{d.history.map((h) => <li key={h.id} className="relative before:absolute before:-start-[23px] before:top-1.5 before:size-1.5 before:rounded-full before:bg-brand"><p>{h.summary}</p><p className="text-xs text-muted">{h.user_name} · {date(h.created_at, true)}</p></li>)}</ul></section>
      </div>
      {ask === 'delete' && <Confirm t={t} danger title={`Delete ${d.number}?`} action={t('Delete')} onClose={() => setAsk(null)} onConfirm={async () => { await api('DELETE', url); changed(); router.push(k.path); }}>{kind === 'invoice' ? 'This draft is removed. Its quantities go back to the sales order.' : 'You can bring it back from Trash for 30 days.'}</Confirm>}
      {ask === 'void' && <Reason title={`Void ${d.number}?`} text="The invoice stays in your records with a reversing entry in the accounts. The customer no longer owes it." action="Void invoice" onClose={() => setAsk(null)} onSave={async (reason) => { await api('POST', `${url}/void`, { reason }); await refresh(); }} />}
      {ask === 'cancel' && <Reason title={`Cancel ${d.number}?`} text="It stays in the list as cancelled and cannot be used any more." action={`Cancel ${k.one}`} onClose={() => setAsk(null)} onSave={(r) => mark('cancelled', r)} />}
      {ask === 'rejected' && <Reason title="Why did the customer reject it?" action="Mark as rejected" onClose={() => setAsk(null)} onSave={(r) => mark('rejected', r)} />}
      {ask === 'reject' && d.approval && <Reason title={`Send ${d.number} back?`} text="It becomes a draft again, with your reason shown to the person who made it." action="Send back" onClose={() => setAsk(null)} onSave={async (note) => { await api('POST', `/approvals/${d.approval!.id}`, { approve: false, note }); await refresh(); }} />}
      {ask === 'edit' && <EditPosted d={d} url={url} onClose={() => setAsk(null)} onDone={refresh} />}
    </>
  );
}
/** Status as people say it: an open invoice shows when it is due. */
export function DocStatus({ r }: { r: { status: string; total: string; amount_paid?: string; due_date?: string } }) {
  const { today } = useMe();
  if (r.status !== 'posted') return <Status value={r.status} />;
  const left = daysLeft(r, today) ?? 0;
  if (Number(r.amount_paid) >= Number(r.total)) return <Status value="paid" />;
  const days = `${Math.abs(left)} ${Math.abs(left) === 1 ? 'day' : 'days'}`;
  return left < 0 ? <Status value="overdue">Overdue by {days}</Status> : <Status value="posted">{left ? `Due in ${days}` : 'Due today'}</Status>;
}
function Totals({ d, paid }: { d: Doc; paid: number }) {
  const { money } = useMe();
  const row = (label: string, v: string | number, bold = false) => <div className={bold ? 'flex justify-between rounded bg-side px-3 py-2 font-semibold' : 'flex justify-between px-3'}><dt>{label}</dt><dd className="tabular-nums">{money(v, bold)}</dd></div>;
  return <dl className="w-72 space-y-2">{row('Subtotal', d.subtotal)}{Number(d.discount_total) > 0 && row('Discount', `-${d.discount_total}`)}{Number(d.tax_total) > 0 && row('Tax', d.tax_total)}{row('Total', d.total, true)}{paid > 0 && <>{row('Paid', paid)}{row('Balance due', Number(d.total) - paid, true)}</>}</dl>;
}
export function Reason({ title, text, action, onSave, onClose }: { title: string; text?: string; action: string; onSave: (reason: string) => Promise<unknown>; onClose: () => void }) {
  const { t } = useMe();
  const [v, set] = useState('');
  const { run, busy, error } = useAction();
  return <Dialog title={title} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await onSave(v.trim()); onClose(); }); }}>{text && <p className="text-muted">{text}</p>}<Field label="Reason" required>{(p) => <Textarea {...p} autoFocus required maxLength={500} value={v} onChange={(e) => set(e.target.value)} />}</Field><ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Close')}</Button><Button type="submit" variant="danger" busy={busy}>{action}</Button></div></form></Dialog>;
}
function EditPosted({ d, url, onClose, onDone }: { d: Doc; url: string; onClose: () => void; onDone: () => Promise<void> }) {
  const { t } = useMe();
  const [v, set] = useState({ due_date: d.due_date!.slice(0, 10), notes: d.notes ?? '', is_disputed: !!d.is_disputed });
  const { run, busy, error } = useAction();
  return <Dialog title={`Change ${d.number}`} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('PATCH', `${url}/posted`, v); await onDone(); onClose(); }); }}><p className="text-muted">Items and amounts of a posted invoice cannot change. Void it and make a new one instead.</p><Field label="Due date" required>{(p) => <Input {...p} type="date" required value={v.due_date} onChange={(e) => set({ ...v, due_date: e.target.value })} />}</Field><Field label="Notes">{(p) => <Textarea {...p} value={v.notes} onChange={(e) => set({ ...v, notes: e.target.value })} />}</Field><Checkbox label="The customer disputes this invoice" hint="No payment reminders are sent while this is on." checked={v.is_disputed} onChange={(e) => set({ ...v, is_disputed: e.target.checked })} /><ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>;
}
