'use client';
import { Check, Copy, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { api, ApiError } from '@/lib/api';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export function Button({ variant = 'plain', className, busy, ...p }: ComponentProps<'button'> & { variant?: 'primary' | 'plain' | 'danger' | 'quiet'; busy?: boolean }) {
  return (
    <button type="button" {...p} disabled={p.disabled || busy} aria-busy={busy} className={cx(
      'inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-md px-3.5 font-medium transition-colors disabled:opacity-50',
      variant === 'primary' && 'bg-brand text-white hover:bg-brand-dark',
      variant === 'plain' && 'border border-line bg-white hover:bg-side',
      variant === 'danger' && 'border border-red-200 bg-white text-red-700 hover:bg-red-50',
      variant === 'quiet' && 'px-2 text-muted hover:bg-black/5 hover:text-ink', className)} />
  );
}
/** Full width unless the caller sets a width. */
const width = (c?: string) => (/(^|\s)w-/.test(c ?? '') ? '' : 'w-full');
const control = 'rounded-md border border-line bg-white px-3 text-ink placeholder:text-muted/70 focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20 disabled:bg-side aria-invalid:border-red-500';
export const Input = ({ className, ...p }: ComponentProps<'input'>) => <input {...p} className={cx(control, width(className), 'h-9', className)} />;
export const Textarea = ({ className, ...p }: ComponentProps<'textarea'>) => <textarea rows={3} {...p} className={cx(control, width(className), 'py-2', className)} />;
export const Select = ({ className, ...p }: ComponentProps<'select'>) => <select {...p} className={cx(control, width(className), 'h-9', className)} />;

export function Field({ label, required, hint, error, children }: { label: string; required?: boolean; hint?: string; error?: string; children: (p: { id: string; 'aria-invalid'?: boolean; 'aria-describedby'?: string }) => ReactNode }) {
  const id = useId();
  const note = error ?? hint;
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className={cx('block font-medium', required && 'text-red-700')}>{label}{required && ' *'}</label>
      {children({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': note ? `${id}-note` : undefined })}
      {note && <p id={`${id}-note`} className={cx('text-xs', error ? 'text-red-700' : 'text-muted')}>{note}</p>}
    </div>
  );
}
export function Checkbox({ label, hint, ...p }: ComponentProps<'input'> & { label: ReactNode; hint?: string }) {
  return <label className="flex items-start gap-2.5"><input type="checkbox" {...p} className="mt-0.5 size-4 accent-brand" /><span>{label}{hint && <span className="block text-xs text-muted">{hint}</span>}</span></label>;
}
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)} className={cx('relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-50', checked ? 'bg-brand' : 'bg-slate-300')}>
      <span className={cx('absolute top-0.5 size-4 rounded-full bg-white shadow transition-[inset-inline-start]', checked ? 'start-4.5' : 'start-0.5')} />
    </button>
  );
}
const tones = { green: 'bg-emerald-50 text-emerald-800', gray: 'bg-slate-100 text-slate-700', red: 'bg-red-50 text-red-800', amber: 'bg-amber-50 text-amber-900' };
export const Badge = ({ tone = 'gray', children }: { tone?: keyof typeof tones; children: ReactNode }) => <span className={cx('inline-block whitespace-nowrap rounded px-2 py-0.5 text-xs font-medium', tones[tone])}>{children}</span>;
export const Spinner = () => <div role="status" aria-label="Loading" className="size-6 animate-spin rounded-full border-2 border-line border-t-brand" />;
export const ErrorNote = ({ error }: { error: Error | string | null | undefined }) => error ? <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-800">{typeof error === 'string' ? error : error.message}</p> : null;
export const Empty = ({ title, children }: { title: string; children?: ReactNode }) => <div className="px-6 py-16 text-center"><p className="text-base font-medium">{title}</p>{children && <div className="mx-auto mt-2 max-w-md text-muted">{children}</div>}</div>;

export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  return <header className="sticky top-0 z-10 flex min-h-16 flex-wrap items-center gap-3 border-b border-line bg-white px-5 py-3"><h1 className="me-auto text-xl font-semibold">{title}</h1>{children}</header>;
}
export function Section({ title, description, action, children }: { title: string; description?: string; action?: ReactNode; children: ReactNode }) {
  return <section className="border-b border-line px-5 py-6"><div className="mb-4 flex flex-wrap items-start gap-3"><div className="me-auto"><h2 className="text-base font-semibold">{title}</h2>{description && <p className="mt-1 max-w-2xl text-muted">{description}</p>}</div>{action}</div>{children}</section>;
}
export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: [T, string][] }) {
  return <div role="tablist" className="flex gap-6 border-b border-line px-5">{tabs.map(([k, label]) => <button key={k} role="tab" aria-selected={value === k} onClick={() => onChange(k)} className={cx('-mb-px border-b-2 py-3 font-medium', value === k ? 'border-brand text-ink' : 'border-transparent text-muted hover:text-ink')}>{label}</button>)}</div>;
}
export function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return <div className="overflow-x-auto"><table className="w-full min-w-max text-start"><thead className="border-b border-line bg-side text-xs text-muted"><tr>{head.map((h, i) => <th key={i} scope="col" className="px-5 py-2.5 text-start font-medium">{h}</th>)}</tr></thead><tbody className="divide-y divide-line">{children}</tbody></table></div>;
}
export const Td = ({ className, ...p }: ComponentProps<'td'>) => <td {...p} className={cx('px-5 py-3 align-middle', className)} />;
export function Pager({ page, size, total, onPage, t }: { page: number; size: number; total: number; onPage: (p: number) => void; t: (s: string) => string }) {
  if (total <= size) return null;
  return <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3"><span className="me-2 text-muted tabular-nums">{(page - 1) * size + 1}–{Math.min(page * size, total)} / {total}</span><Button disabled={page === 1} onClick={() => onPage(page - 1)}>{t('Previous')}</Button><Button disabled={page * size >= total} onClick={() => onPage(page + 1)}>{t('Next')}</Button></div>;
}

/** Native dialog: focus trap, Escape and background blocking come from the browser. */
export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={onClose} aria-label={title} className={cx('m-auto max-h-[92dvh] w-[calc(100%-2rem)] overflow-hidden rounded-lg bg-white p-0 shadow-xl backdrop:bg-black/40', wide ? 'max-w-4xl' : 'max-w-lg')}>
      <div className="flex max-h-[92dvh] flex-col"><div className="flex items-center border-b border-line py-3 ps-5 pe-3"><h2 className="me-auto text-base font-semibold">{title}</h2><Button variant="quiet" aria-label="Close" onClick={onClose}><X size={18} /></Button></div><div className="overflow-y-auto p-5">{children}</div></div>
    </dialog>
  );
}
export function Confirm({ title, action, onConfirm, onClose, children, danger, t }: { title: string; action: string; onConfirm: () => Promise<unknown>; onClose: () => void; children: ReactNode; danger?: boolean; t: (s: string) => string }) {
  const { run, busy, error } = useAction();
  return <Dialog title={title} onClose={onClose}><div className="space-y-4"><div className="text-muted">{children}</div><ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button variant={danger ? 'danger' : 'primary'} busy={busy} onClick={() => run(async () => { await onConfirm(); onClose(); })}>{action}</Button></div></div></Dialog>;
}
export function Secret({ value }: { value: string }) {
  const [done, setDone] = useState(false);
  return <div className="flex items-center gap-2 rounded-md border border-line bg-side py-1.5 ps-3 pe-1.5"><code dir="ltr" className="me-auto text-base select-all">{value}</code><Button variant="quiet" aria-label="Copy" onClick={async () => { await navigator.clipboard.writeText(value); setDone(true); }}>{done ? <Check size={16} /> : <Copy size={16} />}</Button></div>;
}

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const run = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError(e instanceof ApiError ? e : new ApiError(0, String((e as Error).message))); } finally { setBusy(false); }
  }, []);
  return { run, busy, error, fields: error?.fields ?? {} };
}
export function useLoad<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const latest = useRef(0);
  const reload = useCallback(async () => {
    if (!path) return;
    const n = ++latest.current; // an older, slower answer must not replace a newer one
    try { const d = await api<T>('GET', path); if (n === latest.current) { setData(d); setError(null); } } catch (e) { if (n === latest.current) setError(e as Error); }
  }, [path]);
  useEffect(() => { void reload(); }, [reload]);
  return { data, error, reload };
}
export function useDebounced<T>(value: T, ms = 250) {
  const [v, set] = useState(value);
  useEffect(() => { const h = setTimeout(() => set(value), ms); return () => clearTimeout(h); }, [value, ms]);
  return v;
}
export const Loading = ({ error }: { error?: Error | null }) => error ? <div className="p-5"><ErrorNote error={error} /></div> : <div className="grid place-items-center py-24"><Spinner /></div>;
