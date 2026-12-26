'use client';
import { Check, Printer, TriangleAlert, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useMe } from '../me';
import { Records } from '../records';
import { StageMark, STAGES, type Stage } from '../sales/take-orders';
import { ScanInput } from '../scanner';
import { Badge, Button, Confirm, cx, ErrorNote, Fact, Field, Input, linkButton, Loading, NextStep, primaryLink, RecordHeader, Select, Status, useAction, useEvery, useLoad } from '../ui';
import { isNumber, plain } from './parts';

interface Row { id: string; number: string; doc_date: string; delivery_date: string | null; notes: string | null; customer: string; salesman: string | null; stage: Stage; items: number; short: number; picker: string | null; looked: number | null }
/** The store looks at the same steps from the other side: what is new here is "with the store" for the salesperson. */
const HERE: Partial<Record<Stage, string>> = { new: 'New', rest: 'Rest to send' };
const Mark = ({ r }: { r: { stage: Stage } }) => (HERE[r.stage] ? <Status value={STAGES[r.stage][1]}>{HERE[r.stage]}</Status> : <StageMark value={r.stage} />);
export function StoreOrdersPage() {
  const { date, today } = useMe();
  const due = (r: Row) => (r.delivery_date ? <span className={cx(['new', 'picking', 'rest'].includes(r.stage) && r.delivery_date.slice(0, 10) < today && 'text-red-700')}>{date(r.delivery_date)}</span> : '');
  const state = (r: Row) => <span className="inline-flex items-center gap-2">{r.short > 0 && ['new', 'picking', 'rest'].includes(r.stage) && <Badge tone="red">{r.short} short</Badge>}<Mark r={r} /></span>;
  return <Records<Row> module="store_orders" path="/store-orders" title="Store Orders" one="order" start="Orders to prepare" name={(r) => r.number} exportable={false}
    columns={[{ head: 'Number', sort: 'number', cell: (r) => r.number }, { head: 'Customer', sort: 'customer', cell: (r) => <span className="block max-w-72 truncate">{r.customer}</span> }, { head: 'Deliver on', sort: 'delivery_date', cell: due }, { head: 'Items', sort: 'items', end: true, cell: (r) => r.items }, { head: 'Salesperson', sort: 'salesman', cell: (r) => r.salesman }, { head: 'Prepared by', cell: (r) => r.picker }, { head: 'Ordered on', sort: 'doc_date', cell: (r) => date(r.doc_date) }, { head: 'Status', sort: 'stage', cell: state }]}
    line={(r) => ({ title: r.customer, end: `${r.items} ${r.items === 1 ? 'item' : 'items'}`, sub: <>{r.number}{r.delivery_date && <> · {due(r)}</>}</>, subEnd: state(r) })}
    filter={{ name: 'stage', whole: true, options: [['new', 'New orders'], ['picking', 'Being prepared'], ['ready', 'Ready'], ['rest', 'Rest to send'], ['on_the_way', 'On the way'], ['delivered', 'Delivered'], ['all', 'All orders, also finished']] }}
    filters={[{ name: 'customer_id', label: 'Customer', pick: '/customers' }, { name: 'from', label: 'Deliver from', date: true }, { name: 'to', label: 'Deliver until', date: true }]}
    detail={(id, changed) => <Detail id={id} changed={changed} />} empty="Approved orders come here by themselves, the ones to deliver first on top." />;
}

interface Line { id: string; item_id: string; description: string; name_ar: string | null; sku: string | null; part_number: string | null; photo_url: string | null; unit: string; barcodes: string[]; quantity: string; sent: string; ready: string; rest: string; picked: string | null; batch: { batch_number: string; expires_on: string | null } | null; shelf: string | null; short: boolean }
interface Full { id: string; number: string; stage: Stage; doc_date: string; delivery_date: string | null; created_at: string; notes: string | null; customer: { id: string; name: string; phone: string | null; address: string | null }; salesman: { name: string; phone: string | null } | null; warehouse_id: string; warehouses: { id: string; name: string }[]; pick: { by: string; mine: boolean; since: string } | null; lines: Line[]; deliveries: { id: string; number: string; status: string }[] }
function Detail({ id, changed }: { id: string; changed: () => void }) {
  const { can, date } = useMe();
  const router = useRouter();
  const [warehouse, setWarehouse] = useState('');
  const { data: d, error, reload } = useLoad<Full>(`/store-orders/${id}${warehouse ? `?warehouse_id=${warehouse}` : ''}`);
  const { run, busy, error: failed } = useAction();
  const [said, setSaid] = useState('');
  const [ask, setAsk] = useState<'back' | 'ready' | null>(null);
  // Someone in the office may change or cancel the order while the goods are being taken from the shelves.
  useEvery(30_000, () => { if (d?.pick) void reload(); });
  if (!d) return <Loading error={error} />;
  const edit = can('store_orders:edit');
  const refresh = async () => { await reload(); changed(); };
  const put = (l: Line, quantity: string | null) => run(async () => { await api('PUT', `/store-orders/${id}/lines/${l.id}`, { quantity }); await reload(); });
  const open = d.lines.filter((l) => Number(l.rest) > 0);
  const looked = open.filter((l) => l.picked !== null);
  const missing = looked.filter((l) => Number(l.picked) < Number(l.rest));
  const shorts = open.filter((l) => l.short);
  const working = !!d.pick && edit;
  const start = () => run(async () => { await api('POST', `/store-orders/${id}/start`); await refresh(); });
  const ready = async () => { const r = await api<{ delivery_note: { id: string; number: string } }>('POST', `/store-orders/${id}/ready`, { warehouse_id: d.warehouse_id }); setSaid(`Ready on delivery note ${r.delivery_note.number}`); await refresh(); };
  /** A scan counts one more of the item, up to what the order needs. */
  const scan = (code: string) => {
    const l = open.find((x) => (x.barcodes.includes(code) || x.sku === code) && Number(x.picked ?? 0) < Number(x.rest));
    if (!l) return setSaid(open.some((x) => x.barcodes.includes(code) || x.sku === code) ? 'All of this item is already taken' : `${code} is not on this order`);
    const n = Math.min(Number(l.rest), Number(l.picked ?? 0) + 1);
    setSaid(`${l.description}: ${plain(n)} of ${plain(l.rest)} ${l.unit}`);
    void put(l, plain(n));
  };
  const note = d.deliveries.at(-1);
  return <>
    <RecordHeader title={d.customer.name} sub={d.number} onClose={() => router.push('/store-orders')}>
      {open.length > 0 && <a className={linkButton} href={`/api/v1/store-orders/${id}/pdf?warehouse_id=${d.warehouse_id}`} target="_blank" rel="noopener"><Printer size={15} />Print pick list</a>}
      {working && <Button onClick={() => setAsk('back')}>Put back</Button>}
    </RecordHeader>
    <div className="pb-6">
      {(failed || said) && <div className="px-5 pt-3">{failed ? <ErrorNote error={failed} /> : <p role="status" className="rounded-md bg-brand-soft px-3 py-2">{said}</p>}</div>}
      {!d.pick && open.length > 0 && d.stage !== 'cancelled' && <NextStep action={edit && <Button variant="primary" busy={busy} onClick={start}>Start preparing</Button>}>{d.stage === 'ready' || d.stage === 'rest' ? 'Some goods of this order are still missing. Prepare them when they are here.' : 'Take the goods from the shelves and tick each item.'}</NextStep>}
      {d.pick && !d.pick.mine && <p className="mx-5 mt-4 rounded-md bg-amber-50 px-4 py-3 text-amber-900">{d.pick.by} is preparing this order since {date(d.pick.since, true)}.</p>}
      {d.stage === 'ready' && note && <NextStep action={can('delivery_notes:view') && <Link className={open.length ? linkButton : primaryLink} href={`/delivery-notes/${note.id}`}>Open delivery note</Link>}>The goods are ready on {note.number}. Dispatch it when they leave the store.</NextStep>}
      {d.stage === 'cancelled' && <p className="mx-5 mt-4 rounded-md bg-red-50 px-4 py-3 text-red-800">This order was cancelled. Put the goods back on the shelf.</p>}
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4 px-5 py-5 sm:grid-cols-4"><Fact label="Status"><Mark r={d} /></Fact><Fact label="Deliver on">{d.delivery_date && date(d.delivery_date)}</Fact><Fact label="Salesperson">{d.salesman && <>{d.salesman.name}{d.salesman.phone && <> · <a dir="ltr" className="text-brand" href={`tel:${d.salesman.phone}`}>{d.salesman.phone}</a></>}</>}</Fact><Fact label="Ordered on">{date(d.created_at, true)}</Fact><Fact label="Address">{d.customer.address}</Fact><Fact label="Phone">{d.customer.phone && <a dir="ltr" className="text-brand" href={`tel:${d.customer.phone}`}>{d.customer.phone}</a>}</Fact>{!!d.deliveries.length && <Fact label="Delivery notes">{d.deliveries.map((n) => <span key={n.id} className="me-3 inline-block">{can('delivery_notes:view') ? <Link className="text-brand hover:underline" href={`/delivery-notes/${n.id}`}>{n.number}</Link> : n.number} <Status value={n.status} /></span>)}</Fact>}</dl>
      {d.notes && <p className="mx-5 mb-4 whitespace-pre-line rounded-md bg-amber-50 px-4 py-3 text-amber-900"><b className="font-medium">Note from the salesperson: </b>{d.notes}</p>}
      {shorts.length > 0 && <p className="mx-5 mb-4 flex items-start gap-2 rounded-md bg-red-50 px-4 py-3 text-red-800"><TriangleAlert size={16} className="mt-0.5 shrink-0" />Not enough in stock for {shorts.length === 1 ? shorts[0]!.description : `${shorts.length} items`}. Send what is there; the rest stays on the order.</p>}
      {(working || d.warehouses.length > 1) && open.length > 0 && <div className="flex flex-wrap items-end gap-4 px-5 pb-4">{working && <div className="w-full max-w-md"><ScanInput onScan={scan} /></div>}{d.warehouses.length > 1 && <Field label="Warehouse">{(p) => <Select {...p} className="w-56" value={d.warehouse_id} onChange={(e) => setWarehouse(e.target.value)}>{d.warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</Select>}</Field>}</div>}
      <ul className="divide-y divide-line border-y border-line">{d.lines.map((l) => <Item key={`${l.id}:${l.picked}`} l={l} working={working && Number(l.rest) > 0} busy={busy} put={put} />)}</ul>
    </div>
    {working && <div className="work-bar sticky bottom-0 flex items-center gap-4 border-t border-line bg-white px-5 py-3 shadow-[0_-2px_8px_rgb(0_0_0/0.05)]"><div className="me-auto min-w-0"><p className="font-semibold tabular-nums">{looked.length} of {open.length} items done</p>{missing.length > 0 && <p className="text-xs text-red-700">{missing.length} not complete</p>}</div><Button variant="primary" className="h-10 px-5" busy={busy} disabled={looked.length < open.length || !looked.some((l) => Number(l.picked) > 0)} onClick={() => (missing.length ? setAsk('ready') : void run(ready))}>Goods are ready</Button></div>}
    {ask === 'back' && <Confirm t={(s) => s} title={`Stop preparing ${d.number}?`} action="Put back" onClose={() => setAsk(null)} onConfirm={async () => { await api('POST', `/store-orders/${id}/put-back`); setSaid(''); await refresh(); }}>The order goes back to the list and what you ticked is forgotten.</Confirm>}
    {ask === 'ready' && <Confirm t={(s) => s} title="Send without these?" action="Goods are ready" onClose={() => setAsk(null)} onConfirm={ready}>{missing.slice(0, 8).map((l) => `${l.description}: ${plain(Number(l.rest) - Number(l.picked))} ${l.unit}`).join(', ')}{missing.length > 8 && ' …'}. The rest stays on the order, and the salesperson is told.</Confirm>}
  </>;
}

function Item({ l, working, busy, put }: { l: Line; working: boolean; busy: boolean; put: (l: Line, q: string | null) => Promise<unknown> }) {
  const { date } = useMe();
  const [v, set] = useState(l.picked === null ? '' : plain(l.picked));
  const full = l.picked !== null && Number(l.picked) >= Number(l.rest);
  const save = () => { if (v !== (l.picked === null ? '' : plain(l.picked)) && (v === '' || isNumber(v, true))) void put(l, v === '' ? null : v); };
  return <li className={cx('flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-3', l.picked !== null && (full ? 'bg-emerald-50/60' : 'bg-amber-50/60'))}>
    {l.photo_url && <img src={l.photo_url} alt="" loading="lazy" className="size-14 shrink-0 rounded-md border border-line bg-white object-contain" />}
    <div className="me-auto min-w-0 basis-44 grow"><p className="font-medium">{l.description}</p><p className="text-xs text-muted">{[l.sku, l.part_number && `Part no. ${l.part_number}`].filter(Boolean).join(' · ')}</p>
      <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">{Number(l.rest) > 0 && l.shelf !== null && <span className={l.short ? 'text-red-700' : undefined}>{plain(l.shelf)} {l.unit} on the shelf</span>}{Number(l.rest) > 0 && l.short && <Badge tone="red">Insufficient stock</Badge>}{Number(l.rest) > 0 && l.batch && <span>Take first: {l.batch.batch_number}{l.batch.expires_on && `, expires ${date(l.batch.expires_on)}`}</span>}{Number(l.sent) > 0 && <span>{plain(l.sent)} sent</span>}{Number(l.ready) > 0 && <span className="text-emerald-700">{plain(l.ready)} ready</span>}</p></div>
    <p className="text-lg font-semibold whitespace-nowrap tabular-nums">{plain(Number(l.rest) || l.quantity)} <span className="text-sm font-normal text-muted">{l.unit}</span></p>
    {working ? <div className="flex items-center gap-1.5"><Input aria-label={`Found of ${l.description}`} inputMode="decimal" className="w-18 text-center" placeholder="Found" value={v} onChange={(e) => set(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
      <Button aria-label={`All of ${l.description} found`} aria-pressed={full} title="All found" variant={full ? 'primary' : 'plain'} className="w-11 px-0" disabled={busy} onClick={() => void put(l, full ? null : plain(l.rest))}><Check size={18} /></Button>
      <Button aria-label={`${l.description} not found`} aria-pressed={l.picked !== null && Number(l.picked) === 0} title="Not found" variant={l.picked !== null && Number(l.picked) === 0 ? 'danger' : 'plain'} className="w-11 px-0" disabled={busy} onClick={() => void put(l, '0')}><X size={18} /></Button></div> : Number(l.rest) === 0 && <Check size={18} aria-label="Done" className="text-emerald-700" />}
  </li>;
}
