'use client';
import { Pencil } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import type { Named } from '@/lib/types';
import { useMe } from '../me';
import { History, type Event } from '../paper';
import { Picker } from '../picker';
import { FormPage, Records } from '../records';
import { dateOnly } from '../stock/parts';
import { Button, Confirm, ErrorNote, Fact, Field, FormFoot, Input, linkButton, Loading, Menu, primaryLink, RecordHeader, Select, Status, Table, Td, Textarea, useAction, useLoad } from '../ui';
import { DriverPage } from './driver';
import { OrderList } from './routes';

export interface Stop { id: string; position: number; customer_id: string; customer: string; phone: string | null; address: string | null; latitude: string | null; longitude: string | null; delivery_note_id: string | null; delivery_note: string | null; delivery_status: string | null; item_count: number; status: 'pending' | 'arrived' | 'done' | 'failed'; notes: string | null; arrived_at: string | null; done_at: string | null }
export interface Trip { id: string; number: string; status: string; trip_date: string; vehicle_id: string; vehicle: string; registration: string; driver_id: string; driver: string; driver_phone: string | null; route_id: string | null; route: string | null; notes: string | null; started_at: string | null; ended_at: string | null; is_mine: boolean; stops: Stop[]; history: Event[] }
interface Row { id: string; number: string; status: string; trip_date: string; vehicle: string; driver: string; route: string | null; stops: number; done: number; failed: number }
interface Options { vehicles: (Named & { registration: string })[]; drivers: Named[]; routes: Named[] }
export const tripState = (s: string) => <Status value={s === 'completed' ? 'done' : s === 'planned' ? 'new' : s}>{s === 'in_progress' ? 'On the road' : s === 'completed' ? 'Finished' : undefined}</Status>;
const STOP = { pending: ['new', 'To do'], arrived: ['in_progress', 'Arrived'], done: ['done', 'Done'], failed: ['rejected', 'Not delivered'] } as const;
export const stopState = (s: Stop['status']) => <Status value={STOP[s][0]}>{STOP[s][1]}</Status>;
const pick = (k: 'vehicles' | 'drivers') => ({ path: '/trips/options', rows: (d: never) => (d as Options)[k] });

export function TripsPage() {
  const { date } = useMe();
  return <Records<Row> module="trips" path="/trips" title="Trips" one="trip" name={(r) => r.number} exportable={false} top={<Mine />} extra={{ mine: <DriverPage /> }}
    bulk={[{ label: 'Delete', need: 'trips:delete', danger: true, fits: (r) => ['planned', 'cancelled'].includes(r.status), run: (r) => api('DELETE', `/trips/${r.id}`) }]}
    columns={[{ head: 'Number', sort: 'number', cell: (r) => r.number }, { head: 'Date', sort: 'trip_date', cell: (r) => date(r.trip_date) }, { head: 'Driver', sort: 'driver', cell: (r) => r.driver }, { head: 'Vehicle', sort: 'vehicle', cell: (r) => r.vehicle }, { head: 'Route', cell: (r) => r.route }, { head: 'Stops', end: true, cell: (r) => `${r.done} of ${r.stops} done${r.failed ? `, ${r.failed} not` : ''}` }, { head: 'Status', sort: 'status', cell: (r) => tripState(r.status) }]}
    line={(r) => ({ title: r.driver, end: `${r.done}/${r.stops}`, sub: `${r.number} · ${date(r.trip_date)} · ${r.vehicle}`, subEnd: tripState(r.status) })}
    filter={{ name: 'status', options: [['planned', 'Planned'], ['in_progress', 'On the road'], ['completed', 'Finished'], ['cancelled', 'Cancelled']] }}
    filters={[{ name: 'driver_id', label: 'Driver', from: pick('drivers') }, { name: 'vehicle_id', label: 'Vehicle', from: pick('vehicles') }, { name: 'from', label: 'From date', date: true }, { name: 'to', label: 'To date', date: true }]}
    detail={(id, changed) => <Detail id={id} changed={changed} />} form={(id) => <Load key={id} id={id} />} empty="Plan which driver brings which deliveries, and in what order. The driver sees the trip on the phone." />;
}
function Mine() {
  const { data } = useLoad<{ driver: Named | null; trips: Trip[] }>('/trips/mine');
  if (!data?.driver) return null;
  const n = data.trips.filter((x) => ['planned', 'in_progress'].includes(x.status)).length;
  return <div className="mx-5 mb-4 flex items-center gap-3 rounded-md border border-line bg-side px-4 py-3"><p className="me-auto font-medium">{n ? `You have ${n} ${n === 1 ? 'trip' : 'trips'} to drive` : 'No trip for you today'}</p>{n > 0 && <Link className={primaryLink} href="/trips/mine">Open my trips</Link>}</div>;
}
function Detail({ id, changed }: { id: string; changed: () => void }) {
  const { t, can, date } = useMe();
  const router = useRouter();
  const url = `/trips/${id}`;
  const { data: d, error, reload } = useLoad<Trip>(url);
  const [ask, setAsk] = useState<'delete' | 'cancel' | 'finish' | null>(null);
  const { run, busy, error: failed } = useAction();
  if (!d) return <Loading error={error} />;
  const refresh = async () => { await reload(); changed(); };
  const open = ['planned', 'in_progress'].includes(d.status);
  const left = d.stops.filter((s) => ['pending', 'arrived'].includes(s.status)).length;
  return <>
    <RecordHeader title={d.number} sub="Trip" onClose={() => router.push('/trips')}>
      {open && can('trips:create') && <Link href={`${url}/edit`} className={linkButton}><Pencil size={14} />{t('Edit')}</Link>}
      {can('live_tracking:view') && d.started_at && <Link href={`/live-tracking/${id}`} className={linkButton}>See on the map</Link>}
      {d.is_mine && open && <Link href="/trips/mine" className={linkButton}>Drive this trip</Link>}
      {(can('trips:create') || can('trips:delete') || can('trips:edit')) && d.status !== 'completed' && <Menu label="More">{[
        d.status === 'planned' && can('trips:edit') && <button key="s" onClick={() => run(async () => { await api('POST', `${url}/start`); await refresh(); })}>Start for the driver</button>,
        d.status === 'in_progress' && can('trips:edit') && <button key="f" onClick={() => setAsk('finish')}>End this trip</button>,
        d.status === 'planned' && can('trips:create') && <button key="c" onClick={() => setAsk('cancel')}>Cancel this trip</button>,
        ['planned', 'cancelled'].includes(d.status) && can('trips:delete') && <button key="d" className="text-red-700" onClick={() => setAsk('delete')}>{t('Delete')}</button>,
      ].filter(Boolean)}</Menu>}
    </RecordHeader>
    {(failed || busy) && failed && <div className="px-5 pt-4"><ErrorNote error={failed} /></div>}
    <dl className="grid grid-cols-2 gap-x-8 gap-y-5 px-5 py-6 lg:grid-cols-3"><Fact label={t('Status')}>{tripState(d.status)}</Fact><Fact label="Date">{date(d.trip_date)}</Fact><Fact label="Driver">{d.driver}{d.driver_phone && <> · <a className="text-brand hover:underline" href={`tel:${d.driver_phone}`}>{d.driver_phone}</a></>}</Fact><Fact label="Vehicle">{d.vehicle} · {d.registration}</Fact><Fact label="Route">{d.route}</Fact><Fact label="Started">{d.started_at && date(d.started_at, true)}</Fact><Fact label="Ended">{d.ended_at && date(d.ended_at, true)}</Fact><Fact label="Notes">{d.notes}</Fact></dl>
    <Table head={['Customer', 'Delivery note', 'Address', 'Arrived', 'Finished', 'Status']}>{d.stops.map((s) => <tr key={s.id}><Td><span className="me-2 text-muted tabular-nums">{s.position}.</span>{s.customer}</Td><Td>{s.delivery_note && (can('delivery_notes:view') ? <Link className="text-brand hover:underline" href={`/delivery-notes/${s.delivery_note_id}`}>{s.delivery_note}</Link> : s.delivery_note)}</Td><Td>{s.address}</Td><Td>{s.arrived_at && date(s.arrived_at, true)}</Td><Td>{s.done_at && date(s.done_at, true)}</Td><Td>{stopState(s.status)}{s.notes && <p className="text-xs text-muted">{s.notes}</p>}</Td></tr>)}</Table>
    <div className="pb-10"><History events={d.history} /></div>
    {ask === 'finish' && <Confirm t={t} title={`End ${d.number}?`} action="End trip" onClose={() => setAsk(null)} onConfirm={async () => { await api('POST', `${url}/finish`, { leave: true }); await refresh(); }}>{left ? `${left} ${left === 1 ? 'stop is' : 'stops are'} not finished. They are marked as not visited, and their deliveries can go on another trip.` : 'Every stop is finished.'}</Confirm>}
    {ask === 'cancel' && <Confirm t={t} danger title={`Cancel ${d.number}?`} action="Cancel trip" onClose={() => setAsk(null)} onConfirm={async () => { await api('POST', `${url}/cancel`); await refresh(); }}>Its deliveries can go on another trip.</Confirm>}
    {ask === 'delete' && <Confirm t={t} danger title={`Delete ${d.number}?`} action={t('Delete')} onClose={() => setAsk(null)} onConfirm={async () => { await api('DELETE', url); changed(); router.push('/trips'); }}>The delivery notes stay.</Confirm>}
  </>;
}

interface Place extends Named { /** The stop it was before, if any. */ stop?: string; customer_id: string; delivery_note_id: string | null; note: string | null; fixed?: boolean; notes: string | null }
interface Candidates { notes: { id: string; number: string; doc_date: string; customer_id: string; customer: string; address: string | null }[]; customers: { customer_id: string; customer: string; address: string | null }[] }
function Load({ id }: { id: string | null }) {
  const { data, error } = useLoad<Trip>(id ? `/trips/${id}` : null);
  const { data: options, error: failed } = useLoad<Options>('/trips/options');
  return (id && !data) || !options ? <Loading error={error ?? failed} /> : <Form d={data} options={options} />;
}
let keys = 0;
function Form({ d, options }: { d: Trip | null; options: Options }) {
  const { t, today, date } = useMe();
  const router = useRouter();
  const asked = useSearchParams().get('route') ?? '';
  const [v, setV] = useState({ trip_date: dateOnly(d?.trip_date) || today, vehicle_id: d?.vehicle_id ?? (options.vehicles.length === 1 ? options.vehicles[0]!.id : ''), driver_id: d?.driver_id ?? (options.drivers.length === 1 ? options.drivers[0]!.id : ''), route_id: d?.route_id ?? asked, notes: d?.notes ?? '' });
  const [stops, setStops] = useState<Place[]>(() => d?.stops.map((s) => ({ id: s.id, stop: s.id, name: s.customer, customer_id: s.customer_id, delivery_note_id: s.delivery_note_id, note: s.delivery_note ?? s.address, notes: s.notes, fixed: ['done', 'failed'].includes(s.status) })) ?? []);
  const { data: more } = useLoad<Candidates>(`/trips/candidates?${new URLSearchParams({ ...(v.route_id && { route_id: v.route_id }), ...(d && { trip_id: d.id }) })}`);
  const { run, busy, error, fields } = useAction();
  const running = d?.status === 'in_progress';
  const add = (list: Omit<Place, 'id'>[]) => setStops((x) => [...x, ...list.map((l) => ({ ...l, id: `n${++keys}` }))]);
  // The customers of a chosen route come along once, unless they are on the trip already.
  const [filled, setFilled] = useState(d?.route_id ?? '');
  useEffect(() => {
    if (!v.route_id || filled === v.route_id || !more?.customers.length) return;
    setFilled(v.route_id);
    setStops((x) => [...x, ...more.customers.filter((c) => !x.some((s) => s.customer_id === c.customer_id)).flatMap((c): Place[] => { const own = more.notes.filter((n) => n.customer_id === c.customer_id); return own.length ? own.map((n) => ({ id: `n${++keys}`, name: c.customer, customer_id: c.customer_id, delivery_note_id: n.id, note: n.number, notes: null })) : [{ id: `n${++keys}`, name: c.customer, customer_id: c.customer_id, delivery_note_id: null, note: c.address, notes: null }]; })]);
  }, [more, v.route_id, filled]);
  const free = more?.notes.filter((n) => !stops.some((s) => s.delivery_note_id === n.id)) ?? [];
  const choose = (k: 'vehicle_id' | 'driver_id', label: string, list: Named[], href: string) => <Field label={label} required error={fields[k]} hint={list.length ? undefined : `Add one in ${href} first.`}>{(p) => <Select {...p} required disabled={running} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })}><option value="">Choose</option>{list.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>}</Field>;
  return <FormPage title={d ? `Edit ${d.number}` : 'New trip'} back={d ? `/trips/${d.id}` : '/trips'}><form className="space-y-7" onSubmit={(e) => { e.preventDefault(); void run(async () => {
    if (!stops.length) throw new Error('Add at least one stop');
    const r = await api<{ id: string }>(d ? 'PATCH' : 'POST', d ? `/trips/${d.id}` : '/trips', { ...v, route_id: v.route_id || null, stops: stops.map((s) => ({ ...(s.stop && { id: s.stop }), customer_id: s.customer_id, delivery_note_id: s.delivery_note_id, notes: s.notes })) });
    router.push(`/trips/${r.id}`);
  }); }}>
    <div className="grid max-w-5xl gap-x-10 gap-y-4 lg:grid-cols-2">{choose('driver_id', 'Driver', options.drivers, 'Vehicles & Drivers')}{choose('vehicle_id', 'Vehicle', options.vehicles, 'Vehicles & Drivers')}
      <Field label="Date" required error={fields.trip_date}>{(p) => <Input {...p} required type="date" value={v.trip_date} onChange={(e) => setV({ ...v, trip_date: e.target.value })} />}</Field>
      {!!options.routes.length && <Field label="Route" hint="Brings the customers of the route in order.">{(p) => <Select {...p} value={v.route_id} onChange={(e) => setV({ ...v, route_id: e.target.value })}><option value="">None</option>{options.routes.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select>}</Field>}</div>
    <div className="grid max-w-5xl gap-8 lg:grid-cols-2">
      <section><h2 className="mb-2 font-semibold">Stops, in driving order</h2><OrderList rows={stops} set={setStops} /><div className="mt-3"><Picker<Named> aria-label="Add a customer without a delivery" path="/customers?active=true" value={null} placeholder="Add a customer without a delivery" onChange={(c) => c && add([{ name: c.name, customer_id: c.id, delivery_note_id: null, note: null, notes: null }])} /></div></section>
      <section><div className="mb-2 flex items-center"><h2 className="me-auto font-semibold">Deliveries without a driver</h2>{free.length > 1 && <button type="button" className="text-brand" onClick={() => add(free.map((n) => ({ name: n.customer, customer_id: n.customer_id, delivery_note_id: n.id, note: n.number, notes: null })))}>Add all</button>}</div>
        {free.length ? <ul className="max-h-96 divide-y divide-line overflow-y-auto rounded-md border border-line">{free.map((n) => <li key={n.id} className="flex items-center gap-3 px-3 py-2"><span className="me-auto min-w-0"><span className="block truncate">{n.customer}</span><span className="block truncate text-xs text-muted">{n.number} · {date(n.doc_date)}{n.address && ` · ${n.address}`}</span></span><Button aria-label={`Add ${n.number}`} onClick={() => add([{ name: n.customer, customer_id: n.customer_id, delivery_note_id: n.id, note: n.number, notes: null }])}>{t('Add')}</Button></li>)}</ul> : <p className="rounded-md border border-dashed border-control px-4 py-5 text-center text-muted">{more ? 'Every delivery has a driver' : 'Loading…'}</p>}</section>
    </div>
    <div className="stack max-w-xl"><Field label="Notes for the driver">{(p) => <Textarea {...p} rows={2} maxLength={1000} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />}</Field></div>
    <ErrorNote error={error} /><FormFoot><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button><Button onClick={() => router.back()}>{t('Cancel')}</Button></FormFoot>
  </form></FormPage>;
}
