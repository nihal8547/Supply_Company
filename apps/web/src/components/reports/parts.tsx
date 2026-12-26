'use client';
import { locale } from '@/lib/arabic';
import { ArrowDown, ArrowUp, Download, Printer } from 'lucide-react';
import type { ReactNode } from 'react';
import { useMe } from '../me';
import { Button, cx, Select } from '../ui';

export const monthName = (m: string, long = false) => new Date(`${m.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString(locale(), { month: long ? 'long' : 'short', year: 'numeric', timeZone: 'UTC' });
/** The last two years, latest first. `ahead` adds months that are still to come. */
export function MonthSelect({ value, onChange, ahead = 0 }: { value: string; onChange: (m: string) => void; ahead?: number }) {
  const { today } = useMe();
  const [y, m] = today.split('-').map(Number) as [number, number];
  const months = Array.from({ length: 24 + ahead }, (_, i) => new Date(Date.UTC(y, m - 1 + ahead - i, 1)).toISOString().slice(0, 7));
  return <Select aria-label="Month" className="w-44 max-sm:w-40" value={value} onChange={(e) => onChange(e.target.value)}>{months.map((x) => <option key={x} value={x}>{monthName(x, true)}</option>)}</Select>;
}
/** Up or down against an earlier period, with an arrow so that it never depends on the colour. */
export function Change({ value }: { value: string | null }) {
  if (value == null) return <span className="text-muted">–</span>;
  const n = Number(value);
  const Icon = n < 0 ? ArrowDown : ArrowUp;
  return <span className={cx('inline-flex items-center gap-0.5 tabular-nums', n < 0 ? 'text-red-700' : n > 0 ? 'text-emerald-700' : 'text-muted')}>{n !== 0 && <Icon size={13} aria-label={n < 0 ? 'Down' : 'Up'} />}{value.replace('-', '')}%</span>;
}
/** How much of a target is reached. */
export function Progress({ percent }: { percent: string | null }) {
  if (percent == null) return <span className="text-muted">No target</span>;
  return <span className="flex items-center gap-2"><span aria-hidden className="h-2 w-20 shrink-0 overflow-hidden rounded-full bg-line"><span className="block h-full rounded-full bg-brand" style={{ width: `min(100%, ${percent}%)` }} /></span><span className="tabular-nums">{percent}%</span></span>;
}
/** Excel and print buttons of a report. */
export function ReportTools({ module, path }: { module: string; path: string }) {
  const { can } = useMe();
  return <>{can(`${module}:export`) && <a className="inline-flex h-8.5 items-center gap-1.5 rounded-md border border-control bg-white px-3 font-medium hover:bg-side" href={`/api/v1${path}${path.includes('?') ? '&' : '?'}format=xlsx`} download><Download size={16} /><span className="max-sm:hidden">Excel</span></a>}<Button aria-label="Print" title="Print" onClick={() => print()}><Printer size={16} /></Button></>;
}
/** Sales by month as columns, with the target as a line across each. The table next to it holds the same figures. */
export function SalesColumns({ months }: { months: { month: string; sales: string; target: string | null }[] }) {
  const { money } = useMe();
  const top = Math.max(1, ...months.flatMap((m) => [Number(m.sales), Number(m.target ?? 0)]));
  const share = (v: string | null) => `${Math.max(0, (Number(v ?? 0) / top) * 100)}%`;
  const targets = months.some((m) => Number(m.target) > 0);
  return <figure className="px-5 pb-6">
    {targets && <figcaption className="mb-3 flex gap-5 text-xs text-muted"><span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-brand" />Sales</span><span className="flex items-center gap-1.5"><span className="h-0.5 w-4 bg-ink" />Target</span></figcaption>}
    <ol className="flex h-48 items-end gap-1 border-b border-line">{months.map((m) => <li key={m.month} tabIndex={0} aria-label={`${monthName(m.month)}: sales ${money(m.sales, true)}${Number(m.target) > 0 ? `, target ${money(m.target, true)}` : ''}`} className="group relative flex h-full min-w-0 flex-1 items-end justify-center outline-offset-0 hover:bg-side">
      <span className="w-full max-w-9 rounded-t bg-brand group-hover:bg-brand-dark" style={{ height: share(m.sales) }} />
      {Number(m.target) > 0 && <span className="absolute h-0.5 w-full max-w-12 bg-ink ring-1 ring-white" style={{ bottom: share(m.target) }} />}
      <span className="pointer-events-none absolute bottom-full z-10 mb-1 hidden rounded-md border border-line bg-white px-3 py-2 text-xs whitespace-nowrap shadow-lg group-hover:block group-focus:block"><b>{monthName(m.month)}</b><br />Sales {money(m.sales)}{Number(m.target) > 0 && <><br />Target {money(m.target)}</>}</span>
    </li>)}</ol>
    <ol aria-hidden className="mt-1.5 flex gap-1 text-center text-xs text-muted">{months.map((m) => <li key={m.month} className="min-w-0 flex-1 truncate">{monthName(m.month).slice(0, 3)}</li>)}</ol>
  </figure>;
}
export const Card = ({ title, children }: { title: string; children: ReactNode }) => <div className="min-w-0 border-line px-5 py-5 not-first:border-s max-sm:not-first:border-s-0 max-sm:not-first:border-t"><dt className="text-xs text-muted">{title}</dt><dd className="mt-1 text-lg font-semibold tabular-nums">{children}</dd></div>;
