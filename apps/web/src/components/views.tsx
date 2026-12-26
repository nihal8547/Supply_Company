'use client';
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/api';
import type { List } from './filters';
import { useMe } from './me';
import { Button, Checkbox, cx, Dialog, ErrorNote, Field, Input, useAction, useLoad } from './ui';

interface View { id: string; name: string; query: string; is_shared: boolean; mine: boolean; by: string; can_delete: boolean }
/** Filters, search and order of a list, without the page: what a view keeps. */
const now = (list: List) => { const q = new URLSearchParams(list.kept); q.delete('page'); q.sort(); return q.toString(); };
const same = (v: View, query: string) => { const q = new URLSearchParams(v.query); q.sort(); return q.toString() === query; };

/** The lists that people saved under a name. */
export function useViews(module: string, list: List, on: boolean) {
  const { data, reload } = useLoad<View[]>(on ? `/views?module=${module}` : null);
  const query = now(list);
  return { rows: data ?? [], reload, query, open: data?.find((v) => same(v, query)) ?? null };
}
/** Their part of the menu in the heading. */
export function ViewLinks({ views, go, onSave, onRemove }: { views: ReturnType<typeof useViews>; go: (query: string) => void; onSave: () => void; onRemove: (v: { id: string; name: string }) => void }) {
  const { t } = useMe();
  if (!views.rows.length && !views.query) return null;
  return <>
    {!!views.rows.length && <p className="mt-1 border-t border-line pt-2! text-xs text-muted hover:bg-transparent! hover:text-muted!">{t('Saved views')}</p>}
    {views.rows.map((v) => <div key={v.id} className="flex! items-center gap-1 p-0! [&:hover_*]:text-white"><button className={cx('min-w-0 flex-1 truncate px-2.5 py-2 text-start', v.id === views.open?.id && 'font-semibold')} title={v.mine ? undefined : v.by} onClick={() => go(v.query)}>{v.name}</button>{v.can_delete && <button aria-label={`${t('Delete')} ${v.name}`} className="p-2 text-muted" onClick={() => onRemove(v)}><Trash2 size={14} /></button>}</div>)}
    {views.query && !views.open && <button className="mt-1 border-t border-line font-medium text-brand" onClick={onSave}>{t('Save this view')}</button>}
  </>;
}
export function SaveView({ module, query, onClose, onSaved }: { module: string; query: string; onClose: () => void; onSaved: () => Promise<void> }) {
  const { t } = useMe();
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const { run, busy, error, fields } = useAction();
  return <Dialog title={t('Save this view')} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('POST', '/views', { module, name, query, is_shared: shared }); await onSaved(); onClose(); }); }}>
    <p className="text-muted">{t('Keeps the filters, search and order you set now. You find it in the menu of the heading.')}</p>
    <Field label={t('Name')} required error={fields.name}>{(p) => <Input {...p} autoFocus required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
    <Checkbox label={t('Show it to everyone who can open this page')} checked={shared} onChange={(e) => setShared(e.target.checked)} />
    <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>;
}
