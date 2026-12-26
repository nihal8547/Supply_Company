'use client';
import { Pencil, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import type { Named } from '@/lib/types';
import { useMe } from '../me';
import { History, type Event } from '../paper';
import { FormPage, Records } from '../records';
import { dateOnly, plain } from '../stock/parts';
import { Button, Checkbox, Confirm, Dialog, ErrorNote, Fact, Field, FormFoot, Input, linkButton, Loading, Menu, NextStep, RecordHeader, Select, Status, Table, Tabs, Td, Textarea, useAction, useLoad, words } from '../ui';

type Tab = 'vehicles' | 'drivers' | 'vehicle-expenses';
const Heads = ({ on }: { on: Tab }) => { const router = useRouter(); return <Tabs value={on} onChange={(k) => router.push(`/${k}`)} tabs={[['vehicles', 'Vehicles'], ['drivers', 'Drivers'], ['vehicle-expenses', 'Costs']]} />; };
/** A date that has passed is red, one within a month is amber. */
export function Until({ value }: { value: string | null }) {
  const { date, today } = useMe();
  if (!value) return null;
  const days = Math.round((+new Date(value.slice(0, 10)) - +new Date(today)) / 86_400_000);
  return <span className={days < 0 ? 'text-red-700' : days <= 30 ? 'text-amber-700' : undefined}>{date(value)}{days < 0 && ' (expired)'}</span>;
}
const active = (on: boolean) => <Status value={on ? 'active' : 'inactive'} />;
const SHOW = { name: 'active', options: [['true', 'Active'], ['false', 'Inactive']] as [string, string][] };

/* Vehicles */
const KINDS: [string, string][] = [['van', 'Van'], ['truck', 'Truck'], ['pickup', 'Pickup'], ['car', 'Car'], ['bike', 'Motorbike'], ['other', 'Other']];
interface Row { id: string; name: string; registration: string; kind: string; is_active: boolean; sells: boolean; salesman: string | null; next_expiry: string | null; next_expiry_kind: string | null }
interface Paperwork { id: string; kind: string; reference: string | null; expires_on: string }
interface Full extends Row { capacity_kg: string | null; salesman_id: string | null; branch_id: string | null; warehouse_id: string | null; documents: Paperwork[]; costs: { kind: string; total: string }[]; history: Event[] }
interface Options { users: Named[]; branches: Named[]; paid_from: (Named & { kind: string })[]; vehicles: (Named & { registration: string })[] }
export function VehiclesPage() {
  return <Records<Row> module="vehicles" path="/vehicles" title="Vehicles" one="vehicle" name={(r) => r.name} exportable={false} top={<Heads on="vehicles" />}
    bulk={[{ label: 'Delete', need: 'vehicles:delete', danger: true, fits: () => true, run: (r) => api('DELETE', `/vehicles/${r.id}`) }]}
    columns={[{ head: 'Name', sort: 'name', cell: (r) => r.name }, { head: 'Registration', sort: 'registration', cell: (r) => r.registration }, { head: 'Type', sort: 'kind', cell: (r) => KINDS.find(([k]) => k === r.kind)?.[1] }, { head: 'Salesperson', sort: 'salesman', cell: (r) => r.salesman }, { head: 'Sells from the van', cell: (r) => (r.sells ? 'Yes' : 'No') }, { head: 'Next expiry', cell: (r) => r.next_expiry && <><Until value={r.next_expiry} /> <span className="text-muted">{words(r.next_expiry_kind!)}</span></> }, { head: 'Status', cell: (r) => active(r.is_active) }]}
    line={(r) => ({ title: r.name, sub: [r.registration, r.salesman].filter(Boolean).join(' · '), subEnd: active(r.is_active) })}
    filter={SHOW} filters={[{ name: 'kind', label: 'Type', options: KINDS }, { name: 'sells', label: 'Sells from the van', options: [['true', 'Yes'], ['false', 'No']] }]}
    detail={(id, changed) => <Vehicle id={id} changed={changed} />} form={(id) => <VehicleLoad key={id} id={id} />} empty="Add the vans and trucks of your company, with the dates their papers expire." />;
}
function Vehicle({ id, changed }: { id: string; changed: () => void }) {
  const { t, can, money } = useMe();
  const router = useRouter();
  const url = `/vehicles/${id}`;
  const { data: v, error, reload } = useLoad<Full>(url);
  const [ask, setAsk] = useState(false);
  const [doc, setDoc] = useState<Partial<Paperwork> | null>(null);
  const [gone, setGone] = useState<Paperwork | null>(null);
  if (!v) return <Loading error={error} />;
  const edit = can('vehicles:edit');
  const refresh = async () => { await reload(); changed(); };
  return <>
    <RecordHeader title={v.name} sub={v.registration} onClose={() => router.push('/vehicles')}>
      {edit && <Link href={`${url}/edit`} className={linkButton}><Pencil size={14} />{t('Edit')}</Link>}
      {can('vehicles:create') && <Link href={`/vehicle-expenses/new?vehicle=${id}`} className={linkButton}><Plus size={14} />Add a cost</Link>}
      {can('vehicles:delete') && <Menu label="More"><button className="text-red-700" onClick={() => setAsk(true)}>{t('Delete')}</button></Menu>}
    </RecordHeader>
    <dl className="grid grid-cols-2 gap-x-8 gap-y-5 px-5 py-6 lg:grid-cols-3">
      <Fact label={t('Status')}>{active(v.is_active)}</Fact><Fact label="Type">{KINDS.find(([k]) => k === v.kind)?.[1]}</Fact><Fact label="Can carry">{v.capacity_kg && `${Number(v.capacity_kg)} kg`}</Fact><Fact label="Salesperson">{v.salesman}</Fact>
      <Fact label="Sells from the van">{v.sells ? 'Yes, with its own stock and cash' : 'No'}</Fact>{v.sells && can('stock:view') && <Fact label="Stock"><Link className="text-brand hover:underline" href={`/stock?warehouse_id=${v.warehouse_id}~${encodeURIComponent(v.name)}`}>What is in this van</Link></Fact>}
    </dl>
    <section className="border-t border-line py-5"><div className="flex items-center px-5 pb-3"><h2 className="me-auto font-semibold">Papers</h2>{edit && <Button onClick={() => setDoc({ kind: 'registration' })}><Plus size={14} />Add</Button>}</div>
      {v.documents.length ? <Table head={['Paper', 'Number', 'Valid until', '']}>{v.documents.map((d) => <tr key={d.id}><Td>{words(d.kind)}</Td><Td>{d.reference}</Td><Td><Until value={d.expires_on} /></Td><Td className="text-end">{edit && <><Button variant="quiet" onClick={() => setDoc(d)}>{t('Edit')}</Button><Button variant="quiet" onClick={() => setGone(d)}>{t('Delete')}</Button></>}</Td></tr>)}</Table> : <p className="px-5 text-muted">Add the registration and insurance. You are reminded a month before they expire.</p>}</section>
    {!!v.costs.length && <section className="border-t border-line px-5 py-5"><h2 className="font-semibold">Costs in the last 12 months</h2><dl className="mt-3 max-w-sm space-y-2">{v.costs.map((c) => <div key={c.kind} className="flex justify-between"><dt>{words(c.kind)}</dt><dd className="tabular-nums">{money(c.total)}</dd></div>)}</dl><Link href={`/vehicle-expenses?vehicle_id=${id}~${encodeURIComponent(v.name)}`} className="mt-3 inline-block text-brand hover:underline">See every cost</Link></section>}
    <div className="border-t border-line pb-10"><History events={v.history} /></div>
    {doc && <PaperDialog url={url} doc={doc} onClose={() => setDoc(null)} onDone={refresh} />}
    {gone && <Confirm t={t} danger title={`Delete this ${gone.kind}?`} action={t('Delete')} onClose={() => setGone(null)} onConfirm={async () => { await api('DELETE', `${url}/documents/${gone.id}`); await refresh(); }}>It is taken off {v.name}.</Confirm>}
    {ask && <Confirm t={t} danger title={`Delete ${v.name}?`} action={t('Delete')} onClose={() => setAsk(false)} onConfirm={async () => { await api('DELETE', url); changed(); router.push('/vehicles'); }}>A vehicle with trips, sales or costs cannot be deleted. Make it inactive instead.</Confirm>}
  </>;
}
function PaperDialog({ url, doc, onClose, onDone }: { url: string; doc: Partial<Paperwork>; onClose: () => void; onDone: () => Promise<void> }) {
  const { t } = useMe();
  const [v, setV] = useState({ kind: doc.kind!, reference: doc.reference ?? '', expires_on: dateOnly(doc.expires_on) });
  const { run, busy, error, fields } = useAction();
  return <Dialog title={doc.id ? 'Edit paper' : 'Add a paper'} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api(doc.id ? 'PATCH' : 'POST', `${url}/documents${doc.id ? `/${doc.id}` : ''}`, v); await onDone(); onClose(); }); }}>
    <Field label="Paper">{(p) => <Select {...p} value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>{['registration', 'insurance', 'permit', 'other'].map((k) => <option key={k} value={k}>{words(k)}</option>)}</Select>}</Field>
    <Field label="Number" error={fields.reference}>{(p) => <Input {...p} maxLength={100} value={v.reference} onChange={(e) => setV({ ...v, reference: e.target.value })} />}</Field>
    <Field label="Valid until" required error={fields.expires_on}>{(p) => <Input {...p} required type="date" value={v.expires_on} onChange={(e) => setV({ ...v, expires_on: e.target.value })} />}</Field>
    <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div>
  </form></Dialog>;
}
function VehicleLoad({ id }: { id: string | null }) {
  const { data, error } = useLoad<Full>(id ? `/vehicles/${id}` : null);
  const { data: options, error: failed } = useLoad<Options>('/vehicles/options');
  return (id && !data) || !options ? <Loading error={error ?? failed} /> : <VehicleForm d={data} options={options} />;
}
function VehicleForm({ d, options }: { d: Full | null; options: Options }) {
  const { t } = useMe();
  const router = useRouter();
  const [v, setV] = useState({ name: d?.name ?? '', registration: d?.registration ?? '', kind: d?.kind ?? 'van', capacity_kg: plain(d?.capacity_kg), sells: d?.sells ?? false, salesman_id: d?.salesman_id ?? '', branch_id: d?.branch_id ?? '', is_active: d?.is_active ?? true });
  const { run, busy, error, fields } = useAction();
  const text = (k: 'name' | 'registration' | 'capacity_kg', label: string, required = false, more = {}) => <Field label={label} required={required} error={fields[k]}>{(p) => <Input {...p} required={required} maxLength={80} {...more} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />}</Field>;
  return <FormPage title={d ? `Edit ${d.name}` : 'New vehicle'} back={d ? `/vehicles/${d.id}` : '/vehicles'}>
    <form className="space-y-7" onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await api<{ id: string }>(d ? 'PATCH' : 'POST', d ? `/vehicles/${d.id}` : '/vehicles', { ...v, capacity_kg: v.capacity_kg || null, salesman_id: v.salesman_id || null, branch_id: v.branch_id || null }); router.push(`/vehicles/${r.id}`); }); }}>
      <div className="grid max-w-5xl gap-x-10 gap-y-4 lg:grid-cols-2">
        {text('name', 'Name', true, { placeholder: 'Van 1', autoFocus: true })}{text('registration', 'Registration', true)}
        <Field label="Type">{(p) => <Select {...p} value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>}</Field>{text('capacity_kg', 'Can carry (kg)', false, { inputMode: 'decimal' })}
        <Field label="Salesperson" required={v.sells} error={fields.salesman_id}>{(p) => <Select {...p} required={v.sells} value={v.salesman_id} onChange={(e) => setV({ ...v, salesman_id: e.target.value })}><option value="">None</option>{options.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select>}</Field>
        {v.sells && options.branches.length > 1 && <Field label="Branch">{(p) => <Select {...p} value={v.branch_id} onChange={(e) => setV({ ...v, branch_id: e.target.value })}><option value="">All branches</option>{options.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}</Field>}
      </div>
      <div className="space-y-3"><Checkbox label="This van sells to customers" hint="It gets its own stock and its own cash, counted at every settlement." checked={v.sells} onChange={(e) => setV({ ...v, sells: e.target.checked })} />{d && <Checkbox label="Active" checked={v.is_active} onChange={(e) => setV({ ...v, is_active: e.target.checked })} />}</div>
      <ErrorNote error={error} /><FormFoot><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button><Button onClick={() => router.back()}>{t('Cancel')}</Button></FormFoot>
    </form>
  </FormPage>;
}

/* Drivers */
interface Driver { id: string; name: string; phone: string | null; user_id: string | null; login?: string | null; licence_number: string | null; licence_expires_on: string | null; is_active: boolean; tracking_consent_at: string | null; history: Event[] }
export function DriversPage() {
  return <Records<Driver> module="vehicles" path="/drivers" title="Drivers" one="driver" name={(r) => r.name} exportable={false} top={<Heads on="drivers" />}
    bulk={[{ label: 'Delete', need: 'vehicles:delete', danger: true, fits: () => true, run: (r) => api('DELETE', `/drivers/${r.id}`) }]}
    columns={[{ head: 'Name', sort: 'name', cell: (r) => r.name }, { head: 'Phone', sort: 'phone', cell: (r) => r.phone }, { head: 'Licence', sort: 'licence_number', cell: (r) => r.licence_number }, { head: 'Licence valid until', sort: 'licence_expires_on', cell: (r) => <Until value={r.licence_expires_on} /> }, { head: 'Login', cell: (r) => r.login }, { head: 'Status', cell: (r) => active(r.is_active) }]}
    line={(r) => ({ title: r.name, sub: r.phone, subEnd: active(r.is_active) })} filter={SHOW}
    detail={(id, changed) => <DriverDetail id={id} changed={changed} />} form={(id) => <DriverLoad key={id} id={id} />} empty="Add the people who drive. Link a login so that they see their trips on their phone." />;
}
function DriverDetail({ id, changed }: { id: string; changed: () => void }) {
  const { t, can, date } = useMe();
  const router = useRouter();
  const { data: d, error } = useLoad<Driver>(`/drivers/${id}`);
  const [ask, setAsk] = useState(false);
  if (!d) return <Loading error={error} />;
  return <>
    <RecordHeader title={d.name} sub="Driver" onClose={() => router.push('/drivers')}>{can('vehicles:edit') && <Link href={`/drivers/${id}/edit`} className={linkButton}><Pencil size={14} />{t('Edit')}</Link>}{can('vehicles:delete') && <Menu label="More"><button className="text-red-700" onClick={() => setAsk(true)}>{t('Delete')}</button></Menu>}</RecordHeader>
    <dl className="grid grid-cols-2 gap-x-8 gap-y-5 px-5 py-6 lg:grid-cols-3"><Fact label={t('Status')}>{active(d.is_active)}</Fact><Fact label="Phone">{d.phone && <a className="text-brand hover:underline" href={`tel:${d.phone}`}>{d.phone}</a>}</Fact><Fact label="Licence">{d.licence_number}</Fact><Fact label="Licence valid until">{d.licence_expires_on && <Until value={d.licence_expires_on} />}</Fact><Fact label="Location during trips">{!d.user_id ? 'Link a login first' : d.tracking_consent_at ? `Agreed on ${date(d.tracking_consent_at)}` : 'The driver has not agreed yet'}</Fact></dl>
    {can('trips:view') && <p className="px-5 pb-5"><Link className="text-brand hover:underline" href={`/trips?driver_id=${id}~${encodeURIComponent(d.name)}`}>Trips of {d.name}</Link></p>}
    <div className="border-t border-line pb-10"><History events={d.history} /></div>
    {ask && <Confirm t={t} danger title={`Delete ${d.name}?`} action={t('Delete')} onClose={() => setAsk(false)} onConfirm={async () => { await api('DELETE', `/drivers/${id}`); changed(); router.push('/drivers'); }}>A driver with trips cannot be deleted. Make the driver inactive instead.</Confirm>}
  </>;
}
function DriverLoad({ id }: { id: string | null }) {
  const { data, error } = useLoad<Driver>(id ? `/drivers/${id}` : null);
  const { data: options, error: failed } = useLoad<Options>('/vehicles/options');
  return (id && !data) || !options ? <Loading error={error ?? failed} /> : <DriverForm d={data} users={options.users} />;
}
function DriverForm({ d, users }: { d: Driver | null; users: Named[] }) {
  const { t } = useMe();
  const router = useRouter();
  const [v, setV] = useState({ name: d?.name ?? '', phone: d?.phone ?? '', user_id: d?.user_id ?? '', licence_number: d?.licence_number ?? '', licence_expires_on: dateOnly(d?.licence_expires_on), is_active: d?.is_active ?? true });
  const { run, busy, error, fields } = useAction();
  const text = (k: 'name' | 'phone' | 'licence_number' | 'licence_expires_on', label: string, more: { required?: boolean; type?: string } = {}) => <Field label={label} required={more.required} error={fields[k]}>{(p) => <Input {...p} maxLength={120} {...more} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />}</Field>;
  return <FormPage title={d ? `Edit ${d.name}` : 'New driver'} back={d ? `/drivers/${d.id}` : '/drivers'}><form className="space-y-7" onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await api<{ id: string }>(d ? 'PATCH' : 'POST', d ? `/drivers/${d.id}` : '/drivers', { ...v, user_id: v.user_id || null, licence_expires_on: v.licence_expires_on || null }); router.push(`/drivers/${r.id}`); }); }}>
    <div className="grid max-w-5xl gap-x-10 gap-y-4 lg:grid-cols-2">{text('name', 'Name', { required: true })}{text('phone', 'Phone', { type: 'tel' })}{text('licence_number', 'Licence number')}{text('licence_expires_on', 'Licence valid until', { type: 'date' })}
      <Field label="Login" error={fields.user_id} hint="Make one with the Driver role in Users & Roles. The driver then sees their trips on the phone.">{(p) => <Select {...p} value={v.user_id} onChange={(e) => setV({ ...v, user_id: e.target.value })}><option value="">None</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select>}</Field></div>
    {d && <Checkbox label="Active" checked={v.is_active} onChange={(e) => setV({ ...v, is_active: e.target.checked })} />}
    <ErrorNote error={error} /><FormFoot><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button><Button onClick={() => router.back()}>{t('Cancel')}</Button></FormFoot>
  </form></FormPage>;
}

/* Fuel, service and fines */
export const COSTS: [string, string][] = [['fuel', 'Fuel'], ['service', 'Service'], ['fine', 'Fine'], ['other', 'Other']];
interface Cost { id: string; vehicle_id: string; vehicle: string; registration: string; kind: string; amount: string; tax_amount: string; odometer_km: number | null; litres: string | null; spent_on: string; notes: string | null; expense_id: string | null; expense: string | null; bank_account_id: string | null; status?: string }
const costState = (r: Cost) => <Status value={r.expense_id ? 'posted' : 'waiting'}>{r.expense_id ? 'In the books' : 'To check'}</Status>;
export function VehicleCostsPage() {
  const { date, money } = useMe();
  const kind = (r: Cost) => COSTS.find(([k]) => k === r.kind)?.[1];
  return <Records<Cost> module="vehicles" path="/vehicle-expenses" title="Vehicle costs" one="cost" name={(r) => `${kind(r)}, ${r.vehicle}`} exportable={false} top={<Heads on="vehicle-expenses" />}
    bulk={[{ label: 'Delete', need: 'vehicles:delete', danger: true, fits: () => true, run: (r) => api('DELETE', `/vehicle-expenses/${r.id}`) }]}
    columns={[{ head: 'Vehicle', sort: 'vehicle', cell: (r) => r.vehicle }, { head: 'Date', sort: 'spent_on', cell: (r) => date(r.spent_on) }, { head: 'Type', sort: 'kind', cell: kind }, { head: 'Notes', cell: (r) => <span className="block max-w-60 truncate">{r.notes}</span> }, { head: 'Litres', sort: 'litres', end: true, cell: (r) => r.litres && Number(r.litres) }, { head: 'Odometer', sort: 'odometer_km', end: true, cell: (r) => r.odometer_km?.toLocaleString('en') }, { head: 'Amount', sort: 'amount', end: true, cell: (r) => money(r.amount) }, { head: 'Status', cell: costState }]}
    line={(r) => ({ title: `${kind(r)}, ${r.vehicle}`, end: money(r.amount), sub: date(r.spent_on), subEnd: costState(r) })}
    filter={{ name: 'status', options: [['waiting', 'To check'], ['posted', 'In the books']] }} filters={[{ name: 'vehicle_id', label: 'Vehicle', from: { path: '/vehicles/options', rows: (d: never) => (d as Options).vehicles } }, { name: 'kind', label: 'Type', options: COSTS }, { name: 'from', label: 'From date', date: true }, { name: 'to', label: 'To date', date: true }]}
    detail={(id, changed) => <CostDetail id={id} changed={changed} />} form={(id) => <CostLoad key={id} id={id} />} empty="Fuel, service and fines of each vehicle. Each one is also an expense in your accounts." />;
}
function CostDetail({ id, changed }: { id: string; changed: () => void }) {
  const { t, can, date, money } = useMe();
  const router = useRouter();
  const url = `/vehicle-expenses/${id}`;
  const { data: c, error } = useLoad<Cost>(url);
  const { data: options } = useLoad<Options>('/vehicles/options');
  const [ask, setAsk] = useState(false);
  if (!c) return <Loading error={error} />;
  const edit = <Link href={`${url}/edit`} className={linkButton}><Pencil size={14} />{c.expense_id ? t('Edit') : 'Check and accept'}</Link>;
  return <>
    <RecordHeader title={`${COSTS.find(([k]) => k === c.kind)?.[1]}, ${options?.vehicles.find((v) => v.id === c.vehicle_id)?.name ?? ''}`} sub="Vehicle cost" onClose={() => router.push('/vehicle-expenses')}>{can('vehicles:edit') && c.expense_id && edit}{can('vehicles:delete') && <Menu label="More"><button className="text-red-700" onClick={() => setAsk(true)}>{t('Delete')}</button></Menu>}</RecordHeader>
    {!c.expense_id && can('vehicles:edit') && <NextStep action={edit}>A driver entered this. Check it, say how it was paid, and it goes into the books.</NextStep>}
    <dl className="grid grid-cols-2 gap-x-8 gap-y-5 px-5 py-6 lg:grid-cols-3"><Fact label={t('Status')}>{costState(c)}</Fact><Fact label="Amount">{money(c.amount, true)}</Fact><Fact label="Of which tax">{Number(c.tax_amount) > 0 && money(c.tax_amount)}</Fact><Fact label="Date">{date(c.spent_on)}</Fact><Fact label="Litres">{c.litres && Number(c.litres)}</Fact><Fact label="Odometer">{c.odometer_km != null && `${c.odometer_km.toLocaleString('en')} km`}</Fact><Fact label="Paid from">{options?.paid_from.find((b) => b.id === c.bank_account_id)?.name}</Fact><Fact label="Expense">{c.expense && (can('expenses:view') ? <Link className="text-brand hover:underline" href={`/expenses/${c.expense_id}`}>{c.expense}</Link> : c.expense)}</Fact><Fact label="Notes">{c.notes}</Fact></dl>
    {ask && <Confirm t={t} danger title="Delete this cost?" action={t('Delete')} onClose={() => setAsk(false)} onConfirm={async () => { await api('DELETE', url); changed(); router.push('/vehicle-expenses'); }}>{c.expense_id ? 'Its entry in the accounts is reversed too.' : 'It was not in the accounts yet.'}</Confirm>}
  </>;
}
function CostLoad({ id }: { id: string | null }) {
  const { data, error } = useLoad<Cost>(id ? `/vehicle-expenses/${id}` : null);
  const { data: options, error: failed } = useLoad<Options>('/vehicles/options');
  return (id && !data) || !options ? <Loading error={error ?? failed} /> : <CostForm c={data} options={options} />;
}
function CostForm({ c, options }: { c: Cost | null; options: Options }) {
  const { t, today } = useMe();
  const router = useRouter();
  const asked = useSearchParams().get('vehicle') ?? '';
  const [v, setV] = useState({ vehicle_id: c?.vehicle_id ?? asked, kind: c?.kind ?? 'fuel', amount: plain(c?.amount), tax_amount: Number(c?.tax_amount) ? plain(c?.tax_amount) : '', bank_account_id: c?.bank_account_id ?? (options.paid_from.length === 1 ? options.paid_from[0]!.id : ''), spent_on: dateOnly(c?.spent_on) || today, litres: plain(c?.litres), odometer_km: plain(c?.odometer_km), notes: c?.notes ?? '' });
  const set = (x: Partial<typeof v>) => setV({ ...v, ...x });
  const { run, busy, error, fields } = useAction();
  return <FormPage title={c ? 'Edit cost' : 'New vehicle cost'} back={c ? `/vehicle-expenses/${c.id}` : '/vehicle-expenses'}><form className="space-y-7" onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await api<{ id: string }>(c ? 'PATCH' : 'POST', c ? `/vehicle-expenses/${c.id}` : '/vehicle-expenses', { ...v, tax_amount: v.tax_amount || '0', litres: v.kind === 'fuel' && v.litres ? v.litres : null, odometer_km: v.odometer_km ? Number(v.odometer_km) : null }); router.push(`/vehicle-expenses/${r.id}`); }); }}>
    <div className="grid max-w-5xl gap-x-10 gap-y-4 lg:grid-cols-2">
      <Field label="Vehicle" required error={fields.vehicle_id}>{(p) => <Select {...p} required value={v.vehicle_id} onChange={(e) => set({ vehicle_id: e.target.value })}><option value="">Choose</option>{options.vehicles.map((x) => <option key={x.id} value={x.id}>{x.name} · {x.registration}</option>)}</Select>}</Field>
      <Field label="Type">{(p) => <Select {...p} value={v.kind} onChange={(e) => set({ kind: e.target.value })}>{COSTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>}</Field>
      <Field label="Amount" required error={fields.amount}>{(p) => <Input {...p} required inputMode="decimal" value={v.amount} onChange={(e) => set({ amount: e.target.value })} />}</Field>
      <Field label="Of which tax" error={fields.tax_amount}>{(p) => <Input {...p} inputMode="decimal" value={v.tax_amount} onChange={(e) => set({ tax_amount: e.target.value })} />}</Field>
      <Field label="Paid from" required error={fields.bank_account_id}>{(p) => <Select {...p} required value={v.bank_account_id} onChange={(e) => set({ bank_account_id: e.target.value })}><option value="">Choose</option>{options.paid_from.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}</Field>
      <Field label="Date" required error={fields.spent_on}>{(p) => <Input {...p} required type="date" value={v.spent_on} onChange={(e) => set({ spent_on: e.target.value })} />}</Field>
      {v.kind === 'fuel' && <Field label="Litres" error={fields.litres}>{(p) => <Input {...p} inputMode="decimal" value={v.litres} onChange={(e) => set({ litres: e.target.value })} />}</Field>}
      <Field label="Odometer (km)" error={fields.odometer_km}>{(p) => <Input {...p} type="number" min={0} value={v.odometer_km} onChange={(e) => set({ odometer_km: e.target.value })} />}</Field>
    </div>
    <div className="stack max-w-xl"><Field label="Notes">{(p) => <Textarea {...p} maxLength={300} value={v.notes} onChange={(e) => set({ notes: e.target.value })} />}</Field></div>
    <ErrorNote error={error} /><FormFoot><Button type="submit" variant="primary" busy={busy}>{c && !c.expense_id ? 'Accept' : t('Save')}</Button><Button onClick={() => router.back()}>{t('Cancel')}</Button></FormFoot>
  </form></FormPage>;
}
