'use client';
import { FileText, Paperclip, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { api } from '@/lib/api';
import { KINDS, shrink } from '@/lib/files';
import { useMe } from '../me';
import { Button, Confirm, ErrorNote, useAction } from '../ui';

export interface OrderFile { id: string; file_name: string; size_bytes: number; created_at: string }
/** The customer's own purchase order (LPO), kept with the sales order. */
export function OrderFiles({ order, files, open, onDone }: { order: string; files: OrderFile[]; open: boolean; onDone: () => Promise<void> }) {
  const { t, can, date } = useMe();
  const picker = useRef<HTMLInputElement>(null);
  const [remove, setRemove] = useState<OrderFile | null>(null);
  const { run, busy, error } = useAction();
  const may = can('sales_orders:edit');
  if (!files.length && !(may && open)) return null;
  const add = (list: File[]) => run(async () => {
    try {
      for (const f of list) {
        if (!KINDS.includes(f.type)) throw new Error('Only PDF files and photos can be attached.');
        const u = await shrink(f);
        if (u.data.length > 6_990_000) throw new Error(`${f.name} is larger than 5 MB.`);
        await api('POST', `/sales-orders/${order}/files`, { ...u, name: u.name.slice(-150) });
      }
    } finally { if (list.length) await onDone(); }
  });
  return <section className="mx-auto max-w-3xl px-5 pt-8 sm:px-0">
    <div className="flex items-center"><h2 className="me-auto font-semibold">Customer’s order (LPO)</h2>{may && open && files.length < 5 && <><input ref={picker} type="file" multiple accept={KINDS.join()} aria-label="Attach the customer’s order" className="sr-only" tabIndex={-1} onChange={(e) => { const list = Array.from(e.target.files ?? []); e.target.value = ''; void add(list); }} /><Button busy={busy} onClick={() => picker.current?.click()}><Paperclip size={14} />Attach file</Button></>}</div>
    {error && <div className="mt-3"><ErrorNote error={error} /></div>}
    {files.length ? <ul className="mt-3 divide-y divide-line rounded-md border border-line bg-white">{files.map((f) => <li key={f.id} className="flex items-center gap-2.5 py-1.5 ps-4 pe-2"><FileText size={16} className="shrink-0 text-muted" /><a className="min-w-0 truncate text-brand hover:underline" href={`/api/v1/sales-orders/${order}/files/${f.id}`} target="_blank" rel="noopener">{f.file_name}</a><span className="me-auto shrink-0 text-xs text-muted">{date(f.created_at)}</span>{may && <Button variant="quiet" aria-label={`Remove ${f.file_name}`} onClick={() => setRemove(f)}><Trash2 size={16} /></Button>}</li>)}</ul>
      : <p className="mt-2 text-muted">Keep the customer’s purchase order here, as a PDF or a photo.</p>}
    {remove && <Confirm t={t} danger title={`Remove ${remove.file_name}?`} action="Remove" onClose={() => setRemove(null)} onConfirm={async () => { await api('DELETE', `/sales-orders/${order}/files/${remove.id}`); await onDone(); }}>The file is deleted. This can’t be undone.</Confirm>}
  </section>;
}
