'use client';
import { ArrowDown, ArrowUp, Pencil } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import type { Named } from '@/lib/types';
import { useMe } from '../me';
import { History, type Event } from '../paper';
import { Picker } from '../picker';
import { FormPage, Records } from '../records';
import { Button, Checkbox, Confirm, ErrorNote, Fact, Field, FormFoot, Input, linkButton, Loading, Menu, Pager, RecordHeader, Select, Status, Table, Tabs, Td, useAction, useLoad } from '../ui';
import { pill, VisitBadge } from './van-sales';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const days = (w: number[]) => (w.length === 7 ? 'Every day' : w.map((d) => DAYS[d]!.slice(0, 3)).join(', '));
interface Row { id: string; name: string; salesman: string | null; weekdays: number[]; is_active: boolean; stops: number; last_visit: string | null }
interface Full extends Omit<Row, 'stops'> { salesman_id: string | null; stops: { id: string; customer_id: string; customer: string; phone: string | null; address: string | null; last_visit: string | null; last_outcome: string | null }[]; history: Event[] }
interface Options { users: Named[] }
const state = (on: boolean) => <Status value={on ? 'active' : 'inactive'} />;
export function RoutesPage() {
  const { date } = useMe();
  return <Records<Row> module="routes" path="/routes" title="Routes" one="route" name={(r) => r.name} exportable={false}
    bulk={[{ label: 'Delete', need: 'routes:delete', danger: true, fits: () => true, run: (r) => api('DELETE', `/routes/${r.id}`) }]}
    columns={[{ head: 'Name', sort: 'name', cell: (r) => r.name }, { head: 'Salesperson', sort: 'salesman', cell: (r) => r.salesman }, { head: 'Days', cell: (r) => days(r.weekdays) }, { head: 'Customers', sort: 'stops', end: true, cell: (r) => r.stops }, { head: 'Last visit', cell: (r) => r.last_visit && date(r.last_visit) }, { head: 'Status', cell: (r) => state(r.is_active) }]}
    line={(r) => ({ title: r.name, end: `${r.stops} customers`, sub: [r.salesman, days(r.weekdays)].filter(Boolean).join(' · '), subEnd: state(r.is_active) })}
    filter={{ name: 'active', options: [['true', 'Active'], ['false', 'Inactive']] }} filters={[{ name: 'salesman_id', label: 'Salesperson', from: { path: '/routes/options', rows: (d: never) => (d as Options).users } }, { name: 'weekday', label: 'Day', options: DAYS.map((d, i) => [String(i), d]) }]}
    detail={(id, changed) => <Detail id={id} changed={changed} />} form={(id) => <Load key={id} id={id} />} empty="The customers a salesperson visits, in order, on the days you choose. They appear first when selling from the van." />;
}
function Detail({ id, changed }: { id: string; changed: () => void }) {
  const { t, can, date } = useMe();
  const router = useRouter();
  const { data: d, error } = useLoad<Full>(`/routes/${id}`);
  const [tab, setTab] = useState<'customers' | 'visits'>('customers');
  const [page, setPage] = useState(1);
  const { data: visits } = useLoad<{ total: number; rows: { id: string; visited_at: string; customer: string; outcome: string; notes: string | null; by: string | null }[] }>(tab === 'visits' ? `/routes/${id}/visits?page=${page}` : null);
  const [ask, setAsk] = useState(false);
  if (!d) return <Loading error={error} />;
  return <>
    <RecordHeader title={d.name} sub="Route" onClose={() => router.push('/routes')}>{can('routes:edit') && <Link href={`/routes/${id}/edit`} className={linkButton}><Pencil size={14} />{t('Edit')}</Link>}{can('trips:create') && <Link href={`/trips/new?route=${id}`} className={linkButton}>Plan a trip</Link>}{can('routes:delete') && <Menu label="More"><button className="text-red-700" onClick={() => setAsk(true)}>{t('Delete')}</button></Menu>}</RecordHeader>
    <dl className="grid grid-cols-2 gap-x-8 gap-y-5 px-5 py-6 lg:grid-cols-3"><Fact label="Salesperson">{d.salesman}</Fact><Fact label="Days">{days(d.weekdays)}</Fact><Fact label={t('Status')}>{state(d.is_active)}</Fact></dl>
    <Tabs value={tab} onChange={setTab} tabs={[['customers', `Customers (${d.stops.length})`], ['visits', 'Visits']]} />
    {tab === 'customers' ? (d.stops.length ? <Table head={['Customer', 'Phone', 'Address', 'Last visit']}>{d.stops.map((s, i) => <tr key={s.id}><Td><span className="me-2 text-muted tabular-nums">{i + 1}.</span><Link className="text-brand hover:underline" href={`/customers/${s.customer_id}`}>{s.customer}</Link></Td><Td>{s.phone}</Td><Td>{s.address}</Td><Td>{s.last_visit && <>{date(s.last_visit)} <VisitBadge value={s.last_outcome!} /></>}</Td></tr>)}</Table> : <p className="p-5 text-muted">No customers yet.</p>)
      : !visits ? <Loading /> : visits.rows.length ? <><Table head={['Customer', 'When', 'What happened', 'By', 'Notes']}>{visits.rows.map((v) => <tr key={v.id}><Td>{v.customer}</Td><Td>{date(v.visited_at, true)}</Td><Td><VisitBadge value={v.outcome} /></Td><Td>{v.by}</Td><Td>{v.notes}</Td></tr>)}</Table><Pager t={t} page={page} size={25} total={visits.total} onPage={setPage} /></> : <p className="p-5 text-muted">Nobody was visited yet.</p>}
    <div className="border-t border-line pb-10"><History events={d.history} /></div>
    {ask && <Confirm t={t} danger title={`Delete ${d.name}?`} action={t('Delete')} onClose={() => setAsk(false)} onConfirm={async () => { await api('DELETE', `/routes/${id}`); changed(); router.push('/routes'); }}>The customers stay. Only the route is deleted.</Confirm>}
  </>;
}
function Load({ id }: { id: string | null }) {
  const { data, error } = useLoad<Full>(id ? `/routes/${id}` : null);
  const { data: options, error: failed } = useLoad<Options>('/routes/options');
  return (id && !data) || !options ? <Loading error={error ?? failed} /> : <Form d={data} users={options.users} />;
}
function Form({ d, users }: { d: Full | null; users: Named[] }) {
  const { t } = useMe();
  const router = useRouter();
  const [v, setV] = useState({ name: d?.name ?? '', salesman_id: d?.salesman_id ?? '', weekdays: d?.weekdays ?? [], is_active: d?.is_active ?? true });
  const [stops, setStops] = useState<Named[]>(() => d?.stops.map((s) => ({ id: s.customer_id, name: s.customer })) ?? []);
  const { run, busy, error, fields } = useAction();
  return <FormPage title={d ? `Edit ${d.name}` : 'New route'} back={d ? `/routes/${d.id}` : '/routes'}><form className="space-y-7" onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await api<{ id: string }>(d ? 'PATCH' : 'POST', d ? `/routes/${d.id}` : '/routes', { ...v, salesman_id: v.salesman_id || null, customers: stops.map((s) => s.id) }); router.push(`/routes/${r.id}`); }); }}>
    <div className="grid max-w-5xl gap-x-10 gap-y-4 lg:grid-cols-2"><Field label="Name" required error={fields.name}>{(p) => <Input {...p} required autoFocus maxLength={100} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}</Field><Field label="Salesperson" error={fields.salesman_id}>{(p) => <Select {...p} value={v.salesman_id} onChange={(e) => setV({ ...v, salesman_id: e.target.value })}><option value="">None</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select>}</Field></div>
    <fieldset><legend className="mb-2">Days</legend><div className="flex flex-wrap gap-2">{DAYS.map((n, i) => { const on = v.weekdays.includes(i); return <button key={n} type="button" aria-pressed={on} className={pill(on)} onClick={() => setV({ ...v, weekdays: on ? v.weekdays.filter((x) => x !== i) : [...v.weekdays, i].sort() })}>{n}</button>; })}</div></fieldset>
    <section className="max-w-xl"><h2 className="mb-2 font-semibold">Customers, in the order of the visit</h2><OrderList rows={stops} set={setStops} /><div className="mt-3"><Picker<Named & { address?: string }> aria-label="Add a customer" path="/customers?active=true" value={null} placeholder="Add a customer" onChange={(c) => { if (c && !stops.some((s) => s.id === c.id)) setStops([...stops, { id: c.id, name: c.name }]); }} /></div></section>
    {d && <Checkbox label="Active" checked={v.is_active} onChange={(e) => setV({ ...v, is_active: e.target.checked })} />}
    <ErrorNote error={error} /><FormFoot><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button><Button onClick={() => router.back()}>{t('Cancel')}</Button></FormFoot>
  </form></FormPage>;
}
/** A numbered list whose rows move up and down. */
export function OrderList<T extends { id: string; name: string; note?: string | null; fixed?: boolean }>({ rows, set }: { rows: T[]; set: (r: T[]) => void }) {
  const move = (i: number, by: number) => { const n = [...rows]; const [x] = n.splice(i, 1); n.splice(i + by, 0, x!); set(n); };
  if (!rows.length) return <p className="rounded-md border border-dashed border-control px-4 py-5 text-center text-muted">Nobody yet</p>;
  return <ol className="divide-y divide-line rounded-md border border-line">{rows.map((r, i) => <li key={r.id} className="flex items-center gap-2 px-3 py-2"><span className="w-6 text-muted tabular-nums">{i + 1}</span><span className="me-auto min-w-0"><span className="block truncate">{r.name}</span>{r.note && <span className="block truncate text-xs text-muted">{r.note}</span>}</span>
    <Button variant="quiet" aria-label={`Move ${r.name} up`} disabled={!i} onClick={() => move(i, -1)}><ArrowUp size={15} /></Button><Button variant="quiet" aria-label={`Move ${r.name} down`} disabled={i === rows.length - 1} onClick={() => move(i, 1)}><ArrowDown size={15} /></Button>{!r.fixed && <Button variant="quiet" onClick={() => set(rows.filter((x) => x !== r))}>Remove</Button>}</li>)}</ol>;
}
