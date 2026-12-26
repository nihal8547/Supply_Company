'use client';
import 'leaflet/dist/leaflet.css';
import type * as Leaflet from 'leaflet';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useMe } from '../me';
import { cx, Empty, ErrorNote, Fact, Loading, PageHeader, useLoad } from '../ui';
import { stopState, tripState, type Stop } from './trips';

interface Live { id: string; number: string; started_at: string; vehicle: string; registration: string; driver: string; driver_phone: string | null; shares: boolean; stops: number; done: number; next: string | null; position: { latitude: number; longitude: number; speed_kmh: string | null; battery_percent: number | null; recorded_at: string } | null }
interface Path { id: string; number: string; status: string; trip_date: string; started_at: string | null; ended_at: string | null; vehicle: string; registration: string; driver: string; distance_km: number; halts: { latitude: number; longitude: number; from: string; to: string; minutes: number }[]; path: [number, number, string][]; stops: { id: string; position: number; customer: string; delivery_note: string | null; status: Stop['status']; arrived_at: string | null; done_at: string | null; latitude: number | null; longitude: number | null }[] }
interface Mark { id: string; at: [number, number]; label: string; text?: string; tone: 'brand' | 'dark' | 'gray' | 'amber'; on?: boolean; onClick?: () => void }
const TONE = { brand: 'var(--color-brand)', dark: '#1c2430', gray: '#8a94a3', amber: '#b45309' };
const TILES = process.env.NEXT_PUBLIC_MAP_TILES || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

/** A map with labelled marks and one line. It fits everything once, then stays where the person moved it. */
function Map({ marks, line, fit }: { marks: Mark[]; line?: [number, number][]; /** Changes when the map should fit again. */ fit: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<{ L: typeof Leaflet; m: Leaflet.Map; layer: Leaflet.LayerGroup } | null>(null);
  const fitted = useRef('');
  useEffect(() => {
    let gone = false;
    let m: Leaflet.Map | undefined;
    void import('leaflet').then((x) => {
      if (gone || !box.current) return;
      const L = (x as { default?: typeof Leaflet }).default ?? x;
      m = L.map(box.current, { center: [25.2854, 51.531], zoom: 10, zoomControl: true });
      L.tileLayer(TILES, { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>', referrerPolicy: 'strict-origin-when-cross-origin' }).addTo(m);
      setMap({ L, m, layer: L.layerGroup().addTo(m) });
    });
    return () => { gone = true; m?.remove(); };
  }, []);
  useEffect(() => {
    if (!map) return;
    const { L, m, layer } = map;
    layer.clearLayers();
    if (line && line.length > 1) L.polyline(line, { color: getComputedStyle(document.documentElement).getPropertyValue('--color-brand').trim() || '#0f766e', weight: 4, opacity: 0.8 }).addTo(layer);
    for (const k of marks) {
      // Built as elements, so a name can never be read as HTML.
      const el = document.createElement('span');
      el.textContent = k.label;
      el.style.cssText = `display:inline-block;transform:translate(-50%,-50%);white-space:nowrap;border-radius:999px;padding:2px 8px;color:#fff;font:600 12px/18px inherit;border:2px solid #fff;box-shadow:0 1px 4px rgb(0 0 0/.35);background:${TONE[k.tone]};${k.on ? 'outline:2px solid #1c2430' : ''}`;
      const mark = L.marker(k.at, { icon: L.divIcon({ html: el, className: '', iconSize: [0, 0] }), title: k.text, alt: k.text ?? k.label, zIndexOffset: k.on ? 1000 : 0 }).addTo(layer);
      if (k.onClick) mark.on('click', k.onClick);
    }
    const all = [...(line ?? []), ...marks.map((k) => k.at)];
    if (all.length && fitted.current !== fit) { fitted.current = fit; m.fitBounds(L.latLngBounds(all), { padding: [40, 40], maxZoom: 15 }); }
  }, [map, marks, line, fit]);
  return <div ref={box} role="application" aria-label="Map" className="isolate h-full min-h-80 w-full bg-side" />;
}
export function LiveTrackingPage() {
  const slug = (useParams().slug as string[] | undefined)?.[0];
  return slug ? <OneTrip id={slug} /> : <Everyone />;
}
function Everyone() {
  const { t, date } = useMe();
  const { data, error, reload } = useLoad<Live[]>('/live-tracking');
  const [on, setOn] = useState('');
  useEffect(() => { const h = setInterval(() => { if (!document.hidden) void reload(); }, 15_000); return () => clearInterval(h); }, [reload]);
  if (!data) return <><PageHeader title={t('Live Tracking')} /><Loading error={error} /></>;
  const old = (x: Live) => !x.position || Date.now() - +new Date(x.position.recorded_at) > 10 * 60_000;
  const marks = data.flatMap((x): Mark[] => (x.position ? [{ id: x.id, at: [x.position.latitude, x.position.longitude], label: x.driver, text: `${x.driver}, ${x.vehicle}`, tone: old(x) ? 'gray' : 'brand', on: on === x.id, onClick: () => setOn(x.id) }] : []));
  return <div className="flex h-full flex-col"><PageHeader title={t('Live Tracking')}><span className="text-muted">{data.length} on the road</span></PageHeader>{error && <div className="p-4"><ErrorNote error={error} /></div>}
    {!data.length ? <Empty title="Nobody is on the road">Drivers appear here while a trip runs, if they agreed to share their location.</Empty> : <div className="flex min-h-0 flex-1 max-lg:flex-col"><div className="min-h-80 flex-1"><Map marks={marks} fit={marks.length ? 'on' : ''} /></div>
      <ul className="w-full shrink-0 divide-y divide-line overflow-y-auto border-line lg:w-80 lg:border-s">{data.map((x) => <li key={x.id} className={cx('px-5 py-3', on === x.id && 'bg-brand-soft')}><div className="flex items-baseline gap-3"><button className="me-auto truncate text-start font-medium" onClick={() => setOn(x.id)}>{x.driver}</button><span className="tabular-nums">{x.done}/{x.stops}</span></div><p className="text-xs text-muted">{x.vehicle} · {x.registration}</p>{x.next && <p className="text-xs">Next: {x.next}</p>}
        <p className={cx('text-xs', old(x) ? 'text-amber-800' : 'text-muted')}>{!x.shares ? 'Does not share the location' : !x.position ? 'No location yet' : `${date(x.position.recorded_at, true)}${x.position.speed_kmh ? `, ${Math.round(Number(x.position.speed_kmh))} km/h` : ''}${x.position.battery_percent != null ? `, battery ${x.position.battery_percent}%` : ''}`}</p>
        <div className="mt-1 flex gap-4"><Link className="text-brand hover:underline" href={`/live-tracking/${x.id}`}>The way driven</Link>{x.driver_phone && <a className="text-brand hover:underline" href={`tel:${x.driver_phone}`}>Call</a>}</div></li>)}</ul></div>}</div>;
}
function OneTrip({ id }: { id: string }) {
  const { date } = useMe();
  const { data: d, error, reload } = useLoad<Path>(`/live-tracking/${id}`);
  const running = d?.status === 'in_progress';
  useEffect(() => { if (!running) return; const h = setInterval(() => { if (!document.hidden) void reload(); }, 30_000); return () => clearInterval(h); }, [running, reload]);
  if (!d) return <Loading error={error} />;
  const line = d.path.map(([a, b]): [number, number] => [a, b]);
  const end = line.at(-1);
  const time = (s: string) => date(s, true);
  const marks: Mark[] = [
    ...d.halts.map((h, i): Mark => ({ id: `h${i}`, at: [h.latitude, h.longitude], label: `${h.minutes} min`, text: `Stood here for ${h.minutes} minutes from ${time(h.from)}`, tone: 'amber' })),
    ...d.stops.flatMap((s): Mark[] => (s.latitude && s.longitude ? [{ id: s.id, at: [s.latitude, s.longitude], label: String(s.position), text: `${s.position}. ${s.customer}`, tone: s.status === 'done' ? 'brand' : 'dark' }] : [])),
    ...(end ? [{ id: 'now', at: end, label: d.driver, text: d.driver, tone: 'brand', on: true } satisfies Mark] : []),
  ];
  return <div className="flex h-full flex-col"><header className="flex min-h-15 items-center gap-3 border-b border-line px-5 py-2.5"><Link href="/live-tracking" aria-label="Back to the map" className="-ms-2 rounded-md p-1.5 hover:bg-side"><ArrowLeft size={18} className="rtl:rotate-180" /></Link><h1 className="me-auto truncate text-lg font-semibold">{d.number} · {d.driver}</h1>{tripState(d.status)}</header>
    <div className="flex min-h-0 flex-1 max-lg:flex-col"><div className="min-h-80 flex-1">{marks.length || line.length ? <Map marks={marks} line={line} fit={id} /> : <Empty title="No location was recorded">The driver has not shared the location on this trip, or it was deleted after the time your company chose.</Empty>}</div>
      <div className="w-full shrink-0 overflow-y-auto border-line lg:w-80 lg:border-s"><dl className="grid grid-cols-2 gap-4 p-5"><Fact label="Driven">{line.length > 1 && `${d.distance_km} km`}</Fact><Fact label="Vehicle">{d.vehicle}</Fact><Fact label="Started">{d.started_at && time(d.started_at)}</Fact><Fact label="Ended">{d.ended_at && time(d.ended_at)}</Fact></dl>
        <h2 className="border-y border-line bg-side px-5 py-2 text-xs font-semibold text-muted uppercase">Stops</h2><ol className="divide-y divide-line">{d.stops.map((s) => <li key={s.id} className="px-5 py-2.5"><div className="flex gap-3"><span className="me-auto">{s.position}. {s.customer}</span>{stopState(s.status)}</div><p className="text-xs text-muted">{[s.delivery_note, s.done_at ? time(s.done_at) : s.arrived_at && `arrived ${time(s.arrived_at)}`].filter(Boolean).join(' · ')}</p></li>)}</ol>
        {!!d.halts.length && <><h2 className="border-y border-line bg-side px-5 py-2 text-xs font-semibold text-muted uppercase">Stood 5 minutes or longer</h2><ul className="divide-y divide-line">{d.halts.map((h) => <li key={h.from} className="flex justify-between px-5 py-2.5"><span>{time(h.from)}</span><b className="tabular-nums">{h.minutes} min</b></li>)}</ul></>}</div></div></div>;
}
