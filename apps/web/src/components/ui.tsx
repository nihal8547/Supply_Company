'use client';
import { ArrowDown, ArrowUp, ArrowUpDown, Check, ChevronDown, Copy, X } from 'lucide-react';
import { say } from '@/lib/arabic';
import { Children, cloneElement, isValidElement, useCallback, useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { api, ApiError } from '@/lib/api';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

const plain = 'border border-control bg-side hover:bg-line/60';
/** Links that look like buttons. */
export const linkButton = `inline-flex h-8.5 shrink-0 items-center gap-1.5 rounded-md px-3 font-medium ${plain}`;
export const buttonLink = `inline-flex h-8.5 shrink-0 items-center gap-1.5 rounded-md px-3 font-medium ${plain}`;
export const primaryLink = 'inline-flex h-8.5 shrink-0 items-center gap-1.5 rounded-md bg-brand px-3 font-medium text-white hover:bg-brand-dark';

export function Button({ variant = 'plain', className, busy, ...p }: ComponentProps<'button'> & { variant?: 'primary' | 'plain' | 'danger' | 'quiet'; busy?: boolean }) {
  return (
    <button type="button" {...p} disabled={p.disabled || busy} aria-busy={busy} className={cx(
      'inline-flex h-8.5 shrink-0 items-center justify-center gap-1.5 rounded-md px-3 font-medium transition-colors disabled:opacity-50',
      variant === 'primary' && 'bg-brand text-white hover:bg-brand-dark',
      variant === 'plain' && plain,
      variant === 'danger' && 'border border-red-200 bg-white text-red-700 hover:bg-red-50',
      variant === 'quiet' && 'px-2 text-muted hover:bg-black/5 hover:text-ink', className)} />
  );
}
/** Full width unless the caller sets a width. */
const width = (c?: string) => (/(^|\s)w-/.test(c ?? '') ? '' : 'w-full');
const control = 'rounded-md border border-control bg-white px-2.5 text-ink placeholder:text-muted/70 focus:border-brand focus:outline-none focus:ring-3 focus:ring-brand/15 disabled:bg-side aria-invalid:border-red-500';
export const Input = ({ className, ...p }: ComponentProps<'input'>) => <input {...p} className={cx(control, width(className), 'h-8.5', className)} />;
export const Textarea = ({ className, ...p }: ComponentProps<'textarea'>) => <textarea rows={3} {...p} className={cx(control, width(className), 'py-2', className)} />;
export const Select = ({ className, ...p }: ComponentProps<'select'>) => <select {...p} className={cx(control, width(className), 'h-8.5', className)} />;

export function Field({ label, required, hint, error, children }: { label: string; required?: boolean; hint?: string; error?: string; children: (p: { id: string; 'aria-invalid'?: boolean; 'aria-describedby'?: string }) => ReactNode }) {
  const id = useId();
  const note = error ?? hint;
  return (
    <div className="field">
      <label htmlFor={id} className={cx('field-label', required && 'text-red-700')}>{label}{required && '*'}</label>
      <div className="min-w-0">{children({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': note ? `${id}-note` : undefined })}
        {note && <p id={`${id}-note`} className={cx('mt-1 text-xs', error ? 'text-red-700' : 'text-muted')}>{note}</p>}</div>
    </div>
  );
}
export function Checkbox({ label, hint, ...p }: ComponentProps<'input'> & { label: ReactNode; hint?: string }) {
  return <label className="flex items-start gap-2.5"><input type="checkbox" {...p} className="mt-0.5 size-4 accent-brand" /><span>{label}{hint && <span className="block text-xs text-muted">{hint}</span>}</span></label>;
}
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)} className={cx('relative h-5 min-h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-50', checked ? 'bg-brand' : 'bg-slate-300')}>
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
  return <header className="sticky top-0 z-10 flex min-h-15 flex-wrap items-center gap-2.5 border-b border-line bg-white px-5 py-2.5"><h1 className="me-auto text-lg font-semibold">{title}</h1>{children}</header>;
}
export function Section({ title, description, action, children }: { title: string; description?: string; action?: ReactNode; children: ReactNode }) {
  return <section className="border-b border-line px-5 py-6"><div className="mb-4 flex flex-wrap items-start gap-3"><div className="me-auto"><h2 className="text-base font-semibold">{title}</h2>{description && <p className="mt-1 max-w-2xl text-muted">{description}</p>}</div>{action}</div>{children}</section>;
}
export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: [T, string][] }) {
  return <div role="tablist" className="flex gap-6 overflow-x-auto overflow-y-hidden border-b border-line px-5">{tabs.map(([k, label]) => <button key={k} role="tab" aria-selected={value === k} onClick={() => onChange(k)} className={cx('border-b-2 py-3 font-medium whitespace-nowrap', value === k ? 'border-brand text-ink' : 'border-transparent text-muted hover:text-ink')}>{label}</button>)}</div>;
}
/** Small capital headings on a tinted row, the same on every table. */
export const thead = 'border-y border-line bg-side text-[11px] tracking-wide text-muted uppercase [&_th]:whitespace-nowrap';
export interface Sorting { value: string; set: (sort: string) => void }
/** A heading that sorts by its column: once for the smallest or earliest first, again for the other way. */
export function SortHead({ label, by, sort }: { label: string; by?: string; sort?: Sorting }) {
  if (!by || !sort) return <>{label}</>;
  const on = sort.value.replace('-', '') === by;
  const down = on && sort.value.startsWith('-');
  return <button type="button" onClick={() => sort.set(on && !down ? `-${by}` : by)} className={cx('group/sort inline-flex items-center gap-1 font-semibold tracking-wide uppercase hover:text-ink', on && 'text-ink')}>{label}{on ? (down ? <ArrowDown size={12} /> : <ArrowUp size={12} />) : <ArrowUpDown size={12} className="opacity-0 group-hover/sort:opacity-60 group-focus-visible/sort:opacity-60" />}</button>;
}
export const ariaSort = (by: string | undefined, sort?: Sorting) => (by && sort && sort.value.replace('-', '') === by ? (sort.value.startsWith('-') ? 'descending' : 'ascending') : undefined);
/** Headings may name the column the server sorts by. On phones every row becomes a card that repeats the headings, unless `scroll` keeps the table. */
export function Table({ head, sort, scroll, children }: { head: (string | [label: string, by: string])[]; sort?: Sorting; scroll?: boolean; children: ReactNode }) {
  const heads = head.map((h) => (typeof h === 'string' ? ([h, undefined] as const) : h));
  const rows = scroll ? children : Children.map(children, (row) => isValidElement<{ children?: ReactNode }>(row) && row.type === 'tr'
    ? cloneElement(row, {}, Children.toArray(row.props.children).map((c, i) => (isValidElement<{ colSpan?: number; 'data-label'?: string }>(c) && !c.props.colSpan ? cloneElement(c, { 'data-label': say(heads[i]?.[0] ?? '') || undefined }) : c))) : row);
  return <div className="overflow-x-auto"><table className={cx('w-full text-start', scroll ? 'min-w-max' : 'cards md:min-w-max')}><thead className={thead}><tr>{heads.map(([h, by], i) => <th key={i} scope="col" aria-sort={ariaSort(by, sort)} className="px-5 py-2 text-start font-semibold"><SortHead label={h} by={by} sort={sort} /></th>)}</tr></thead><tbody className="divide-y divide-line">{rows}</tbody></table></div>;
}
export const Td = ({ className, ...p }: ComponentProps<'td'>) => <td {...p} className={cx(!/(^|\s)px-/.test(className ?? '') && 'px-5', 'py-3 align-middle', className)} />;
export function Pager({ page, size, total, onPage, t }: { page: number; size: number; total: number; onPage: (p: number) => void; t: (s: string) => string }) {
  if (total <= size) return null;
  return <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3"><span className="me-2 text-muted tabular-nums">{(page - 1) * size + 1}–{Math.min(page * size, total)} / {total}</span><Button disabled={page === 1} onClick={() => onPage(page - 1)}>{t('Previous')}</Button><Button disabled={page * size >= total} onClick={() => onPage(page + 1)}>{t('Next')}</Button></div>;
}

/** Native dialog: focus trap, Escape and background blocking come from the browser. */
export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={onClose} aria-label={title} className={cx('m-auto max-h-[92dvh] w-[calc(100%-2rem)] overflow-hidden rounded-lg bg-white p-0 shadow-xl backdrop:bg-black/50', wide ? 'max-w-4xl' : 'max-w-lg', 'stack')}>
      <div className="flex max-h-[92dvh] flex-col"><div className="flex items-center border-b border-line py-3 ps-5 pe-3"><h2 className="me-auto text-base font-semibold">{title}</h2><Button variant="quiet" aria-label="Close" onClick={onClose}><X size={18} /></Button></div><div className="overflow-y-auto p-5">{children}</div></div>
    </dialog>
  );
}
/** Slides up from the bottom of a phone, within reach of the thumb. */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); }, []);
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }} aria-label={title} className="mx-0 mt-auto mb-0 max-h-[80dvh] w-full max-w-none overflow-hidden rounded-t-2xl bg-white p-0 shadow-xl backdrop:bg-black/50">
      <div className="flex max-h-[80dvh] flex-col"><div className="flex items-center border-b border-line py-2 ps-5 pe-3"><h2 className="me-auto text-base font-semibold">{title}</h2><Button variant="quiet" aria-label="Close" onClick={onClose}><X size={20} /></Button></div><div className="overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">{children}</div></div>
    </dialog>
  );
}
export function Confirm({ title, action, onConfirm, onClose, children, danger, t }: { title: string; action: string; onConfirm: () => Promise<unknown>; onClose: () => void; children: ReactNode; danger?: boolean; t: (s: string) => string }) {
  const { run, busy, error } = useAction();
  return <Dialog title={title} onClose={onClose}><div className="space-y-4"><div className="text-muted">{children}</div><ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button variant={danger ? 'danger' : 'primary'} busy={busy} onClick={() => run(async () => { await onConfirm(); onClose(); })}>{action}</Button></div></div></Dialog>;
}
export function Secret({ value }: { value: string }) {
  const [done, setDone] = useState(false);
  return <div className="flex items-center gap-2 rounded-md border border-line bg-side py-1.5 ps-3 pe-1.5"><code dir="ltr" className="me-auto min-w-0 text-base break-all select-all">{value}</code><Button variant="quiet" aria-label="Copy" onClick={async () => { await navigator.clipboard.writeText(value); setDone(true); }}>{done ? <Check size={16} /> : <Copy size={16} />}</Button></div>;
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
/** Asks again every few seconds while the page is on screen. */
export function useEvery(ms: number, fn: () => unknown) {
  const last = useRef(fn);
  useEffect(() => { last.current = fn; });
  useEffect(() => { const h = setInterval(() => { if (!document.hidden) void last.current(); }, ms); return () => clearInterval(h); }, [ms]);
}
export function useDebounced<T>(value: T, ms = 250) {
  const [v, set] = useState(value);
  useEffect(() => { const h = setTimeout(() => set(value), ms); return () => clearTimeout(h); }, [value, ms]);
  return v;
}
export const Loading = ({ error }: { error?: Error | null }) => error ? <div className="p-5"><ErrorNote error={error} /></div> : <div className="grid place-items-center py-24"><Spinner /></div>;

const STATUS: Record<string, string> = { approved: 'text-emerald-700', accepted: 'text-emerald-700', posted: 'text-sky-700', sent: 'text-sky-700', new: 'text-sky-700', won: 'text-emerald-700', active: 'text-emerald-700', loaded: 'text-emerald-700', waiting: 'text-amber-700', done: 'text-emerald-700', paid: 'text-emerald-700', delivered: 'text-emerald-700', invoiced: 'text-emerald-700', converted: 'text-emerald-700', pending_approval: 'text-amber-700', in_progress: 'text-amber-700', quoted: 'text-violet-700', partially_delivered: 'text-amber-700', overdue: 'text-orange-700', rejected: 'text-red-700', lost: 'text-red-700', expired: 'text-red-700' };
export const words = (s: string) => s.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase());
/** Coloured capitals without a box, as in the lists. */
export const Status = ({ value, children }: { value: string; children?: ReactNode }) => <span className={cx('text-xs font-medium whitespace-nowrap uppercase', STATUS[value] ?? 'text-muted')}>{children ?? words(value)}</span>;
/** Secondary actions behind one button. */
export function Menu({ label, bare, children }: { label: ReactNode; bare?: boolean; children: ReactNode }) {
  return (
    <details className="menu relative" onClick={(e) => { if ((e.target as HTMLElement).closest('a,button')) e.currentTarget.open = false; }} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}>
      <summary className={cx('inline-flex h-8.5 items-center gap-1.5 rounded-md font-medium', bare ? '-ms-2 px-2 hover:bg-side' : `px-3 ${plain}`)}>{label}<ChevronDown size={15} className={bare ? 'text-brand' : 'text-muted'} /></summary>
      <div className={cx(bare ? 'start-0' : 'end-0', 'absolute z-20 mt-1 max-h-96 w-56 overflow-y-auto rounded-md border border-line bg-white p-1.5 shadow-lg [&>*]:block [&>*]:w-full [&>*]:rounded [&>*]:px-2.5 [&>*]:py-2 [&>*]:text-start [&>*:hover]:bg-brand [&>*:hover]:text-white')}>{children}</div>
    </details>
  );
}
/** A label and value pair on detail pages. Empty values are left out. */
export const Fact = ({ label, children }: { label: string; children?: ReactNode }) => (children === null || children === undefined || children === '' || children === false ? null : <div><dt className="text-xs text-muted">{label}</dt><dd className="mt-0.5 break-words">{children}</dd></div>);

/** Heading of an open record: title, close button, and one strip with everything that can be done with it. */
/** Why the second step of "save and post" failed: the draft is saved, so its page opens and says what is left to do. */
let carried: Error | null = null;
export const carry = (e: Error) => { carried = e; };
function Carried() {
  const [error, setError] = useState<Error | null>(() => { const e = carried; carried = null; return e; });
  useEffect(() => { if (!error) return; const done = () => setError(null); addEventListener('click', done); return () => removeEventListener('click', done); }, [error]);
  return error && <div className="px-5 py-3"><ErrorNote error={new Error(`Saved as a draft. ${error.message}`)} /></div>;
}
export function RecordHeader({ title, sub, onClose, children }: { title: ReactNode; sub?: ReactNode; onClose: () => void; children?: ReactNode }) {
  return (
    <header className="sticky top-0 z-10 bg-white">
      <div className="flex min-h-15 items-center gap-3 px-5 py-2.5"><div className="me-auto min-w-0">{sub && <p className="text-xs text-muted">{sub}</p>}<h1 className="truncate text-lg font-semibold">{title}</h1></div><Button variant="quiet" aria-label="Close" className="max-lg:hidden" onClick={onClose}><X size={19} /></Button></div>
      {children && <div className="strip">{children}</div>}
      <Carried />
    </header>
  );
}
/** The one thing to do now, above the document. */
export const NextStep = ({ children, action }: { children: ReactNode; action: ReactNode }) => <div className="mx-5 mt-5 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-lg border border-line bg-white px-4 py-3 shadow-xs"><p className="me-auto"><b className="me-2 text-xs tracking-wide text-brand uppercase">What’s next?</b>{children}</p>{action}</div>;
/** Save bar that stays at the bottom of long forms. */
export const FormFoot = ({ children }: { children: ReactNode }) => <div className="form-foot">{children}</div>;
