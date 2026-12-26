'use client';
import { ArrowLeft, FileText, Minus, Package, Plus, Search, ShoppingCart, Trash2 } from 'lucide-react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { createContext, Suspense, useContext, useEffect, useState, type ReactNode } from 'react';
import { Button, buttonLink, cx, Dialog, Empty, ErrorNote, Fact, Field, Input, Loading, Pager, Select, Status, Table, Td, Textarea, useAction, useDebounced, useLoad, words } from '@/components/ui';
import { api } from '@/lib/api';
import { locale, speak } from '@/lib/arabic';

type Lang = 'en' | 'ar';
interface Home { company: { name: string; name_ar: string | null; phone: string | null; email: string | null; logo: boolean }; customer: { name: string; name_ar: string | null }; language: Lang; currency: string; decimals: number; timezone: string; today: string; on: { quotations: boolean; orders: boolean; invoices: boolean; catalogue: boolean; prices: boolean; ordering: boolean }; waiting: number; balance?: string; overdue?: string }
interface Unit { id: string; name: string; symbol: string; factor: string; price: string | null }
interface Good { id: string; name: string; name_ar: string | null; sku: string; description: string | null; category: string | null; photo: string | null; version: number; units: Unit[] }
interface Line { item_id: string | null; unit_id: string | null; description: string; name_ar: string | null; sku: string; unit: string; quantity: string; unit_price: string | null; discount_percent: string | null; line_total: string | null; delivered_quantity?: string; again?: boolean }
interface Doc { id: string; number: string; status: string; doc_date: string; valid_until?: string | null; delivery_date?: string | null; customer_reference?: string | null; currency: string; subtotal: string | null; discount_total: string | null; tax_total: string | null; total: string | null; notes: string | null; terms?: string | null; lines: Line[] }
interface Row { id: string; number: string; doc_date: string; status: string; currency: string; total: string | null; valid_until?: string | null; due_date?: string; balance?: string | null; customer_reference?: string | null }
interface Pick { item_id: string; unit_id: string; name: string; name_ar: string | null; unit: string; quantity: string }
interface Statement { opening: string; closing: string; lines: { date: string; kind: string; number: string; debit: string; credit: string; balance: string }[] }
interface Value { base: string; home: Home; lang: Lang; money: (v: string | null | undefined, code?: boolean, currency?: string) => string; date: (d: string | null | undefined) => string; name: (x: { name: string; name_ar: string | null }) => string; go: (tab: string, id?: string) => void; cart: Pick[]; setCart: (c: Pick[]) => void; reload: () => Promise<void> }

const Context = createContext<Value | null>(null);
const usePortal = () => useContext(Context)!;
/** A quantity without the zeros that the database keeps. */
const plain = (v: string) => String(Number(v));

/** The page of one customer. The key in its address is all they need, so nothing here asks who they are. */
export default function Page() { return <Suspense><Portal /></Suspense>; }
function Portal() {
  const { key } = useParams<{ key: string }>();
  const base = `/public/portal/${key}`;
  const { data: home, error, reload } = useLoad<Home>(base);
  const router = useRouter();
  const at = useSearchParams();
  const [lang, setLang] = useState<Lang | null>(null);
  const [cart, setCart] = useState<Pick[]>([]);
  const say = async (l: Lang) => { await speak(l); setLang(l); localStorage.setItem('portal-language', l); };
  useEffect(() => { if (home && !lang) void say((localStorage.getItem('portal-language') as Lang | null) ?? home.language); }, [home, lang]);
  // Kept while this tab is open, so that a reload does not empty the order.
  useEffect(() => { try { setCart(JSON.parse(sessionStorage.getItem('portal-order') ?? '[]')); } catch { /* starts empty */ } }, []);
  const keep = (c: Pick[]) => { setCart(c); sessionStorage.setItem('portal-order', JSON.stringify(c)); };
  const name = home && ((lang === 'ar' && home.company.name_ar) || home.company.name);
  useEffect(() => { if (!lang) return; const html = document.documentElement; html.lang = lang; html.dir = lang === 'ar' ? 'rtl' : 'ltr'; if (name) document.title = name; }, [lang, name]);
  if (error && !home) return <main className="grid min-h-dvh place-items-center p-6 text-center text-muted"><p>{(error as { status?: number }).status === 404 ? 'This page is not in use. Ask for a new link.' : error.message}</p></main>;
  if (!home || !lang) return <Loading />;

  const whole = (s: string, way = '\u2066') => (lang === 'ar' ? `${way}${s}\u2069` : s);
  const tab = at.get('tab') ?? 'home';
  const id = at.get('id');
  const value: Value = {
    base, home, lang, cart, setCart: keep, reload, name: (x) => (lang === 'ar' && x.name_ar) || x.name,
    go: (t, i) => { router.push(`/portal/${key}${t === 'home' ? '' : `?tab=${t}${i ? `&id=${i}` : ''}`}`); window.scrollTo(0, 0); },
    money: (v, code, currency) => { if (v == null) return '–'; const digits = currency && currency !== home.currency ? new Intl.NumberFormat('en-US', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits : home.decimals; return whole(`${Number(v).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}${code ? ` ${currency ?? home.currency}` : ''}`); },
    date: (d) => (d ? whole(new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(d)), '\u2067') : '–'),
  };
  const { on } = home;
  const tabs = ([['home', 'Overview', true], ['quotations', 'Quotations', on.quotations], ['items', on.ordering ? 'Order items' : 'Items', on.catalogue], ['orders', 'Orders', on.orders], ['invoices', 'Invoices', on.invoices], ['statement', 'Statement', on.invoices]] as [string, string, boolean][]).filter((t) => t[2]);
  return <Context value={value}><div key={lang} className="min-h-dvh bg-side">
    <header className="border-b border-line bg-white"><div className="mx-auto max-w-5xl px-4 pt-4 sm:px-6">
      <div className="flex items-center gap-4 pb-3">{home.company.logo && <img src={`/api/v1${base}/logo`} alt="" className="max-h-11 max-w-36 object-contain" />}<div className="me-auto min-w-0"><p translate="no" dir="auto" className="truncate rtl:text-right text-base font-semibold">{name}</p><p translate="no" dir="auto" className="truncate rtl:text-right text-muted">{value.name(home.customer)}</p></div>
        {on.ordering && !!cart.length && <Button variant="primary" onClick={() => value.go('basket')}><ShoppingCart size={16} /><span className="max-sm:sr-only">Your order</span> <span className="tabular-nums">{cart.length}</span></Button>}
        <button type="button" lang={lang === 'ar' ? 'en' : 'ar'} translate="no" className="text-muted hover:text-ink" onClick={() => void say(lang === 'ar' ? 'en' : 'ar')}>{lang === 'ar' ? 'English' : 'العربية'}</button></div>
      <nav aria-label="Pages" className="-mb-px flex gap-6 overflow-x-auto">{tabs.map(([k, l]) => <button key={k} type="button" aria-current={tab === k ? 'page' : undefined} onClick={() => value.go(k)} className={cx('shrink-0 border-b-2 py-2.5 font-medium', tab === k ? 'border-brand text-ink' : 'border-transparent text-muted hover:text-ink')}>{l}{k === 'quotations' && home.waiting > 0 && <span className="ms-1.5 rounded-full bg-brand px-1.5 text-xs text-white">{home.waiting}</span>}</button>)}</nav>
    </div></header>
    <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6">
      {tab === 'quotations' && on.quotations ? (id ? <Quotation key={id} id={id} /> : <Quotations />) : tab === 'items' && on.catalogue ? <Items /> : tab === 'basket' && on.ordering ? <Basket /> : tab === 'orders' && on.orders ? (id ? <Order key={id} id={id} /> : <Orders />) : tab === 'invoices' && on.invoices ? <Invoices /> : tab === 'statement' && on.invoices ? <StatementPage /> : <Overview />}
    </main>
    <footer className="mx-auto max-w-5xl px-4 pb-8 text-muted sm:px-6">{(home.company.phone || home.company.email) && <p>Questions? <span dir="ltr">{home.company.phone && <a className="text-brand" href={`tel:${home.company.phone}`}>{home.company.phone}</a>}{home.company.phone && home.company.email && ' · '}{home.company.email && <a className="text-brand" href={`mailto:${home.company.email}`}>{home.company.email}</a>}</span></p>}</footer>
  </div></Context>;
}

const Card = ({ title, action, children }: { title?: string; action?: ReactNode; children: ReactNode }) => <section className="overflow-hidden rounded-lg border border-line bg-white">{title && <div className="flex flex-wrap items-center gap-3 border-b border-line bg-side px-5 py-3"><h2 className="me-auto text-base font-semibold">{title}</h2>{action}</div>}{children}</section>;

function Overview() {
  const { home, money, go } = usePortal();
  const { on } = home;
  return <div className="space-y-6">
    {home.balance != null && <Card title="Your account"><dl className="grid gap-5 px-5 py-5 sm:grid-cols-3 [&_dd]:text-xl [&_dd]:font-semibold"><Fact label={Number(home.balance) < 0 ? 'You have paid in advance' : 'You owe now'}>{money(String(Math.abs(Number(home.balance))), true)}</Fact><Fact label="Overdue"><span className={cx(Number(home.overdue) > 0 && 'text-red-700')}>{money(home.overdue, true)}</span></Fact></dl></Card>}
    {on.quotations && <Card title="Quotations waiting for your answer" action={<button type="button" className="text-brand hover:underline" onClick={() => go('quotations')}>See all</button>}><Lines path="quotations" sort="valid_until" waiting none="Nothing is waiting for you." /></Card>}
    {on.ordering && on.catalogue && <Card><div className="flex flex-wrap items-center gap-4 px-5 py-5"><Package className="text-brand" /><p className="me-auto">Need something? Choose items and send us your order.</p><Button variant="primary" onClick={() => go('items')}>Order items</Button></div></Card>}
    {on.orders && <Card title="Latest orders" action={<button type="button" className="text-brand hover:underline" onClick={() => go('orders')}>See all</button>}><Lines path="orders" size={5} none="No orders yet." /></Card>}
  </div>;
}

/** Rows of documents: a table on wide screens, two lines each on phones. */
function Lines({ path, size = 25, sort, waiting, q, page = 1, onPage, none }: { path: 'quotations' | 'orders'; size?: number; sort?: string; waiting?: boolean; q?: string; page?: number; onPage?: (n: number) => void; none: string }) {
  const { base, money, date, go } = usePortal();
  const { data, error } = useLoad<{ total: number; rows: Row[] }>(`${base}/${path}?${new URLSearchParams({ page: String(page), size: String(size), ...(sort && { sort }), ...(q && { q }), ...(waiting && { waiting: 'true' }) })}`);
  if (!data) return <Loading error={error} />;
  if (!data.rows.length) return <p className="px-5 py-6 text-muted">{none}</p>;
  return <><ul className="divide-y divide-line">{data.rows.map((r) => <li key={r.id}><button type="button" onClick={() => go(path, r.id)} className="block w-full px-5 py-3 text-start hover:bg-side">
    <span className="flex justify-between gap-3"><span className="font-medium text-brand">{r.number}</span><span className="font-medium tabular-nums">{r.total != null && money(r.total, true, r.currency)}</span></span>
    <span className="mt-0.5 flex justify-between gap-3 text-muted"><span>{date(r.doc_date)}{r.valid_until && r.status === 'sent' && <> · Valid until {date(r.valid_until)}</>}{r.customer_reference && <> · <span translate="no">{r.customer_reference}</span></>}</span><State value={r.status} /></span>
  </button></li>)}</ul>{onPage && <Pager t={(s) => s} page={page} size={size} total={data.total} onPage={onPage} />}</>;
}
const SAYS: Record<string, string> = { sent: 'Waiting for your answer', rejected: 'Declined', expired: 'No longer valid', received: 'We received it', confirmed: 'Confirmed', partially_delivered: 'Partly delivered', invoiced: 'Invoiced', overdue: 'Overdue', partly_paid: 'Partly paid', unpaid: 'Not paid yet' };
const LOOKS: Record<string, string> = { sent: 'pending_approval', received: 'pending_approval', confirmed: 'approved', partially_delivered: 'approved', expired: 'draft' };
const State = ({ value }: { value: string }) => <Status value={LOOKS[value] ?? value}>{SAYS[value] ?? words(value)}</Status>;

function useSearch() { const [q, setQ] = useState(''); const [page, setPage] = useState(1); return { q, late: useDebounced(q), page, setPage, setQ: (s: string) => { setQ(s); setPage(1); } }; }
const Find = ({ value, onChange, label }: { value: string; onChange: (s: string) => void; label: string }) => <div className="relative"><Search size={15} aria-hidden className="absolute start-3 top-1/2 -translate-y-1/2 text-muted" /><Input type="search" aria-label={label} placeholder={label} className="w-full ps-9 sm:w-72" value={value} onChange={(e) => onChange(e.target.value)} /></div>;

function Quotations() { const s = useSearch(); return <Card title="Quotations" action={<Find label="Search by number" value={s.q} onChange={s.setQ} />}><Lines path="quotations" q={s.late} page={s.page} onPage={s.setPage} none="No quotations yet." /></Card>; }
function Orders() { const s = useSearch(); return <Card title="Orders" action={<Find label="Search by number" value={s.q} onChange={s.setQ} />}><Lines path="orders" q={s.late} page={s.page} onPage={s.setPage} none="No orders yet." /></Card>; }

function Pdf({ path, query = '' }: { path: string; query?: string }) { const { base, lang } = usePortal(); return <a href={`/api/v1${base}/${path}/pdf?lang=${lang}${query && `&${query}`}`} target="_blank" rel="noopener noreferrer" className={buttonLink}><FileText size={15} />PDF</a>; }
function Back({ to, children }: { to: string; children: ReactNode }) { const { go } = usePortal(); return <button type="button" onClick={() => go(to)} className="flex items-center gap-1.5 text-muted hover:text-ink"><ArrowLeft size={16} className="rtl:rotate-180" />{children}</button>; }

function Body({ d, order }: { d: Doc; order?: boolean }) {
  const { money, name } = usePortal();
  const priced = d.total != null;
  const m = (v: string | null, code?: boolean) => money(v, code, d.currency);
  const row = (label: string, v: string | null, bold?: boolean) => <div className={cx('flex justify-between', bold && 'border-t border-line pt-2 font-semibold')}><dt>{label}</dt><dd className="tabular-nums">{m(v, bold)}</dd></div>;
  return <>
    <Table head={['Item', 'Quantity', ...(order ? ['Delivered'] : []), ...(priced ? ['Price', 'Amount'] : [])]}>{d.lines.map((l, i) => <tr key={i}><Td><span translate="no">{name({ name: l.description, name_ar: l.name_ar })}</span><p className="text-xs text-muted">{l.sku}</p></Td><Td className="whitespace-nowrap tabular-nums">{plain(l.quantity)} {l.unit}</Td>{order && <Td className="tabular-nums">{plain(l.delivered_quantity ?? '0')}</Td>}{priced && <><Td className="tabular-nums">{m(l.unit_price)}{Number(l.discount_percent) > 0 && <p className="text-xs text-muted">-{plain(l.discount_percent!)}%</p>}</Td><Td className="tabular-nums">{m(l.line_total)}</Td></>}</tr>)}</Table>
    {priced && <dl className="ms-auto w-full max-w-72 space-y-2 px-5 py-4">{row('Subtotal', d.subtotal)}{Number(d.discount_total) > 0 && row('Discount', `-${d.discount_total}`)}{Number(d.tax_total) > 0 && row('Tax', d.tax_total)}{row('Total', d.total, true)}</dl>}
    {(d.notes || d.terms) && <div className="space-y-4 border-t border-line px-5 py-4">{d.notes && <div><p className="text-muted">Notes</p><p className="whitespace-pre-line">{d.notes}</p></div>}{d.terms && <div><p className="text-muted">Terms</p><p className="whitespace-pre-line">{d.terms}</p></div>}</div>}
  </>;
}

type Answer = 'accept' | 'change' | 'decline';
const ASK: Record<Answer, { title: string; button: string; note: string; text: string }> = {
  accept: { title: 'Accept this quotation?', button: 'Accept', note: 'Your order number or a note', text: 'We are told at once and prepare your order.' },
  change: { title: 'Ask for a change', button: 'Send', note: 'What should change?', text: 'We send you a new quotation.' },
  decline: { title: 'Decline this quotation?', button: 'Decline', note: 'Why? It helps us to offer you something better.', text: '' },
};
function Quotation({ id }: { id: string }) {
  const { base, date, reload: home } = usePortal();
  const { data: d, error, reload } = useLoad<Doc>(`${base}/quotations/${id}`);
  const [ask, setAsk] = useState<Answer | null>(null);
  const [note, setNote] = useState('');
  const [told, setTold] = useState(false);
  const { run, busy, error: failed, fields } = useAction();
  if (!d) return <Loading error={error} />;
  const a = ask && ASK[ask];
  return <div className="space-y-4"><Back to="quotations">Quotations</Back>
    {told && <p role="status" className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-emerald-900">Thank you. We received your answer.</p>}
    <Card title={`Quotation ${d.number}`} action={<><State value={d.status} /><Pdf path={`quotations/${id}`} /></>}>
      <dl className="flex flex-wrap gap-x-10 gap-y-3 px-5 py-4"><Fact label="Date">{date(d.doc_date)}</Fact><Fact label="Valid until">{d.valid_until && date(d.valid_until)}</Fact></dl><Body d={d} /></Card>
    {d.status === 'sent' && <div className="sticky bottom-0 -mx-4 flex flex-wrap gap-2.5 border-t border-line bg-white px-4 py-3 sm:mx-0 sm:rounded-lg sm:border sm:px-5"><Button variant="primary" onClick={() => setAsk('accept')}>Accept</Button><Button onClick={() => setAsk('change')}>Ask for a change</Button><Button variant="quiet" onClick={() => setAsk('decline')}>Decline</Button></div>}
    {a && <Dialog title={a.title} onClose={() => setAsk(null)}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('POST', `${base}/quotations/${id}/answer`, { answer: ask, note }); setAsk(null); setNote(''); setTold(true); await Promise.all([reload(), home()]); }); }}>
      {a.text && <p className="text-muted">{a.text}</p>}
      <Field label={a.note} required={ask === 'change'} error={fields.note}>{(p) => <Textarea {...p} dir="auto" required={ask === 'change'} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
      {failed && <ErrorNote error={failed} />}<div className="flex gap-2.5"><Button type="submit" variant={ask === 'decline' ? 'danger' : 'primary'} busy={busy}>{a.button}</Button><Button onClick={() => setAsk(null)}>Cancel</Button></div></form></Dialog>}
  </div>;
}

function Order({ id }: { id: string }) {
  const { base, date, home, cart, setCart, go } = usePortal();
  const { data: d, error } = useLoad<Doc>(`${base}/orders/${id}`);
  if (!d) return <Loading error={error} />;
  const lines = d.lines.filter((l) => l.again && l.item_id && l.unit_id);
  const again = () => { setCart([...cart, ...lines.filter((l) => !cart.some((c) => c.item_id === l.item_id && c.unit_id === l.unit_id)).map((l) => ({ item_id: l.item_id!, unit_id: l.unit_id!, name: l.description, name_ar: l.name_ar, unit: l.unit, quantity: plain(l.quantity) }))]); go('basket'); };
  return <div className="space-y-4"><Back to="orders">Orders</Back><Card title={`Order ${d.number}`} action={<><State value={d.status} />{home.on.ordering && !!lines.length && <Button variant="primary" onClick={again}>Order again</Button>}</>}>
    <dl className="flex flex-wrap gap-x-10 gap-y-3 px-5 py-4"><Fact label="Date">{date(d.doc_date)}</Fact><Fact label="Your reference">{d.customer_reference && <span translate="no">{d.customer_reference}</span>}</Fact><Fact label="Delivery date">{d.delivery_date && date(d.delivery_date)}</Fact></dl><Body d={d} order /></Card></div>;
}

function Items() {
  const { base } = usePortal();
  const s = useSearch();
  const [category, setCategory] = useState('');
  const { data, error } = useLoad<{ total: number; categories: { id: string; name: string }[]; rows: Good[] }>(`${base}/items?${new URLSearchParams({ page: String(s.page), size: '24', ...(s.late && { q: s.late }), ...(category && { category }) })}`);
  return <div className="space-y-4"><div className="flex flex-wrap gap-2.5"><Find label="Search items" value={s.q} onChange={s.setQ} />{!!data && data.categories.length > 1 && <Select aria-label="Category" className="w-full sm:w-56" value={category} onChange={(e) => { setCategory(e.target.value); s.setPage(1); }}><option value="">All categories</option>{data.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>}</div>
    {!data ? <Loading error={error} /> : !data.rows.length ? <Empty title="Nothing found">Try other words.</Empty> : <><ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">{data.rows.map((g) => <Tile key={g.id} g={g} />)}</ul><Pager t={(x) => x} page={s.page} size={24} total={data.total} onPage={(n) => { s.setPage(n); window.scrollTo(0, 0); }} /></>}
  </div>;
}
function Tile({ g }: { g: Good }) {
  const { base, home, money, name, cart, setCart } = usePortal();
  const [unit, setUnit] = useState(g.units[0]!.id);
  const u = g.units.find((x) => x.id === unit) ?? g.units[0]!;
  const mine = cart.find((c) => c.item_id === g.id && c.unit_id === u.id);
  const put = (n: number) => setCart(n < 1 ? cart.filter((c) => c !== mine) : mine ? cart.map((c) => (c === mine ? { ...c, quantity: String(n) } : c)) : [...cart, { item_id: g.id, unit_id: u.id, name: g.name, name_ar: g.name_ar, unit: u.symbol, quantity: String(n) }]);
  const src = g.photo === 'own' ? `/api/v1${base}/items/${g.id}/photo?v=${g.version}` : g.photo;
  return <li className="flex flex-col rounded-lg border border-line bg-white p-3">
    <div className="mb-3 grid aspect-square place-items-center overflow-hidden rounded bg-side">{src ? <img src={src} alt="" loading="lazy" className="size-full object-contain" /> : <Package size={36} className="text-control" />}</div>
    <p translate="no" className="line-clamp-2 font-medium">{name(g)}</p><p className="mb-2 text-xs text-muted">{g.sku}</p>
    <div className="mt-auto space-y-2">{u.price != null && <p className="font-semibold tabular-nums">{money(u.price, true)}</p>}
      {g.units.length > 1 ? <Select aria-label="Unit" className="w-full" value={u.id} onChange={(e) => setUnit(e.target.value)}>{g.units.map((x) => <option key={x.id} value={x.id}>{x.name}{Number(x.factor) !== 1 ? ` (${plain(x.factor)})` : ''}</option>)}</Select> : <p className="text-xs text-muted">{u.name}</p>}
      {home.on.ordering && (mine ? <Count value={mine.quantity} onChange={put} label={name(g)} /> : <Button className="w-full justify-center" onClick={() => put(1)}><Plus size={15} />Add</Button>)}</div>
  </li>;
}
function Count({ value, onChange, label }: { value: string; onChange: (n: number) => void; label: string }) {
  const n = Number(value) || 0;
  return <div className="flex items-center gap-1"><Button aria-label="Less" className="px-2" onClick={() => onChange(n - 1)}><Minus size={15} /></Button><Input aria-label={`${label}: quantity`} inputMode="numeric" className="w-full min-w-0 text-center" value={value} onChange={(e) => { const v = Number(e.target.value.replace(/[^\d.]/g, '')); if (v >= 1 && v < 1e8) onChange(v); }} /><Button aria-label="More" className="px-2" onClick={() => onChange(n + 1)}><Plus size={15} /></Button></div>;
}

function Basket() {
  const { base, home, cart, setCart, money, name, go } = usePortal();
  const lines = cart.map(({ item_id, unit_id, quantity }) => ({ item_id, unit_id, quantity }));
  const asked = useDebounced(JSON.stringify(lines), 300);
  const [sum, setSum] = useState<{ lines: { item_id: string; unit_id: string; unit_price: string; line_total: string }[]; tax_total: string | null; total: string | null } | null>(null);
  const [wrong, setWrong] = useState<Error | null>(null);
  const [v, set] = useState({ reference: '', notes: '', delivery_date: '' });
  // The same number goes along with every try, so an order that arrived without an answer is not made twice.
  const [ref] = useState(() => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b, i) => ((i === 6 ? (b & 15) | 64 : i === 8 ? (b & 63) | 128 : b).toString(16).padStart(2, '0')) + ([3, 5, 7, 9].includes(i) ? '-' : '')).join(''));
  const { run, busy, error, fields } = useAction();
  useEffect(() => { let on = true; const l = JSON.parse(asked) as object[]; if (l.length) api<NonNullable<typeof sum>>('POST', `${base}/orders/calculate`, { lines: l }).then((r) => { if (on) { setSum(r); setWrong(null); } }, (e) => { if (on) setWrong(e); }); return () => { on = false; }; }, [asked, base]);
  if (!cart.length) return <Card><Empty title="Your order is empty"><Button variant="primary" className="mt-3" onClick={() => go('items')}>Choose items</Button></Empty></Card>;
  const priced = sum?.total != null;
  return <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { const o = await api<{ id: string }>('POST', `${base}/orders`, { ref, lines, reference: v.reference, notes: v.notes, delivery_date: v.delivery_date || null }); setCart([]); go('orders', o.id); }); }}>
    <Card title="Your order" action={home.on.catalogue && <Button onClick={() => go('items')}><Plus size={15} />Add items</Button>}>
      <ul className="divide-y divide-line">{cart.map((c) => { const p = sum?.lines.find((l) => l.item_id === c.item_id && l.unit_id === c.unit_id); return <li key={c.item_id + c.unit_id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3"><div className="min-w-40 flex-1"><p translate="no" className="font-medium">{name(c)}</p><p className="text-muted">{c.unit}{p && <> · {money(p.unit_price)}</>}</p></div>
        <div className="w-36"><Count value={c.quantity} label={name(c)} onChange={(n) => setCart(n < 1 ? cart.filter((x) => x !== c) : cart.map((x) => (x === c ? { ...x, quantity: String(n) } : x)))} /></div>{priced && <p className="w-24 text-end font-medium tabular-nums">{p && money(p.line_total)}</p>}<Button variant="quiet" aria-label={`Remove ${name(c)}`} onClick={() => setCart(cart.filter((x) => x !== c))}><Trash2 size={16} /></Button></li>; })}</ul>
      {priced && <dl className="ms-auto w-full max-w-72 space-y-2 border-t border-line px-5 py-4">{Number(sum!.tax_total) > 0 && <div className="flex justify-between"><dt>Tax</dt><dd className="tabular-nums">{money(sum!.tax_total)}</dd></div>}<div className="flex justify-between text-base font-semibold"><dt>Total</dt><dd className="tabular-nums">{money(sum!.total, true)}</dd></div></dl>}
    </Card>
    <Card><div className="grid gap-4 px-5 py-5 sm:grid-cols-2"><Field label="Your reference" hint="Such as your order number">{(p) => <Input {...p} dir="auto" maxLength={100} value={v.reference} onChange={(e) => set({ ...v, reference: e.target.value })} />}</Field><Field label="Delivery date" error={fields.delivery_date}>{(p) => <Input {...p} type="date" min={home.today.slice(0, 10)} value={v.delivery_date} onChange={(e) => set({ ...v, delivery_date: e.target.value })} />}</Field><div className="sm:col-span-2"><Field label="Notes">{(p) => <Textarea {...p} dir="auto" maxLength={1000} value={v.notes} onChange={(e) => set({ ...v, notes: e.target.value })} />}</Field></div></div></Card>
    {(error || wrong) && <ErrorNote error={error ?? wrong} />}
    <div className="flex flex-wrap items-center gap-4"><Button type="submit" variant="primary" busy={busy} disabled={!!wrong}>Send the order</Button><p className="text-muted">We check it and confirm it to you.</p></div>
  </form>;
}

function Invoices() {
  const { base, money, date, home, lang } = usePortal();
  const s = useSearch();
  const [open, setOpen] = useState(false);
  const { data, error } = useLoad<{ total: number; rows: Row[] }>(`${base}/invoices?${new URLSearchParams({ page: String(s.page), ...(s.late && { q: s.late }), ...(open && { open: 'true' }) })}`);
  return <Card title="Invoices" action={<><Select aria-label="Show" className="w-40" value={open ? 'open' : ''} onChange={(e) => { setOpen(!!e.target.value); s.setPage(1); }}><option value="">All invoices</option><option value="open">Not paid yet</option></Select><Find label="Search by number" value={s.q} onChange={s.setQ} /></>}>
    {!data ? <Loading error={error} /> : !data.rows.length ? <p className="px-5 py-6 text-muted">No invoices here.</p> : <><ul className="divide-y divide-line">{data.rows.map((r) => <li key={r.id}><a href={`/api/v1${base}/invoices/${r.id}/pdf?lang=${lang}`} target="_blank" rel="noopener noreferrer" className="block px-5 py-3 hover:bg-side">
      <span className="flex justify-between gap-3"><span className="flex items-center gap-1.5 font-medium text-brand"><FileText size={14} />{r.number}</span><span className="font-medium tabular-nums">{money(r.total, true)}</span></span>
      <span className="mt-0.5 flex justify-between gap-3 text-muted"><span>{date(r.doc_date)} · Due on {date(r.due_date)}</span><span className="flex flex-wrap justify-end gap-x-2">{Number(r.balance) > 0 && Number(r.balance) !== Number(r.total) && <span>Left to pay {money(r.balance, false, home.currency)}</span>}<State value={r.status} /></span></span>
    </a></li>)}</ul><Pager t={(x) => x} page={s.page} size={25} total={data.total} onPage={s.setPage} /></>}
  </Card>;
}
function StatementPage() {
  const { base, money, date } = usePortal();
  const [r, setR] = useState({ from: '', to: '' });
  const query = String(new URLSearchParams(Object.entries(r).filter(([, x]) => x)));
  const { data, error } = useLoad<Statement>(`${base}/statement?${query}`);
  return <Card title="Statement" action={<Pdf path="statement" query={query} />}><div className="flex flex-wrap gap-3 px-5 py-4"><Field label="From">{(p) => <Input {...p} type="date" className="w-40" max={r.to || undefined} value={r.from} onChange={(e) => setR({ ...r, from: e.target.value })} />}</Field><Field label="To">{(p) => <Input {...p} type="date" className="w-40" min={r.from || undefined} value={r.to} onChange={(e) => setR({ ...r, to: e.target.value })} />}</Field></div>
    {!data ? <Loading error={error} /> : !data.lines.length && !Number(data.opening) ? <Empty title="Nothing in this period" /> : <Table scroll head={['Date', 'Document', 'Invoiced', 'Paid', 'Balance']}>
      {Number(data.opening) !== 0 && <tr><Td colSpan={4}>Opening balance</Td><Td className="tabular-nums">{money(data.opening)}</Td></tr>}
      {data.lines.map((l) => <tr key={l.kind + l.number}><Td>{date(l.date)}</Td><Td>{words(l.kind)} {l.number}</Td><Td className="tabular-nums">{Number(l.debit) ? money(l.debit) : ''}</Td><Td className="tabular-nums">{Number(l.credit) ? money(l.credit) : ''}</Td><Td className="tabular-nums">{money(l.balance)}</Td></tr>)}
      <tr className="font-semibold"><Td colSpan={4}>Closing balance</Td><Td className="tabular-nums">{money(data.closing, true)}</Td></tr></Table>}
  </Card>;
}
