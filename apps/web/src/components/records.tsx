'use client';
import { ArrowLeft, Columns3, Download, List as Rows, MoreHorizontal, Plus, X } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { api } from '@/lib/api';
import { FilterButton, FilterChips, sorting, useList, type Filter, type SortKey } from './filters';
import { useMe } from './me';
import { SaveView, useViews, ViewLinks } from './views';
import { Unsaved } from './unsaved';
import { ariaSort, Button, Confirm, cx, Empty, ErrorNote, Loading, Menu, Pager, primaryLink, SortHead, Td, thead, useAction, useLoad } from './ui';

export interface Column<T> { head: string; cell: (r: T) => ReactNode; end?: boolean; /** The server's name of the column, when it can be sorted by. */ sort?: string }
export interface Bulk<T> { label: string; need: string; danger?: boolean; fits: (r: T) => boolean; run?: (r: T) => Promise<unknown>; /** Instead of `run`, for one action on all of them together. */ all?: (rows: T[]) => Promise<unknown> }
interface Props<T> {
  /** Module key; also the first part of its permissions. */
  module: string; path: string; title: string; one: string; /** What the list shows when no view is chosen, where that is not everything. */ start?: string; columns: Column<T>[];
  /** The row in the narrow list next to an open record. */
  line: (r: T) => { title: ReactNode; end?: ReactNode; sub?: ReactNode; subEnd?: ReactNode };
  /** Views offered in the title, such as Draft or Overdue. */
  filter?: { name: string; options: [string, string][]; /** The option is the whole heading, such as "Running low". */ whole?: boolean };
  /** More ways to narrow the list, behind the Filter button. */
  filters?: Filter[];
  detail: (id: string, changed: () => void) => ReactNode; /** Left out for lists that nobody adds to by hand. */ form?: (id: string | null) => ReactNode;
  extra?: Record<string, ReactNode>; menu?: ReactNode; /** Between the heading and the list, such as tabs. */ top?: ReactNode; /** The same records as columns, for those that move through steps. Gets the filters as the server takes them. */ board?: (args: string) => ReactNode; empty: ReactNode; exportable?: boolean; bulk?: Bulk<T>[]; name: (r: T) => string;
}

/** List, record beside the list, and form: the same behaviour for every kind of record. The address keeps search, view and page. */
export function Records<T extends { id: string }>(p: Props<T>) {
  const { t, can } = useMe();
  const slug = (useParams().slug as string[] | undefined) ?? [];
  const router = useRouter();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const filters = p.filters ?? [];
  const list = useList([...filters.map((f) => f.name), ...(p.filter ? [p.filter.name] : [])], () => setPicked(new Set()));
  const { q, page, go, kept } = list;
  const view = p.filter ? list.value(p.filter.name) : '';
  const isForm = !!p.form && (slug[0] === 'new' || slug[1] === 'edit');
  const special = slug[0] ? p.extra?.[slug[0]] : undefined;
  const open = !isForm && !special ? slug[0] : undefined;

  const views_ = useViews(p.module, list, !isForm && !special);
  const [saving, setSaving] = useState(false);
  const [drop, setDrop] = useState<{ id: string; name: string } | null>(null);
  const board = !!p.board && !open && list.value('show') === 'board';
  const { data, error, reload } = useLoad<{ total: number; rows: T[] }>(isForm || special || board ? null : `${p.path}?${list.args}`);

  if (isForm) return p.form!(slug[0] === 'new' ? null : slug[0]!);
  if (special) return special;
  const all = p.start ?? `All ${p.title.toLowerCase()}`;
  const saved = <ViewLinks views={views_} go={(query) => { setPicked(new Set()); router.replace(`${open ? `${p.path}/${open}` : p.path}?${query}`, { scroll: false }); }} onSave={() => setSaving(true)} onRemove={setDrop} />;
  const dialogs = <>{saving && <SaveView module={p.module} query={views_.query} onClose={() => setSaving(false)} onSaved={views_.reload} />}{drop && <Confirm t={t} danger title={`${t('Delete')} ${drop.name}?`} action={t('Delete')} onClose={() => setDrop(null)} onConfirm={async () => { await api('DELETE', `/views/${drop.id}`); await views_.reload(); setDrop(null); }}>{t('Only the saved view goes away. The records stay.')}</Confirm>}</>;
  const views = p.filter ? (
    <Menu bare label={<h1 className="text-lg font-semibold">{views_.open ? views_.open.name : view ? `${p.filter.options.find(([k]) => k === view)?.[1] ?? ''}${p.filter.whole ? '' : ` ${p.title.toLowerCase()}`}` : t(all)}</h1>}>
      <button onClick={() => go({ [p.filter!.name]: '' })}>{all}</button>{p.filter.options.map(([k, l]) => <button key={k} onClick={() => go({ [p.filter!.name]: k })}>{l}</button>)}{saved}
    </Menu>
  ) : views_.rows.length || views_.query ? <Menu bare label={<h1 className="text-lg font-semibold">{views_.open?.name ?? t(p.title)}</h1>}><button onClick={() => router.replace(open ? `${p.path}/${open}` : p.path, { scroll: false })}>{t(all)}</button>{saved}</Menu> : <h1 className="text-lg font-semibold">{t(p.title)}</h1>;
  const canAdd = !!p.form && can(`${p.module}:create`);
  const add = canAdd && <Link href={`${p.path}/new`} className={primaryLink}><Plus size={16} /><span className="max-sm:sr-only">{t('New')}</span></Link>;
  const sorts = p.columns.flatMap((c): SortKey[] => (c.sort ? [[c.sort, c.head]] : []));
  const narrowed = !!q || !!view || filters.some((f) => list.value(f.name));
  const chips = narrowed && <FilterChips list={list} filters={filters} />;
  const pager = data && <Pager t={t} page={page} size={25} total={data.total} onPage={(n) => go({ page: n > 1 ? String(n) : '' })} />;
  const none = narrowed ? <Empty title="Nothing found">Try other words, or take off a filter.</Empty> : <Empty title={`No ${p.title.toLowerCase()} yet`}><p>{p.empty}</p>{canAdd && <Link href={`${p.path}/new`} className={cx(primaryLink, 'mt-5')}>New {p.one}</Link>}</Empty>;
  const toggle = (id: string) => setPicked((x) => { const n = new Set(x); if (!n.delete(id)) n.add(id); return n; });

  if (open) return (
    <div className="flex h-full">{dialogs}
      <aside aria-label={p.title} className="hidden w-76 shrink-0 flex-col border-e border-line lg:flex">
        <div className="flex h-15 shrink-0 items-center gap-2 border-b border-line px-4 [&_h1]:text-[15px]"><div className="me-auto">{views}</div>{canAdd && <Link href={`${p.path}/new`} aria-label={`New ${p.one}`} className={cx(primaryLink, 'px-2')}><Plus size={16} /></Link>}</div>
        {chips && <div className="border-b border-line px-4 py-2 empty:hidden">{chips}</div>}
        <ul className="flex-1 divide-y divide-line overflow-y-auto">{data?.rows.map((r) => { const l = p.line(r); return (
          <li key={r.id}><Link href={`${p.path}/${r.id}${kept}`} aria-current={r.id === open || undefined} className={cx('block px-4 py-2.5', r.id === open ? 'bg-line/60' : 'hover:bg-side')}>
            <span className="flex justify-between gap-3"><span className="truncate font-medium">{l.title}</span><span className="shrink-0 tabular-nums">{l.end}</span></span>
            <span className="mt-0.5 flex items-center justify-between gap-3 text-xs text-muted"><span className="truncate">{l.sub}</span>{l.subEnd}</span>
          </Link></li>); })}</ul>{pager}
      </aside>
      <div className="min-w-0 flex-1 overflow-y-auto">
        <Link href={`${p.path}${kept}`} className="flex items-center gap-1.5 border-b border-line px-5 py-2.5 text-muted hover:text-ink lg:hidden"><ArrowLeft size={16} className="rtl:rotate-180" />{t(p.title)}</Link>
        <div key={open}>{p.detail(open, () => void reload())}</div>
      </div>
    </div>
  );
  const chosen = data?.rows.filter((r) => picked.has(r.id)) ?? [];
  const bulk = (p.bulk ?? []).filter((b) => can(b.need));
  return (
    <>{dialogs}
      {chosen.length ? <BulkBar rows={chosen} actions={bulk} name={p.name} onClear={() => setPicked(new Set())} onDone={reload} /> : (
        <header className="sticky top-0 z-10 flex min-h-15 flex-wrap items-center gap-2.5 bg-white px-5 py-2.5"><div className="me-auto">{views}</div><FilterButton list={list} filters={filters} sorts={board ? [] : sorts} />{p.board && <Button aria-label={t(board ? 'Show as a list' : 'Show as a board')} title={t(board ? 'Show as a list' : 'Show as a board')} onClick={() => go({ show: board ? '' : 'board' })}>{board ? <Rows size={16} /> : <Columns3 size={16} />}</Button>}{add}
          {(p.menu || (p.exportable !== false && can(`${p.module}:export`))) && <Menu label={<MoreHorizontal size={17} aria-label="More" />}>{p.menu}{p.exportable !== false && can(`${p.module}:export`) && <a href={`/api/v1/exports/${p.module}`} download><Download size={15} className="me-2 inline" />Export {p.title.toLowerCase()}</a>}</Menu>}
          {chips && <div className="w-full empty:hidden">{chips}</div>}
        </header>)}
      {p.top}
      {board ? p.board!(list.args) : !data ? <Loading error={error} /> : <>
        {error && <div className="p-5"><ErrorNote error={error} /></div>}
        {data.rows.length ? <><ul className="divide-y divide-line border-y border-line md:hidden">{data.rows.map((r) => { const l = p.line(r); return (
          <li key={r.id}><Link href={`${p.path}/${r.id}${kept}`} className="block px-5 py-3 active:bg-side">
            <span className="flex justify-between gap-3"><span className="truncate font-medium">{l.title}</span><span className="shrink-0 font-medium tabular-nums">{l.end}</span></span>
            <span className="mt-0.5 flex items-center justify-between gap-3 text-[13px] text-muted"><span className="truncate">{l.sub}</span><span className="shrink-0">{l.subEnd}</span></span>
          </Link></li>); })}</ul>
        <div className="overflow-x-auto max-md:hidden"><table className="w-full min-w-max">
          <thead className={thead}><tr>
            {!!bulk.length && <th scope="col" className="w-10 ps-5"><input type="checkbox" aria-label="Select all" className="block size-3.5 accent-brand" checked={chosen.length === data.rows.length} onChange={(e) => setPicked(new Set(e.target.checked ? data.rows.map((r) => r.id) : []))} /></th>}
            {p.columns.map((c) => <th key={c.head} scope="col" aria-sort={ariaSort(c.sort, sorting(list))} className={cx('px-4 py-2 font-semibold', c.end ? 'text-end' : 'text-start')}><SortHead label={t(c.head)} by={c.sort} sort={sorting(list)} /></th>)}</tr></thead>
          <tbody className="divide-y divide-line border-b border-line">{data.rows.map((r) => <tr key={r.id} className={cx('cursor-pointer', picked.has(r.id) ? 'bg-brand-soft' : 'hover:bg-side')} onClick={(e) => { if (!(e.target as HTMLElement).closest('a,input')) router.push(`${p.path}/${r.id}${kept}`); }}>
            {!!bulk.length && <td className="ps-5"><input type="checkbox" aria-label={`Select ${p.name(r)}`} className="block size-3.5 accent-brand" checked={picked.has(r.id)} onChange={() => toggle(r.id)} /></td>}
            {p.columns.map((c, i) => <Td key={c.head} className={c.end ? 'px-4 text-end tabular-nums' : 'px-4'}>{i === 0 ? <Link href={`${p.path}/${r.id}${kept}`} className="text-brand hover:underline">{c.cell(r)}</Link> : c.cell(r)}</Td>)}</tr>)}</tbody>
        </table></div></> : none}
        {pager}
      </>}
    </>
  );
}

function BulkBar<T extends { id: string }>({ rows, actions, name, onClear, onDone }: { rows: T[]; actions: Bulk<T>[]; name: (r: T) => string; onClear: () => void; onDone: () => Promise<void> }) {
  const { t } = useMe();
  const { run, busy, error } = useAction();
  const [ask, setAsk] = useState<Bulk<T> | null>(null);
  const work = async (a: Bulk<T>) => {
    const failed: string[] = [];
    if (a.all) await a.all(rows.filter(a.fits));
    else for (const r of rows.filter(a.fits)) await a.run!(r).catch((e: Error) => failed.push(`${name(r)}: ${e.message}`));
    await onDone();
    if (failed.length) throw new Error(failed.join('\n'));
    onClear();
  };
  return (
    <header className="sticky top-0 z-10 bg-white px-5 py-2.5"><div className="flex min-h-10 flex-wrap items-center gap-2.5">
      {actions.map((a) => { const n = rows.filter(a.fits).length; return <Button key={a.label} busy={busy} disabled={!n} variant={a.danger ? 'danger' : 'plain'} onClick={() => (a.danger ? setAsk(a) : void run(() => work(a)))}>{a.label}{n !== rows.length && ` (${n})`}</Button>; })}
      <span className="ms-2"><b>{rows.length}</b> selected</span><Button variant="quiet" className="ms-auto" onClick={onClear}>{t('Close')}<X size={15} /></Button></div>
      {error && <div className="mt-2 whitespace-pre-line"><ErrorNote error={error} /></div>}
      {ask && <Confirm t={t} danger title={`${ask.label} ${rows.filter(ask.fits).length}?`} action={ask.label} onClose={() => setAsk(null)} onConfirm={() => work(ask)}>{rows.filter(ask.fits).slice(0, 8).map(name).join(', ')}{rows.filter(ask.fits).length > 8 && ' …'}</Confirm>}
    </header>
  );
}

/** Forms of records: labels on the left, save bar at the bottom. */
export function FormPage({ title, back, children }: { title: string; back: string; children: ReactNode }) {
  return <Unsaved className="flex min-h-full flex-col"><header className="flex min-h-15 items-center gap-3 border-b border-line px-5 py-2.5"><h1 className="me-auto text-lg font-semibold">{title}</h1><Link href={back} aria-label="Close" className="rounded-md p-1.5 text-muted hover:bg-side hover:text-ink"><X size={19} /></Link></header><div className="form-rows flex flex-1 flex-col p-5 [&>form]:flex [&>form]:flex-1 [&>form]:flex-col [&_.form-foot]:mt-auto">{children}</div></Unsaved>;
}
