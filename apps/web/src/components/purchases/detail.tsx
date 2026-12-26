'use client';
import { Pencil } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { agreed } from '@/lib/currency';
import { useMe } from '../me';
import { SendButton, SentLine, useSending } from '../messaging/send';
import { DocFacts, History, Paper, PdfMenu, Stopped, Totals } from '../paper';
import { Settlements } from '../accounts/settle';
import { DocStatus, Reason } from '../sales/detail';
import { dateOnly } from '../stock/parts';
import { Button, Confirm, Dialog, ErrorNote, Fact, Field, Input, linkButton, Loading, Menu, NextStep, primaryLink, RecordHeader, Status, Textarea, useAction, useLoad, words } from '../ui';
import { KINDS, type Doc, type Kind } from './kinds';

export function PurchaseDetail({ kind, id, changed }: { kind: Kind; id: string; changed: () => void }) {
  const { t, can, money: homeMoney, date, company } = useMe();
  const router = useRouter();
  const k = KINDS[kind];
  const bill = kind === 'bill';
  const { data: saved, error, reload } = useLoad<Doc>(`${k.path}/${id}`);
  const d = saved && agreed(saved, company?.currency.code);
  const money = (v: string | null | undefined, code?: boolean) => homeMoney(v, code, d?.currency);
  const foreign = !!d && d.currency !== company?.currency.code;
  const [ask, setAsk] = useState<'delete' | 'cancel' | 'void' | 'reject' | 'revise' | 'accept' | 'edit' | null>(null);
  const [message, setMessage] = useState('');
  const { run, busy, error: failed } = useAction();
  const sending = useSending('purchase_order', id, kind === 'bill' ? undefined : d?.status);
  if (!d) return <Loading error={error} />;
  const url = `${k.path}/${id}`;
  const may = (a: string) => can(`${k.module}:${a}`);
  const refresh = async () => { await Promise.all([reload(), sending.reload()]); changed(); };
  const mark = (status: string, reason?: string) => api('POST', `${url}/status`, { status, ...(reason && { reason }) }).then(refresh);
  const submit = () => run(async () => { const r = await api<{ status: string; reason: string }>('POST', `${url}/submit`); setMessage(r.status === 'pending_approval' ? `Waiting for approval: ${r.reason}` : ''); await refresh(); });
  const post = (accept_differences: boolean) => api('POST', `${url}/post`, { accept_differences }).then(refresh);
  const late = bill ? d.state === 'overdue' && 'Overdue' : d.late && 'Late';
  const goods = d.lines.some((l) => l.track_stock && Number(l.received_quantity) < Number(l.quantity));
  const unbilled = d.lines.some((l) => Number(l.billed_quantity) < Number(l.quantity));
  const receive = !bill && ['approved', 'sent', 'partially_received'].includes(d.status) && goods && can('goods_receipts:create');
  const toBill = !bill && ['approved', 'sent', 'partially_received', 'received'].includes(d.status) && unbilled && can('bills:create');
  const change = d.status === 'pending_approval' ? () => run(async () => { await mark('draft'); router.push(`${url}/edit`); }) : !bill && ['approved', 'sent'].includes(d.status) ? () => setAsk('revise') : bill && d.status === 'posted' ? () => setAsk('edit') : null;
  const more = [
    !bill && may('edit') && d.status === 'approved' && <button key="s" onClick={() => run(() => mark('sent'))}>Mark as sent</button>,
    receive && toBill && <Link key="b" href={`/bills/new?order=${id}`}>Enter the bill</Link>,
    !bill && may('edit') && ['draft', 'approved', 'sent', 'pending_approval'].includes(d.status) && <button key="c" onClick={() => setAsk('cancel')}>Cancel this order</button>,
    bill && d.status === 'posted' && can('supplier_credits:create') && <Link key="cn" href={`/supplier-credits/new?bill=${id}`}>Create supplier credit</Link>,
    bill && Number(d.balance) > 0 && d.awaiting_goods && can('payments_made:create') && <Link key="pay" href={`/payments-made/new?bill=${id}`}>Record payment</Link>,
    bill && may('delete') && d.status === 'posted' && <button key="v" className="text-red-700" onClick={() => setAsk('void')}>Void this bill</button>,
    d.status === 'draft' && may('delete') && <button key="x" className="text-red-700" onClick={() => setAsk('delete')}>{t('Delete')}</button>,
  ].filter(Boolean);
  const [step, action] = d.status === 'draft' && may('edit') ? bill
      ? [d.problems?.length ? 'The bill does not match the order or the goods. Correct it, or accept the difference.' : 'Post this bill to add it to what you owe.', d.problems?.length ? can('bills:approve') && <Button key="p" variant="primary" busy={busy} onClick={() => setAsk('accept')}>Accept and post</Button> : <Button key="p" variant="primary" busy={busy} onClick={() => run(async () => { try { await post(false); } catch (e) { if (e instanceof ApiError && e.body.problems) await reload(); throw e; } })}>Post bill</Button>]
      : ['Submit this purchase order for approval.', <Button key="p" variant="primary" busy={busy} onClick={submit}>Submit for approval</Button>]
    : d.status === 'pending_approval' && d.approval ? [`Waiting for approval${d.approval.reason ? `: ${d.approval.reason}` : ''}.`, d.approval.can_decide && <span key="p" className="flex gap-2"><Button variant="primary" busy={busy} onClick={() => run(async () => { await api('POST', `/approvals/${d.approval!.id}`, { approve: true }); await refresh(); })}>Approve</Button><Button busy={busy} onClick={() => setAsk('reject')}>Send back</Button></span>]
    : receive ? ['Record the goods when they arrive.', <Link key="p" href={`/goods-receipts/new?order=${id}`} className={primaryLink}>Receive goods</Link>]
    : toBill ? ['Enter the supplier’s invoice.', <Link key="p" href={`/bills/new?order=${id}`} className={primaryLink}>Enter the bill</Link>]
    : bill && d.awaiting_goods && can('goods_receipts:create') ? ['The goods of this bill have not been received yet.', <Link key="p" href={`/goods-receipts/new?bill=${id}`} className={primaryLink}>Receive goods</Link>]
    : bill && Number(d.balance) > 0 && can('payments_made:create') ? [`${money(d.balance, true)} is still to be paid.`, <Link key="p" href={`/payments-made/new?bill=${id}`} className={primaryLink}>Record payment</Link>] : [null, null];
  const discounts = d.lines.some((l) => Number(l.discount_percent) > 0);
  return (
    <>
      <RecordHeader title={d.number} sub={words(k.one)} onClose={() => router.push(k.path)}>
        {may('edit') && (d.status === 'draft' ? <Link href={`${url}/edit`} className={linkButton}><Pencil size={14} />{t('Edit')}</Link> : change && <Button busy={busy} onClick={change}><Pencil size={14} />{t('Edit')}</Button>)}
        {!bill && <SendButton type="purchase_order" id={id} data={sending.data} onDone={refresh} />}
        {!bill && <PdfMenu url={url} />}
        {!!more.length && <Menu label="More">{more}</Menu>}
      </RecordHeader>
      <div className="min-h-dvh bg-side/60 pb-10">
        {(failed || message) && <div className="px-5 pt-4">{failed ? <ErrorNote error={failed} /> : <p role="status" className="rounded-md bg-amber-50 px-3 py-2 text-amber-900">{message}</p>}</div>}
        {step && <NextStep action={action}>{step}</NextStep>}
        {!!d.problems?.length && <ul className="mx-5 mt-4 space-y-1 rounded-md bg-amber-50 px-4 py-3 text-amber-900">{d.problems.map((x) => <li key={x.line_no + x.message}>{x.message}</li>)}</ul>}
        {d.status === 'draft' && d.approval?.status === 'rejected' && <Stopped>Sent back by {d.approval.decided_by}: {d.approval.note}</Stopped>}
        {['cancelled', 'void'].includes(d.status) && d.void_reason && <Stopped>{words(d.status)}: {d.void_reason}</Stopped>}
        <SentLine data={sending.data} />
        <DocFacts related={d.related}><Fact label={t('Status')}>{bill ? <DocStatus r={d} /> : <Status value={late ? 'overdue' : d.status}>{late || undefined}</Status>}</Fact>{bill && d.status === 'posted' && <Fact label="Balance due"><b>{money(d.balance, true)}</b></Fact>}{foreign && <Fact label={`Total in ${company?.currency.code}`}>{homeMoney(saved!.total, true)}</Fact>}{foreign && <Fact label="Exchange rate">{`1 ${d.currency} = ${Number(d.exchange_rate)} ${company?.currency.code}`}</Fact>}</DocFacts>
        <Paper company={d.company ?? null} one={k.one} number={d.number} status={d.status} late={late} party={d.supplier} partyLabel={bill ? 'From' : 'To'} partyPath="/suppliers" notes={d.notes} terms={d.terms} total={<Totals d={d} />}
          facts={[['Date', date(d.doc_date)], ['Supplier’s invoice', d.supplier_invoice_number], ['Due date', d.due_date && date(d.due_date)], ['Expected on', d.expected_on && date(d.expected_on)], ['Deliver to', d.warehouse]]}
          heads={['#', 'Item & description', 'Qty', 'Rate', ...(discounts ? ['Discount'] : []), 'Amount']}
          rows={d.lines.map((l, i) => <tr key={l.id}><td>{i + 1}</td><td><p>{l.description}</p><p className="text-xs text-muted">{l.sku || l.account}</p></td>
            <td className="text-end tabular-nums">{Number(l.quantity)}<p className="text-xs text-muted">{l.unit}</p>{Number(l.received_quantity) > 0 && <p className="text-xs whitespace-nowrap text-emerald-700">{Number(l.received_quantity)} received</p>}{Number(l.billed_quantity) > 0 && <p className="text-xs whitespace-nowrap text-emerald-700">{Number(l.billed_quantity)} billed</p>}</td>
            <td className="text-end tabular-nums">{money(l.unit_price)}</td>{discounts && <td className="text-end">{Number(l.discount_percent) ? `${Number(l.discount_percent)}%` : ''}</td>}<td className="text-end tabular-nums">{money(l.line_total)}</td></tr>)} />
        <Settlements rows={d.settlements} currency={d.currency} /><History events={d.history} />
      </div>
      {ask === 'delete' && <Confirm t={t} danger title={`Delete ${d.number}?`} action={t('Delete')} onClose={() => setAsk(null)} onConfirm={async () => { await api('DELETE', url); changed(); router.push(k.path); }}>You can bring it back from Trash for 30 days.</Confirm>}
      {ask === 'accept' && <Confirm t={t} title={`Post ${d.number} with these differences?`} action="Accept and post" onClose={() => setAsk(null)} onConfirm={() => post(true)}><ul className="list-disc space-y-1 ps-4">{d.problems!.map((x) => <li key={x.line_no + x.message}>{x.message}</li>)}</ul></Confirm>}
      {ask === 'revise' && <Confirm t={t} title={`Change ${d.number}?`} action="Make a new version" onClose={() => setAsk(null)} onConfirm={async () => { const r = await api<{ id: string }>('POST', `${url}/revise`); router.push(`${k.path}/${r.id}/edit`); }}>The supplier may already have this one, so your changes go into a new version and this one is cancelled.</Confirm>}
      {ask === 'cancel' && <Reason title={`Cancel ${d.number}?`} text="It stays in the list as cancelled and cannot be used any more." action="Cancel order" onClose={() => setAsk(null)} onSave={(r) => mark('cancelled', r)} />}
      {ask === 'void' && <Reason title={`Void ${d.number}?`} text="The bill stays in your records with a reversing entry in the accounts. You no longer owe it." action="Void bill" onClose={() => setAsk(null)} onSave={async (reason) => { await api('POST', `${url}/void`, { reason }); await refresh(); }} />}
      {ask === 'reject' && d.approval && <Reason title={`Send ${d.number} back?`} text="It becomes a draft again, with your reason shown to the person who made it." action="Send back" onClose={() => setAsk(null)} onSave={async (note) => { await api('POST', `/approvals/${d.approval!.id}`, { approve: false, note }); await refresh(); }} />}
      {ask === 'edit' && <EditPosted d={d} url={url} onClose={() => setAsk(null)} onDone={refresh} />}
    </>
  );
}
function EditPosted({ d, url, onClose, onDone }: { d: Doc; url: string; onClose: () => void; onDone: () => Promise<void> }) {
  const { t } = useMe();
  const [v, set] = useState({ due_date: dateOnly(d.due_date), notes: d.notes ?? '' });
  const { run, busy, error } = useAction();
  return <Dialog title={`Change ${d.number}`} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('PATCH', `${url}/posted`, v); await onDone(); onClose(); }); }}><p className="text-muted">Items and amounts of a posted bill cannot change. Void it and enter it again instead.</p><Field label="Due date" required>{(p) => <Input {...p} type="date" required value={v.due_date} onChange={(e) => set({ ...v, due_date: e.target.value })} />}</Field><Field label="Notes">{(p) => <Textarea {...p} value={v.notes} onChange={(e) => set({ ...v, notes: e.target.value })} />}</Field><ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>;
}
