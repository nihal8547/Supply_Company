'use client';
import { Plus, Trash2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { api, ApiError } from '@/lib/api';
import type { Item } from '@/lib/types';
import { useMe } from '../me';
import { ScanInput } from '../scanner';
import { Button, cx, Field, Select, useLoad } from '../ui';

export interface Warehouse { id: string; name: string; code: string; branch_id: string | null; branch: string | null; is_active: boolean; is_van: boolean }
/** Places that hold stock. With only one there is nothing to choose, so pages leave the field out. */
export function useWarehouses(all = false): Warehouse[] {
  const { can } = useMe();
  const { data } = useLoad<Warehouse[]>(['stock', 'delivery_notes', 'goods_receipts', 'transfers', 'stock_counts', 'purchase_orders', 'sales_orders', 'invoices'].some((m) => can(`${m}:view`)) ? '/warehouses' : null);
  return (data ?? []).filter((w) => all || w.is_active);
}
export function WarehouseField({ value, onChange, label = 'Warehouse', always, except, error, required }: { value: string; onChange: (id: string) => void; label?: string; always?: boolean; except?: string; error?: string; required?: boolean }) {
  const list = useWarehouses();
  if (list.length < 2 && !always) return null;
  return <Field label={label} error={error} required={required}>{(p) => <Select {...p} required={required} value={value} onChange={(e) => onChange(e.target.value)}><option value="">{required ? 'Choose' : 'Main warehouse of the branch'}</option>{list.filter((w) => w.id !== except).map((w) => <option key={w.id} value={w.id}>{w.name}{w.is_van ? ' (van)' : ''}</option>)}</Select>}</Field>;
}
interface BatchRow { id: string; batch_number: string; expires_on: string | null; on_hand: string; unit: string }
/** Batches of an item that are in stock. Left on automatic, the one that expires first goes out first. */
export function BatchSelect({ item, warehouse, value, onChange, label, none = 'First to expire' }: { item: string; /** What happens when nothing is chosen. */ none?: string; warehouse?: string; value: string; onChange: (id: string) => void; label: string }) {
  const { can, date } = useMe();
  const { data } = useLoad<{ rows: BatchRow[] }>(can('batches:view') ? `/batches?item_id=${item}&size=100${warehouse ? `&warehouse_id=${warehouse}` : ''}` : null);
  if (!data?.rows.length && !value) return null;
  return <Select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}><option value="">{none}</option>{data?.rows.map((b) => <option key={b.id} value={b.id}>{b.batch_number}{b.expires_on ? ` · ${date(b.expires_on)}` : ''} · {Number(b.on_hand)}</option>)}</Select>;
}
export interface Scanned { item: Item; unit_id: string; batch_number?: string | null; expires_on?: string | null; manufactured_on?: string | null; quantity?: string | null }
/** Scan field that finds the item, and with GS1 codes also its batch and expiry date. */
export function ItemScan({ onItem, hint }: { onItem: (s: Scanned) => string | void; hint?: string }) {
  const [note, setNote] = useState(hint ?? '');
  const scan = async (code: string) => {
    try { const s = await api<Scanned>('GET', `/items/barcode/${encodeURIComponent(code)}`); setNote(onItem(s) || `${s.item.name} added`); } catch (e) { setNote(e instanceof ApiError && e.status === 404 ? `No item has the barcode ${code}` : (e as Error).message); }
  };
  return <div className="mb-4 max-w-md"><ScanInput onScan={(c) => void scan(c)} />{note && <p role="status" className="mt-1.5 text-muted">{note}</p>}</div>;
}
/** The table of lines on a form. On phones each line stacks, with the headings as small labels. `cols` is a CSS grid without the last, narrow column for the bin. */
export function LineTable<L extends { key: number }>({ title = 'Item table', cols, heads, lines, cells, onRemove, onAdd, addLabel = 'Add line', end = [] }: {
  title?: string; cols: string; heads: string[]; lines: L[]; cells: (l: L, n: number) => ReactNode[]; onRemove?: (l: L) => void; onAdd?: () => void; addLabel?: string; /** Headings that stand at the end of their column. */ end?: string[];
}) {
  const style = { '--cols': `${cols} 2.5rem` } as React.CSSProperties;
  return <div style={style}>
    <h2 className="rounded-t-md border border-b-0 border-line bg-side px-3 py-2.5 font-semibold">{title}</h2>
    <div className="line-grid hidden border border-line px-3 py-2 text-[11px] font-semibold tracking-wide text-muted uppercase md:grid">{heads.map((h) => <span key={h} className={cx(end.includes(h) && 'text-end')}>{h}</span>)}<span /></div>
    <ul className="divide-y divide-line border border-line md:border-t-0">{lines.map((l, n) => <li key={l.key} className="line-grid relative grid items-start px-3 py-3">
      {cells(l, n).map((c, i) => <div key={i} className={cx('min-w-0', i === 0 && 'max-md:col-span-2 max-md:pe-10', !c && 'max-md:hidden')}>{i > 0 && c && <span aria-hidden className="mb-1 block text-xs text-muted md:hidden">{heads[i]}</span>}{c}</div>)}
      <div className="max-md:absolute max-md:end-1 max-md:top-2">{onRemove && <Button variant="quiet" aria-label={`Remove line ${n + 1}`} onClick={() => onRemove(l)}><Trash2 size={16} className="shrink-0" /></Button>}</div>
    </li>)}</ul>
    {onAdd && <Button className="mt-3" onClick={onAdd}><Plus size={16} />{addLabel}</Button>}
  </div>;
}
export const isNumber = (s: string, zero = false) => /^\d+(\.\d{1,4})?$/.test(s) && (zero || Number(s) > 0);
export const plain = (v: string | number | null | undefined) => (v == null ? '' : String(Number(v)));
export const dateOnly = (v: string | null | undefined) => v?.slice(0, 10) ?? '';
