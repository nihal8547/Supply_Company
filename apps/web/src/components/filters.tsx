'use client';
import { ArrowDown, ArrowUp, ListFilter, X } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useMe } from './me';
import { Picker } from './picker';
import { Button, cx, Dialog, Field, Input, Select, useLoad } from './ui';

/** One thing a list can be narrowed by: a fixed choice, choices from the server, a date, or a record searched by name. */
export interface Filter { name: string; label: string; options?: [string, string][]; from?: { path: string; rows?: (data: never) => { id: string; name: string }[] }; date?: boolean; pick?: string }
/** A sort key of the server and its name on screen. */
export type SortKey = [key: string, label: string];
export interface List { q: string; page: number; sort: string; value: (name: string) => string; go: (change: Record<string, string>) => void; args: string; kept: string }

/** The address holds search, filters, order and page, so Back, reload and shared links show the same list. Records are kept as "id~name". */
export function useList(names: string[] = [], onGo?: () => void): List {
  const router = useRouter();
  const pathname = usePathname();
  const query = useSearchParams();
  const get = (k: string) => query.get(k) ?? '';
  const page = Math.max(1, Number(get('page')) || 1);
  const args = new URLSearchParams({ page: String(page), size: '25' });
  for (const k of ['q', 'sort', ...names]) { const v = get(k).split('~')[0]; if (v) args.set(k, v); }
  const go = (change: Record<string, string>) => {
    const next = new URLSearchParams(query);
    next.delete('page'); // any other change starts from the first page
    for (const [k, v] of Object.entries(change)) if (v) next.set(k, v); else next.delete(k);
    onGo?.();
    router.replace(`${pathname}${next.size ? `?${next}` : ''}`, { scroll: false });
  };
  return { q: get('q'), page, sort: get('sort'), value: get, go, args: args.toString(), kept: query.size ? `?${query}` : '' };
}

export function FilterButton({ list, filters, sorts }: { list: List; filters: Filter[]; sorts: SortKey[] }) {
  const { t } = useMe();
  const [open, setOpen] = useState(false);
  const n = filters.filter((f) => list.value(f.name)).length;
  return <>
    <Button aria-label={t('Filter and sort')} title={t('Filter and sort')} onClick={() => setOpen(true)}><ListFilter size={16} /><span className="max-sm:hidden">{t('Filter')}</span>{n > 0 && <b className="grid size-4.5 place-items-center rounded-full bg-brand text-[11px] text-white">{n}</b>}</Button>
    {open && <FilterDialog list={list} filters={filters} sorts={sorts} onClose={() => setOpen(false)} />}
  </>;
}
function FilterDialog({ list, filters, sorts, onClose }: { list: List; filters: Filter[]; sorts: SortKey[]; onClose: () => void }) {
  const { t } = useMe();
  const [v, setV] = useState<Record<string, string>>(() => Object.fromEntries([...filters.map((f) => f.name), 'sort'].map((k) => [k, list.value(k)])));
  const set = (c: Record<string, string>) => setV((x) => ({ ...x, ...c }));
  const [key, down] = [v.sort!.replace('-', ''), v.sort!.startsWith('-')];
  return (
    <Dialog title={t('Filter and sort')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); list.go(v); onClose(); }}>
        <div className="grid gap-4 sm:grid-cols-2">
          {filters.map((f) => <Field key={f.name} label={t(f.label)}>{(p) => f.date ? <Input {...p} type="date" value={v[f.name]} onChange={(e) => set({ [f.name]: e.target.value })} />
            : f.pick ? <Picker {...p} clearable path={f.pick} value={v[f.name] ? { id: v[f.name]!.split('~')[0]!, name: v[f.name]!.split('~')[1] ?? '' } : null} onChange={(r) => set({ [f.name]: r ? `${r.id}~${r.name}` : '' })} />
            : <Choice {...p} f={f} value={v[f.name]!} onChange={(x) => set({ [f.name]: x })} />}</Field>)}
        </div>
        {!!sorts.length && <Field label={t('Sort by')}>{(p) => <div className="flex gap-2"><Select {...p} value={key} onChange={(e) => set({ sort: e.target.value && `${down ? '-' : ''}${e.target.value}` })}><option value="">{t('Normal order')}</option>{sorts.map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</Select>
          <Button disabled={!key} aria-label={down ? 'Largest or latest first' : 'Smallest or earliest first'} title={down ? 'Z to A, largest or latest first' : 'A to Z, smallest or earliest first'} onClick={() => set({ sort: `${down ? '' : '-'}${key}` })}>{down ? <ArrowDown size={16} /> : <ArrowUp size={16} />}</Button></div>}</Field>}
        <div className="flex justify-end gap-2"><Button className="me-auto" onClick={() => setV(Object.fromEntries(Object.keys(v).map((k) => [k, ''])))}>{t('Clear')}</Button><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary">{t('Show')}</Button></div>
      </form>
    </Dialog>
  );
}
function Choice({ f, value, onChange, ...p }: { f: Filter; value: string; onChange: (v: string) => void; id: string }) {
  const { t } = useMe();
  const { data } = useLoad<unknown>(f.from?.path ?? null);
  const rows = data ? (f.from!.rows ?? ((x) => x as { id: string; name: string }[]))(data as never) : [];
  const options: [string, string][] = f.options ?? rows.map((r) => [`${r.id}~${r.name}`, r.name]);
  return <Select {...p} value={options.find(([k]) => k.split('~')[0] === value.split('~')[0])?.[0] ?? ''} onChange={(e) => onChange(e.target.value)}><option value="">{t('All')}</option>{options.map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</Select>;
}
/** What the list is narrowed by now, each with a button to take it off. */
export function FilterChips({ list, filters, className }: { list: List; filters: Filter[]; className?: string }) {
  const { t, date } = useMe();
  const on = filters.flatMap((f) => { const v = list.value(f.name); return v ? [{ name: f.name, label: t(f.label), text: f.date ? date(v) : (f.options?.find(([k]) => k === v)?.[1] ?? v.split('~')[1] ?? '') }] : []; });
  if (list.q) on.unshift({ name: 'q', label: t('Search'), text: list.q });
  if (!on.length) return null;
  return <div className={cx('flex flex-wrap gap-2', className)}>{on.map((f) => <span key={f.name} className="flex items-center gap-1 rounded-full bg-brand-soft py-0.5 ps-3 pe-1">{f.label}{f.text && `: ${t(f.text)}`}<button type="button" aria-label={`Clear ${f.label.toLowerCase()}`} className="rounded-full p-1 hover:bg-black/5" onClick={() => list.go({ [f.name]: '' })}><X size={13} /></button></span>)}</div>;
}
export const sorting = (list: List) => ({ value: list.sort, set: (sort: string) => list.go({ sort }) });
/** Orders a short list that is already here in full, by the keys the page gives. */
export function localSort<T>(rows: T[], sort: string, keys: Record<string, (r: T) => string | number | null | undefined>): T[] {
  const key = keys[sort.replace('-', '')];
  if (!key) return rows;
  const d = sort.startsWith('-') ? -1 : 1;
  return [...rows].sort((a, b) => { const [x, y] = [key(a) ?? '', key(b) ?? '']; return d * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'en', { numeric: true })); });
}
