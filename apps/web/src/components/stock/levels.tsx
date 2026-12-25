'use client';
import { ArrowLeft, ArrowRightLeft, Plus, Warehouse as WarehouseIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { FilterButton, FilterChips, localSort, sorting, useList, type Filter } from '../filters';
import { useMe } from '../me';
import { pathOf } from '../paper';
import { OrderFromSales } from '../purchases/from-sales';
import { Records } from '../records';
import { Badge, Button, Checkbox, Confirm, cx, Dialog, Empty, ErrorNote, Fact, Field, Input, linkButton, Loading, PageHeader, Pager, RecordHeader, Select, Table, Td, useAction, useLoad } from '../ui';
import type { Warehouse } from './parts';

interface Row { id: string; name: string; sku: string; unit: string; on_hand: string; reserved: string; incoming: string; available: string; reorder_level: string; stock_value?: string }
const PLACE: Filter = { name: 'warehouse_id', label: 'Warehouse', from: { path: '/warehouses' } };
const isLow = (r: { on_hand: string; reserved: string; incoming: string; reorder_level: string }) => Number(r.reorder_level) > 0 && Number(r.on_hand) - Number(r.reserved) + Number(r.incoming) <= Number(r.reorder_level);

export function StockPage() {
  const { can, can_see_cost, money } = useMe();
  const [order, setOrder] = useState<string[] | null>(null);
  const n = (v: string) => Number(v).toLocaleString('en-US', { maximumFractionDigits: 4 });
  return <>
    <Records<Row> module="stock" path="/stock" title="Stock" one="item" name={(r) => r.name}
      columns={[
        { head: 'Item', sort: 'name', cell: (r) => <span className="block max-w-80 truncate">{r.name}</span> }, { head: 'SKU', sort: 'sku', cell: (r) => r.sku }, { head: 'In stock', sort: 'on_hand', end: true, cell: (r) => <b className={cx('font-medium', isLow(r) && 'text-orange-700')}>{n(r.on_hand)} {r.unit}</b> },
        { head: 'Promised', sort: 'reserved', end: true, cell: (r) => n(r.reserved) }, { head: 'Free to sell', sort: 'available', end: true, cell: (r) => <span className={cx(Number(r.available) < 0 && 'text-red-700')}>{n(r.available)}</span> }, { head: 'On its way', sort: 'incoming', end: true, cell: (r) => n(r.incoming) },
        ...(can_see_cost ? [{ head: 'Value', sort: 'stock_value', end: true, cell: (r: Row) => money(r.stock_value) }] : []),
      ]}
      line={(r) => ({ title: r.name, end: `${n(r.on_hand)} ${r.unit}`, sub: r.sku, subEnd: isLow(r) && <Badge tone="amber">Low</Badge> })}
      filter={{ name: 'show', whole: true, options: [['in', 'In stock'], ['low', 'Running low'], ['out', 'Out of stock']] }}
      filters={[PLACE, { name: 'category_id', label: 'Category', from: { path: '/items/options', rows: (d: never) => (d as { categories: { id: string; name: string }[] }).categories } }]}
      bulk={[{ label: 'Create purchase order', need: 'purchase_orders:create', fits: () => true, all: async (rows) => setOrder(rows.map((r) => r.id)) }]}
      menu={<><Link href="/stock/movements"><ArrowRightLeft size={15} className="me-2 inline" />Movements</Link><Link href="/stock/warehouses"><WarehouseIcon size={15} className="me-2 inline" />Warehouses</Link>{can('stock_counts:create') && <Link href="/stock-counts/new?kind=opening"><Plus size={15} className="me-2 inline" />Enter opening stock</Link>}</>}
      detail={(id) => <><RecordHeaderOf id={id} /><ItemStock id={id} movements /></>} extra={{ movements: <Movements />, warehouses: <Warehouses /> }} empty="Items that you count appear here. Receive goods or enter opening stock to fill it." />
    {order && <OrderFromSales path="/purchase-orders/reorder" items={order} onClose={() => setOrder(null)} />}
  </>;
}
function RecordHeaderOf({ id }: { id: string }) {
  const { can } = useMe();
  const router = useRouter();
  const { data } = useLoad<{ name: string; sku: string }>(`/stock/items/${id}`);
  return <RecordHeader title={data?.name ?? ''} sub={data?.sku} onClose={() => router.push('/stock')}>
    {can('items:view') && <Link href={`/items/${id}`} className={linkButton}>Open item</Link>}
    {can('stock_counts:create') && <Link href="/stock-counts/new?kind=adjustment" className={linkButton}>Adjust</Link>}
    {can('transfers:create') && <Link href="/transfers/new" className={linkButton}>Transfer</Link>}
    {can('purchase_orders:create') && <Link href={`/purchase-orders/new?item=${id}`} className={linkButton}>Order more</Link>}
  </RecordHeader>;
}

interface ItemLevels { unit: string; on_hand: string; reserved: string; incoming: string; available: string; reorder_level: string; average_cost?: string; track_stock: boolean; places: { warehouse_id: string; warehouse: string; batch_id: string | null; batch_number: string | null; expires_on: string | null; quantity: string }[] }
/** Stock of one item: totals, then every place and batch. Also a tab on the item. */
export function ItemStock({ id, movements }: { id: string; movements?: boolean }) {
  const { can, money, date, today } = useMe();
  const { data: s, error } = useLoad<ItemLevels>(`/stock/items/${id}`);
  if (!s) return <Loading error={error} />;
  if (!s.track_stock) return <Empty title="Stock is not counted for this item" />;
  const q = (v: string) => `${Number(v)} ${s.unit}`;
  const batches = s.places.some((p) => p.batch_number);
  return <>
    <dl className="grid grid-cols-2 gap-5 border-b border-line px-5 py-5 sm:grid-cols-3 xl:grid-cols-6 [&_dd]:text-base [&_dd]:font-semibold"><Fact label="In stock"><span className={cx(isLow(s) && 'text-orange-700')}>{q(s.on_hand)}</span></Fact><Fact label="Promised on orders">{q(s.reserved)}</Fact><Fact label="Free to sell">{q(s.available)}</Fact><Fact label="On its way">{q(s.incoming)}</Fact><Fact label="Reorder at">{Number(s.reorder_level) > 0 && q(s.reorder_level)}</Fact><Fact label="Average cost">{s.average_cost && money(s.average_cost, true)}</Fact></dl>
    {s.places.length ? <Table head={['Warehouse', ...(batches ? ['Batch', 'Expiry date'] : []), 'Quantity']}>{s.places.map((p, i) => <tr key={i}><Td>{p.warehouse}</Td>{batches && <Td>{p.batch_id && can('batches:view') ? <Link className="text-brand hover:underline" href={`/batches/${p.batch_id}`}>{p.batch_number}</Link> : p.batch_number}</Td>}{batches && <Td className={cx(p.expires_on && p.expires_on.slice(0, 10) < today && 'text-red-700')}>{p.expires_on ? date(p.expires_on) : ''}</Td>}<Td className="tabular-nums">{q(p.quantity)}</Td></tr>)}</Table> : <Empty title="Nothing in stock" />}
    {movements && <><h2 className="px-5 pt-7 pb-3 text-base font-semibold">Latest movements</h2><MovementRows path={`/stock/movements?item_id=${id}&size=20`} /></>}
  </>;
}
interface Movement { id: string; created_at: string; item: string; unit: string; warehouse: string; batch_number: string | null; quantity: string; reason: string | null; source_type: string; source_id: string; source_number: string }
function MovementRows({ path, item }: { path: string; item?: boolean }) {
  const { date } = useMe();
  const { data, error } = useLoad<{ total: number; rows: Movement[] }>(path);
  if (!data) return <Loading error={error} />;
  if (!data.rows.length) return <Empty title="No movements" />;
  return <Table head={[...(item ? ['Item'] : []), 'When', 'What', 'Document', 'Warehouse', 'Batch', 'Quantity']}>{data.rows.map((m) => { const to = pathOf(m.source_type, m.source_id); const x = Number(m.quantity); return <tr key={m.id}>{item && <Td className="max-w-72 truncate">{m.item}</Td>}<Td>{date(m.created_at, true)}</Td><Td>{m.reason}</Td><Td>{to ? <Link className="text-brand hover:underline" href={to}>{m.source_number}</Link> : m.source_number}</Td><Td>{m.warehouse}</Td><Td>{m.batch_number}</Td><Td className={cx('font-medium tabular-nums', x < 0 ? 'text-red-700' : 'text-emerald-700')}>{x > 0 && '+'}{x} {m.unit}</Td></tr>; })}</Table>;
}
const back = <Link href="/stock" aria-label="Back to stock" className="rounded-md p-1.5 text-muted hover:bg-side hover:text-ink"><ArrowLeft size={18} className="rtl:rotate-180" /></Link>;
function Movements() {
  const { t } = useMe();
  const filters: Filter[] = [{ name: 'item_id', label: 'Item', pick: '/items' }, PLACE];
  const list = useList(filters.map((f) => f.name));
  const { data } = useLoad<{ total: number }>(`/stock/movements?${list.args}`);
  return <><PageHeader title="Stock movements"><FilterButton list={list} filters={filters} sorts={[]} />{back}</PageHeader><FilterChips list={list} filters={filters} className="px-5 py-3" /><MovementRows item path={`/stock/movements?${list.args}`} />{data && <Pager t={t} page={list.page} size={25} total={data.total} onPage={(n) => list.go({ page: String(n) })} />}</>;
}
function Warehouses() {
  const { t, can } = useMe();
  const { data, error, reload } = useLoad<Warehouse[]>('/warehouses');
  const branches = useLoad<{ branches: { id: string; name: string }[] }>(can('company:view') ? '/company' : null).data?.branches ?? [];
  const [edit, setEdit] = useState<Partial<Warehouse> | null>(null);
  const [remove, setRemove] = useState<Warehouse | null>(null);
  const { run, busy, error: failed, fields } = useAction();
  const list = useList();
  const write = can('company:edit');
  const rows = localSort(data ?? [], list.sort, { name: (r) => r.name, code: (r) => r.code, branch: (r) => r.branch, active: (r) => Number(!r.is_active) });
  return <>
    <PageHeader title="Warehouses">{write && <Button variant="primary" onClick={() => setEdit({ is_active: true })}><Plus size={16} />{t('New')}</Button>}{back}</PageHeader>
    {!data ? <Loading error={error} /> : <Table sort={sorting(list)} head={[[t('Name'), 'name'], ['Code', 'code'], ['Branch', 'branch'], [t('Status'), 'active'], '']}>{rows.map((w) => <tr key={w.id}><Td className="font-medium">{w.name} {w.is_van && <Badge>Van</Badge>}</Td><Td>{w.code}</Td><Td>{w.branch ?? 'All branches'}</Td><Td><Badge tone={w.is_active ? 'green' : 'gray'}>{w.is_active ? 'Active' : 'Inactive'}</Badge></Td><Td className="text-end">{write && !w.is_van && <><Button variant="quiet" onClick={() => setEdit(w)}>{t('Edit')}</Button><Button variant="quiet" onClick={() => setRemove(w)}>{t('Delete')}</Button></>}</Td></tr>)}</Table>}
    {edit && <Dialog title={edit.id ? 'Edit warehouse' : 'New warehouse'} onClose={() => setEdit(null)}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api(edit.id ? 'PATCH' : 'POST', edit.id ? `/warehouses/${edit.id}` : '/warehouses', { name: edit.name, code: edit.code, branch_id: edit.branch_id || null, is_active: !!edit.is_active }); await reload(); setEdit(null); }); }}>
      <Field label={t('Name')} required error={fields.name}>{(p) => <Input {...p} autoFocus required maxLength={100} value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />}</Field><Field label="Code" required hint="Short, such as WH2." error={fields.code}>{(p) => <Input {...p} required maxLength={20} value={edit.code ?? ''} onChange={(e) => setEdit({ ...edit, code: e.target.value })} />}</Field>
      <Field label="Branch">{(p) => <Select {...p} value={edit.branch_id ?? ''} onChange={(e) => setEdit({ ...edit, branch_id: e.target.value })}><option value="">All branches</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}</Field>{edit.id && <Checkbox label="Active" hint="An inactive warehouse cannot be chosen any more. It must be empty." checked={!!edit.is_active} onChange={(e) => setEdit({ ...edit, is_active: e.target.checked })} />}
      <ErrorNote error={failed} /><div className="flex justify-end gap-2"><Button onClick={() => setEdit(null)}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>}
    {remove && <Confirm t={t} danger title={`Delete ${remove.name}?`} action={t('Delete')} onClose={() => setRemove(null)} onConfirm={async () => { await api('DELETE', `/warehouses/${remove.id}`); await reload(); }}>Only a warehouse without stock and history can be deleted. Make it inactive otherwise.</Confirm>}
  </>;
}
