'use client';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { FilterButton, FilterChips, sorting, useList } from '@/components/filters';
import { useMe } from '@/components/me';
import { Picker } from '@/components/picker';
import { Button, cx, Dialog, Empty, ErrorNote, Field, Input, Loading, PageHeader, Pager, Select, Table, Tabs, Td, Textarea, useAction, useLoad } from '@/components/ui';
import { api } from '@/lib/api';
import { localInput } from '@/lib/time';
import type { Customer, Named } from '@/lib/types';

interface Row { id: string; customer_id: string; customer: string; phone: string | null; quotation_id: string | null; quotation: { number: string; status: string; total: string } | null; due_at: string; attempt: number; notes: string | null }
export default function FollowUps() {
  const { t, can, date } = useMe();
  const list = useList(['state']);
  const tab = list.value('state') === 'done' ? 'done' : 'open';
  const { data, error, reload } = useLoad<{ total: number; rows: Row[] }>(`/follow-ups?${list.args}`);
  const [adding, setAdding] = useState(false);
  const [done, setDone] = useState<Row | null>(null);
  const router = useRouter();
  const asked = useSearchParams().has('new');
  useEffect(() => { if (asked) { setAdding(true); router.replace(location.pathname); } }, [asked, router]);
  return <>
    <PageHeader title={t('Follow-ups')}><FilterButton list={list} filters={[]} sorts={[['due_at', 'When'], ['customer', 'Customer'], ['attempt', 'Attempt']]} />{can('follow_ups:create') && <Button variant="primary" onClick={() => setAdding(true)}><Plus size={16} />{t('New')}</Button>}</PageHeader>
    <Tabs value={tab} onChange={(x) => list.go({ state: x === 'done' ? x : '' })} tabs={[['open', 'To do'], ['done', 'Done']]} />
    <FilterChips list={list} filters={[]} className="px-5 pt-3" />
    {!data ? <Loading error={error} /> : !data.rows.length ? <Empty title="No follow-ups here">Plan when to contact a customer again about a quotation.</Empty> : <Table sort={sorting(list)} head={[['Customer', 'customer'], ['When', 'due_at'], 'Quotation', 'Notes', '']}>{data.rows.map((f) => <tr key={f.id}>
      <Td><Link className="font-medium text-brand hover:underline" href={`/customers/${f.customer_id}`}>{f.customer}</Link>{f.phone && <p><a dir="ltr" className="text-xs text-muted" href={`tel:${f.phone}`}>{f.phone}</a></p>}</Td><Td className={cx(tab === 'open' && new Date(f.due_at) < new Date() && 'text-red-700')}>{date(f.due_at, true)}</Td>
      <Td>{f.quotation && <Link className="text-brand hover:underline" href={`/quotations/${f.quotation_id}`}>{f.quotation.number}</Link>}</Td><Td className="max-w-sm">{f.notes}</Td><Td className="text-end">{tab === 'open' && can('follow_ups:edit') && <Button onClick={() => setDone(f)}>Done</Button>}</Td></tr>)}</Table>}
    {data && <Pager t={t} page={list.page} size={25} total={data.total} onPage={(n) => list.go({ page: String(n) })} />}
    {adding && <Add onClose={() => setAdding(false)} onDone={reload} />}
    {done && <Finish f={done} onClose={() => setDone(null)} onDone={reload} />}
  </>;
}
function Add({ onClose, onDone }: { onClose: () => void; onDone: () => Promise<void> }) {
  const { t, can } = useMe();
  const [customer, setCustomer] = useState<Named | null>(null);
  const [v, set] = useState({ quotation_id: '', due_at: localInput(new Date(Date.now() + 86_400_000).toISOString()), notes: '' });
  const quotations = useLoad<{ rows: { id: string; number: string; status: string }[] }>(customer && can('quotations:view') ? `/quotations?customer_id=${customer.id}&size=50` : null);
  const { run, busy, error } = useAction();
  return <Dialog title="New follow-up" onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { if (!customer) throw new Error('Choose a customer'); await api('POST', '/follow-ups', { customer_id: customer.id, quotation_id: v.quotation_id || null, due_at: new Date(v.due_at).toISOString(), notes: v.notes }); await onDone(); onClose(); }); }}>
    <Field label="Customer" required>{(p) => <Picker<Customer> {...p} path="/customers?active=true" value={customer} onChange={(c) => { setCustomer(c); set({ ...v, quotation_id: '' }); }} />}</Field>
    <Field label="Quotation">{(p) => <Select {...p} disabled={!customer} value={v.quotation_id} onChange={(e) => set({ ...v, quotation_id: e.target.value })}><option value="">None</option>{customer && quotations.data?.rows.filter((q) => ['approved', 'sent'].includes(q.status)).map((q) => <option key={q.id} value={q.id}>{q.number}</option>)}</Select>}</Field>
    <Field label="When" required>{(p) => <Input {...p} type="datetime-local" required value={v.due_at} onChange={(e) => set({ ...v, due_at: e.target.value })} />}</Field><Field label="Notes">{(p) => <Textarea {...p} value={v.notes} onChange={(e) => set({ ...v, notes: e.target.value })} />}</Field>
    <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>;
}
function Finish({ f, onClose, onDone }: { f: Row; onClose: () => void; onDone: () => Promise<void> }) {
  const { t } = useMe();
  const [notes, setNotes] = useState(f.notes ?? '');
  const { run, busy, error } = useAction();
  return <Dialog title={`Follow-up with ${f.customer}`} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('POST', `/follow-ups/${f.id}/done`, { notes }); await onDone(); onClose(); }); }}><Field label="What did they say?">{(p) => <Textarea {...p} autoFocus value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field><ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>Mark as done</Button></div></form></Dialog>;
}
