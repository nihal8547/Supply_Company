'use client';
import { ArrowLeft, Check, ChevronRight, CloudOff, Minus, Plus, Search } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { drop, keepDay, keptDay, priceHere, send, useQueue, waiting, type Pick, type Sent, type VanCustomer, type VanDay, type VanItem } from '@/lib/offline';
import { useMe } from '../me';
import { ScanInput } from '../scanner';
import { SignaturePad } from '../sales/deliveries';
import { isNumber, plain } from '../stock/parts';
import { Button, cx, Dialog, ErrorNote, Field, FormFoot, Input, linkButton, Loading, Menu, Select, Textarea, useAction, useDebounced, useLoad } from '../ui';
import { pill, VisitBadge } from './van-sales';

const newRef = () => crypto.randomUUID();
const METHODS: [string, string][] = [['cash', 'Cash'], ['cheque', 'Cheque'], ['bank', 'Bank transfer'], ['card', 'Card']];
interface Priced { lines: { unit_price: string; line_total: string }[]; subtotal: string; tax_total: string; total: string; credit_left?: string | null; /** Worked out on this phone. */ here?: boolean }
interface Options { vans: { id: string; name: string; registration: string }[] }

/** The van's day: fresh from the server when there is a connection, otherwise as this phone last had it. */
function useDay(van: string) {
  const { user } = useMe();
  const [day, setDay] = useState<VanDay | null>(null);
  const [old, setOld] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const load = useCallback(async () => {
    try { const d = await api<VanDay>('GET', `/van-sales/day${van ? `?vehicle_id=${van}` : ''}`); setDay(d); setOld(false); setError(null); await keepDay(user.id, d).catch(() => {}); }
    catch (e) {
      const kept = e instanceof ApiError && (e.status === 0 || e.status >= 500) ? await keptDay(user.id).catch(() => null) : null;
      if (kept && (!van || kept.van.id === van)) { setDay(kept); setOld(true); setError(null); } else setError(e as Error);
    }
  }, [user.id, van]);
  useEffect(() => { void load(); addEventListener('online', load); return () => removeEventListener('online', load); }, [load]);
  return { day, old, error, load };
}

export function SellPage() {
  const query = useSearchParams();
  const { user, date } = useMe();
  const [van, setVan] = useState(query.get('van') ?? '');
  const { day, old, error, load } = useDay(van);
  const { rows, sync } = useQueue(user.id, load);
  const { data: options } = useLoad<Options>(error ? '/van-settlement/options' : null);
  const [customer, setCustomer] = useState<VanCustomer | null>(null);
  const [cart, setCart] = useState<Pick[]>([]);
  const [paying, setPaying] = useState(false);
  const [done, setDone] = useState<{ sent: Sent | null; total: string; customer: string; what: 'sale' | 'payment' } | null>(null);
  const fix = query.get('fix');
  // A sale the server refused opens again with everything that was in it.
  useEffect(() => {
    if (!fix || !day || customer) return;
    void waiting(user.id).then((w) => {
      const x = w.find((r) => r.ref === fix);
      const c = x?.kind === 'sale' && day.customers.find((y) => y.id === x.body.customer_id);
      if (!c || x.kind !== 'sale') return;
      setCustomer(c);
      setCart(x.body.lines.flatMap((l) => { const item = day.items.find((i) => i.id === l.item_id); return item ? [{ item, unit_id: l.unit_id, quantity: l.quantity }] : []; }));
    }, () => {});
  }, [fix, day, customer, user.id]);
  if (!day) return error ? <div className="space-y-4 p-5"><h1 className="text-lg font-semibold">New van sale</h1>{options && options.vans.length > 0 ? <Field label="Which van?">{(p) => <Select {...p} className="w-full max-w-sm" value={van} onChange={(e) => setVan(e.target.value)}><option value="">Choose</option>{options.vans.map((v) => <option key={v.id} value={v.id}>{v.name} · {v.registration}</option>)}</Select>}</Field> : <ErrorNote error={error} />}</div> : <Loading />;
  const again = () => { setCustomer(null); setCart([]); setPaying(false); setDone(null); void load(); };
  /** Goods that sales still on this phone have taken out. */
  const left = (i: VanItem) => Number(i.in_van) - (rows ?? []).reduce((n, w) => (w.kind === 'sale' ? n + w.body.lines.filter((l) => l.item_id === i.id).reduce((m, l) => m + Number(l.quantity) * Number(i.units.find((u) => u.id === l.unit_id)?.factor ?? 1), 0) : n), 0);
  /** What the customer may still take on credit, less what this phone already gave. */
  const creditOf = (c: VanCustomer) => { const given = (rows ?? []).reduce((n, w) => (w.kind === 'sale' && w.body.customer_id === c.id ? n + Number(w.total) - Number(w.body.payment?.amount ?? 0) : n), 0); return Math.max(0, (old ? Math.min(Number(c.credit_left), Number(day.offline_credit_limit)) : Number(c.credit_left)) - given); };
  const back = done ? undefined : paying ? () => setPaying(false) : customer ? () => { setCustomer(null); setCart([]); } : undefined;
  return <div className="flex min-h-full flex-col">
    <header className="sticky top-0 z-10 flex min-h-15 items-center gap-3 border-b border-line bg-white px-5 py-2.5">
      {back ? <button aria-label="Back" onClick={back} className="-ms-2 rounded-md p-1.5 hover:bg-side"><ArrowLeft size={19} className="rtl:rotate-180" /></button> : <Link aria-label="Back to van sales" href="/van-sales" className="-ms-2 rounded-md p-1.5 hover:bg-side"><ArrowLeft size={19} className="rtl:rotate-180" /></Link>}
      <div className="me-auto min-w-0"><h1 className="truncate text-lg font-semibold">{customer && !done ? customer.name : 'New van sale'}</h1><p className="truncate text-xs text-muted">{day.van.name} · {date(day.date)}</p></div>
      {customer && !done && !paying && <CustomerMenu day={day} customer={customer} offline={old} onPaid={(sent, total) => setDone({ sent, total, customer: customer.name, what: 'payment' })} onVisited={again} />}
    </header>
    {old && <p role="status" className="flex items-center gap-2 bg-amber-50 px-5 py-2 text-amber-900"><CloudOff size={16} className="shrink-0" />No connection. Sales are saved on this phone and sent later. Prices and stock are from {date(day.at, true)}.</p>}
    {!old && !!rows?.length && <p className="flex items-center gap-3 bg-amber-50 px-5 py-2 text-amber-900">{rows.length} not sent yet.<button className="font-medium underline" onClick={() => void sync()}>Send now</button></p>}
    {day.settling && <p className="bg-red-50 px-5 py-2 text-red-800">{day.van.name} is being settled ({day.settling.number}). You can sell again after it is approved or sent back.</p>}
    {done ? <Done done={done} again={again} /> : !customer ? <Customers day={day} creditOf={creditOf} onPick={setCustomer} />
      : <Sale key={customer.id} day={day} offline={old} customer={customer} credit={creditOf(customer)} left={left} cart={cart} setCart={setCart} paying={paying} setPaying={setPaying} fix={fix} onDone={(sent, total) => setDone({ sent, total, customer: customer.name, what: 'sale' })} />}
  </div>;
}

export function Customers({ day, creditOf, onPick, none = 'No customers are assigned to this van yet.' }: { day: { customers: VanCustomer[]; route: VanDay['route'] }; /** Said when there is nobody to choose. */ none?: string; creditOf: (c: VanCustomer) => number; onPick: (c: VanCustomer) => void }) {
  const { money } = useMe();
  const [q, setQ] = useState('');
  const word = q.trim().toLowerCase();
  const found = (c: VanCustomer) => !word || [c.name, c.code, c.phone].some((x) => x?.toLowerCase().includes(word));
  const route = day.route.flatMap((r) => { const c = day.customers.find((x) => x.id === r.customer_id); return c && found(c) ? [{ ...r, c }] : []; });
  const rest = day.customers.filter((c) => found(c) && !route.some((r) => r.c.id === c.id));
  const row = (c: VanCustomer, visit?: string | null, n?: number) => <li key={c.id + (n ?? '')}><button onClick={() => onPick(c)} className="flex w-full items-center gap-3 px-5 py-3 text-start hover:bg-side">{n !== undefined && <span className="grid size-6 shrink-0 place-items-center rounded-full bg-line text-xs tabular-nums">{n}</span>}
    <span className="me-auto min-w-0"><span className="flex items-center gap-2"><b className="truncate font-medium">{c.name}</b>{visit && <VisitBadge value={visit} />}</span><span className="block truncate text-xs text-muted">{[Number(c.owes) > 0 && `Owes ${money(c.owes)}`, Number(c.credit_limit) > 0 && `Credit left ${money(creditOf(c))}`, c.address].filter(Boolean).join(' · ') || c.phone}</span></span><ChevronRight size={17} className="shrink-0 text-muted rtl:rotate-180" /></button></li>;
  return <div className="pb-6"><div className="relative px-5 py-4"><Search size={16} className="absolute start-8 top-1/2 -translate-y-1/2 text-muted" /><Input aria-label="Search customers" placeholder="Search customers" className="w-full max-w-md ps-9" value={q} onChange={(e) => setQ(e.target.value)} /></div>
    {!!route.length && <><h2 className="border-y border-line bg-side px-5 py-2 text-xs font-semibold text-muted uppercase">Today’s route</h2><ul className="divide-y divide-line">{route.map((r, i) => row(r.c, r.visit, i + 1))}</ul></>}
    <h2 className="border-y border-line bg-side px-5 py-2 text-xs font-semibold text-muted uppercase">{route.length ? 'Other customers' : 'Customers'}</h2><ul className="divide-y divide-line">{rest.slice(0, 100).map((c) => row(c))}</ul>
    {!route.length && !rest.length && <p className="px-5 py-8 text-center text-muted">{day.customers.length ? 'Nobody found' : none}</p>}{rest.length > 100 && <p className="px-5 py-3 text-muted">Search to see the other {rest.length - 100}.</p>}</div>;
}

function Sale({ day, offline, customer, credit, left, cart, setCart, paying, setPaying, fix, onDone }: { day: VanDay; offline: boolean; customer: VanCustomer; credit: number; left: (i: VanItem) => number; cart: Pick[]; setCart: React.Dispatch<React.SetStateAction<Pick[]>>; paying: boolean; setPaying: (v: boolean) => void; fix: string | null; onDone: (sent: Sent | null, total: string) => void }) {
  const { money, date, user, company, t } = useMe();
  const [q, setQ] = useState('');
  const [note, setNote] = useState('');
  const [ref] = useState(newRef);
  const [priced, setPriced] = useState<Priced | null>(null);
  const [v, setV] = useState({ method: 'cash', amount: '', credit: false, number: '', bank_name: '', due_on: '', reference: '', received_by: '', notes: '' });
  const set = (x: Partial<typeof v>) => setV((o) => ({ ...o, ...x }));
  const [signature, setSignature] = useState<string | null>(null);
  const { run, busy, error, fields } = useAction();
  const good = useMemo(() => cart.filter((c) => isNumber(c.quantity)), [cart]);
  const asked = useDebounced(good, 250);
  const lines = (list: Pick[]) => list.map((c) => ({ item_id: c.item.id, unit_id: c.unit_id, quantity: c.quantity }));
  const same = (a: Pick[], b: Pick[]) => JSON.stringify(lines(a)) === JSON.stringify(lines(b));
  const fresh = same(asked, good);
  useEffect(() => {
    if (!asked.length) return setPriced(null);
    let old = false;
    const here = () => { if (!old) setPriced({ ...priceHere(day, customer, asked), here: true }); };
    if (offline) here();
    else api<Priced>('POST', '/van-sales/check', { vehicle_id: day.van.id, customer_id: customer.id, lines: asked.map((c) => ({ item_id: c.item.id, unit_id: c.unit_id, quantity: c.quantity })) }).then((r) => { if (!old) setPriced(r); }, here);
    return () => { old = true; };
  }, [asked, customer, day, offline]);
  const put = (item: VanItem, c: Partial<Pick>) => setCart((x) => { const now = x.find((y) => y.item.id === item.id); return now ? x.map((y) => (y === now ? { ...y, ...c } : y)) : [...x, { item, unit_id: item.units[0]!.id, quantity: '1', ...c }]; });
  const step = (item: VanItem, by: number) => setCart((x) => { const now = x.find((y) => y.item.id === item.id); const n = Math.max(0, (Number(now?.quantity) || 0) + by); if (!n) return x.filter((y) => y.item.id !== item.id); return now ? x.map((y) => (y === now ? { ...y, quantity: plain(n) } : y)) : [...x, { item, unit_id: item.units[0]!.id, quantity: plain(n) }]; });
  const scan = (code: string) => {
    for (const item of day.items) { const b = item.barcodes.find((x) => x.barcode === code); if (!b && item.sku !== code) continue; const unit = b?.unit_id && item.units.some((u) => u.id === b.unit_id) ? b.unit_id : undefined; const now = cart.find((c) => c.item.id === item.id); if (now) step(item, 1); else put(item, { ...(unit && { unit_id: unit }) }); return setNote(`${item.name} added`); }
    setNote(`Nothing in the van has the barcode ${code}`);
  };
  const short = cart.find((c) => Number(c.quantity) * Number(c.item.units.find((u) => u.id === c.unit_id)!.factor) > left(c.item) + 1e-9);
  const word = q.trim().toLowerCase();
  const items = day.items.filter((i) => !word || [i.name, i.sku].some((x) => x.toLowerCase().includes(word)));
  const total = Number(priced?.total ?? 0);
  const paid = v.credit ? 0 : v.amount === '' ? total : Number(v.amount) || 0;
  const unpaid = total - paid;

  const finish = () => run(async () => {
    if (!priced || !fresh) throw new Error('Wait a moment, the prices are being checked');
    if (day.settling) throw new Error('This van is being settled');
    if (!v.credit && v.amount !== '' && !isNumber(v.amount, true)) throw new Error('Enter the amount as a number');
    if (paid > total + 1e-9) throw new Error(`At most ${money(total, true)} can be paid here. Collect money for older invoices separately.`);
    if (offline && unpaid > credit + 1e-9) throw new Error(`Without a connection at most ${money(credit, true)} can stay unpaid. Take the rest now, or finish the sale when you are connected.`);
    const at = new Date().toISOString();
    const amount = v.credit || paid <= 0 ? null : v.amount === '' ? priced.total : v.amount;
    const sent = await send({
      ref, user: user.id, company: company!.id, at, customer: customer.name, total: priced.total, kind: 'sale',
      body: { client_ref: ref, vehicle_id: day.van.id, customer_id: customer.id, sold_at: at, notes: v.notes || null, lines: good.map((c, i) => ({ item_id: c.item.id, unit_id: c.unit_id, quantity: c.quantity, unit_price: priced.lines[i]!.unit_price })), payment: amount ? { method: v.method, amount, reference: v.reference || null, cheque: v.method === 'cheque' ? { number: v.number, bank_name: v.bank_name, due_on: v.due_on } : null } : null, received_by: v.received_by || null, signature },
    });
    if (fix) await drop(fix);
    onDone(sent, priced.total);
  });

  if (paying) return <form className="form-body flex-1 space-y-6 p-5" onSubmit={(e) => { e.preventDefault(); void finish(); }}>
    <div className="max-w-xl rounded-md border border-line"><ul className="divide-y divide-line px-4">{good.map((c, i) => <li key={c.item.id} className="flex justify-between gap-4 py-2.5"><span>{c.item.name}<span className="block text-xs text-muted">{plain(c.quantity)} {c.item.units.find((u) => u.id === c.unit_id)?.symbol} × {money(priced?.lines[i]?.unit_price)}</span></span><span className="tabular-nums">{money(priced?.lines[i]?.line_total)}</span></li>)}</ul>
      <dl className="space-y-1.5 border-t border-line bg-side px-4 py-3">{Number(priced?.tax_total) > 0 && <><div className="flex justify-between"><dt>Subtotal</dt><dd className="tabular-nums">{money(priced?.subtotal)}</dd></div><div className="flex justify-between"><dt>Tax</dt><dd className="tabular-nums">{money(priced?.tax_total)}</dd></div></>}<div className="flex justify-between text-base font-semibold"><dt>Total</dt><dd className="tabular-nums">{money(priced?.total, true)}</dd></div></dl></div>
    <fieldset className="max-w-xl space-y-4"><legend className="mb-2 font-semibold">Payment</legend>
      <div className="flex flex-wrap gap-2">{METHODS.filter(([k]) => k !== 'cheque' || day.cheques).map(([k, l]) => <button key={k} type="button" aria-pressed={!v.credit && v.method === k} className={pill(!v.credit && v.method === k)} onClick={() => set({ method: k, credit: false })}>{l}</button>)}<button type="button" aria-pressed={v.credit} className={pill(v.credit)} onClick={() => set({ credit: true })}>Not paid now</button></div>
      {!v.credit && <Field label="Amount received" error={fields['payment.amount']}>{(p) => <Input {...p} inputMode="decimal" placeholder={money(total)} value={v.amount} onChange={(e) => set({ amount: e.target.value })} />}</Field>}
      {!v.credit && v.method === 'cheque' && <><Field label="Cheque number" required error={fields['payment.cheque.number']}>{(p) => <Input {...p} required maxLength={40} value={v.number} onChange={(e) => set({ number: e.target.value })} />}</Field><Field label="Bank" required error={fields['payment.cheque.bank_name']}>{(p) => <Input {...p} required maxLength={100} value={v.bank_name} onChange={(e) => set({ bank_name: e.target.value })} />}</Field><Field label="Cheque date" required error={fields['payment.cheque.due_on']}>{(p) => <Input {...p} required type="date" value={v.due_on} onChange={(e) => set({ due_on: e.target.value })} />}</Field></>}
      {!v.credit && ['bank', 'card'].includes(v.method) && <Field label="Reference">{(p) => <Input {...p} maxLength={100} value={v.reference} onChange={(e) => set({ reference: e.target.value })} />}</Field>}
      {unpaid > 1e-9 && <p className={unpaid > credit + 1e-9 ? 'text-amber-800' : 'text-muted'}>{money(unpaid, true)} stays unpaid. {unpaid > credit + 1e-9 ? `Only ${money(credit)} of credit is left, so ${offline ? 'this is not possible without a connection' : 'a manager must approve this sale before you hand over the goods'}.` : `Credit left: ${money(credit)}.`}</p>}
    </fieldset>
    <fieldset className="max-w-xl space-y-4"><legend className="mb-2 font-semibold">Customer receives the goods</legend><Field label="Received by" error={fields.received_by}>{(p) => <Input {...p} maxLength={120} autoComplete="off" value={v.received_by} onChange={(e) => set({ received_by: e.target.value })} />}</Field><SignaturePad optional onChange={setSignature} /><Field label="Notes">{(p) => <Textarea {...p} rows={2} maxLength={1000} value={v.notes} onChange={(e) => set({ notes: e.target.value })} />}</Field></fieldset>
    <ErrorNote error={fields.signature ?? error} />
    <FormFoot><Button type="submit" variant="primary" busy={busy} disabled={!priced || !fresh} className="max-sm:flex-1">Finish sale · {money(priced?.total)}</Button><Button onClick={() => setPaying(false)}>{t('Back')}</Button></FormFoot>
  </form>;

  return <div className="flex flex-1 flex-col">
    <div className="space-y-3 px-5 py-4"><div className="max-w-md"><ScanInput onScan={scan} />{note && <p role="status" className="mt-1.5 text-muted">{note}</p>}</div><Input aria-label="Search items in the van" placeholder="Search items in the van" className="w-full max-w-md" value={q} onChange={(e) => setQ(e.target.value)} /></div>
    <ul className="flex-1 divide-y divide-line border-t border-line">{items.map((i) => {
      const c = cart.find((x) => x.item.id === i.id);
      const have = left(i);
      const unit = i.units.find((u) => u.id === (c?.unit_id ?? i.units[0]!.id))!;
      const n = good.findIndex((x) => x.item.id === i.id);
      const price = n >= 0 && fresh ? priced?.lines[n]?.unit_price : priceHere(day, customer, [{ item: i, unit_id: unit.id, quantity: c?.quantity || '1' }]).lines[0]!.unit_price;
      return <li key={i.id} className={cx('flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3', c && 'bg-brand-soft')}>
        <div className="me-auto min-w-0 basis-40 grow"><p className="font-medium">{i.name}</p><p className="text-xs text-muted">{money(price)} / {unit.symbol} · <span className={have <= 0 ? 'text-red-700' : undefined}>{plain(Math.round(have * 1000) / 1000)} {i.units[0]!.symbol} in the van</span>{i.next_expiry && ` · expires ${date(i.next_expiry)}`}{Number(i.expired) > 0 && <span className="text-red-700"> · {plain(i.expired)} expired</span>}</p></div>
        {c && i.units.length > 1 && <Select aria-label={`Unit of ${i.name}`} className="w-24" value={c.unit_id} onChange={(e) => put(i, { unit_id: e.target.value })}>{i.units.map((u) => <option key={u.id} value={u.id}>{u.symbol}</option>)}</Select>}
        {c ? <div className="flex items-center gap-1"><Button aria-label={`One less ${i.name}`} className="w-10 px-0" onClick={() => step(i, -1)}><Minus size={16} /></Button><Input aria-label={`Quantity of ${i.name}`} inputMode="decimal" className="w-16 text-center" value={c.quantity} onChange={(e) => put(i, { quantity: e.target.value })} /><Button aria-label={`One more ${i.name}`} className="w-10 px-0" onClick={() => step(i, 1)}><Plus size={16} /></Button></div> : <Button disabled={have <= 0} aria-label={`Add ${i.name}`} onClick={() => put(i, {})}><Plus size={15} />{t('Add')}</Button>}
      </li>; })}</ul>
    {!items.length && <p className="px-5 py-8 text-center text-muted">{day.items.length ? 'Nothing found' : 'The van is empty. Load it first.'}</p>}
    <div className="work-bar sticky bottom-0 flex items-center gap-4 border-t border-line bg-white px-5 py-3 shadow-[0_-2px_8px_rgb(0_0_0/0.05)]"><div className="me-auto min-w-0">{short ? <p className="text-red-700">Only {plain(Math.round(left(short.item) * 1000) / 1000)} {short.item.units[0]!.symbol} of {short.item.name} in the van</p> : <><p className="text-xs text-muted">{cart.length} {cart.length === 1 ? 'item' : 'items'}{priced?.here && ', prices of this phone'}</p><p className="text-base font-semibold tabular-nums">{money(priced?.total ?? 0, true)}</p></>}</div>
      <Button variant="primary" className="h-10 px-5" disabled={!good.length || good.length !== cart.length || !!short || !priced || !fresh || !!day.settling} onClick={() => setPaying(true)}>Continue</Button></div>
  </div>;
}

function Done({ done, again }: { done: { sent: Sent | null; total: string; customer: string; what: 'sale' | 'payment' }; again: () => void }) {
  const { money } = useMe();
  const { sent } = done;
  const held = sent?.status && sent.status !== 'posted';
  return <div className="mx-auto w-full max-w-md px-5 py-12 text-center"><span className={cx('mx-auto grid size-14 place-items-center rounded-full', !sent || held ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800')}>{sent ? <Check size={28} /> : <CloudOff size={26} />}</span>
    <h2 className="mt-4 text-lg font-semibold">{!sent ? 'Saved on this phone' : held ? 'Waiting for approval' : done.what === 'sale' ? 'Sale finished' : 'Money received'}</h2><p className="mt-1 text-base">{done.customer} · {money(done.total, true)}</p>
    <p className="mt-3 text-muted">{!sent ? 'It is sent by itself as soon as there is a connection. Keep this phone until then, and do not delete the browser’s data.' : held ? `${sent.reason ?? ''} Hand over the goods after a manager approves ${sent.number}.` : sent.number}</p>
    <div className="mt-7 flex flex-wrap justify-center gap-2.5"><Button variant="primary" onClick={again}>{done.what === 'sale' ? 'Next sale' : 'Continue'}</Button>{sent && done.what === 'sale' && <><a className={linkButton} href={`/api/v1/van-sales/${sent.id}/pdf`} target="_blank" rel="noopener">Print or share</a><Link className={linkButton} href={`/van-sales/${sent.id}`}>Open</Link></>}</div></div>;
}

function CustomerMenu({ day, customer, offline, onPaid, onVisited }: { day: VanDay; customer: VanCustomer; offline: boolean; onPaid: (sent: Sent | null, total: string) => void; onVisited: () => void }) {
  const [ask, setAsk] = useState<'pay' | 'visit' | null>(null);
  const route = day.route.find((r) => r.customer_id === customer.id);
  return <><Menu label="More"><button onClick={() => setAsk('pay')}>Collect a payment</button><Link href={`/van-sales?customer_id=${customer.id}~${encodeURIComponent(customer.name)}&status=`}>Sales, and goods returned</Link>{route && !offline && <button onClick={() => setAsk('visit')}>No order today</button>}</Menu>
    {ask === 'pay' && <Collect day={day} customer={customer} onClose={() => setAsk(null)} onDone={onPaid} />}{ask === 'visit' && route && <Visit route={route.route_id} customer={customer} onClose={() => setAsk(null)} onDone={onVisited} />}</>;
}
function Collect({ day, customer, onClose, onDone }: { day: VanDay; customer: VanCustomer; onClose: () => void; onDone: (sent: Sent | null, total: string) => void }) {
  const { t, money, user, company } = useMe();
  const [ref] = useState(newRef);
  const [v, setV] = useState({ method: 'cash', amount: '', number: '', bank_name: '', due_on: '', reference: '', notes: '' });
  const { run, busy, error, fields } = useAction();
  const f = (k: 'amount' | 'number' | 'bank_name' | 'due_on' | 'reference', label: string, more: object = {}) => <Field label={label} required={k !== 'reference'} error={fields[k] ?? fields[`cheque.${k}`]}>{(p) => <Input {...p} required={k !== 'reference'} maxLength={100} {...more} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />}</Field>;
  return <Dialog title={`Collect from ${customer.name}`} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => {
    if (!isNumber(v.amount)) throw new Error('Enter an amount above 0');
    if (day.settling) throw new Error('This van is being settled');
    const at = new Date().toISOString();
    const sent = await send({ ref, user: user.id, company: company!.id, at, customer: customer.name, total: v.amount, kind: 'payment', body: { client_ref: ref, vehicle_id: day.van.id, customer_id: customer.id, paid_at: at, method: v.method, amount: v.amount, reference: v.reference || null, notes: null, cheque: v.method === 'cheque' ? { number: v.number, bank_name: v.bank_name, due_on: v.due_on } : null } });
    onClose(); onDone(sent, v.amount);
  }); }}>
    <p className="text-muted">Owes {money(customer.owes, true)}. The oldest invoices are paid first.</p>
    <div className="flex flex-wrap gap-2">{METHODS.filter(([k]) => k !== 'cheque' || day.cheques).map(([k, l]) => <button key={k} type="button" aria-pressed={v.method === k} className={pill(v.method === k)} onClick={() => setV({ ...v, method: k })}>{l}</button>)}</div>
    {f('amount', 'Amount', { inputMode: 'decimal', autoFocus: true })}{v.method === 'cheque' && <>{f('number', 'Cheque number')}{f('bank_name', 'Bank')}{f('due_on', 'Cheque date', { type: 'date' })}</>}{['bank', 'card'].includes(v.method) && f('reference', 'Reference')}
    <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>Receive money</Button></div>
  </form></Dialog>;
}
function Visit({ route, customer, onClose, onDone }: { route: string; customer: VanCustomer; onClose: () => void; onDone: () => void }) {
  const { t } = useMe();
  const [v, setV] = useState({ outcome: 'no_order', notes: '' });
  const { run, busy, error } = useAction();
  return <Dialog title={`Visit to ${customer.name}`} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('POST', `/routes/${route}/visits`, { customer_id: customer.id, ...v }); onClose(); onDone(); }); }}>
    <Field label="What happened?">{(p) => <Select {...p} value={v.outcome} onChange={(e) => setV({ ...v, outcome: e.target.value })}><option value="no_order">No order today</option><option value="closed">Shop was closed</option><option value="other">Something else</option></Select>}</Field>
    <Field label="Notes">{(p) => <Textarea {...p} rows={2} maxLength={500} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />}</Field>
    <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>;
}
