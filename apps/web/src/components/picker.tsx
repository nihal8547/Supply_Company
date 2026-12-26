'use client';
import { X } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { useMe } from './me';
import { Button, cx, Input, useDebounced, useLoad } from './ui';

/** Search-as-you-type choice from a long list on the server. */
export function Picker<T extends { id: string; name: string }>({ path, value, onChange, detail, read, onCreate, clearable, ...p }: {
  path: string; value: { id: string; name: string } | null; onChange: (v: T | null) => void; detail?: (v: T) => ReactNode; /** Makes a choice from a row that has no `name`, such as a document. */ read?: (row: never) => T; onCreate?: (typed: string) => void; clearable?: boolean;
  id?: string; placeholder?: string; autoFocus?: boolean; 'aria-label'?: string; 'aria-invalid'?: boolean; 'aria-describedby'?: string;
}) {
  const { t } = useMe();
  const list = useId();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const search = useDebounced(q.trim(), 200);
  const { data, error } = useLoad<{ rows: T[] }>(open ? `${path}${path.includes('?') ? '&' : '?'}size=20&q=${encodeURIComponent(search)}` : null);
  const rows = (data?.rows ?? []).map((r) => (read ? read(r as never) : r));
  const pick = (r?: T) => { if (r) { onChange(r); setOpen(false); setQ(''); } };
  return (
    <div className="relative" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) { setOpen(false); setQ(''); } }}>
      <Input {...p} role="combobox" autoComplete="off" aria-expanded={open} aria-controls={list} aria-activedescendant={open && rows[at] ? `${list}-${at}` : undefined} className={cx('w-full', clearable && value && 'pe-9')}
        value={open ? q : (value?.name ?? '')} placeholder={value?.name ?? p.placeholder ?? t('Search')} onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onChange={(e) => { setQ(e.target.value); setOpen(true); setAt(0); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setAt((i) => Math.min(i + 1, rows.length - 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)); }
          if (e.key === 'Enter' && open) { e.preventDefault(); if (search === q.trim()) pick(rows[at]); }
          if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); }
        }} />
      {clearable && value && !open && <Button variant="quiet" className="absolute end-0 top-0" aria-label="Clear" onClick={() => onChange(null)}><X size={15} /></Button>}
      {open && (
        <div className="absolute inset-x-0 z-30 mt-1 min-w-64 overflow-hidden rounded-md border border-line bg-white shadow-lg">
          <ul id={list} role="listbox" className="max-h-64 overflow-y-auto p-1">
            {rows.map((r, i) => <li key={r.id} id={`${list}-${i}`} role="option" aria-selected={i === at} tabIndex={-1} onMouseDown={(e) => { e.preventDefault(); pick(r); }} onMouseEnter={() => setAt(i)} className={cx('cursor-pointer rounded px-2.5 py-1.5', i === at && 'bg-brand-soft')}><span className="block">{r.name}</span>{detail && <span className="block text-xs text-muted">{detail(r)}</span>}</li>)}
            {!rows.length && <li className="px-2.5 py-2 text-muted">{error ? error.message : data ? 'Nothing found' : 'Searching…'}</li>}
          </ul>
          {onCreate && <button type="button" onMouseDown={(e) => { e.preventDefault(); onCreate(q.trim()); setOpen(false); setQ(''); }} className="w-full border-t border-line px-3.5 py-2 text-start font-medium text-brand hover:bg-side">{q.trim() ? `Add “${q.trim()}”` : t('New')}</button>}
        </div>
      )}
    </div>
  );
}
