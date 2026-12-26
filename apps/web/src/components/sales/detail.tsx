'use client';
import { Pencil } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useMe } from '../me';
import { DocFacts, History, Paper, PdfMenu, Stopped, Totals, under } from '../paper';
import { OrderFromSales } from '../purchases/from-sales';
import { ClaimDialog, Claims, SendButton, SentLine, useSending } from '../messaging/send';
import { useWarehouses } from '../stock/parts';
import { Button, Checkbox, Confirm, Dialog, ErrorNote, Fact, Field, Input, linkButton, Loading, Menu, NextStep, primaryLink, RecordHeader, Status, Textarea, useAction, useLoad, words } from '../ui';
import { Settlements, WaitingPayments } from '../accounts/settle';
import { OrderFiles } from './files';
import { SalespersonField } from './salesperson';
import { KINDS, type Doc, type Kind } from './kinds';

export function DocumentDetail({ kind, id, changed }: { kind: Kind; id: string; changed: () => void }) {
  const { t, can, money, date, modules } = useMe();
  const router = useRouter();
  const k = KINDS[kind];
  const several = useWarehouses().length > 1;
  const { data: d, error, reload } = useLoad<Doc>(`${k.path}/${id}`);
  const [ask, setAsk] = useState<'delete' | 'void' | 'cancel' | 'reject' | 'rejected' | 'edit' | 'po' | 'revise' | 'reopen' | 'claim' | null>(null);
  const [message, setMessage] = useState('');
  const { run, busy, error: failed } = useAction();
  const sending = useSending(kind, id, d?.status);
  if (!d) return <Loading error={error} />;
  const may = (a: string) => can(`${k.module}:${a}`);
  const url = `${k.path}/${id}`;
  const refresh = async () => { await Promise.all([reload(), sending.reload()]); changed(); };
  const act = (path: string, body: unknown = {}) => run(async () => { setMessage(''); await api('POST', path, body); await refresh(); });
  const mark = (status: string, reason?: string) => api('POST', `${url}/status`, { status, ...(reason && { reason }) }).then(refresh);
  const make = (path: string, to: string) => run(async () => { const r = await api<{ id: string }>('POST', path); router.push(`${to}/${r.id}`); });
  const submit = () => run(async () => { const r = await api<{ status: string; reason: string }>('POST', `${url}/submit`); setMessage(r.status === 'pending_approval' ? `Waiting for approval: ${r.reason}` : ''); await refresh(); });
  const open = kind === 'quotation' ? ['approved', 'sent', 'accepted'] : ['approved', 'partially_delivered', 'delivered'];
  const convertible = open.includes(d.status);
  const discounts = d.lines.some((l) => Number(l.discount_percent) > 0);
  // What Edit means once a document is no longer a draft: back to draft, a new version, or only the due date and notes.
  const change = d.status === 'pending_approval' ? () => run(async () => { await mark('draft'); router.push(`${url}/edit`); })
    : kind === 'quotation' && ['approved', 'sent', 'rejected', 'expired'].includes(d.status) ? () => setAsk('revise')
    : kind === 'sales_order' && d.status === 'approved' ? () => setAsk('reopen')
    : kind === 'invoice' && d.status === 'posted' ? () => setAsk('edit') : null;
  const deliverable = kind === 'sales_order' && ['approved', 'partially_delivered', 'invoiced'].includes(d.status) && can('delivery_notes:create') && d.lines.some((l) => Number(l.delivered_quantity) < Number(l.quantity));
  const more = [
    kind === 'quotation' && may('edit') && d.status === 'approved' && <button key="s" onClick={() => run(() => mark('sent'))}>Mark as sent</button>,
    kind === 'quotation' && may('edit') && ['approved', 'sent'].includes(d.status) && <button key="a" onClick={() => run(() => mark('accepted'))}>Mark as accepted</button>,
    kind === 'quotation' && may('edit') && ['approved', 'sent'].includes(d.status) && <button key="r" onClick={() => setAsk('rejected')}>Mark as rejected</button>,
    kind === 'quotation' && convertible && can('invoices:create') && can('sales_orders:create') && <button key="i" onClick={() => make(`/invoices/from-quotation/${id}`, '/invoices')}>Convert to invoice</button>,
    kind !== 'invoice' && convertible && can('purchase_orders:create') && <button key="po" onClick={() => setAsk('po')}>Create purchase order</button>,
    kind === 'sales_order' && deliverable && can('invoices:create') && open.includes(d.status) && <button key="oi" onClick={() => make(`/invoices/from-order/${id}`, '/invoices')}>Make invoice</button>,
    may('edit') && d.status === 'pending_approval' && <button key="d" onClick={() => run(() => mark('draft'))}>Take back to draft</button>,
    kind !== 'invoice' && may('edit') && ['draft', 'approved', 'sent', 'pending_approval'].includes(d.status) && <button key="c" onClick={() => setAsk('cancel')}>{`Cancel this ${k.one}`}</button>,
    kind === 'invoice' && d.status === 'posted' && can('credit_notes:create') && <Link key="cn" href={`/credit-notes/new?invoice=${id}`}>Create credit note</Link>,
    kind === 'invoice' && d.status === 'posted' && Number(d.balance) > 0 && modules.includes('payments_received') && !sending.data?.claims.length && <button key="cl" onClick={() => setAsk('claim')}>Customer says it is paid</button>,
    kind === 'invoice' && d.status === 'posted' && can('recurring_invoices:create') && <Link key="rp" href={`/recurring-invoices/new?invoice=${id}`}>Make recurring</Link>,
    kind === 'invoice' && may('delete') && d.status === 'posted' && <button key="v" className="text-red-700" onClick={() => setAsk('void')}>Void this invoice</button>,
    d.status === 'draft' && may('delete') && <button key="x" className="text-red-700" onClick={() => setAsk('delete')}>{t('Delete')}</button>,
  ].filter(Boolean);
  const [step, primary] = d.status === 'draft' && may('edit') ? [kind === 'invoice' ? 'Post this invoice to charge the customer.' : `Submit this ${k.one} for approval.`, <Button key="p" variant="primary" busy={busy} onClick={submit}>{kind === 'invoice' ? 'Post invoice' : 'Submit for approval'}</Button>]
    : d.status === 'pending_approval' && d.approval ? [`Waiting for approval${d.approval.reason ? `: ${d.approval.reason}` : ''}.`, d.approval.can_decide && <span key="p" className="flex gap-2"><Button variant="primary" busy={busy} onClick={() => act(`/approvals/${d.approval!.id}`, { approve: true })}>Approve</Button><Button busy={busy} onClick={() => setAsk('reject')}>Send back</Button></span>]
    : kind === 'quotation' && convertible && can('sales_orders:create') ? ['Turn this quotation into a sales order when the customer agrees.', <Button key="p" variant="primary" busy={busy} onClick={() => make(`/sales-orders/from-quotation/${id}`, '/sales-orders')}>Convert to sales order</Button>]
    : kind === 'quotation' && convertible && can('invoices:create') ? ['Turn this quotation into an invoice when the customer agrees.', <Button key="p" variant="primary" busy={busy} onClick={() => make(`/invoices/from-quotation/${id}`, '/invoices')}>Convert to invoice</Button>]
    : kind === 'invoice' && Number(d.balance) > 0 && can('payments_received:create') ? [`${money(d.balance, true)} is still to be paid.`, <Link key="p" href={`/payments-received/new?invoice=${id}`} className={primaryLink}>Record payment</Link>]
    : deliverable ? ['Deliver the goods. The invoice is made once the customer signs.', <Link key="p" href={`/delivery-notes/new?order=${id}`} className={primaryLink}>Create delivery note</Link>]
    : kind === 'sales_order' && convertible && can('invoices:create') ? ['Make an invoice for what is not billed yet.', <Button key="p" variant="primary" busy={busy} onClick={() => make(`/invoices/from-order/${id}`, '/invoices')}>Make invoice</Button>] : [null, null];
  return (
    <>
      <RecordHeader title={d.number} sub={words(k.one)} onClose={() => router.push(k.path)}>
        {may('edit') && (d.status === 'draft' ? <Link href={`${url}/edit`} className={linkButton}><Pencil size={14} />{t('Edit')}</Link> : change && <Button busy={busy} onClick={change}><Pencil size={14} />{t('Edit')}</Button>)}
        <SendButton type={kind} id={id} data={sending.data} onDone={refresh} />
        <PdfMenu url={url} />
        {!!more.length && <Menu label="More">{more}</Menu>}
      </RecordHeader>
      <div className="min-h-dvh bg-side/60 pb-10">
        {(failed || message) && <div className="px-5 pt-4">{failed ? <ErrorNote error={failed} /> : <p role="status" className="rounded-md bg-amber-50 px-3 py-2 text-amber-900">{message}</p>}</div>}
        <WaitingPayments rows={d.to_confirm} onDone={refresh} />
        <Claims data={sending.data} onDone={refresh} />
        {step && <NextStep action={primary}>{step}</NextStep>}
        {d.status === 'draft' && d.approval?.status === 'rejected' && <Stopped>Sent back by {d.approval.decided_by}: {d.approval.note}</Stopped>}
        {['cancelled', 'void'].includes(d.status) && d.void_reason && <Stopped>{words(d.status)}: {d.void_reason}</Stopped>}
        <SentLine data={sending.data} />
        <DocFacts related={d.related}><Fact label={t('Status')}><DocStatus r={d} />{d.is_disputed && <span className="ms-2 text-red-700">Disputed</span>}</Fact><Fact label="Margin">{d.margin_percent != null && `${Number(d.margin_percent).toFixed(1)}%`}</Fact>{kind === 'invoice' && d.status === 'posted' && <Fact label="Balance due"><b>{money(d.balance, true)}</b></Fact>}</DocFacts>
        <Paper company={d.company} one={k.one} number={d.number} status={d.status} late={d.state === 'overdue' && 'Overdue'} party={d.customer} partyLabel={kind === 'invoice' ? 'Bill to' : 'To'} partyPath="/customers" notes={d.notes} terms={d.terms} total={<Totals d={d} />}
          facts={[['Date', date(d.doc_date)], ['Valid until', d.valid_until && date(d.valid_until)], ['Due date', d.due_date && date(d.due_date)], ['Delivery date', d.delivery_date && date(d.delivery_date)], ['Reference', d.customer_reference], ['Salesperson', d.salesman], ['Warehouse', several && d.warehouse]]}
          heads={['#', 'Item & description', 'Qty', 'Rate', ...(discounts ? ['Discount'] : []), 'Amount']}
          rows={d.lines.map((l, i) => <tr key={l.id}><td>{i + 1}</td><td><p>{l.description}</p><p className="text-xs text-muted">{under(l)}</p>{Number(l.missing) > 0 && ['approved', 'partially_delivered'].includes(d.status) && <p className="text-xs text-amber-800">{Number(l.missing)} short in stock{!!l.instead?.length && <>. Instead: {l.instead.map((x, k) => <span key={x.id}>{k > 0 && ', '}<Link href={`/items/${x.id}`} className="underline">{x.name}</Link> ({Number(x.free)})</span>)}</>}</p>}</td>
            <td className="text-end tabular-nums">{Number(l.quantity)}<p className="text-xs text-muted">{l.unit}</p>{kind === 'sales_order' && Number(l.delivered_quantity) > 0 && <p className="text-xs whitespace-nowrap text-emerald-700">{Number(l.delivered_quantity)} delivered</p>}{kind === 'sales_order' && Number(l.invoiced_quantity) > 0 && <p className="text-xs whitespace-nowrap text-emerald-700">{Number(l.invoiced_quantity)} invoiced</p>}</td>
            <td className="text-end tabular-nums">{money(l.unit_price)}</td>{discounts && <td className="text-end">{Number(l.discount_percent) ? `${Number(l.discount_percent)}%` : ''}</td>}<td className="text-end tabular-nums">{money(l.line_total)}</td></tr>)} />
        {d.files && <OrderFiles order={id} files={d.files} open={d.status !== 'cancelled'} onDone={refresh} />}
        <Settlements rows={d.settlements} /><History events={d.history} />
      </div>
      {ask === 'delete' && <Confirm t={t} danger title={`Delete ${d.number}?`} action={t('Delete')} onClose={() => setAsk(null)} onConfirm={async () => { await api('DELETE', url); changed(); router.push(k.path); }}>{kind === 'invoice' ? 'This draft is removed. Its quantities go back to the sales order.' : 'You can bring it back from Trash for 30 days.'}</Confirm>}
      {ask === 'void' && <Reason title={`Void ${d.number}?`} text="The invoice stays in your records with a reversing entry in the accounts. The customer no longer owes it." action="Void invoice" onClose={() => setAsk(null)} onSave={async (reason) => { await api('POST', `${url}/void`, { reason }); await refresh(); }} />}
      {ask === 'cancel' && <Reason title={`Cancel ${d.number}?`} text="It stays in the list as cancelled and cannot be used any more." action={`Cancel ${k.one}`} onClose={() => setAsk(null)} onSave={(r) => mark('cancelled', r)} />}
      {ask === 'rejected' && <Reason title="Why did the customer reject it?" action="Mark as rejected" onClose={() => setAsk(null)} onSave={(r) => mark('rejected', r)} />}
      {ask === 'reject' && d.approval && <Reason title={`Send ${d.number} back?`} text="It becomes a draft again, with your reason shown to the person who made it." action="Send back" onClose={() => setAsk(null)} onSave={async (note) => { await api('POST', `/approvals/${d.approval!.id}`, { approve: false, note }); await refresh(); }} />}
      {ask === 'reopen' && <Confirm t={t} title={`Change ${d.number}?`} action={t('Edit')} onClose={() => setAsk(null)} onConfirm={async () => { await mark('draft'); router.push(`${url}/edit`); }}>The order goes back to draft and needs approval again after your changes.</Confirm>}
      {ask === 'revise' && <Confirm t={t} title={`Change ${d.number}?`} action="Make a new version" onClose={() => setAsk(null)} onConfirm={async () => { const r = await api<{ id: string }>('POST', `${url}/revise`); router.push(`${k.path}/${r.id}/edit`); }}>The customer may already have this one, so your changes go into a new version. This one is kept as it is.</Confirm>}
      {ask === 'claim' && <ClaimDialog customer={d.customer.id} invoice={id} amount={d.balance ?? ''} onClose={() => setAsk(null)} onDone={refresh} />}
      {ask === 'po' && <OrderFromSales path={kind === 'quotation' ? `/purchase-orders/from-quotation/${id}` : `/purchase-orders/from-order/${id}`} onClose={() => setAsk(null)} />}
      {ask === 'edit' && <EditPosted d={d} url={url} onClose={() => setAsk(null)} onDone={refresh} />}
    </>
  );
}
/** Status as people say it: an open invoice shows when it is due. */
export function DocStatus({ r }: { r: { status: string; state?: string; days_left?: number | null } }) {
  if (r.status !== 'posted' || r.days_left == null) return <Status value={r.status} />;
  if (r.state === 'paid') return <Status value="paid" />;
  const days = `${Math.abs(r.days_left)} ${Math.abs(r.days_left) === 1 ? 'day' : 'days'}`;
  return r.state === 'overdue' ? <Status value="overdue">Overdue by {days}</Status> : <Status value={r.state === 'partly_paid' ? 'partly_paid' : 'posted'}>{r.state === 'partly_paid' ? `Partly paid, ${r.days_left ? `due in ${days}` : 'due today'}` : r.days_left ? `Due in ${days}` : 'Due today'}</Status>;
}
export function Reason({ title, text, action, onSave, onClose }: { title: string; text?: string; action: string; onSave: (reason: string) => Promise<unknown>; onClose: () => void }) {
  const { t } = useMe();
  const [v, set] = useState('');
  const { run, busy, error } = useAction();
  return <Dialog title={title} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await onSave(v.trim()); onClose(); }); }}>{text && <p className="text-muted">{text}</p>}<Field label="Reason" required>{(p) => <Textarea {...p} autoFocus required maxLength={500} value={v} onChange={(e) => set(e.target.value)} />}</Field><ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Close')}</Button><Button type="submit" variant="danger" busy={busy}>{action}</Button></div></form></Dialog>;
}
function EditPosted({ d, url, onClose, onDone }: { d: Doc; url: string; onClose: () => void; onDone: () => Promise<void> }) {
  const { t } = useMe();
  const [v, set] = useState({ due_date: d.due_date!.slice(0, 10), notes: d.notes ?? '', is_disputed: !!d.is_disputed, salesman_id: d.salesman_id ?? '' });
  const { run, busy, error } = useAction();
  return <Dialog title={`Change ${d.number}`} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('PATCH', `${url}/posted`, { ...v, salesman_id: v.salesman_id || undefined }); await onDone(); onClose(); }); }}><p className="text-muted">Items and amounts of a posted invoice cannot change. Void it and make a new one instead.</p><Field label="Due date" required>{(p) => <Input {...p} type="date" required value={v.due_date} onChange={(e) => set({ ...v, due_date: e.target.value })} />}</Field><SalespersonField value={v.salesman_id} name={d.salesman} onChange={(salesman_id) => set({ ...v, salesman_id })} /><Field label="Notes">{(p) => <Textarea {...p} value={v.notes} onChange={(e) => set({ ...v, notes: e.target.value })} />}</Field><Checkbox label="The customer disputes this invoice" hint="No payment reminders are sent while this is on." checked={v.is_disputed} onChange={(e) => set({ ...v, is_disputed: e.target.checked })} /><ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>;
}
