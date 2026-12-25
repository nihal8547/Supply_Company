'use client';
import { Pencil } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import type { Item } from '@/lib/types';
import { useMe } from '../me';
import { DocFacts, History, Paper, type Event } from '../paper';
import { Picker } from '../picker';
import { FormPage, Records } from '../records';
import { Reason } from '../sales/detail';
import { Badge, Button, Confirm, cx, ErrorNote, Fact, Field, FormFoot, Input, linkButton, Loading, Menu, NextStep, RecordHeader, Select, Status, Textarea, useAction, useLoad, carry } from '../ui';
import { BatchSelect, dateOnly, isNumber, ItemScan, LineTable, plain, useWarehouses, WarehouseField, type Scanned } from './parts';

const DATES = [{ name: 'warehouse_id', label: 'Warehouse', from: { path: '/warehouses' } }, { name: 'from', label: 'From date', date: true }, { name: 'to', label: 'To date', date: true }];
let keys = 0;

/* Transfers between warehouses */
interface TransferRow { id: string; number: string; status: string; transfer_date: string; from_warehouse: string; to_warehouse: string; item_count: number }
interface Transfer extends TransferRow { from_warehouse_id: string; to_warehouse_id: string; notes: string | null; history: Event[]; lines: { id: string; item_id: string; description: string; sku: string; unit: string; quantity: string; batch_id: string | null; batch_number: string | null; expires_on: string | null }[] }
export function TransfersPage() {
  const { date } = useMe();
  return <Records<TransferRow> module="transfers" path="/transfers" title="Transfers" one="transfer" name={(r) => r.number} exportable={false}
    bulk={[{ label: 'Complete', need: 'transfers:edit', fits: (r) => r.status === 'draft', run: (r) => api('POST', `/transfers/${r.id}/complete`) }, { label: 'Delete', need: 'transfers:delete', danger: true, fits: (r) => r.status === 'draft', run: (r) => api('DELETE', `/transfers/${r.id}`) }]}
    columns={[{ head: 'Number', sort: 'number', cell: (r) => r.number }, { head: 'Date', sort: 'transfer_date', cell: (r) => date(r.transfer_date) }, { head: 'From', cell: (r) => r.from_warehouse }, { head: 'To', cell: (r) => r.to_warehouse }, { head: 'Items', end: true, cell: (r) => r.item_count }, { head: 'Status', sort: 'status', cell: (r) => <Status value={r.status} /> }]}
    line={(r) => ({ title: `${r.from_warehouse} → ${r.to_warehouse}`, sub: `${r.number} · ${date(r.transfer_date)}`, subEnd: <Status value={r.status} /> })}
    filter={{ name: 'status', options: [['draft', 'Draft'], ['completed', 'Completed'], ['void', 'Void']] }} filters={DATES}
    detail={(id, changed) => <TransferDetail id={id} changed={changed} />} form={(id) => <TransferLoad key={id} id={id} />} empty="Move goods from one warehouse to another. You need at least two warehouses." />;
}
function TransferDetail({ id, changed }: { id: string; changed: () => void }) {
  const { t, can, date } = useMe();
  const router = useRouter();
  const url = `/transfers/${id}`;
  const { data: d, error, reload } = useLoad<Transfer>(url);
  const [ask, setAsk] = useState<'delete' | 'void' | null>(null);
  const { run, busy, error: failed } = useAction();
  if (!d) return <Loading error={error} />;
  const refresh = async () => { await reload(); changed(); };
  const batches = d.lines.some((l) => l.batch_number);
  return <>
    <RecordHeader title={d.number} sub="Transfer" onClose={() => router.push('/transfers')}>
      {d.status === 'draft' && can('transfers:edit') && <Link href={`${url}/edit`} className={linkButton}><Pencil size={14} />{t('Edit')}</Link>}
      {can('transfers:delete') && d.status !== 'void' && <Menu label="More">{d.status === 'draft' ? <button className="text-red-700" onClick={() => setAsk('delete')}>{t('Delete')}</button> : <button className="text-red-700" onClick={() => setAsk('void')}>Void this transfer</button>}</Menu>}
    </RecordHeader>
    <div className="min-h-dvh bg-side/60 pb-10">
      {failed && <div className="px-5 pt-4"><ErrorNote error={failed} /></div>}
      {d.status === 'draft' && can('transfers:edit') && <NextStep action={<Button variant="primary" busy={busy} onClick={() => run(async () => { await api('POST', `${url}/complete`); await refresh(); })}>Complete transfer</Button>}>Complete it when the goods have moved.</NextStep>}
      <DocFacts related={[]}><Fact label={t('Status')}><Status value={d.status} /></Fact></DocFacts>
      <Paper company={null} one="transfer" number={d.number} status={d.status} notes={d.notes} facts={[['Date', date(d.transfer_date)], ['From', d.from_warehouse], ['To', d.to_warehouse]]} heads={['#', 'Item', ...(batches ? ['Batch'] : []), 'Qty']}
        rows={d.lines.map((l, i) => <tr key={l.id}><td>{i + 1}</td><td><p>{l.description}</p><p className="text-xs text-muted">{l.sku}</p></td>{batches && <td className="text-end">{l.batch_number}{l.expires_on && <p className="text-xs text-muted">{date(l.expires_on)}</p>}</td>}<td className="text-end tabular-nums">{Number(l.quantity)} {l.unit}</td></tr>)} />
      <History events={d.history} />
    </div>
    {ask === 'delete' && <Confirm t={t} danger title={`Delete ${d.number}?`} action={t('Delete')} onClose={() => setAsk(null)} onConfirm={async () => { await api('DELETE', url); changed(); router.push('/transfers'); }}>You can bring it back from Trash for 30 days.</Confirm>}
    {ask === 'void' && <Reason title={`Void ${d.number}?`} text="The goods move back to the first warehouse." action="Void transfer" onClose={() => setAsk(null)} onSave={async (reason) => { await api('POST', `${url}/void`, { reason }); await refresh(); }} />}
  </>;
}
interface MoveLine { key: number; item: Item | null; batch_id: string; quantity: string }
function TransferLoad({ id }: { id: string | null }) {
  const { data, error } = useLoad<Transfer>(id ? `/transfers/${id}` : null);
  return id && !data ? <Loading error={error} /> : <TransferForm id={id} d={data} />;
}
function TransferForm({ id, d }: { id: string | null; d: Transfer | null }) {
  const { t, can, today } = useMe();
  const router = useRouter();
  const [v, setV] = useState({ from_warehouse_id: d?.from_warehouse_id ?? '', to_warehouse_id: d?.to_warehouse_id ?? '', transfer_date: dateOnly(d?.transfer_date) || today, notes: d?.notes ?? '' });
  const blank = (): MoveLine => ({ key: ++keys, item: null, batch_id: '', quantity: '1' });
  const [lines, setLines] = useState<MoveLine[]>(() => d ? d.lines.map((l) => ({ key: ++keys, item: { id: l.item_id, name: l.description, sku: l.sku, unit: { symbol: l.unit }, track_expiry: !!l.batch_id } as Item, batch_id: l.batch_id ?? '', quantity: plain(l.quantity) })) : [blank()]);
  const { run, busy, error, fields } = useAction();
  const change = (key: number, c: Partial<MoveLine>) => setLines((x) => x.map((l) => (l.key === key ? { ...l, ...c } : l)));
  const save = (complete: boolean) => run(async () => {
    const used = lines.filter((l) => l.item);
    if (!used.length) throw new Error('Add at least one item');
    const bad = lines.findIndex((l) => l.item && !isNumber(l.quantity));
    if (bad >= 0) throw new Error(`Line ${bad + 1}: enter a quantity above 0`);
    const r = await api<{ id: string }>(id ? 'PATCH' : 'POST', id ? `/transfers/${id}` : '/transfers', { ...v, transfer_date: v.transfer_date || undefined, lines: used.map((l) => ({ item_id: l.item!.id, batch_id: l.batch_id || null, quantity: l.quantity })) });
    if (complete) await api('POST', `/transfers/${r.id}/complete`).catch(carry);
    router.push(`/transfers/${r.id}`);
  });
  return (
    <FormPage title={id ? `Edit ${d!.number}` : 'New transfer'} back={id ? `/transfers/${id}` : '/transfers'}>
      <form className="space-y-7" onSubmit={(e) => { e.preventDefault(); void save(false); }}>
        <div className="grid max-w-5xl gap-x-10 gap-y-4 lg:grid-cols-2">
          <WarehouseField always required label="From" value={v.from_warehouse_id} except={v.to_warehouse_id} onChange={(x) => { setV({ ...v, from_warehouse_id: x }); setLines(lines.map((l) => ({ ...l, batch_id: '' }))); }} error={fields.from_warehouse_id} /><WarehouseField always required label="To" value={v.to_warehouse_id} except={v.from_warehouse_id} onChange={(x) => setV({ ...v, to_warehouse_id: x })} error={fields.to_warehouse_id} />
          <Field label="Date">{(p) => <Input {...p} type="date" value={v.transfer_date} onChange={(e) => setV({ ...v, transfer_date: e.target.value })} />}</Field>
        </div>
        <div>
          <ItemScan onItem={(s) => setLines((x) => { const same = x.find((l) => l.item?.id === s.item.id); if (same) return x.map((l) => (l === same ? { ...l, quantity: String((Number(l.quantity) || 0) + 1) } : l)); const line = { ...blank(), item: s.item }; const free = x.findIndex((l) => !l.item); return free >= 0 ? x.map((l, i) => (i === free ? line : l)) : [...x, line]; })} />
          <LineTable cols="minmax(14rem,1fr) 15rem 8rem 5rem" heads={['Item', 'Batch', 'Quantity', 'Unit']} lines={lines} onRemove={(l) => setLines((x) => (x.length > 1 ? x.filter((y) => y.key !== l.key) : [blank()]))} onAdd={() => setLines((x) => [...x, blank()])}
            cells={(l, n) => [
              <Picker<Item> key="i" aria-label={`Item on line ${n + 1}`} path="/items?active=true" value={l.item} placeholder="Search name, SKU or barcode" detail={(i) => i.sku} onChange={(item) => { if (!item) return; change(l.key, { item, batch_id: '' }); if (n === lines.length - 1) setLines((x) => [...x, blank()]); }} />,
              l.item && <BatchSelect key="b" item={l.item.id} warehouse={v.from_warehouse_id} label={`Batch on line ${n + 1}`} value={l.batch_id} onChange={(batch_id) => change(l.key, { batch_id })} />,
              <Input key="q" aria-label={`Quantity on line ${n + 1}`} inputMode="decimal" value={l.quantity} onChange={(e) => change(l.key, { quantity: e.target.value })} />,
              l.item && <p key="u" className="py-2 text-muted">{l.item.unit.symbol}</p>,
            ]} />
        </div>
        <div className="stack max-w-xl"><Field label="Notes">{(p) => <Textarea {...p} maxLength={2000} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />}</Field></div>
        <ErrorNote error={error} />
        <FormFoot><Button type="submit" busy={busy}>Save as draft</Button>{can('transfers:edit') && <Button variant="primary" busy={busy} onClick={() => save(true)}>Save and complete</Button>}<Button onClick={() => router.back()}>{t('Cancel')}</Button></FormFoot>
      </form>
    </FormPage>
  );
}

/* Counts, adjustments and opening stock */
type CountKind = 'count' | 'adjustment' | 'opening';
const KIND: Record<CountKind, string> = { count: 'Stock count', adjustment: 'Adjustment', opening: 'Opening stock' };
interface CountRow { id: string; number: string; status: string; kind: CountKind; count_date: string; reason: string | null; warehouse: string; item_count: number }
interface Count extends CountRow { warehouse_id: string; history: Event[]; lines: { id: string; item_id: string; description: string; sku: string; unit: string; track_expiry: boolean; system_quantity: string; counted_quantity: string; difference: string; unit_cost?: string | null; batch_id: string | null; batch_number: string | null; expires_on: string | null; manufactured_on: string | null }[] }
export function CountsPage() {
  const { date } = useMe();
  return <Records<CountRow> module="stock_counts" path="/stock-counts" title="Stock Counts" one="stock count" name={(r) => r.number} exportable={false}
    bulk={[{ label: 'Delete', need: 'stock_counts:delete', danger: true, fits: (r) => r.status === 'draft', run: (r) => api('DELETE', `/stock-counts/${r.id}`) }]}
    columns={[{ head: 'Number', sort: 'number', cell: (r) => r.number }, { head: 'Date', sort: 'count_date', cell: (r) => date(r.count_date) }, { head: 'Kind', sort: 'kind', cell: (r) => KIND[r.kind] }, { head: 'Warehouse', cell: (r) => r.warehouse }, { head: 'Reason', cell: (r) => <span className="block max-w-72 truncate">{r.reason}</span> }, { head: 'Items', end: true, cell: (r) => r.item_count }, { head: 'Status', sort: 'status', cell: (r) => <Status value={r.status} /> }]}
    line={(r) => ({ title: KIND[r.kind], sub: `${r.number} · ${date(r.count_date)}`, subEnd: <Status value={r.status} /> })}
    filter={{ name: 'status', options: [['draft', 'Draft'], ['posted', 'Posted'], ['void', 'Void']] }} filters={[{ name: 'kind', label: 'Kind', options: Object.entries(KIND) }, ...DATES]}
    detail={(id, changed) => <CountDetail id={id} changed={changed} />} form={(id) => <CountLoad key={id} id={id} />} empty="Count what is on the shelf, correct damaged or lost goods, or enter the stock you start with." />;
}
function CountDetail({ id, changed }: { id: string; changed: () => void }) {
  const { t, can, can_see_cost, money, date } = useMe();
  const router = useRouter();
  const url = `/stock-counts/${id}`;
  const { data: d, error, reload } = useLoad<Count>(url);
  const [ask, setAsk] = useState<'delete' | 'void' | null>(null);
  const { run, busy, error: failed } = useAction();
  if (!d) return <Loading error={error} />;
  const refresh = async () => { await reload(); changed(); };
  const batches = d.lines.some((l) => l.batch_number);
  const costs = can_see_cost && d.lines.some((l) => l.unit_cost);
  const opening = d.kind === 'opening';
  return <>
    <RecordHeader title={d.number} sub={KIND[d.kind]} onClose={() => router.push('/stock-counts')}>
      {d.status === 'draft' && can('stock_counts:edit') && <Link href={`${url}/edit`} className={linkButton}><Pencil size={14} />{t('Edit')}</Link>}
      {can('stock_counts:delete') && d.status !== 'void' && <Menu label="More">{d.status === 'draft' ? <button className="text-red-700" onClick={() => setAsk('delete')}>{t('Delete')}</button> : <button className="text-red-700" onClick={() => setAsk('void')}>Void this {KIND[d.kind].toLowerCase()}</button>}</Menu>}
    </RecordHeader>
    <div className="min-h-dvh bg-side/60 pb-10">
      {failed && <div className="px-5 pt-4"><ErrorNote error={failed} /></div>}
      {d.status === 'draft' && <NextStep action={can('stock_counts:approve') && <Button variant="primary" busy={busy} onClick={() => run(async () => { await api('POST', `${url}/post`); await refresh(); })}>Post to stock</Button>}>{can('stock_counts:approve') ? 'Check the differences, then post them to stock.' : 'Someone with approval rights posts this to stock.'}</NextStep>}
      <DocFacts related={[]}><Fact label={t('Status')}><Status value={d.status} /></Fact><Fact label="Reason">{d.reason}</Fact></DocFacts>
      <Paper company={null} one={KIND[d.kind].toLowerCase()} number={d.number} status={d.status} facts={[['Date', date(d.count_date)], ['Warehouse', d.warehouse]]} heads={['#', 'Item', ...(batches ? ['Batch'] : []), ...(opening ? ['Quantity'] : ['In the system', 'Counted', 'Difference']), ...(costs ? ['Unit cost'] : [])]}
        rows={d.lines.map((l, i) => { const x = Number(l.difference); return <tr key={l.id}><td>{i + 1}</td><td><p>{l.description}</p><p className="text-xs text-muted">{l.sku}</p></td>{batches && <td className="text-end">{l.batch_number}{l.expires_on && <p className="text-xs text-muted">{date(l.expires_on)}</p>}</td>}{!opening && <td className="text-end tabular-nums">{Number(l.system_quantity)}</td>}<td className="text-end tabular-nums">{Number(l.counted_quantity)} {l.unit}</td>{!opening && <td className={cx('text-end font-medium tabular-nums', x < 0 && 'text-red-700', x > 0 && 'text-emerald-700')}>{x > 0 && '+'}{x || '–'}</td>}{costs && <td className="text-end tabular-nums">{l.unit_cost ? money(l.unit_cost) : ''}</td>}</tr>; })} />
      <History events={d.history} />
    </div>
    {ask === 'delete' && <Confirm t={t} danger title={`Delete ${d.number}?`} action={t('Delete')} onClose={() => setAsk(null)} onConfirm={async () => { await api('DELETE', url); changed(); router.push('/stock-counts'); }}>You can bring it back from Trash for 30 days.</Confirm>}
    {ask === 'void' && <Reason title={`Void ${d.number}?`} text="Stock goes back to what it was before." action="Void" onClose={() => setAsk(null)} onSave={async (reason) => { await api('POST', `${url}/void`, { reason }); await refresh(); }} />}
  </>;
}
interface CountLine { key: number; item_id: string; name: string; sku: string; unit: string; track_expiry: boolean; batch_id: string | null; batch_number: string; expires_on: string; manufactured_on: string; system: string | null; counted: string; unit_cost: string }
interface SheetLine { item_id: string; description: string; sku: string; unit: string; batch_id: string | null; batch_number: string | null; expires_on: string | null; system_quantity: string }
function CountLoad({ id }: { id: string | null }) {
  const { data, error } = useLoad<Count>(id ? `/stock-counts/${id}` : null);
  return id && !data ? <Loading error={error} /> : <CountForm id={id} d={data} />;
}
function CountForm({ id, d }: { id: string | null; d: Count | null }) {
  const { t, can, can_see_cost, today } = useMe();
  const router = useRouter();
  const asked = useSearchParams().get('kind') as CountKind | null;
  const warehouses = useWarehouses();
  const [v, setV] = useState({ kind: d?.kind ?? (asked && asked in KIND ? asked : 'count' as CountKind), warehouse_id: d?.warehouse_id ?? '', count_date: dateOnly(d?.count_date) || today, reason: d?.reason ?? '' });
  const [lines, setLines] = useState<CountLine[]>(() => (d?.lines ?? []).map((l) => ({ key: ++keys, item_id: l.item_id, name: l.description, sku: l.sku, unit: l.unit, track_expiry: l.track_expiry, batch_id: l.batch_id, batch_number: l.batch_number ?? '', expires_on: dateOnly(l.expires_on), manufactured_on: dateOnly(l.manufactured_on), system: l.system_quantity, counted: plain(l.counted_quantity), unit_cost: l.unit_cost ? plain(l.unit_cost) : '' })));
  const [sheet, setSheet] = useState<{ warehouse: string; rows: SheetLine[] } | null>(null);
  const { run, busy, error, fields } = useAction();
  const opening = v.kind === 'opening';
  const change = (key: number, c: Partial<CountLine>) => setLines((x) => x.map((l) => (l.key === key ? { ...l, ...c } : l)));
  const place = v.warehouse_id || (warehouses.length === 1 ? warehouses[0]!.id : '');
  /** What the system holds in the chosen warehouse, read once and kept for matching scans. */
  const book = async () => {
    if (sheet?.warehouse === place) return sheet.rows;
    if (!place) throw new Error('Choose a warehouse first');
    const rows = await api<SheetLine[]>('GET', `/stock/sheet/${place}`);
    setSheet({ warehouse: place, rows });
    return rows;
  };
  const line = (r: SheetLine, counted = ''): CountLine => ({ key: ++keys, item_id: r.item_id, name: r.description, sku: r.sku, unit: r.unit, track_expiry: !!r.batch_id, batch_id: r.batch_id, batch_number: r.batch_number ?? '', expires_on: dateOnly(r.expires_on), manufactured_on: '', system: r.system_quantity, counted, unit_cost: '' });
  const fill = () => run(async () => { const rows = await book(); if (!rows.length) throw new Error('This warehouse has no stock yet. Add items below, or use Opening stock.'); setLines((x) => [...x, ...rows.filter((r) => !x.some((l) => l.item_id === r.item_id && l.batch_id === r.batch_id)).map((r) => line(r))]); });
  const add = (item: Item, s?: Scanned) => run(async () => {
    const n = s?.quantity ? Number(s.quantity) : s && s.unit_id !== item.base_unit_id ? Number(item.packs.find((p) => p.unit_id === s.unit_id)?.factor ?? 1) : 1;
    const hit = lines.find((l) => l.item_id === item.id && (!s?.batch_number || l.batch_number === s.batch_number));
    if (hit) { if (s) change(hit.key, { counted: String((Number(hit.counted) || 0) + n) }); return; }
    const fresh: CountLine = { key: ++keys, item_id: item.id, name: item.name, sku: item.sku, unit: item.unit.symbol, track_expiry: item.track_expiry, batch_id: null, batch_number: s?.batch_number ?? '', expires_on: dateOnly(s?.expires_on), manufactured_on: dateOnly(s?.manufactured_on), system: null, counted: s ? String(n) : '', unit_cost: '' };
    if (opening) return setLines((x) => [...x, fresh]);
    const known = (await book()).filter((r) => r.item_id === item.id && (!s?.batch_number || r.batch_number === s.batch_number));
    setLines((x) => [...x, ...(known.length ? known.map((r, i) => line(r, s && i === 0 ? String(n) : '')) : [{ ...fresh, system: '0' }])]);
  });
  const save = (post: boolean) => run(async () => {
    const used = lines.filter((l) => l.counted !== '');
    if (!used.length) throw new Error(opening ? 'Add the items you have, with their quantity' : 'Enter at least one counted quantity');
    const bad = lines.findIndex((l) => l.counted !== '' && !isNumber(l.counted, true));
    if (bad >= 0) throw new Error(`Line ${bad + 1}: enter a number`);
    const r = await api<{ id: string }>(id ? 'PATCH' : 'POST', id ? `/stock-counts/${id}` : '/stock-counts', { kind: v.kind, warehouse_id: place || null, count_date: v.count_date || undefined, reason: v.reason, lines: used.map((l) => ({ item_id: l.item_id, batch_id: l.batch_id, counted_quantity: l.counted, unit_cost: can_see_cost && l.unit_cost ? l.unit_cost : null, ...(!l.batch_id && { batch_number: l.batch_number, expires_on: l.expires_on || null, manufactured_on: l.manufactured_on || null }) })) });
    if (post) await api('POST', `/stock-counts/${r.id}/post`).catch(carry);
    router.push(`/stock-counts/${r.id}`);
  });
  const batches = lines.some((l) => l.track_expiry || l.batch_number);
  const cost = can_see_cost && (opening || lines.some((l) => l.unit_cost));
  return (
    <FormPage title={id ? `Edit ${d!.number}` : `New ${KIND[v.kind].toLowerCase()}`} back={id ? `/stock-counts/${id}` : '/stock-counts'}>
      <form className="space-y-7" onSubmit={(e) => { e.preventDefault(); void save(false); }}>
        <div className="grid max-w-5xl gap-x-10 gap-y-4 lg:grid-cols-2">
          <Field label="Kind" hint={{ count: 'What is on the shelf. Differences are posted as gain or loss.', adjustment: 'For damaged, lost or found goods. Enter the quantity that is left.', opening: 'The stock you start with. Do this once for each item.' }[v.kind]}>{(p) => <Select {...p} disabled={!!id || !!lines.length} value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value as CountKind })}>{Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>}</Field>
          <Field label="Date">{(p) => <Input {...p} type="date" value={v.count_date} onChange={(e) => setV({ ...v, count_date: e.target.value })} />}</Field>
          {warehouses.length > 1 && <Field label="Warehouse" required>{(p) => <Select {...p} required disabled={!opening && !!lines.length} value={v.warehouse_id} onChange={(e) => setV({ ...v, warehouse_id: e.target.value })}><option value="" disabled>Choose</option>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</Select>}</Field>}
          <Field label="Reason" required={v.kind === 'adjustment'} error={fields.reason}>{(p) => <Input {...p} required={v.kind === 'adjustment'} maxLength={500} placeholder={v.kind === 'adjustment' ? 'Such as broken in the warehouse' : ''} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} />}</Field>
        </div>
        <div>
          <ItemScan onItem={(s) => { void add(s.item, s); return `${s.item.name} counted`; }} hint={opening ? undefined : 'Each scan adds one to what you counted.'} />
          <div className="mb-4 flex flex-wrap gap-3"><div className="w-full max-w-md"><Picker<Item> aria-label="Add an item" placeholder="Add an item by name or SKU" path="/items?active=true" value={null} detail={(i) => i.sku} onChange={(i) => { if (i) void add(i); }} /></div>{v.kind === 'count' && <Button busy={busy} onClick={fill}>Add everything in this warehouse</Button>}</div>
          {!!lines.length && <LineTable cols={`minmax(14rem,1fr) ${batches ? '8rem 9rem ' : ''}${opening ? '' : '7rem '}8rem ${cost ? '8rem' : ''}`} heads={['Item', ...(batches ? ['Batch', 'Expiry date'] : []), ...(opening ? [] : ['In the system']), opening ? 'Quantity' : 'Counted', ...(cost ? ['Unit cost'] : [])]} lines={lines} onRemove={(l) => setLines((x) => x.filter((y) => y.key !== l.key))}
            cells={(l, n) => [
              <p key="i" className="py-2 font-medium">{l.name}<span className="block text-xs font-normal text-muted">{l.sku}</span></p>,
              ...(batches ? [l.batch_id ? <p key="b" className="py-2">{l.batch_number}</p> : <Input key="b" aria-label={`Batch on line ${n + 1}`} maxLength={60} value={l.batch_number} onChange={(e) => change(l.key, { batch_number: e.target.value })} />, l.batch_id ? <p key="e" className="py-2">{l.expires_on}</p> : <Input key="e" type="date" aria-label={`Expiry date on line ${n + 1}`} aria-invalid={!!fields[`lines.${n}.expires_on`]} value={l.expires_on} onChange={(e) => change(l.key, { expires_on: e.target.value })} />] : []),
              ...(opening ? [] : [<p key="s" className="py-2 text-muted tabular-nums">{l.system === null ? '–' : `${Number(l.system)} ${l.unit}`}</p>]),
              <div key="q" className="flex items-center gap-2"><Input aria-label={`Counted on line ${n + 1}`} inputMode="decimal" value={l.counted} onChange={(e) => change(l.key, { counted: e.target.value })} /><span className="shrink-0 text-muted">{l.unit}</span></div>,
              ...(cost ? [<Input key="c" aria-label={`Unit cost on line ${n + 1}`} inputMode="decimal" placeholder="Usual" value={l.unit_cost} onChange={(e) => change(l.key, { unit_cost: e.target.value })} />] : []),
            ]} />}
          {!opening && lines.some((l) => l.counted === '') && <p className="mt-3 text-muted">Lines without a counted quantity are left as they are. Enter 0 when nothing is there. <Badge>{lines.filter((l) => l.counted !== '').length} of {lines.length} counted</Badge></p>}
        </div>
        <ErrorNote error={Object.entries(fields).find(([k]) => k.startsWith('lines'))?.[1] ?? error} />
        <FormFoot><Button type="submit" busy={busy}>Save as draft</Button>{can('stock_counts:approve') && <Button variant="primary" busy={busy} onClick={() => save(true)}>Save and post</Button>}<Button onClick={() => router.back()}>{t('Cancel')}</Button></FormFoot>
      </form>
    </FormPage>
  );
}
