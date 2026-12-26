'use client';
import { ArrowLeft, Check, CloudOff, Minus, Plus, RefreshCw, TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { drop, keepOrderDay, keptOrderDay, priceHere, send, useOfflinePage, useQueue, waiting, type OrderDay, type OrderItem, type Pick, type Sent, type VanCustomer } from '@/lib/offline';
import { Customers } from '../fleet/sell';
import { WaitingRow } from '../fleet/van-sales';
import { useMe } from '../me';
import { History, type Event } from '../paper';
import { Records } from '../records';
import { ScanInput } from '../scanner';
import { dateOnly, isNumber, plain } from '../stock/parts';
import { Badge, Button, cx, ErrorNote, Fact, Field, FormFoot, Input, linkButton, Loading, NextStep, primaryLink, RecordHeader, Select, Status, Table, Td, Textarea, useAction, useDebounced, useLoad } from '../ui';
import { Reason } from './detail';

export type Stage = 'approval' | 'sent_back' | 'new' | 'picking' | 'ready' | 'rest' | 'on_the_way' | 'delivered' | 'cancelled';
/** The words for each step, and the colour they have in the lists. */
export const STAGES: Record<Stage, [string, string]> = { approval: ['Waiting for approval', 'pending_approval'], sent_back: ['Sent back', 'rejected'], new: ['With the store', 'new'], picking: ['Being prepared', 'in_progress'], ready: ['Ready', 'approved'], rest: ['Partly delivered', 'partially_delivered'], on_the_way: ['On the way', 'sent'], delivered: ['Delivered', 'delivered'], cancelled: ['Cancelled', 'cancelled'] };
export const StageMark = ({ value }: { value: Stage }) => <Status value={STAGES[value][1]}>{STAGES[value][0]}</Status>;

interface Row { id: string; number: string; doc_date: string; created_at: string; delivery_date: string | null; total: string; customer: string; salesman: string | null; stage: Stage }
export function TakeOrdersPage() {
  const { date, money } = useMe();
  const [n, setN] = useState(0);
  const sent = useCallback(() => setN((x) => x + 1), []);
  useOfflinePage();
  return <Records<Row> key={n} module="take_orders" path="/take-orders" title="Customer Orders" one="order" start="Customer orders" name={(r) => r.number} exportable={false} top={<Unsent onSent={sent} />}
    columns={[{ head: 'Number', sort: 'number', cell: (r) => r.number }, { head: 'Date', sort: 'doc_date', cell: (r) => date(r.doc_date) }, { head: 'Customer', sort: 'customer', cell: (r) => <span className="block max-w-72 truncate">{r.customer}</span> }, { head: 'Salesperson', sort: 'salesman', cell: (r) => r.salesman }, { head: 'Deliver on', sort: 'delivery_date', cell: (r) => (r.delivery_date ? date(r.delivery_date) : '') }, { head: 'Status', sort: 'stage', cell: (r) => <StageMark value={r.stage} /> }, { head: 'Total', sort: 'total', end: true, cell: (r) => money(r.total) }]}
    line={(r) => ({ title: r.customer, end: money(r.total), sub: `${r.number} · ${date(r.doc_date)}`, subEnd: <StageMark value={r.stage} /> })}
    filter={{ name: 'stage', whole: true, options: Object.entries(STAGES).map(([k, [label]]) => [k, label]) }}
    filters={[{ name: 'customer_id', label: 'Customer', pick: '/customers' }, { name: 'from', label: 'From date', date: true }, { name: 'to', label: 'To date', date: true }]}
    detail={(id, changed) => <Detail id={id} changed={changed} />} form={() => <OrderPage />} empty="Take an order at the customer: choose the items, and the store prepares them." />;
}

/** Orders that are still only on this phone. */
function Unsent({ onSent }: { onSent: () => void }) {
  const { user } = useMe();
  const { rows, busy, sync } = useQueue(user.id, onSent, true);
  if (!rows?.length) return null;
  return <section className="mx-5 mb-4 rounded-md border border-amber-300 bg-amber-50 px-4 py-3">
    <div className="flex flex-wrap items-center gap-3"><CloudOff size={17} className="text-amber-800" /><p className="me-auto font-medium">{rows.length} {rows.length === 1 ? 'entry is' : 'entries are'} only on this phone</p><Button busy={busy} onClick={() => void sync()}><RefreshCw size={14} />Send now</Button></div>
    <ul className="mt-2 divide-y divide-amber-200">{rows.map((w) => <WaitingRow key={w.ref} w={w} />)}</ul></section>;
}

interface Line { id: string; item_id: string | null; unit_id: string | null; description: string; unit: string; quantity: string; unit_price: string; line_total: string; sent: string; ready: string }
interface Full { id: string; number: string; stage: Stage; doc_date: string; created_at: string; delivery_date: string | null; notes: string | null; subtotal: string; tax_total: string; total: string; void_reason: string | null; customer: { id: string; name: string; phone: string | null; address: string | null }; salesman: string | null; lines: Line[]; approval: { reason: string | null; status: string; note: string | null; decided_by: string | null } | null; history: Event[] }
function Detail({ id, changed }: { id: string; changed: () => void }) {
  const { can, money, date } = useMe();
  const router = useRouter();
  const { data: d, error, reload } = useLoad<Full>(`/take-orders/${id}`);
  const [cancel, setCancel] = useState(false);
  if (!d) return <Loading error={error} />;
  const make = can('take_orders:create');
  const again = (label: string, primary = false, replace = false) => <Link className={primary ? primaryLink : linkButton} href={`/take-orders/new?from=${id}${replace ? '&replace=1' : ''}`}>{label}</Link>;
  const waits = d.stage === 'approval' ? `A manager has to approve this order first${d.approval?.reason ? `: ${d.approval.reason}` : ''}.` : d.stage === 'new' ? 'The store has this order and will prepare it.' : d.stage === 'picking' ? 'The store is preparing this order now.' : d.stage === 'ready' ? 'The goods are ready to be delivered.' : d.stage === 'rest' ? 'A part was delivered. The store sends the rest when it has the goods.' : '';
  return <>
    <RecordHeader title={d.number} sub="Customer order" onClose={() => router.push('/take-orders')}>
      {make && d.stage !== 'sent_back' && again('Order again')}{can('sales_orders:view') && <Link className={linkButton} href={`/sales-orders/${id}`}>Open as sales order</Link>}
      {make && ['approval', 'sent_back', 'new'].includes(d.stage) && <Button variant="danger" onClick={() => setCancel(true)}>Cancel order</Button>}
    </RecordHeader>
    <div className="pb-10">
      {d.stage === 'sent_back' && <NextStep action={make && again('Correct and send again', true, true)}>Sent back{d.approval?.decided_by ? ` by ${d.approval.decided_by}` : ''}{d.approval?.note ? `: ${d.approval.note}` : '.'}</NextStep>}
      {waits && <NextStep action={null}>{waits}</NextStep>}
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4 px-5 py-5 sm:grid-cols-4"><Fact label="Customer">{d.customer.name}</Fact><Fact label="Status"><StageMark value={d.stage} /></Fact><Fact label="Ordered on">{date(d.created_at, true)}</Fact><Fact label="Deliver on">{d.delivery_date && date(d.delivery_date)}</Fact><Fact label="Salesperson">{d.salesman}</Fact><Fact label="Address">{d.customer.address}</Fact><Fact label="Note for the store">{d.notes}</Fact><Fact label="Reason">{d.stage === 'cancelled' && d.void_reason}</Fact></dl>
      <Table head={['Item', 'Ordered', 'Delivered', 'Price', 'Amount']} scroll>{d.lines.map((l) => <tr key={l.id}><Td>{l.description}{Number(l.ready) > 0 && <span className="block text-xs text-emerald-700">{plain(l.ready)} {l.unit} ready</span>}</Td><Td className="whitespace-nowrap tabular-nums">{plain(l.quantity)} {l.unit}</Td><Td className="tabular-nums">{plain(l.sent)}</Td><Td className="tabular-nums">{money(l.unit_price)}</Td><Td className="tabular-nums">{money(l.line_total)}</Td></tr>)}</Table>
      <dl className="ms-auto max-w-xs space-y-1.5 px-5 py-4">{Number(d.tax_total) > 0 && <><Sum label="Subtotal" v={money(d.subtotal)} /><Sum label="Tax" v={money(d.tax_total)} /></>}<Sum label="Total" v={money(d.total, true)} bold /></dl>
      <History events={d.history} />
    </div>
    {cancel && <Reason title={`Cancel ${d.number}?`} text="The store does not prepare it any more." action="Cancel order" onClose={() => setCancel(false)} onSave={async (reason) => { await api('POST', `/take-orders/${id}/cancel`, { reason }); await reload(); changed(); }} />}
  </>;
}
const Sum = ({ label, v, bold }: { label: string; v: string; bold?: boolean }) => <div className={cx('flex justify-between', bold && 'text-base font-semibold')}><dt>{label}</dt><dd className="tabular-nums">{v}</dd></div>;

/** Customers, items, prices and stock: fresh from the server when there is a connection, otherwise as this phone last had them. */
function useDay() {
  const { user } = useMe();
  const [day, setDay] = useState<OrderDay | null>(null);
  const [old, setOld] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const load = useCallback(async () => {
    try { const d = await api<OrderDay>('GET', '/take-orders/day'); setDay(d); setOld(false); setError(null); await keepOrderDay(user.id, d).catch(() => {}); }
    catch (e) {
      const kept = e instanceof ApiError && (e.status === 0 || e.status >= 500) ? await keptOrderDay(user.id).catch(() => null) : null;
      if (kept) { setDay(kept); setOld(true); setError(null); } else setError(e as Error);
    }
  }, [user.id]);
  useEffect(() => { void load(); addEventListener('online', load); return () => removeEventListener('online', load); }, [load]);
  return { day, old, error, load };
}
type Chosen = Pick<OrderItem>;
const factor = (c: Chosen) => Number(c.item.units.find((u) => u.id === c.unit_id)?.factor ?? 1);
const tidy = (n: number) => plain(Math.round(n * 1000) / 1000);

function OrderPage() {
  const query = useSearchParams();
  const { user, date } = useMe();
  const { day, old, error, load } = useDay();
  const { rows, sync } = useQueue(user.id, load, true);
  const [customer, setCustomer] = useState<VanCustomer | null>(null);
  const [cart, setCart] = useState<Chosen[]>([]);
  const [extra, setExtra] = useState({ delivery_date: '', notes: '' });
  const [last, setLast] = useState(false);
  const [note, setNote] = useState('');
  const [done, setDone] = useState<{ sent: Sent | null; total: string; customer: string } | null>(null);
  const fix = query.get('fix'), from = query.get('from'), replace = !!query.get('replace');
  const [opened, setOpened] = useState(false);
  // An order the server refused, one a manager sent back, or an earlier order: opens with everything that was in it.
  useEffect(() => {
    if (!day || opened || (!fix && !from)) return;
    setOpened(true);
    const fill = (customer_id: string, lines: { item_id: string | null; unit_id: string | null; quantity: string; unit_price?: string }[], x: typeof extra) => {
      const c = day.customers.find((y) => y.id === customer_id);
      if (!c) return setNote('This customer is not in your list any more.');
      const found = lines.flatMap((l): Chosen[] => { const item = day.items.find((i) => i.id === l.item_id); return item && item.units.some((u) => u.id === l.unit_id) ? [{ item, unit_id: l.unit_id!, quantity: plain(l.quantity), ...(l.unit_price && { price: l.unit_price }) }] : []; });
      // One line for each item: the same item in two units becomes one amount in its own unit.
      const merged = found.reduce<Chosen[]>((all, l) => { const same = all.find((y) => y.item.id === l.item.id); if (!same) return [...all, l]; const base = l.item.units[0]!.id; return all.map((y) => (y !== same ? y : y.unit_id === l.unit_id ? { ...y, quantity: tidy(Number(y.quantity) + Number(l.quantity)) } : { item: y.item, unit_id: base, quantity: tidy(Number(y.quantity) * factor(y) + Number(l.quantity) * factor(l)) })); }, []);
      setCustomer(c); setCart(merged); setExtra(x);
      if (found.length < lines.length) setNote('Some items are not sold any more and were left out.');
    };
    if (fix) void waiting(user.id).then((w) => { const x = w.find((r) => r.ref === fix); if (x?.kind === 'order') fill(x.body.customer_id, x.body.lines, { delivery_date: x.body.delivery_date ?? '', notes: x.body.notes ?? '' }); }, () => {});
    else void api<Full>('GET', `/take-orders/${from}`).then((o) => fill(o.customer.id, o.lines.map((l) => (replace ? l : { ...l, unit_price: undefined })), replace ? { delivery_date: dateOnly(o.delivery_date), notes: o.notes ?? '' } : { delivery_date: '', notes: '' }), (e: Error) => setNote(e.message));
  }, [day, opened, fix, from, replace, user.id]);
  if (!day) return error ? <div className="space-y-4 p-5"><h1 className="text-lg font-semibold">New order</h1><ErrorNote error={error} /></div> : <Loading />;
  const queued = rows?.filter((w) => w.kind === 'order' && w.ref !== fix) ?? [];
  /** Free in the store, less what orders still on this phone want. Null when nobody counts this item. */
  const left = (i: OrderItem) => (i.free === null ? null : Number(i.free) - queued.reduce((n, w) => (w.kind === 'order' ? n + w.body.lines.filter((l) => l.item_id === i.id).reduce((m, l) => m + Number(l.quantity) * Number(i.units.find((u) => u.id === l.unit_id)?.factor ?? 1), 0) : n), 0));
  const creditOf = (c: VanCustomer) => Math.max(0, Number(c.credit_left) - queued.reduce((n, w) => (w.kind === 'order' && w.body.customer_id === c.id ? n + Number(w.total) : n), 0));
  const again = () => { setCustomer(null); setCart([]); setExtra({ delivery_date: '', notes: '' }); setLast(false); setNote(''); setDone(null); void load(); };
  const back = done ? undefined : last ? () => setLast(false) : customer ? () => { setCustomer(null); setCart([]); setNote(''); } : undefined;
  return <div className="flex min-h-full flex-col">
    <header className="sticky top-0 z-10 flex min-h-15 items-center gap-3 border-b border-line bg-white px-5 py-2.5">
      {back ? <button aria-label="Back" onClick={back} className="-ms-2 rounded-md p-1.5 hover:bg-side"><ArrowLeft size={19} className="rtl:rotate-180" /></button> : <Link aria-label="Back to orders" href="/take-orders" className="-ms-2 rounded-md p-1.5 hover:bg-side"><ArrowLeft size={19} className="rtl:rotate-180" /></Link>}
      <div className="me-auto min-w-0"><h1 className="truncate text-lg font-semibold">{customer && !done ? customer.name : 'New order'}</h1><p className="truncate text-xs text-muted">{date(day.date)}</p></div>
    </header>
    {old && <p role="status" className="flex items-center gap-2 bg-amber-50 px-5 py-2 text-amber-900"><CloudOff size={16} className="shrink-0" />No connection. Orders are saved on this phone and sent later. Prices and stock are from {date(day.at, true)}.</p>}
    {!old && !!queued.length && <p className="flex items-center gap-3 bg-amber-50 px-5 py-2 text-amber-900">{queued.length} not sent yet.<button className="font-medium underline" onClick={() => void sync()}>Send now</button></p>}
    {note && !done && <p role="status" className="bg-amber-50 px-5 py-2 text-amber-900">{note}</p>}
    {done ? <Done done={done} again={again} /> : !customer ? <Customers day={day} creditOf={creditOf} onPick={setCustomer} none="No customers are assigned to you yet." />
      : <Order key={customer.id} day={day} offline={old} customer={customer} credit={creditOf(customer)} left={left} cart={cart} setCart={setCart} extra={extra} setExtra={setExtra} last={last} setLast={setLast} onDone={async (sent, total) => {
        if (fix) await drop(fix);
        if (sent && from && replace) await api('POST', `/take-orders/${from}/cancel`, { reason: `Replaced by ${sent.number}` }).catch(() => {});
        setDone({ sent, total, customer: customer.name });
      }} />}
  </div>;
}

/** Tells about the stock, and never stops an order: the store sends what it has and the rest later. */
function StockMark({ item, need, have }: { item: OrderItem; /** In the item's own unit. */ need: number; have: number | null }) {
  if (have === null) return null;
  if (have <= 0 || need > have + 1e-9) return <Badge tone="red"><TriangleAlert size={11} className="me-1 inline" />Insufficient stock</Badge>;
  return have <= Number(item.reorder_level) ? <Badge tone="amber">Low stock</Badge> : null;
}

interface Priced { lines: { unit_price: string; list_price: string; line_total: string; free?: string | null }[]; subtotal: string; tax_total: string; total: string; credit_left?: string | null; /** Worked out on this phone. */ here?: boolean }
type Extra = { delivery_date: string; notes: string };
function Order({ day, offline, customer, credit, left, cart, setCart, extra, setExtra, last, setLast, onDone }: { day: OrderDay; offline: boolean; customer: VanCustomer; credit: number; left: (i: OrderItem) => number | null; cart: Chosen[]; setCart: React.Dispatch<React.SetStateAction<Chosen[]>>; extra: Extra; setExtra: (x: Extra) => void; last: boolean; setLast: (v: boolean) => void; onDone: (sent: Sent | null, total: string) => Promise<void> }) {
  const { money, user, company, t, today } = useMe();
  const [q, setQ] = useState('');
  const [only, setOnly] = useState(false);
  const [said, setSaid] = useState('');
  const [ref] = useState(() => crypto.randomUUID());
  const [priced, setPriced] = useState<Priced | null>(null);
  const [failed, setFailed] = useState('');
  const { run, busy, error, fields } = useAction();
  const good = useMemo(() => cart.filter((c) => isNumber(c.quantity) && (!c.price || isNumber(c.price, true))), [cart]);
  const asked = useDebounced(good, 250);
  const lines = (list: Chosen[]) => list.map((c) => ({ item_id: c.item.id, unit_id: c.unit_id, quantity: c.quantity, ...(c.price && { unit_price: c.price }) }));
  const fresh = JSON.stringify(lines(asked)) === JSON.stringify(lines(good));
  useEffect(() => {
    if (!asked.length) return setPriced(null);
    let old = false;
    const here = () => { if (!old) setPriced({ ...priceHere(day, customer, asked), here: true }); };
    if (offline) here();
    else api<Priced>('POST', '/take-orders/check', { customer_id: customer.id, lines: lines(asked) }).then((r) => { if (!old) { setPriced(r); setFailed(''); } }, (e: ApiError) => { if (old) return; if (e.status === 0 || e.status >= 500) here(); else { setPriced(null); setFailed(e.message); } });
    return () => { old = true; };
  }, [asked, customer, day, offline]);
  const change = (item: OrderItem, c: Partial<Chosen>) => setCart((x) => (x.some((y) => y.item.id === item.id) ? x.map((y) => (y.item.id === item.id ? { ...y, ...c } : y)) : [...x, { item, unit_id: item.units[0]!.id, quantity: '1', ...c }]));
  const step = (item: OrderItem, by: number) => setCart((x) => { const now = x.find((y) => y.item.id === item.id); const n = Math.max(0, (Number(now?.quantity) || 0) + by); if (!n) return x.filter((y) => y.item.id !== item.id); return now ? x.map((y) => (y === now ? { ...y, quantity: plain(n) } : y)) : [...x, { item, unit_id: item.units[0]!.id, quantity: plain(n) }]; });
  const scan = (code: string) => {
    for (const item of day.items) { const b = item.barcodes.find((x) => x.barcode === code); if (!b && item.sku !== code) continue; if (cart.some((c) => c.item.id === item.id)) step(item, 1); else change(item, b?.unit_id && item.units.some((u) => u.id === b.unit_id) ? { unit_id: b.unit_id } : {}); return setSaid(`${item.name} added`); }
    setSaid(`No item has the barcode ${code}`);
  };
  /** The newest figure: the server's answer for the chosen items, otherwise the one this phone has. */
  const have = (i: OrderItem) => { const n = priced && !priced.here && fresh ? asked.findIndex((c) => c.item.id === i.id) : -1; const f = n >= 0 ? priced!.lines[n]?.free : undefined; return f == null ? left(i) : Number(f); };
  const need = (c: Chosen | undefined) => (c ? (Number(c.quantity) || 0) * factor(c) : 0);
  const short = cart.filter((c) => { const h = have(c.item); return h !== null && need(c) > h + 1e-9; });
  const word = q.trim().toLowerCase();
  const found = only ? cart.map((c) => c.item) : day.items.filter((i) => !word || [i.name, i.sku].some((x) => x?.toLowerCase().includes(word)));
  const ready = !!good.length && good.length === cart.length && !!priced && fresh;
  const amounts = (i: OrderItem, c: Chosen | undefined) => c && <div className="flex items-center gap-1"><Button aria-label={`One less ${i.name}`} className="w-10 px-0" onClick={() => step(i, -1)}><Minus size={16} /></Button><Input aria-label={`Quantity of ${i.name}`} inputMode="decimal" className="w-16 text-center" value={c.quantity} onChange={(e) => change(i, { quantity: e.target.value })} /><Button aria-label={`One more ${i.name}`} className="w-10 px-0" onClick={() => step(i, 1)}><Plus size={16} /></Button></div>;
  const unitOf = (i: OrderItem, c: Chosen | undefined) => c && i.units.length > 1 && <Select aria-label={`Unit of ${i.name}`} className="w-24" value={c.unit_id} onChange={(e) => change(i, { unit_id: e.target.value, price: undefined })}>{i.units.map((u) => <option key={u.id} value={u.id}>{u.symbol}</option>)}</Select>;
  const stock = (i: OrderItem, c?: Chosen) => { const h = have(i); return h === null ? null : <><span className={cx('text-xs', h <= 0 ? 'text-red-700' : 'text-muted')}>{tidy(Math.max(0, h))} {i.units[0]!.symbol} in stock</span><StockMark item={i} need={need(c)} have={h} /></>; };

  if (last) {
    const total = Number(priced?.total ?? 0);
    const over = total > credit + 1e-9;
    const cheaper = good.filter((c, n) => c.price && Number(c.price) < Number(priced?.lines[n]?.list_price ?? 0));
    const finish = () => run(async () => {
      if (!ready) throw new Error('Wait a moment, the prices are being checked');
      const at = new Date().toISOString();
      const sent = await send({ ref, user: user.id, company: company!.id, at, customer: customer.name, total: priced!.total, kind: 'order',
        body: { client_ref: ref, customer_id: customer.id, taken_at: at, delivery_date: extra.delivery_date || null, notes: extra.notes || null, lines: good.map((c, n) => ({ item_id: c.item.id, unit_id: c.unit_id, quantity: c.quantity, unit_price: priced!.lines[n]!.unit_price })) } });
      await onDone(sent, priced!.total);
    });
    return <form className="form-body flex-1 space-y-6 p-5" onSubmit={(e) => { e.preventDefault(); void finish(); }}>
      <div className="max-w-2xl rounded-md border border-line"><ul className="divide-y divide-line px-4">{cart.map((c) => { const n = good.indexOf(c); const p = priced?.lines[n]; return <li key={c.item.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
        <div className="me-auto min-w-0 basis-44 grow"><p className="font-medium">{c.item.name}</p><p className="mt-0.5 flex flex-wrap items-center gap-2">{stock(c.item, c)}</p></div>
        {amounts(c.item, c)}{unitOf(c.item, c)}
        <label className="flex items-center gap-2 text-muted">Price<Input aria-label={`Price of ${c.item.name}`} inputMode="decimal" className="w-24 text-end" placeholder={p?.list_price} value={c.price ?? ''} onChange={(e) => change(c.item, { price: e.target.value || undefined })} /></label>
        <span className="w-24 text-end font-medium tabular-nums">{n >= 0 && fresh ? money(p?.line_total) : ''}</span></li>; })}</ul>
        <dl className="space-y-1.5 border-t border-line bg-side px-4 py-3">{Number(priced?.tax_total) > 0 && <><Sum label="Subtotal" v={money(priced?.subtotal)} /><Sum label="Tax" v={money(priced?.tax_total)} /></>}<Sum label="Total" v={money(priced?.total ?? 0, true)} bold /></dl></div>
      {!!short.length && <div role="status" className="max-w-2xl rounded-md border border-red-200 bg-red-50 px-4 py-3 text-red-800"><p className="flex items-center gap-2 font-medium"><TriangleAlert size={16} />Insufficient stock</p><ul className="mt-1.5 list-disc ps-6">{short.map((c) => <li key={c.item.id}>{c.item.name}: {tidy(Math.max(0, have(c.item)!))} {c.item.units[0]!.symbol} in stock, {tidy(need(c))} ordered</li>)}</ul><p className="mt-1.5">You can still send this order. The store sends what it has, and the rest stays on the order.</p></div>}
      {(!!cheaper.length || over) && <p role="status" className="max-w-2xl rounded-md bg-amber-50 px-4 py-3 text-amber-900">{over ? `Only ${money(credit, true)} of credit is left, so a manager must approve this order first.` : 'A price is lower than the price list, so a manager must approve this order first.'}</p>}
      <div className="max-w-2xl space-y-4"><Field label="Deliver on" error={fields.delivery_date}>{(p) => <Input {...p} type="date" min={today} value={extra.delivery_date} onChange={(e) => setExtra({ ...extra, delivery_date: e.target.value })} />}</Field><Field label="Note for the store" error={fields.notes}>{(p) => <Textarea {...p} rows={2} maxLength={1000} value={extra.notes} onChange={(e) => setExtra({ ...extra, notes: e.target.value })} />}</Field></div>
      <ErrorNote error={error ?? (failed || null)} />
      <FormFoot><Button type="submit" variant="primary" busy={busy} disabled={!ready} className="max-sm:flex-1">Send order · {money(priced?.total)}</Button><Button onClick={() => setLast(false)}>{t('Back')}</Button></FormFoot>
    </form>;
  }
  return <div className="flex flex-1 flex-col">
    <div className="space-y-3 px-5 py-4"><div className="max-w-md"><ScanInput onScan={scan} />{said && <p role="status" className="mt-1.5 text-muted">{said}</p>}</div><Input aria-label="Search items" placeholder="Search items" className="w-full max-w-md" value={q} onChange={(e) => { setQ(e.target.value); setOnly(false); }} />
      {!!cart.length && <div className="flex gap-2"><Button aria-pressed={!only} variant={only ? 'plain' : 'primary'} onClick={() => setOnly(false)}>All items</Button><Button aria-pressed={only} variant={only ? 'primary' : 'plain'} onClick={() => setOnly(true)}>In this order ({cart.length})</Button></div>}</div>
    <ul className="flex-1 divide-y divide-line border-t border-line">{found.slice(0, 100).map((i) => {
      const c = cart.find((x) => x.item.id === i.id);
      const unit = i.units.find((u) => u.id === (c?.unit_id ?? i.units[0]!.id))!;
      const n = good.findIndex((x) => x.item.id === i.id);
      const price = n >= 0 && fresh && priced ? priced.lines[n]?.unit_price : priceHere(day, customer, [{ item: i, unit_id: unit.id, quantity: c?.quantity || '1', price: c?.price }]).lines[0]!.unit_price;
      return <li key={i.id} className={cx('flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3', c && 'bg-brand-soft')}>
        <div className="me-auto min-w-0 basis-40 grow"><p className="font-medium">{i.name}</p><p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1"><span className="text-xs text-muted">{money(price)} / {unit.symbol}</span>{stock(i, c)}</p></div>
        {unitOf(i, c)}{amounts(i, c) || <Button aria-label={`Add ${i.name}`} onClick={() => change(i, {})}><Plus size={15} />{t('Add')}</Button>}
      </li>; })}</ul>
    {!found.length && <p className="px-5 py-8 text-center text-muted">{day.items.length ? 'Nothing found' : 'No items yet'}</p>}
    {found.length > 100 && <p className="px-5 py-3 text-muted">Search to see the other {found.length - 100}.</p>}{day.more && <p className="px-5 pb-3 text-muted">Only the first {day.items.length} items are kept on this phone.</p>}
    <div className="work-bar sticky bottom-0 flex items-center gap-4 border-t border-line bg-white px-5 py-3 shadow-[0_-2px_8px_rgb(0_0_0/0.05)]"><div className="me-auto min-w-0"><p className="text-xs text-muted">{cart.length} {cart.length === 1 ? 'item' : 'items'}{priced?.here && ', prices of this phone'}</p><p className="text-base font-semibold tabular-nums">{money(priced?.total ?? 0, true)}</p>{failed ? <p className="text-red-700">{failed}</p> : !!short.length && <p className="text-xs text-red-700">Insufficient stock: {short.length === 1 ? short[0]!.item.name : `${short.length} items`}</p>}</div>
      <Button variant="primary" className="h-10 px-5" disabled={!ready} onClick={() => setLast(true)}>Continue</Button></div>
  </div>;
}

function Done({ done: { sent, total, customer }, again }: { done: { sent: Sent | null; total: string; customer: string }; again: () => void }) {
  const { money } = useMe();
  const held = sent?.status && sent.status !== 'approved';
  return <div className="mx-auto w-full max-w-md px-5 py-12 text-center"><span className={cx('mx-auto grid size-14 place-items-center rounded-full', !sent || held ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800')}>{sent ? <Check size={28} /> : <CloudOff size={26} />}</span>
    <h2 className="mt-4 text-lg font-semibold">{!sent ? 'Saved on this phone' : held ? 'Waiting for approval' : 'Order sent to the store'}</h2><p className="mt-1 text-base">{customer} · {money(total, true)}</p>
    <p className="mt-3 text-muted">{!sent ? 'It is sent by itself as soon as there is a connection. Keep this phone until then, and do not delete the browser’s data.' : held ? `${sent.reason ?? ''} The store gets ${sent.number} after a manager approves it.` : sent.number}</p>
    {!!sent?.short?.length && <div className="mt-5 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-start text-red-800"><p className="font-medium">Insufficient stock</p><ul className="mt-1 list-disc ps-5">{sent.short.map((s) => <li key={s.item_id}>{s.name}: {plain(s.free)} in stock, {plain(s.ordered)} ordered</li>)}</ul></div>}
    <div className="mt-7 flex flex-wrap justify-center gap-2.5"><Button variant="primary" onClick={again}>Next order</Button>{sent && <Link className={linkButton} href={`/take-orders/${sent.id}`}>Open</Link>}</div></div>;
}
