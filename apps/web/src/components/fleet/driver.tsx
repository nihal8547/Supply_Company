'use client';
import { Fuel, MapPin, Navigation, Phone } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { native, useTracking } from '@/lib/track';
import type { Named } from '@/lib/types';
import { useMe } from '../me';
import { Sign } from '../sales/deliveries';
import { Reason } from '../sales/detail';
import { isNumber } from '../stock/parts';
import { Button, Confirm, cx, Dialog, Empty, ErrorNote, Field, Input, linkButton, Loading, PageHeader, Select, Textarea, useAction, useLoad } from '../ui';
import { stopState, tripState, type Stop, type Trip } from './trips';
import { COSTS } from './vehicles';

interface Mine { driver: (Named & { consent_at: string | null }) | null; retention_days: number; interval_seconds: number; trips: Trip[] }
/** The driver's own page, made for a phone held in one hand. */
export function DriverPage() {
  const { data, error, reload } = useLoad<Mine>('/trips/mine');
  const running = data?.trips.find((x) => x.status === 'in_progress');
  const tracking = useTracking(data ? running?.id ?? null : undefined, !!data?.driver?.consent_at);
  const { run, busy, error: failed } = useAction();
  if (!data) return <><PageHeader title="My trips" /><Loading error={error} /></>;
  if (!data.driver) return <><PageHeader title="My trips" /><Empty title="Your login is not linked to a driver">Ask the office to choose your login in Vehicles & Drivers.</Empty></>;
  const agree = (yes: boolean) => run(async () => { await api('POST', '/trips/consent', { agree: yes }); await reload(); });
  const open = data.trips.filter((x) => ['planned', 'in_progress'].includes(x.status));
  return <div className="pb-10"><PageHeader title="My trips" />
    <div className="mx-auto max-w-2xl space-y-5 p-5 max-md:p-4">
      <ErrorNote error={failed} />
      {!data.driver.consent_at ? <section className="rounded-lg border border-line bg-side p-4"><h2 className="flex items-center gap-2 font-semibold"><MapPin size={17} />Share your location during trips?</h2><p className="mt-2 text-muted">While a trip is running, and only then, your company sees where you are and the way you drove. It is deleted after {data.retention_days} days. You can stop sharing at any time, and you can drive your trips without it.</p><Button variant="primary" className="mt-4" busy={busy} onClick={() => agree(true)}>I agree</Button></section>
        : <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted"><MapPin size={15} className={tracking === 'on' ? 'text-emerald-700' : ''} />{!running ? 'Your location is shared only while a trip runs.' : tracking === 'on' ? native() ? 'Your location is being shared, also while the phone is locked.' : 'Your location is being shared. Keep this page open.' : tracking === 'denied' ? 'This phone does not allow the location. Allow it in the settings of the phone.' : 'Waiting for the location…'}<button className="text-brand" disabled={busy} onClick={() => agree(false)}>Stop sharing</button></p>}
      {open.length ? open.map((x) => <TripCard key={x.id} trip={x} blocked={!!running && running.id !== x.id} reload={reload} />) : <Empty title="No trips for you now">Trips that the office plans for you appear here.</Empty>}
      {data.trips.some((x) => x.status === 'completed') && <p className="text-center text-muted">{data.trips.filter((x) => x.status === 'completed').length} finished today</p>}
    </div></div>;
}
function TripCard({ trip, blocked, reload }: { trip: Trip; blocked: boolean; reload: () => Promise<void> }) {
  const { t, date } = useMe();
  const [ask, setAsk] = useState<'cost' | 'finish' | null>(null);
  const { run, busy, error } = useAction();
  const running = trip.status === 'in_progress';
  const next = trip.stops.find((s) => ['pending', 'arrived'].includes(s.status));
  const left = trip.stops.filter((s) => ['pending', 'arrived'].includes(s.status)).length;
  return <section className="overflow-hidden rounded-lg border border-line bg-white"><header className="flex flex-wrap items-center gap-3 border-b border-line bg-side px-4 py-3"><div className="me-auto"><h2 className="font-semibold">{trip.number} {tripState(trip.status)}</h2><p className="text-xs text-muted">{date(trip.trip_date)} · {trip.vehicle} · {trip.registration}</p></div>
    {running ? <><Button onClick={() => setAsk('cost')}><Fuel size={15} />Fuel</Button><Button variant={left ? 'plain' : 'primary'} onClick={() => setAsk('finish')}>End trip</Button></> : <Button variant="primary" busy={busy} disabled={blocked} onClick={() => run(async () => { await api('POST', `/trips/${trip.id}/start`); await reload(); })}>Start trip</Button>}</header>
    {error && <div className="p-4"><ErrorNote error={error} /></div>}{trip.notes && <p className="border-b border-line bg-amber-50 px-4 py-2.5 whitespace-pre-line text-amber-900">{trip.notes}</p>}
    <ol className="divide-y divide-line">{trip.stops.map((s) => <StopRow key={s.id} trip={trip} stop={s} now={running && s.id === next?.id} running={running} reload={reload} />)}</ol>
    {ask === 'cost' && <CostDialog trip={trip} onClose={() => setAsk(null)} />}
    {ask === 'finish' && <Confirm t={t} title="End this trip?" action="End trip" onClose={() => setAsk(null)} onConfirm={async () => { await api('POST', `/trips/${trip.id}/finish`, { leave: true }); await reload(); }}>{left ? `${left} ${left === 1 ? 'stop is' : 'stops are'} not finished and will be marked as not visited.` : 'Every stop is finished. Your location is not shared after this.'}</Confirm>}
  </section>;
}
function StopRow({ trip, stop: s, now, running, reload }: { trip: Trip; stop: Stop; now: boolean; running: boolean; reload: () => Promise<void> }) {
  const { can } = useMe();
  const [ask, setAsk] = useState<'sign' | 'failed' | null>(null);
  const [note, setNote] = useState('');
  const { run, busy, error } = useAction();
  const mark = (status: string, notes?: string) => api('POST', `/trips/${trip.id}/stops/${s.id}`, { status, ...(notes && { notes }) }).then(reload);
  const to = s.latitude && s.longitude ? `${Number(s.latitude)},${Number(s.longitude)}` : [s.customer, s.address].filter(Boolean).join(', ');
  const open = ['pending', 'arrived'].includes(s.status);
  return <li className={cx('px-4 py-3.5', now && 'bg-brand-soft')}><div className="flex items-start gap-3"><span className="grid size-6 shrink-0 place-items-center rounded-full bg-line text-xs tabular-nums">{s.position}</span><div className="me-auto min-w-0"><p className="font-medium">{s.customer}</p><p className="text-xs text-muted">{[s.address, s.delivery_note && `${s.delivery_note}, ${s.item_count} ${s.item_count === 1 ? 'item' : 'items'}`].filter(Boolean).join(' · ')}</p>{s.notes && <p className="mt-0.5 text-xs">{s.notes}</p>}{note && <p className="mt-1 text-emerald-800">{note}</p>}</div>{stopState(s.status)}</div>
    {error && <div className="mt-2"><ErrorNote error={error} /></div>}
    {open && <div className="mt-3 flex flex-wrap gap-2 ps-9"><a className={linkButton} target="_blank" rel="noopener noreferrer" href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(to)}`}><Navigation size={15} />Navigate</a>{s.phone && <a className={linkButton} href={`tel:${s.phone}`}><Phone size={15} />Call</a>}
      {running && <>{s.status === 'pending' && <Button busy={busy} onClick={() => run(() => mark('arrived'))}>Arrived</Button>}{s.delivery_note_id ? can('delivery_notes:edit') && <Button variant="primary" onClick={() => setAsk('sign')}>Get signature</Button> : <Button variant="primary" busy={busy} onClick={() => run(() => mark('done'))}>Done</Button>}<Button variant="danger" onClick={() => setAsk('failed')}>Not possible</Button></>}</div>}
    {s.status === 'failed' && running && <button className="mt-2 ps-9 text-brand" disabled={busy} onClick={() => run(() => mark('pending'))}>Try again</button>}
    {s.delivery_note_id && open && can('delivery_notes:view') && <Link className="mt-2 block ps-9 text-brand" href={`/delivery-notes/${s.delivery_note_id}`}>See the items</Link>}
    {ask === 'sign' && <Sign d={{ id: s.delivery_note_id!, number: s.delivery_note!, status: s.delivery_status!, customer: { name: s.customer }, lines: { length: s.item_count } }} onClose={() => setAsk(null)} onDone={async (r) => { setNote(r.invoice ? `Delivered. Invoice ${r.invoice.number} was made.` : 'Delivered.'); await reload(); }} />}
    {ask === 'failed' && <Reason title={`${s.customer}: not delivered`} text="The office sees your reason, and the delivery can go on another trip." action="Save" onClose={() => setAsk(null)} onSave={(notes) => mark('failed', notes)} />}
  </li>;
}
function CostDialog({ trip, onClose }: { trip: Trip; onClose: () => void }) {
  const { t } = useMe();
  const [v, setV] = useState({ kind: 'fuel', amount: '', litres: '', odometer_km: '', notes: '' });
  const [saved, setSaved] = useState(false);
  const { run, busy, error, fields } = useAction();
  const f = (k: 'amount' | 'litres' | 'odometer_km', label: string, required = false) => <Field label={label} required={required} error={fields[k]}>{(p) => <Input {...p} required={required} inputMode={k === 'odometer_km' ? 'numeric' : 'decimal'} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />}</Field>;
  return <Dialog title="Fuel and other costs" onClose={onClose}>{saved ? <div className="space-y-4"><p>Saved. The office checks it and pays it back or books it.</p><div className="flex justify-end"><Button variant="primary" onClick={onClose}>{t('Close')}</Button></div></div> : <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => {
    if (!isNumber(v.amount)) throw new Error('Enter an amount above 0');
    if (v.odometer_km && !/^\d+$/.test(v.odometer_km)) throw new Error('Enter the odometer in whole kilometres');
    await api('POST', `/trips/${trip.id}/costs`, { kind: v.kind, amount: v.amount, litres: v.kind === 'fuel' && v.litres ? v.litres : null, odometer_km: v.odometer_km ? Number(v.odometer_km) : null, notes: v.notes || null }); setSaved(true); }); }}>
    <Field label="Type">{(p) => <Select {...p} value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>{COSTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>}</Field>{f('amount', 'Amount', true)}{v.kind === 'fuel' && f('litres', 'Litres')}{f('odometer_km', 'Odometer (km)')}
    <Field label="Notes">{(p) => <Textarea {...p} rows={2} maxLength={300} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />}</Field>
    <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form>}</Dialog>;
}
