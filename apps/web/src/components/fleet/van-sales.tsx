'use client';
import { CloudOff, RefreshCw, Undo2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { drop, useOfflinePage, useQueue, type Waiting } from '@/lib/offline';
import { useMe } from '../me';
import { DocFacts, History, Paper, PdfMenu, Stopped, Totals } from '../paper';
import { Records } from '../records';
import type { Doc } from '../sales/kinds';
import { isNumber, plain } from '../stock/parts';
import { Badge, Button, Confirm, cx, Dialog, ErrorNote, Fact, Field, Input, linkButton, Loading, Menu, NextStep, RecordHeader, Status, Textarea, useAction, useLoad } from '../ui';
import { SellPage } from './sell';

interface Row { id: string; number: string; doc_date: string; status: string; total: string; amount_paid: string; customer: string; vehicle: string | null; salesman: string | null; balance?: string | null; state?: string }
interface Options { vans: { id: string; name: string }[] }
const stateOf = (r: { status: string; total: string; amount_paid?: string }) => (r.status !== 'posted' ? <Status value={r.status} /> : Number(r.amount_paid) >= Number(r.total) ? <Status value="paid" /> : <Status value={Number(r.amount_paid) > 0 ? 'in_progress' : 'overdue'}>{Number(r.amount_paid) > 0 ? 'Partly paid' : 'Unpaid'}</Status>);
export function VanSalesPage() {
  const { date, money } = useMe();
  const [n, setN] = useState(0);
  const sent = useCallback(() => setN((x) => x + 1), []);
  useOfflinePage();
  return <Records<Row> key={n} module="van_sales" path="/van-sales" title="Van Sales" one="van sale" name={(r) => r.number} exportable={false} top={<Today onSent={sent} />}
    columns={[{ head: 'Number', sort: 'number', cell: (r) => r.number }, { head: 'Date', sort: 'doc_date', cell: (r) => date(r.doc_date) }, { head: 'Customer', sort: 'customer', cell: (r) => <span className="block max-w-72 truncate">{r.customer}</span> }, { head: 'Van', sort: 'vehicle', cell: (r) => r.vehicle }, { head: 'Salesperson', cell: (r) => r.salesman }, { head: 'Status', sort: 'status', cell: stateOf }, { head: 'Total', sort: 'total', end: true, cell: (r) => money(r.total) }, { head: 'Paid', sort: 'amount_paid', end: true, cell: (r) => money(r.amount_paid) }]}
    line={(r) => ({ title: r.customer, end: money(r.total), sub: `${r.number} · ${date(r.doc_date)}`, subEnd: stateOf(r) })}
    filter={{ name: 'status', options: [['paid', 'Paid'], ['partly_paid', 'Partly paid'], ['unpaid', 'Unpaid'], ['pending_approval', 'Waiting for approval'], ['draft', 'Draft'], ['void', 'Void']] }}
    filters={[{ name: 'customer_id', label: 'Customer', pick: '/customers' }, { name: 'vehicle_id', label: 'Van', from: { path: '/van-settlement/options', rows: (d: never) => (d as Options).vans } }, { name: 'from', label: 'From date', date: true }, { name: 'to', label: 'To date', date: true }]}
    detail={(id, changed) => <Detail id={id} changed={changed} />} form={() => <SellPage />} empty="Sell from the stock of a van: choose the customer and items, take the money and a signature." />;
}

/** What the salesperson did today, and what this phone still has to send. */
function Today({ onSent }: { onSent: () => void }) {
  const { money, user, can } = useMe();
  const { data } = useLoad<{ sales: string; invoices: number; waiting: number; collected: Record<string, string> }>(can('van_sales:create') ? '/van-sales/summary' : null);
  const { rows, busy, sync } = useQueue(user.id, onSent);
  const box = (label: string, value: string) => <div className="min-w-0"><dt className="text-xs text-muted">{label}</dt><dd className="mt-0.5 text-[15px] font-semibold tabular-nums">{value}</dd></div>;
  return <>
    {!!rows?.length && <section className="mx-5 mb-4 rounded-md border border-amber-300 bg-amber-50 px-4 py-3">
      <div className="flex flex-wrap items-center gap-3"><CloudOff size={17} className="text-amber-800" /><p className="me-auto font-medium">{rows.length} {rows.length === 1 ? 'entry is' : 'entries are'} only on this phone</p><Button busy={busy} onClick={() => void sync()}><RefreshCw size={14} />Send now</Button></div>
      <ul className="mt-2 divide-y divide-amber-200">{rows.map((w) => <WaitingRow key={w.ref} w={w} />)}</ul></section>}
    {data && <dl className="mx-5 mb-4 grid grid-cols-2 gap-x-6 gap-y-3 rounded-md border border-line bg-side px-4 py-3 sm:grid-cols-4">{box(`Sold today (${data.invoices})`, money(data.sales))}{box('Cash today', money(data.collected.cash))}{box('Cheques today', money(data.collected.cheque))}{box('Waiting for approval', String(data.waiting))}</dl>}
  </>;
}
export function WaitingRow({ w }: { w: Waiting }) {
  const { t, money, date } = useMe();
  const [ask, setAsk] = useState(false);
  return <li className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2"><div className="me-auto min-w-0"><p><b>{w.customer}</b> · {w.kind === 'sale' ? 'Sale' : w.kind === 'order' ? 'Order' : 'Money collected'} {money(w.total, true)}</p><p className="text-xs text-muted">{date(w.at, true)}</p>{w.error && <p className="text-red-800">{w.error}</p>}</div>
    {w.error && <span className="flex gap-2">{w.kind === 'sale' && <Link className={linkButton} href={`/van-sales/new?fix=${w.ref}`}>Correct</Link>}{w.kind === 'order' && <Link className={linkButton} href={`/take-orders/new?fix=${w.ref}`}>Correct</Link>}<Button variant="danger" onClick={() => setAsk(true)}>{t('Delete')}</Button></span>}
    {ask && <Confirm t={t} danger title="Delete this entry?" action={t('Delete')} onClose={() => setAsk(false)} onConfirm={() => drop(w.ref)}>It was never sent, so {w.kind === 'sale' ? 'the sale' : w.kind === 'order' ? 'the order' : 'the payment'} of {w.customer} will be gone. Do this only if it did not happen.</Confirm>}
  </li>;
}

interface Full extends Doc { has_signature: boolean; received_by: string | null }
function Detail({ id, changed }: { id: string; changed: () => void }) {
  const { t, can, money, date } = useMe();
  const router = useRouter();
  const url = `/van-sales/${id}`;
  const { data: d, error, reload } = useLoad<Full>(url);
  const [ask, setAsk] = useState<'delete' | 'return' | null>(null);
  const [message, setMessage] = useState('');
  const { run, busy, error: failed } = useAction();
  if (!d) return <Loading error={error} />;
  const refresh = async () => { await reload(); changed(); };
  const edit = can('van_sales:edit');
  return <>
    <RecordHeader title={d.number} sub="Van sale" onClose={() => router.push('/van-sales')}>
      <PdfMenu url={url} />{d.status === 'posted' && can('van_sales:create') && <Button onClick={() => setAsk('return')}><Undo2 size={14} />Goods returned</Button>}
      {(can('invoices:view') || (d.status === 'draft' && edit)) && <Menu label="More">{can('invoices:view') && <Link href={`/invoices/${id}`}>Open as invoice</Link>}{d.status === 'draft' && edit && <button className="text-red-700" onClick={() => setAsk('delete')}>{t('Delete')}</button>}</Menu>}
    </RecordHeader>
    <div className="min-h-dvh bg-side/60 pb-10">
      {(failed || message) && <div className="px-5 pt-4">{failed ? <ErrorNote error={failed} /> : <p role="status" className="rounded-md bg-amber-50 px-3 py-2 text-amber-900">{message}</p>}</div>}
      {d.status === 'draft' && edit && <NextStep action={<Button variant="primary" busy={busy} onClick={() => run(async () => { const r = await api<{ status: string; reason?: string }>('POST', `${url}/submit`); setMessage(r.status === 'pending_approval' ? `Waiting for approval: ${r.reason}` : ''); await refresh(); })}>Submit again</Button>}>This sale was sent back. The goods are still counted as in the van. Submit it again, or delete it.</NextStep>}
      {d.status === 'pending_approval' && <NextStep action={null}>Waiting for approval{d.approval?.reason ? `: ${d.approval.reason}` : ''}. Hand over the goods after it is approved.</NextStep>}
      {d.status === 'draft' && d.approval?.status === 'rejected' && <Stopped>Sent back by {d.approval.decided_by}: {d.approval.note}</Stopped>}
      {d.status === 'void' && d.void_reason && <Stopped>Void: {d.void_reason}</Stopped>}
      <DocFacts related={d.related}><Fact label={t('Status')}>{stateOf(d)}</Fact>{d.status === 'posted' && Number(d.balance) > 0 && <Fact label="Balance due"><b>{money(d.balance, true)}</b></Fact>}</DocFacts>
      <Paper company={d.company} one="invoice" number={d.number} status={d.status} party={d.customer} partyLabel="Bill to" partyPath="/customers" notes={d.notes} facts={[['Date', date(d.doc_date)], ['Due', d.due_date && date(d.due_date)]]} heads={['#', 'Item', 'Qty', 'Price', 'Amount']}
        rows={d.lines.map((l, i) => <tr key={l.id}><td>{i + 1}</td><td><p>{l.description}</p></td><td className="text-end tabular-nums">{Number(l.quantity)}<p className="text-xs text-muted">{l.unit}</p></td><td className="text-end tabular-nums">{money(l.unit_price)}</td><td className="text-end tabular-nums">{money(l.line_total)}</td></tr>)} total={<Totals d={d} />}>
        {d.has_signature && <div className="mt-8"><p className="text-muted">Received by {d.received_by}</p><img src={`/api/v1${url}/signature`} alt={`Signature of ${d.received_by ?? 'the customer'}`} className="mt-1 h-20 border-b border-line object-contain" /></div>}
      </Paper>
      <History events={d.history} />
    </div>
    {ask === 'delete' && <Confirm t={t} danger title={`Delete ${d.number}?`} action={t('Delete')} onClose={() => setAsk(null)} onConfirm={async () => { await api('DELETE', url); changed(); router.push('/van-sales'); }}>Do this only if the customer did not take the goods.</Confirm>}
    {ask === 'return' && <Returned id={id} onClose={() => setAsk(null)} onDone={(n) => { setMessage(`${n} was made. Its value is taken off this invoice.`); void refresh(); }} />}
  </>;
}
interface Template { source: string; lines: { source_line_id: string; description: string; unit: string; quantity: string; unit_price: string }[] }
function Returned({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: (number: string) => void }) {
  const { t, money } = useMe();
  const { data, error: failed } = useLoad<Template>(`/van-sales/returnable/${id}`);
  const [v, setV] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const { run, busy, error, fields } = useAction();
  return <Dialog title="Goods returned" onClose={onClose}>{!data ? <Loading error={failed} /> : <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => {
    const lines = data.lines.filter((l) => Number(v[l.source_line_id])).map((l) => ({ source_line_id: l.source_line_id, quantity: v[l.source_line_id]! }));
    if (!lines.length) throw new Error('Enter how many came back');
    const bad = lines.find((l) => !isNumber(l.quantity));
    if (bad) throw new Error('Enter a proper quantity');
    const r = await api<{ number: string }>('POST', '/van-sales/returns', { invoice_id: id, reason, lines });
    onClose(); onDone(r.number);
  }); }}>
    <p className="text-muted">The goods go back into the van.</p>
    <ul className="divide-y divide-line border-y border-line">{data.lines.map((l) => <li key={l.source_line_id} className="flex items-center gap-3 py-2.5"><div className="me-auto min-w-0"><p>{l.description}</p><p className="text-xs text-muted">{plain(l.quantity)} {l.unit} sold at {money(l.unit_price)}</p></div><Input aria-label={`Returned quantity of ${l.description}`} inputMode="decimal" placeholder="0" className="w-24 text-end" value={v[l.source_line_id] ?? ''} onChange={(e) => setV({ ...v, [l.source_line_id]: e.target.value })} /></li>)}</ul>
    <Field label="Why did it come back?" required error={fields.reason}>{(p) => <Textarea {...p} required rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
    <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>Take back</Button></div>
  </form>}</Dialog>;
}
export const VisitBadge = ({ value }: { value: string }) => <Badge tone={['sold', 'collected', 'ordered'].includes(value) ? 'green' : 'gray'}>{({ sold: 'Sold', ordered: 'Ordered', collected: 'Collected', no_order: 'No order', closed: 'Closed', returned: 'Returned', other: 'Visited' } as Record<string, string>)[value] ?? value}</Badge>;
export const pill = (on: boolean) => cx('rounded-full border px-3 py-1.5', on ? 'border-brand bg-brand-soft font-medium text-brand-dark' : 'border-control bg-white');
