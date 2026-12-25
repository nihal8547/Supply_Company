'use client';
import { Pencil } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import type { Filter } from '../filters';
import { useMe } from '../me';
import { History, type Event } from '../paper';
import { Records } from '../records';
import { Badge, Button, Confirm, cx, Dialog, Empty, ErrorNote, Fact, Field, Input, Loading, Menu, RecordHeader, Section, Table, Td, useAction, useLoad } from '../ui';
import { dateOnly } from './parts';

interface Row { id: string; batch_number: string; item_id: string; item: string; sku: string; unit: string; on_hand: string; expires_on: string | null; manufactured_on: string | null; days_left: number | null; stock_value?: string }
interface Trace { id: string; name: string; phone: string | null; quantity: string }
interface Full extends Row { places: { warehouse: string; quantity: string }[]; customers: (Trace & { last_on: string })[]; suppliers: (Trace & { goods_receipt_id: string; number: string; doc_date: string })[]; history: Event[] }

const Left = ({ days }: { days: number | null }) => (days === null ? null : <Badge tone={days < 0 ? 'red' : days <= 60 ? 'amber' : 'green'}>{days < 0 ? 'Expired' : days === 0 ? 'Expires today' : `${days} ${days === 1 ? 'day' : 'days'} left`}</Badge>);
const FILTERS: Filter[] = [{ name: 'item_id', label: 'Item', pick: '/items' }, { name: 'warehouse_id', label: 'Warehouse', from: { path: '/warehouses' } }, { name: 'days', label: 'Expiring within', options: [['30', '30 days'], ['60', '60 days'], ['90', '90 days'], ['180', '6 months'], ['365', '1 year']] }];
export function BatchesPage() {
  const { date, money, can_see_cost } = useMe();
  return <Records<Row> module="batches" path="/batches" title="Batches" one="batch" name={(r) => r.batch_number}
    columns={[{ head: 'Batch', sort: 'batch_number', cell: (r) => r.batch_number }, { head: 'Item', sort: 'item', cell: (r) => <span className="block max-w-72 truncate">{r.item}</span> }, { head: 'Expiry date', sort: 'expires_on', cell: (r) => date(r.expires_on) }, { head: 'Time left', cell: (r) => <Left days={r.days_left} /> }, { head: 'In stock', end: true, cell: (r) => `${Number(r.on_hand)} ${r.unit}` }, ...(can_see_cost ? [{ head: 'Value', end: true, cell: (r: Row) => money(r.stock_value) }] : [])]}
    line={(r) => ({ title: r.item, end: `${Number(r.on_hand)} ${r.unit}`, sub: `${r.batch_number}${r.expires_on ? ` · ${date(r.expires_on)}` : ''}`, subEnd: <Left days={r.days_left} /> })}
    filter={{ name: 'show', whole: true, options: [['expiring', 'Expiring soon'], ['expired', 'Expired'], ['all', 'All batches ever']] }} filters={FILTERS}
    bulk={[{ label: 'Delete', need: 'batches:delete', danger: true, fits: (r) => !Number(r.on_hand), run: (r) => api('DELETE', `/batches/${r.id}`) }]}
    detail={(id, changed) => <Detail id={id} changed={changed} />} empty="Batches are made when you receive goods or enter opening stock with a batch number or expiry date." />;
}
function Detail({ id, changed }: { id: string; changed: () => void }) {
  const { t, can, date } = useMe();
  const router = useRouter();
  const { data: b, error, reload } = useLoad<Full>(`/batches/${id}`);
  const [ask, setAsk] = useState<'edit' | 'delete' | null>(null);
  if (!b) return <Loading error={error} />;
  const q = (v: string) => `${Number(v)} ${b.unit}`;
  const phone = (v: string | null) => v && <a dir="ltr" className="text-brand" href={`tel:${v}`}>{v}</a>;
  return <>
    <RecordHeader title={b.batch_number} sub={b.item} onClose={() => router.push('/batches')}>{can('batches:edit') && <Button onClick={() => setAsk('edit')}><Pencil size={14} />{t('Edit')}</Button>}{can('batches:delete') && <Menu label="More"><button className="text-red-700" onClick={() => setAsk('delete')}>{t('Delete')}</button></Menu>}</RecordHeader>
    <dl className="grid grid-cols-2 gap-5 border-b border-line px-5 py-5 sm:grid-cols-4"><Fact label="Item">{can('items:view') ? <Link className="text-brand hover:underline" href={`/items/${b.item_id}`}>{b.item}</Link> : b.item}</Fact><Fact label="In stock"><b>{q(b.on_hand)}</b></Fact><Fact label="Expiry date"><span className={cx(b.days_left !== null && b.days_left < 0 && 'text-red-700')}>{b.expires_on && date(b.expires_on)}</span> <Left days={b.days_left} /></Fact><Fact label="Made on">{b.manufactured_on && date(b.manufactured_on)}</Fact></dl>
    {!!b.places.length && <Section title="Where it is"><Table head={['Warehouse', 'Quantity']}>{b.places.map((p) => <tr key={p.warehouse}><Td>{p.warehouse}</Td><Td>{q(p.quantity)}</Td></tr>)}</Table></Section>}
    <Section title="Came from">{b.suppliers.length ? <Table head={['Supplier', 'Phone', 'Goods receipt', 'Date', 'Quantity']}>{b.suppliers.map((s) => <tr key={s.goods_receipt_id}><Td>{s.name}</Td><Td>{phone(s.phone)}</Td><Td>{can('goods_receipts:view') ? <Link className="text-brand hover:underline" href={`/goods-receipts/${s.goods_receipt_id}`}>{s.number}</Link> : s.number}</Td><Td>{date(s.doc_date)}</Td><Td>{q(s.quantity)}</Td></tr>)}</Table> : <p className="text-muted">Not from a goods receipt, such as opening stock.</p>}</Section>
    <Section title="Went to" description="The customers to call if this batch has to come back.">{b.customers.length ? <Table head={['Customer', 'Phone', 'Last delivery', 'Quantity']}>{b.customers.map((c) => <tr key={c.id}><Td>{can('customers:view') ? <Link className="text-brand hover:underline" href={`/customers/${c.id}`}>{c.name}</Link> : c.name}</Td><Td>{phone(c.phone)}</Td><Td>{date(c.last_on)}</Td><Td>{q(c.quantity)}</Td></tr>)}</Table> : <p className="text-muted">Nobody yet.</p>}</Section>
    {!!b.history.length && <div className="pb-10"><History events={b.history} /></div>}
    {ask === 'edit' && <Edit b={b} onClose={() => setAsk(null)} onDone={async () => { await reload(); changed(); }} />}
    {ask === 'delete' && <Confirm t={t} danger title={`Delete batch ${b.batch_number}?`} action={t('Delete')} onClose={() => setAsk(null)} onConfirm={async () => { await api('DELETE', `/batches/${id}`); changed(); router.push('/batches'); }}>Only a batch that no document uses can be deleted. This cannot be undone.</Confirm>}
  </>;
}
function Edit({ b, onClose, onDone }: { b: Full; onClose: () => void; onDone: () => Promise<void> }) {
  const { t } = useMe();
  const [v, set] = useState({ batch_number: b.batch_number, manufactured_on: dateOnly(b.manufactured_on), expires_on: dateOnly(b.expires_on) });
  const { run, busy, error, fields } = useAction();
  return <Dialog title="Edit batch" onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('PATCH', `/batches/${b.id}`, { ...v, manufactured_on: v.manufactured_on || null, expires_on: v.expires_on || null }); await onDone(); onClose(); }); }}>
    <Field label="Batch number" required error={fields.batch_number}>{(p) => <Input {...p} required maxLength={60} value={v.batch_number} onChange={(e) => set({ ...v, batch_number: e.target.value })} />}</Field><Field label="Expiry date">{(p) => <Input {...p} type="date" value={v.expires_on} onChange={(e) => set({ ...v, expires_on: e.target.value })} />}</Field><Field label="Made on">{(p) => <Input {...p} type="date" value={v.manufactured_on} onChange={(e) => set({ ...v, manufactured_on: e.target.value })} />}</Field>
    <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>;
}
/** Batches of one item, as a tab on the item. */
export function ItemBatches({ id }: { id: string }) {
  const { date } = useMe();
  const { data, error } = useLoad<{ rows: Row[] }>(`/batches?item_id=${id}&show=all&size=100`);
  if (!data) return <Loading error={error} />;
  if (!data.rows.length) return <Empty title="No batches yet" />;
  return <Table head={['Batch', 'Expiry date', 'Time left', 'In stock']}>{data.rows.map((b) => <tr key={b.id}><Td><Link className="text-brand hover:underline" href={`/batches/${b.id}`}>{b.batch_number}</Link></Td><Td>{b.expires_on ? date(b.expires_on) : ''}</Td><Td><Left days={b.days_left} /></Td><Td className="tabular-nums">{Number(b.on_hand)} {b.unit}</Td></tr>)}</Table>;
}
