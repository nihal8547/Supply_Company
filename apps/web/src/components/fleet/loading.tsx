'use client';
import { Pencil, Sparkles } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import type { Item, Named } from '@/lib/types';
import { useMe } from '../me';
import { DocFacts, History, Paper, Stopped, type Event } from '../paper';
import { Picker } from '../picker';
import { FormPage, Records } from '../records';
import { Reason } from '../sales/detail';
import { BatchSelect, dateOnly, isNumber, ItemScan, LineTable, plain } from '../stock/parts';
import { Button, Confirm, ErrorNote, Fact, Field, FormFoot, Input, linkButton, Loading, Menu, NextStep, RecordHeader, Select, Status, Textarea, useAction, useLoad } from '../ui';

interface Row { id: string; number: string; status: string; direction: 'load' | 'unload'; load_date: string; vehicle: string; salesman: string; warehouse: string; item_count: number }
interface Full extends Omit<Row, 'item_count'> {
  vehicle_id: string; from_warehouse_id: string; notes: string | null; void_reason: string | null; store_confirmed_by_name: string | null; salesman_confirmed_at: string | null; can_confirm_store: boolean; can_confirm_salesman: boolean; history: Event[];
  lines: { id: string; item_id: string; description: string; sku: string; unit: string; quantity: string; in_stock: string | null; batch_id: string | null; batch_number: string | null; expires_on: string | null; batches: { batch_number: string; expires_on: string | null; quantity: string }[] }[];
}
interface Options { vans: (Named & { registration: string; salesman: string | null; warehouse_id: string })[]; warehouses: Named[] }
const state = (s: string) => <Status value={s === 'store_confirmed' ? 'pending_approval' : s === 'loaded' ? 'done' : s}>{s === 'store_confirmed' ? 'Store confirmed' : s === 'loaded' ? 'Done' : undefined}</Status>;
const WAY = { load: 'Loading', unload: 'Unloading' };
export function VanLoadsPage() {
  const { date } = useMe();
  return <Records<Row> module="van_loading" path="/van-loading" title="Van Loading" one="van load" name={(r) => r.number} exportable={false}
    bulk={[{ label: 'Delete', need: 'van_loading:delete', danger: true, fits: (r) => ['draft', 'store_confirmed'].includes(r.status), run: (r) => api('DELETE', `/van-loading/${r.id}`) }]}
    columns={[{ head: 'Number', sort: 'number', cell: (r) => r.number }, { head: 'Date', sort: 'load_date', cell: (r) => date(r.load_date) }, { head: 'Type', sort: 'direction', cell: (r) => WAY[r.direction] }, { head: 'Van', sort: 'vehicle', cell: (r) => r.vehicle }, { head: 'Salesperson', sort: 'salesman', cell: (r) => r.salesman }, { head: 'Warehouse', cell: (r) => r.warehouse }, { head: 'Items', end: true, cell: (r) => r.item_count }, { head: 'Status', sort: 'status', cell: (r) => state(r.status) }]}
    line={(r) => ({ title: r.vehicle, end: WAY[r.direction], sub: `${r.number} · ${date(r.load_date)}`, subEnd: state(r.status) })}
    filter={{ name: 'status', options: [['draft', 'Draft'], ['store_confirmed', 'Store confirmed'], ['loaded', 'Done'], ['void', 'Void']] }}
    filters={[{ name: 'vehicle_id', label: 'Van', from: { path: '/van-loading/options', rows: (d: never) => (d as Options).vans } }, { name: 'direction', label: 'Type', options: [['load', 'Loading'], ['unload', 'Unloading']] }, { name: 'from', label: 'From date', date: true }, { name: 'to', label: 'To date', date: true }]}
    detail={(id, changed) => <Detail id={id} changed={changed} />} form={(id) => <Load key={id} id={id} />} empty="Fill a van from the warehouse. The storekeeper confirms, then the salesperson, and the stock moves." />;
}
function Detail({ id, changed }: { id: string; changed: () => void }) {
  const { t, can, date } = useMe();
  const router = useRouter();
  const url = `/van-loading/${id}`;
  const { data: d, error, reload } = useLoad<Full>(url);
  const [ask, setAsk] = useState<'delete' | 'void' | null>(null);
  const { run, busy, error: failed } = useAction();
  if (!d) return <Loading error={error} />;
  const refresh = async () => { await reload(); changed(); };
  const act = (what: string) => run(async () => { await api('POST', `${url}/${what}`); await refresh(); });
  const open = ['draft', 'store_confirmed'].includes(d.status);
  const batches = d.lines.some((l) => l.batch_number || l.batches.length);
  const short = open && d.lines.some((l) => Number(l.in_stock) < Number(l.quantity));
  const [from, to] = d.direction === 'load' ? [d.warehouse, d.vehicle] : [d.vehicle, d.warehouse];
  return <>
    <RecordHeader title={d.number} sub={`Van ${WAY[d.direction].toLowerCase()}`} onClose={() => router.push('/van-loading')}>
      {open && can('van_loading:edit') && <Link href={`${url}/edit`} className={linkButton}><Pencil size={14} />{t('Edit')}</Link>}
      {can('van_loading:delete') && d.status !== 'void' && <Menu label="More">{open ? <button className="text-red-700" onClick={() => setAsk('delete')}>{t('Delete')}</button> : <button className="text-red-700" onClick={() => setAsk('void')}>Void this load</button>}</Menu>}
    </RecordHeader>
    <div className="min-h-dvh bg-side/60 pb-10">
      {failed && <div className="px-5 pt-4"><ErrorNote error={failed} /></div>}
      {d.status === 'draft' && (d.can_confirm_store ? <NextStep action={<Button variant="primary" busy={busy} disabled={short} onClick={() => act('confirm-store')}>Storekeeper confirms</Button>}>{short ? 'There is not enough stock for this load. Change the quantities first.' : 'Count the goods, then confirm.'}</NextStep> : <NextStep action={null}>The storekeeper confirms this first.</NextStep>)}
      {d.status === 'store_confirmed' && (d.can_confirm_salesman ? <NextStep action={<Button variant="primary" busy={busy} onClick={() => act('confirm-salesman')}>Salesperson confirms</Button>}>Count the same goods. The stock moves when you confirm.</NextStep> : <NextStep action={null}>Waiting for {d.salesman} to confirm.</NextStep>)}
      {d.status === 'void' && d.void_reason && <Stopped>Void: {d.void_reason}</Stopped>}
      <DocFacts related={[]}><Fact label={t('Status')}>{state(d.status)}</Fact><Fact label="Storekeeper">{d.store_confirmed_by_name}</Fact><Fact label="Salesperson confirmed">{d.salesman_confirmed_at && date(d.salesman_confirmed_at, true)}</Fact></DocFacts>
      <Paper company={null} one={`van ${d.direction}`} number={d.number} status={d.status} notes={d.notes} facts={[['Date', date(d.load_date)], ['From', from], ['To', to], ['Salesperson', d.salesman]]} heads={['#', 'Item', ...(batches ? ['Batch'] : []), ...(open ? ['In stock'] : []), 'Qty']}
        rows={d.lines.map((l, i) => <tr key={l.id}><td>{i + 1}</td><td><p>{l.description}</p><p className="text-xs text-muted">{l.sku}</p></td>{batches && <td className="text-end">{l.batch_number ?? l.batches.map((b) => <p key={b.batch_number}>{b.batch_number}{l.batches.length > 1 && `: ${Number(b.quantity)}`}</p>)}{l.expires_on && <p className="text-xs text-muted">{date(l.expires_on)}</p>}</td>}{open && <td className={`text-end tabular-nums ${Number(l.in_stock) < Number(l.quantity) ? 'text-red-700' : 'text-muted'}`}>{Number(l.in_stock)}</td>}<td className="text-end tabular-nums">{Number(l.quantity)} {l.unit}</td></tr>)} />
      <History events={d.history} />
    </div>
    {ask === 'delete' && <Confirm t={t} danger title={`Delete ${d.number}?`} action={t('Delete')} onClose={() => setAsk(null)} onConfirm={async () => { await api('DELETE', url); changed(); router.push('/van-loading'); }}>No stock has moved yet.</Confirm>}
    {ask === 'void' && <Reason title={`Void ${d.number}?`} text={`The goods go back to ${from}.`} action="Void load" onClose={() => setAsk(null)} onSave={async (reason) => { await api('POST', `${url}/void`, { reason }); await refresh(); }} />}
  </>;
}
interface Plan { vehicle: string; stops: number; capacity_kg: string | null; weight_kg: string; without_weight: number; lines: { item: { id: string; name: string; sku: string; unit: { symbol: string } }; quantity: string; wanted: string; limit: 'stock' | 'weight' | null }[] }
interface Line { key: number; item: Item | null; batch_id: string; quantity: string }
let keys = 0;
const blank = (): Line => ({ key: ++keys, item: null, batch_id: '', quantity: '1' });
function Load({ id }: { id: string | null }) {
  const { data, error } = useLoad<Full>(id ? `/van-loading/${id}` : null);
  const { data: options, error: failed } = useLoad<Options>('/van-loading/options');
  return (id && !data) || !options ? <Loading error={error ?? failed} /> : <Form d={data} options={options} />;
}
function Form({ d, options }: { d: Full | null; options: Options }) {
  const { t, today } = useMe();
  const router = useRouter();
  const [v, setV] = useState({ direction: d?.direction ?? 'load', vehicle_id: d?.vehicle_id ?? (options.vans.length === 1 ? options.vans[0]!.id : ''), from_warehouse_id: d?.from_warehouse_id ?? options.warehouses[0]?.id ?? '', load_date: dateOnly(d?.load_date) || today, notes: d?.notes ?? '' });
  const [lines, setLines] = useState<Line[]>(() => (d ? d.lines.map((l) => ({ key: ++keys, item: { id: l.item_id, name: l.description, sku: l.sku, unit: { symbol: l.unit } } as Item, batch_id: l.batch_id ?? '', quantity: plain(l.quantity) })) : [blank()]));
  const { run, busy, error, fields } = useAction();
  const [plan, setPlan] = useState<Plan | null>(null);
  const suggest = () => run(async () => {
    const p = await api<Plan>('GET', `/van-loading/suggestion?${new URLSearchParams({ vehicle_id: v.vehicle_id, warehouse_id: v.from_warehouse_id, date: v.load_date || today })}`);
    setPlan(p);
    const good = p.lines.filter((l) => Number(l.quantity) > 0);
    if (good.length) setLines((x) => { const own = x.filter((l) => l.item && !good.some((g) => g.item.id === l.item!.id)); return [...good.map((l) => ({ ...blank(), item: l.item as Item, quantity: plain(l.quantity) })), ...own, blank()]; });
  });
  const change = (key: number, c: Partial<Line>) => setLines((x) => x.map((l) => (l.key === key ? { ...l, ...c } : l)));
  const source = v.direction === 'load' ? v.from_warehouse_id : options.vans.find((x) => x.id === v.vehicle_id)?.warehouse_id;
  const clear = () => setLines((x) => x.map((l) => ({ ...l, batch_id: '' })));
  if (!options.vans.length) return <FormPage title="New van load" back="/van-loading"><p>No van sells yet. Open <Link href="/vehicles" className="text-brand hover:underline">Vehicles</Link>, choose a van and tick “This van sells to customers”.</p></FormPage>;
  return <FormPage title={d ? `Edit ${d.number}` : 'New van load'} back={d ? `/van-loading/${d.id}` : '/van-loading'}><form className="space-y-7" onSubmit={(e) => { e.preventDefault(); void run(async () => {
    const used = lines.filter((l) => l.item);
    if (!used.length) throw new Error('Add at least one item');
    const bad = lines.findIndex((l) => l.item && !isNumber(l.quantity));
    if (bad >= 0) throw new Error(`Line ${bad + 1}: enter a quantity above 0`);
    const r = await api<{ id: string }>(d ? 'PATCH' : 'POST', d ? `/van-loading/${d.id}` : '/van-loading', { ...v, load_date: v.load_date || undefined, lines: used.map((l) => ({ item_id: l.item!.id, batch_id: l.batch_id || null, quantity: l.quantity })) });
    router.push(`/van-loading/${r.id}`);
  }); }}>
    <div className="grid max-w-5xl gap-x-10 gap-y-4 lg:grid-cols-2">
      <Field label="What to do">{(p) => <Select {...p} value={v.direction} onChange={(e) => { setV({ ...v, direction: e.target.value as 'load' }); clear(); }}><option value="load">Load the van</option><option value="unload">Bring goods back</option></Select>}</Field>
      <Field label="Van" required error={fields.vehicle_id}>{(p) => <Select {...p} required value={v.vehicle_id} onChange={(e) => { setV({ ...v, vehicle_id: e.target.value }); clear(); }}><option value="">Choose</option>{options.vans.map((x) => <option key={x.id} value={x.id}>{x.name}{x.salesman && ` · ${x.salesman}`}</option>)}</Select>}</Field>
      <Field label={v.direction === 'load' ? 'From warehouse' : 'To warehouse'} required error={fields.from_warehouse_id}>{(p) => <Select {...p} required value={v.from_warehouse_id} onChange={(e) => { setV({ ...v, from_warehouse_id: e.target.value }); clear(); }}>{options.warehouses.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>}</Field>
      <Field label="Date" error={fields.load_date}>{(p) => <Input {...p} type="date" value={v.load_date} onChange={(e) => setV({ ...v, load_date: e.target.value })} />}</Field>
    </div>
    <div>
      {v.direction === 'load' && <div className="mb-4 max-w-5xl"><Button disabled={!v.vehicle_id || !v.from_warehouse_id} busy={busy} onClick={() => void suggest()}><Sparkles size={15} />Suggest what to load</Button>
        {plan && <div role="status" className="mt-3 rounded-md border border-line p-4"><p>{plan.lines.some((l) => Number(l.quantity) > 0) ? <>From what {plan.vehicle} sold in the last 12 weeks{plan.stops > 0 && ` and what the ${plan.stops} customers of that day usually buy`}, less what is still in the van. Change anything before you save.</> : plan.lines.length ? 'The warehouse has none of the items this van usually sells.' : 'Nothing to suggest: the van still has enough, or it has not sold anything in the last 12 weeks.'}</p>
          {plan.capacity_kg && Number(plan.weight_kg) > 0 && <p className="mt-1 text-muted">About {Number(plan.weight_kg)} of {Number(plan.capacity_kg)} kg{plan.without_weight > 0 && `, without ${plan.without_weight} items that have no weight`}.</p>}
          {plan.lines.some((l) => l.limit) && <ul className="mt-2 space-y-0.5 text-amber-800">{plan.lines.filter((l) => l.limit).slice(0, 8).map((l) => <li key={l.item.id}>{l.item.name}: {Number(l.wanted)} would be good, {Number(l.quantity)} {l.limit === 'stock' ? 'in the warehouse' : 'fit by weight'}</li>)}</ul>}</div>}</div>}
      <ItemScan onItem={(s) => setLines((x) => { const same = x.find((l) => l.item?.id === s.item.id); if (same) return x.map((l) => (l === same ? { ...l, quantity: String((Number(l.quantity) || 0) + 1) } : l)); const free = x.findIndex((l) => !l.item); return free >= 0 ? x.map((l, i) => (i === free ? { ...l, item: s.item } : l)) : [...x, { ...blank(), item: s.item }]; })} />
      <LineTable cols="minmax(14rem,1fr) 15rem 8rem 5rem" heads={['Item', 'Batch', 'Quantity', 'Unit']} lines={lines} onRemove={(l) => setLines((x) => (x.length > 1 ? x.filter((y) => y.key !== l.key) : [blank()]))} onAdd={() => setLines((x) => [...x, blank()])}
        cells={(l, n) => [
          <Picker<Item> key="i" aria-label={`Item on line ${n + 1}`} path="/items?active=true" value={l.item} placeholder="Search name, SKU or barcode" detail={(i) => i.sku} onChange={(item) => { if (!item) return; change(l.key, { item, batch_id: '' }); if (n === lines.length - 1) setLines((x) => [...x, blank()]); }} />,
          l.item && <BatchSelect key="b" item={l.item.id} warehouse={source} label={`Batch on line ${n + 1}`} value={l.batch_id} onChange={(batch_id) => change(l.key, { batch_id })} />,
          <Input key="q" aria-label={`Quantity on line ${n + 1}`} inputMode="decimal" value={l.quantity} onChange={(e) => change(l.key, { quantity: e.target.value })} />,
          l.item && <p key="u" className="py-2 text-muted">{l.item.unit.symbol}</p>,
        ]} />
    </div>
    <div className="stack max-w-xl"><Field label="Notes">{(p) => <Textarea {...p} maxLength={1000} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />}</Field></div>
    <ErrorNote error={error} /><FormFoot><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button><Button onClick={() => router.back()}>{t('Cancel')}</Button></FormFoot>
  </form></FormPage>;
}
