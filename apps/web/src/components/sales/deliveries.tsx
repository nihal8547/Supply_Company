'use client';
import { Camera, Pencil } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { unitsOf, type Item, type Named } from '@/lib/types';
import { useMe } from '../me';
import { DocFacts, History, Paper, PdfMenu, Stopped, under, type Event, type Letterhead, type Party, type Related } from '../paper';
import { Picker } from '../picker';
import { itemsOf } from '../purchases/form';
import { FormPage, Records } from '../records';
import { BatchSelect, dateOnly, isNumber, ItemScan, LineTable, plain, WarehouseField } from '../stock/parts';
import { Button, Confirm, Dialog, ErrorNote, Fact, Field, FormFoot, Input, linkButton, Loading, Menu, NextStep, primaryLink, RecordHeader, Select, Status, Textarea, useAction, useLoad, carry } from '../ui';
import { Reason } from './detail';

interface Row { id: string; number: string; status: string; doc_date: string; customer: string; warehouse: string; sales_order: string | null; driver_name: string | null }
interface Full extends Omit<Row, 'customer' | 'sales_order'> {
  customer: Party; company: Letterhead; sales_order_id: string | null; warehouse_id: string; notes: string | null; void_reason: string | null; received_by: string | null; delivered_at: string | null; latitude: string | null; longitude: string | null;
  refused_reason: string | null; invoiced: boolean; has_signature: boolean; has_photo: boolean; related: Related[]; history: Event[];
  lines: { id: string; item_id: string; unit_id: string; unit: string; description: string; sku: string; part_number?: string | null; warranty_months?: number | null; quantity: string; sent_quantity?: string | null; batch_id: string | null; sales_order_item_id: string | null; batches: { batch_number: string; expires_on: string | null; quantity: string }[] }[];
}
export function DeliveriesPage() {
  const { date } = useMe();
  return <Records<Row> module="delivery_notes" path="/delivery-notes" title="Delivery Notes" one="delivery note" name={(r) => r.number}
    bulk={[
      { label: 'Dispatch', need: 'delivery_notes:edit', fits: (r) => r.status === 'draft', run: (r) => api('POST', `/delivery-notes/${r.id}/dispatch`) },
      { label: 'Delete', need: 'delivery_notes:delete', danger: true, fits: (r) => r.status === 'draft', run: (r) => api('DELETE', `/delivery-notes/${r.id}`) },
    ]}
    columns={[{ head: 'Number', sort: 'number', cell: (r) => r.number }, { head: 'Date', sort: 'doc_date', cell: (r) => date(r.doc_date) }, { head: 'Customer', sort: 'customer', cell: (r) => <span className="block max-w-72 truncate">{r.customer}</span> }, { head: 'Sales order', cell: (r) => r.sales_order }, { head: 'Driver', sort: 'driver_name', cell: (r) => r.driver_name }, { head: 'Warehouse', cell: (r) => r.warehouse }, { head: 'Status', sort: 'status', cell: (r) => <Status value={r.status} /> }]}
    line={(r) => ({ title: r.customer, sub: `${r.number} · ${date(r.doc_date)}`, subEnd: <Status value={r.status} /> })}
    filter={{ name: 'status', options: [['open', 'Open'], ['draft', 'Draft'], ['dispatched', 'Dispatched'], ['delivered', 'Delivered'], ['void', 'Void']] }}
    filters={[{ name: 'customer_id', label: 'Customer', pick: '/customers' }, { name: 'from', label: 'From date', date: true }, { name: 'to', label: 'To date', date: true }]}
    detail={(id, changed) => <Detail id={id} changed={changed} />} form={(id) => <Load key={id} id={id} />} empty="Make one from an approved sales order. The customer signs it, and the invoice is made for you." />;
}

function Detail({ id, changed }: { id: string; changed: () => void }) {
  const { t, can, date } = useMe();
  const router = useRouter();
  const url = `/delivery-notes/${id}`;
  const { data: d, error, reload } = useLoad<Full>(url);
  const [ask, setAsk] = useState<'delete' | 'void' | 'sign' | null>(null);
  const [message, setMessage] = useState('');
  const { run, busy, error: failed } = useAction();
  if (!d) return <Loading error={error} />;
  const refresh = async () => { await reload(); changed(); };
  const edit = can('delivery_notes:edit');
  const dispatch = () => run(async () => { await api('POST', `${url}/dispatch`); await refresh(); });
  const invoice = () => run(async () => { const r = await api<{ id: string }>('POST', `/invoices/from-delivery/${id}`); router.push(`/invoices/${r.id}`); });
  const toInvoice = ['dispatched', 'delivered'].includes(d.status) && !d.invoiced && can('invoices:create');
  const more = [
    d.status === 'draft' && edit && <button key="s" onClick={() => setAsk('sign')}>Customer signs now</button>,
    d.status === 'dispatched' && toInvoice && <button key="i" onClick={() => void invoice()}>Make invoice</button>,
    ['dispatched', 'delivered'].includes(d.status) && can('delivery_notes:delete') && <button key="v" className="text-red-700" onClick={() => setAsk('void')}>Void this delivery note</button>,
    d.status === 'draft' && can('delivery_notes:delete') && <button key="x" className="text-red-700" onClick={() => setAsk('delete')}>{t('Delete')}</button>,
  ].filter(Boolean);
  const [step, action] = d.status === 'draft' && edit ? ['Dispatch it when the goods leave the warehouse.', <Button key="p" variant="primary" busy={busy} onClick={dispatch}>Dispatch</Button>]
    : d.status === 'dispatched' && edit ? ['Ask the customer to sign when they get the goods.', <Button key="p" variant="primary" onClick={() => setAsk('sign')}>Get signature</Button>]
    : d.status === 'delivered' && toInvoice ? ['Make the invoice for this delivery.', <Button key="p" variant="primary" busy={busy} onClick={() => void invoice()}>Make invoice</Button>] : [null, null];
  return <>
    <RecordHeader title={d.number} sub="Delivery note" onClose={() => router.push('/delivery-notes')}>
      {d.status === 'draft' && edit && <Link href={`${url}/edit`} className={linkButton}><Pencil size={14} />{t('Edit')}</Link>}
      <PdfMenu url={url} />{!!more.length && <Menu label="More">{more}</Menu>}
    </RecordHeader>
    <div className="min-h-dvh bg-side/60 pb-10">
      {(failed || message) && <div className="px-5 pt-4">{failed ? <ErrorNote error={failed} /> : <p role="status" className="rounded-md bg-amber-50 px-3 py-2 text-amber-900">{message}</p>}</div>}
      {step && <NextStep action={action}>{step}</NextStep>}
      {d.status === 'void' && d.void_reason && <Stopped>Void: {d.void_reason}</Stopped>}
      <DocFacts related={d.related}><Fact label={t('Status')}><Status value={d.status} /></Fact><Fact label="Received by">{d.received_by}</Fact><Fact label="Signed">{d.delivered_at && date(d.delivered_at, true)}</Fact>{d.refused_reason && <Fact label="Not taken because">{d.refused_reason}</Fact>}{d.latitude && d.longitude && <Fact label="Place"><a className="text-brand hover:underline" target="_blank" rel="noopener noreferrer" href={`https://www.google.com/maps?q=${Number(d.latitude)},${Number(d.longitude)}`}>Open map</a></Fact>}</DocFacts>
      <Paper company={d.company} one="delivery note" number={d.number} status={d.status} party={d.customer} partyLabel="Deliver to" partyPath="/customers" notes={d.notes}
        facts={[['Date', date(d.doc_date)], ['Driver', d.driver_name], ['From', d.warehouse]]} heads={['#', 'Item', 'Qty']}
        rows={d.lines.map((l, i) => <tr key={l.id}><td>{i + 1}</td><td><p>{l.description}</p><p className="text-xs text-muted">{under(l)}</p>{l.batches.map((b) => <p key={b.batch_number} className="text-xs text-muted">Batch {b.batch_number}{b.expires_on && `, expires ${date(b.expires_on)}`}{l.batches.length > 1 && `: ${Number(b.quantity)}`}</p>)}</td><td className="text-end tabular-nums">{Number(l.quantity)}<p className="text-xs text-muted">{l.unit}</p>{l.sent_quantity && <p className="text-xs text-red-700">{+(Number(l.sent_quantity) - Number(l.quantity)).toFixed(4)} not taken</p>}</td></tr>)}>
        {(d.has_signature || d.has_photo) && <div className="mt-8 flex flex-wrap gap-8">{d.has_signature && <div><p className="text-muted">Received by {d.received_by}</p><img src={`/api/v1${url}/files/signature`} alt={`Signature of ${d.received_by}`} className="mt-1 h-20 border-b border-line object-contain" /></div>}{d.has_photo && <div><p className="text-muted">Photo of the delivery</p><img src={`/api/v1${url}/files/photo`} alt="Delivered goods" className="mt-1 max-h-48 rounded-md border border-line" /></div>}</div>}
      </Paper>
      <History events={d.history} />
    </div>
    {ask === 'sign' && <Sign d={d} onClose={() => setAsk(null)} onDone={async (r) => { setMessage(r.invoice ? `Signed. Invoice ${r.invoice.number} was made.` : r.invoice_problem ? `Signed, but no invoice was made: ${r.invoice_problem}` : 'Signed.'); await refresh(); }} />}
    {ask === 'delete' && <Confirm t={t} danger title={`Delete ${d.number}?`} action={t('Delete')} onClose={() => setAsk(null)} onConfirm={async () => { await api('DELETE', url); changed(); router.push('/delivery-notes'); }}>You can bring it back from Trash for 30 days.</Confirm>}
    {ask === 'void' && <Reason title={`Void ${d.number}?`} text="The goods go back into stock and the sales order is open again." action="Void delivery note" onClose={() => setAsk(null)} onSave={async (reason) => { await api('POST', `${url}/void`, { reason }); await refresh(); }} />}
  </>;
}

/** Draws with a finger, pen or mouse. Gives the picture as a PNG once something is drawn. */
export function SignaturePad({ onChange, optional }: { onChange: (png: string | null) => void; optional?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const [empty, setEmpty] = useState(true);
  /** Sized at the first touch: inside a dialog the box has no size before that. */
  const prepare = () => {
    const c = canvas.current!;
    [c.width, c.height] = [c.clientWidth * 2, c.clientHeight * 2];
    const g = c.getContext('2d')!;
    g.scale(2, 2); g.lineWidth = 2; g.lineCap = g.lineJoin = 'round'; g.strokeStyle = '#1c2430';
  };
  const at = (e: React.PointerEvent) => { const b = canvas.current!.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top] as const; };
  const g = () => canvas.current!.getContext('2d')!;
  const stop = () => { if (!drawing.current) return; drawing.current = false; onChange(canvas.current!.toDataURL('image/png')); };
  return <div><div className="mb-1.5 flex items-center"><span className={optional ? 'me-auto' : 'me-auto text-red-700'}>Signature{!optional && '*'}</span>{!empty && <button type="button" className="text-brand" onClick={() => { g().clearRect(0, 0, canvas.current!.width, canvas.current!.height); setEmpty(true); onChange(null); }}>Clear</button>}</div>
    <canvas ref={canvas} role="img" aria-label="Sign here" className="h-44 w-full touch-none rounded-md border border-control bg-white"
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); if (empty) prepare(); drawing.current = true; g().beginPath(); g().moveTo(...at(e)); g().lineTo(...at(e)); g().stroke(); setEmpty(false); }}
      onPointerMove={(e) => { if (drawing.current) { g().lineTo(...at(e)); g().stroke(); } }} onPointerUp={stop} onPointerCancel={stop} /></div>;
}
/** Makes a phone photo small enough to send over a weak connection. */
export async function shrink(file: File): Promise<string> {
  const img = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, 1200 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  [c.width, c.height] = [Math.round(img.width * scale), Math.round(img.height * scale)];
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  for (const q of [0.75, 0.55, 0.35]) { const s = c.toDataURL('image/jpeg', q); if (s.length < 650_000) return s; }
  throw new Error('This photo is too large. Take another one.');
}
/** A photo of an item: small enough for lists and documents. */
export async function smallPhoto(file: File): Promise<string> {
  const img = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => { throw new Error('This file is not a picture'); });
  for (const size of [800, 600, 400]) {
    const scale = Math.min(1, size / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    [c.width, c.height] = [Math.max(1, Math.round(img.width * scale)), Math.max(1, Math.round(img.height * scale))];
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    for (const q of [0.85, 0.7, 0.5]) { const s = c.toDataURL('image/jpeg', q); if (s.length < 180_000) return s; }
  }
  throw new Error('This photo is too large. Take another one.');
}
/** A logo at the size documents need. It stays see-through unless that makes it too large. */
export async function smallLogo(file: File): Promise<string> {
  const img = await createImageBitmap(file).catch(() => { throw new Error('Choose a PNG or JPEG picture'); });
  for (const width of [720, 540, 360]) {
    const scale = Math.min(1, width / img.width, 240 / img.height);
    const c = document.createElement('canvas');
    [c.width, c.height] = [Math.max(1, Math.round(img.width * scale)), Math.max(1, Math.round(img.height * scale))];
    const g = c.getContext('2d')!;
    g.drawImage(img, 0, 0, c.width, c.height);
    const s = c.toDataURL('image/png'); if (s.length < 180_000) return s;
    g.globalCompositeOperation = 'destination-over'; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    const j = c.toDataURL('image/jpeg', 0.9); if (j.length < 180_000) return j;
  }
  throw new Error('This picture is too large. Choose a simpler one.');
}
/** Where this device is, or null when it does not say. */
export const place = () => new Promise<GeolocationPosition | null>((done) => { if (!navigator.geolocation) return done(null); navigator.geolocation.getCurrentPosition(done, () => done(null), { timeout: 6000, maximumAge: 60_000 }); });
export interface Signed { invoice: { id: string; number: string } | null; invoice_problem: string | null }
/** What the customer signs. `lines` is only their number here. */
export function Sign({ d, onClose, onDone }: { d: { id: string; number: string; status: string; customer: { name: string }; lines: { length: number } }; onClose: () => void; onDone: (r: Signed) => Promise<void> }) {
  const { t } = useMe();
  const [name, setName] = useState('');
  const [signature, setSignature] = useState<string | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  /** Only when the customer did not take everything: each line with what they took. */
  const [taken, setTaken] = useState<{ id: string; name: string; unit: string; sent: string; quantity: string }[] | null>(null);
  const [reason, setReason] = useState('');
  const { run, busy, error, fields } = useAction();
  return <Dialog title={`Delivery to ${d.customer.name}`} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => {
    if (!signature) throw new Error('Ask the customer to sign in the box');
    const bad = taken?.find((l) => !isNumber(l.quantity || '0', true) || Number(l.quantity || 0) > Number(l.sent));
    if (bad) throw new Error(`${bad.name}: enter a quantity from 0 to ${bad.sent}`);
    const p = await place();
    const r = await api<Signed>('POST', `/delivery-notes/${d.id}/sign`, { received_by: name, signature, photo, ...(taken && { accepted: taken.map((l) => ({ line: l.id, quantity: l.quantity || '0' })), refused_reason: reason || null }), ...(p && { latitude: p.coords.latitude, longitude: p.coords.longitude }) });
    onClose();
    await onDone(r);
  }); }}>
    <p className="text-muted">{d.lines.length} {d.lines.length === 1 ? 'item' : 'items'} on {d.number}.{d.status === 'draft' && ' The goods leave the stock when you save.'}</p>
    {taken ? <fieldset className="space-y-2"><legend className="mb-1.5 font-medium">What did the customer take?</legend>
      <ul className="max-h-60 divide-y divide-line overflow-y-auto border-y border-line">{taken.map((l) => <li key={l.id} className="flex items-center gap-3 py-2"><span className="min-w-0 flex-1">{l.name}</span><Input className="w-20! text-end" inputMode="decimal" aria-label={`Taken of ${l.name}`} value={l.quantity} onChange={(e) => setTaken(taken.map((x) => (x.id === l.id ? { ...x, quantity: e.target.value } : x)))} /><span className="w-24 text-muted">of {l.sent} {l.unit}</span></li>)}</ul>
      <Field label="Why not everything?" error={fields.refused_reason}>{(p) => <Input {...p} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
      <p className="text-muted">The rest goes back to the stock, and the invoice is only for what they took.</p></fieldset>
      : <button type="button" className="text-brand hover:underline" onClick={() => void run(async () => { const full = await api<Full>('GET', `/delivery-notes/${d.id}`); setTaken(full.lines.map((l) => ({ id: l.id, name: l.description, unit: l.unit, sent: plain(l.quantity), quantity: plain(l.quantity) }))); })}>The customer did not take everything</button>}
    <Field label="Name of the person who receives the goods" required error={fields.received_by}>{(p) => <Input {...p} required maxLength={120} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
    <SignaturePad onChange={setSignature} />
    <div className="flex items-center gap-4"><label className={`${linkButton} cursor-pointer`}><Camera size={16} />{photo ? 'Take another photo' : 'Add a photo'}<input type="file" accept="image/*" capture="environment" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) void run(async () => setPhoto(await shrink(f))); }} /></label>{photo && <img src={photo} alt="Delivered goods" className="h-16 rounded border border-line" />}</div>
    <ErrorNote error={fields.signature ?? fields.photo ?? error} />
    <div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>Goods delivered</Button></div>
  </form></Dialog>;
}

interface Draft { key: number; item: Item | null; unit_id: string; quantity: string; batch_id: string; sales_order_item_id: string | null }
interface Start { doc: Full | null; customer: Named | null; sales_order_id: string | null; source: string | null; warehouse_id: string; lines: Draft[] }
let keys = 0;
const blank = (): Draft => ({ key: ++keys, item: null, unit_id: '', quantity: '1', batch_id: '', sales_order_item_id: null });
function Load({ id }: { id: string | null }) {
  const query = useSearchParams();
  const [order, customer] = [query.get('order'), query.get('customer')];
  const [start, setStart] = useState<Start | null>(null);
  const [error, setError] = useState<Error | null>(null);
  useEffect(() => {
    let gone = false;
    void (async (): Promise<Start> => {
      if (id) {
        const doc = await api<Full>('GET', `/delivery-notes/${id}`);
        const items = await itemsOf(doc.lines.map((l) => l.item_id));
        return { doc, customer: doc.customer, sales_order_id: doc.sales_order_id, source: null, warehouse_id: doc.warehouse_id, lines: doc.lines.map((l) => ({ key: ++keys, item: items.get(l.item_id) ?? null, unit_id: l.unit_id, quantity: plain(l.quantity), batch_id: l.batch_id ?? '', sales_order_item_id: l.sales_order_item_id })) };
      }
      if (order) {
        const s = await api<{ customer: Named; sales_order_id: string; source: string; warehouse_id: string | null; lines: { item_id: string; unit_id: string; quantity: string; sales_order_item_id: string }[] }>('GET', `/delivery-notes/template?id=${order}`);
        const items = await itemsOf(s.lines.map((l) => l.item_id));
        return { ...s, doc: null, warehouse_id: s.warehouse_id ?? '', lines: s.lines.map((l) => ({ ...blank(), item: items.get(l.item_id) ?? null, unit_id: l.unit_id, quantity: plain(l.quantity), sales_order_item_id: l.sales_order_item_id })) };
      }
      return { doc: null, customer: customer ? await api<Named>('GET', `/customers/${customer}`) : null, sales_order_id: null, source: null, warehouse_id: '', lines: [blank()] };
    })().then((s) => { if (!gone) setStart(s); }, (e) => { if (!gone) setError(e as Error); });
    return () => { gone = true; };
  }, [id, order, customer]);
  return start ? <Form id={id} start={start} /> : <Loading error={error} />;
}
function Form({ id, start }: { id: string | null; start: Start }) {
  const { t, can, today } = useMe();
  const router = useRouter();
  const d = start.doc;
  const from = !!start.sales_order_id;
  const [customer, setCustomer] = useState<Named | null>(start.customer);
  const [lines, setLines] = useState<Draft[]>(start.lines);
  const [v, setV] = useState({ doc_date: dateOnly(d?.doc_date) || today, driver_name: d?.driver_name ?? '', warehouse_id: start.warehouse_id, notes: d?.notes ?? '' });
  const { run, busy, error, fields } = useAction();
  const set = (c: Partial<typeof v>) => setV((x) => ({ ...x, ...c }));
  const change = (key: number, c: Partial<Draft>) => setLines((x) => x.map((l) => (l.key === key ? { ...l, ...c } : l)));
  const batches = can('batches:view') && lines.some((l) => l.item?.track_expiry);
  const save = (dispatch: boolean) => run(async () => {
    const used = lines.filter((l) => l.item && (!from || Number(l.quantity) > 0));
    if (!customer) throw new Error('Choose a customer');
    if (!used.length) throw new Error('Add at least one item');
    const bad = lines.findIndex((l) => l.item && !isNumber(l.quantity || '0', from));
    if (bad >= 0) throw new Error(`Line ${bad + 1}: enter a quantity`);
    const r = await api<{ id: string }>(id ? 'PATCH' : 'POST', id ? `/delivery-notes/${id}` : '/delivery-notes', { customer_id: customer.id, sales_order_id: start.sales_order_id, warehouse_id: v.warehouse_id || null, doc_date: v.doc_date || undefined, driver_name: v.driver_name, notes: v.notes, lines: used.map((l) => ({ item_id: l.item!.id, unit_id: l.unit_id, quantity: l.quantity, batch_id: l.batch_id || null, sales_order_item_id: l.sales_order_item_id })) });
    if (dispatch) await api('POST', `/delivery-notes/${r.id}/dispatch`).catch(carry);
    router.push(`/delivery-notes/${r.id}`);
  });
  return (
    <FormPage title={id ? `Edit ${d!.number}` : `New delivery note${start.source ? ` from ${start.source}` : ''}`} back={id ? `/delivery-notes/${id}` : '/delivery-notes'}>
      <form className="space-y-7" onSubmit={(e) => { e.preventDefault(); void save(false); }}>
        <div className="-mx-5 -mt-5 border-b border-line bg-side px-5 py-5"><div className="max-w-2xl"><Field label="Customer" required error={fields.customer_id}>{(p) => from ? <Input {...p} disabled value={customer?.name ?? ''} /> : <Picker {...p} placeholder="Choose a customer" path="/customers?active=true" value={customer} onChange={setCustomer} />}</Field></div></div>
        <div className="grid max-w-5xl gap-x-10 gap-y-4 lg:grid-cols-2">
          <Field label="Date" error={fields.doc_date}>{(p) => <Input {...p} type="date" value={v.doc_date} onChange={(e) => set({ doc_date: e.target.value })} />}</Field>
          <Field label="Driver">{(p) => <Input {...p} maxLength={120} value={v.driver_name} onChange={(e) => set({ driver_name: e.target.value })} />}</Field>
          <WarehouseField label="From warehouse" value={v.warehouse_id} onChange={(warehouse_id) => { set({ warehouse_id }); setLines((x) => x.map((l) => ({ ...l, batch_id: '' }))); }} />
        </div>
        <div>
          {!from && <ItemScan onItem={(s) => setLines((x) => { const same = x.find((l) => l.item?.id === s.item.id && l.unit_id === s.unit_id); if (same) return x.map((l) => (l === same ? { ...l, quantity: String((Number(l.quantity) || 0) + 1) } : l)); const line = { ...blank(), item: s.item, unit_id: s.unit_id }; const free = x.findIndex((l) => !l.item); return free >= 0 ? x.map((l, i) => (i === free ? line : l)) : [...x, line]; })} />}
          <LineTable cols={`minmax(14rem,1fr) 7rem 8rem ${batches ? '15rem' : ''}`} heads={['Item', 'Quantity', 'Unit', ...(batches ? ['Batch'] : [])]} lines={lines} onRemove={(l) => setLines((x) => (x.length > 1 ? x.filter((y) => y.key !== l.key) : from ? x : [blank()]))} onAdd={from ? undefined : () => setLines((x) => [...x, blank()])}
            cells={(l, n) => [
              l.sales_order_item_id && l.item ? <p key="i" className="py-2 font-medium">{l.item.name}<span className="block text-xs font-normal text-muted">{l.item.sku}</span></p> : <Picker<Item> key="i" aria-label={`Item on line ${n + 1}`} path="/items?active=true" value={l.item} placeholder="Search name, SKU or barcode" detail={(i) => i.sku} onChange={(item) => { if (!item) return; change(l.key, { item, unit_id: item.base_unit_id, batch_id: '' }); if (n === lines.length - 1) setLines((x) => [...x, blank()]); }} />,
              <Input key="q" aria-label={`Quantity on line ${n + 1}`} inputMode="decimal" value={l.quantity} onChange={(e) => change(l.key, { quantity: e.target.value })} />,
              l.item && <Select key="u" aria-label={`Unit on line ${n + 1}`} disabled={!!l.sales_order_item_id} value={l.unit_id} onChange={(e) => change(l.key, { unit_id: e.target.value })}>{unitsOf(l.item).map((u) => <option key={u.id} value={u.id}>{u.symbol}{Number(u.factor) !== 1 ? ` (${Number(u.factor)})` : ''}</option>)}</Select>,
              ...(batches ? [l.item?.track_expiry && <BatchSelect key="b" item={l.item.id} warehouse={v.warehouse_id} label={`Batch on line ${n + 1}`} value={l.batch_id} onChange={(batch_id) => change(l.key, { batch_id })} />] : []),
            ]} />
        </div>
        <div className="stack max-w-xl"><Field label="Notes" hint="Printed on the document.">{(p) => <Textarea {...p} maxLength={2000} value={v.notes} onChange={(e) => set({ notes: e.target.value })} />}</Field></div>
        <ErrorNote error={error} />
        <FormFoot><Button type="submit" busy={busy}>Save as draft</Button>{can('delivery_notes:edit') && <Button variant="primary" busy={busy} onClick={() => save(true)}>Save and dispatch</Button>}<Button onClick={() => router.back()}>{t('Cancel')}</Button></FormFoot>
      </form>
    </FormPage>
  );
}
