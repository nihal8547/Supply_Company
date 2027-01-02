'use client';
import { Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { QuickCustomer } from '@/components/customers';
import { useMe } from '@/components/me';
import { Picker } from '@/components/picker';
import { FormPage, Records } from '@/components/records';
import { Reason } from '@/components/sales/detail';
import { ItemScan } from '@/components/stock/parts';
import { Button, Confirm, cx, ErrorNote, Fact, Field, Input, Loading, Menu, RecordHeader, Section, Select, Status, Table, Td, Textarea, useAction, useLoad, words, linkButton, primaryLink, FormFoot } from '@/components/ui';
import { api } from '@/lib/api';
import { unitsOf, type Customer, type Item, type Named } from '@/lib/types';

const STATUSES = ['new', 'in_progress', 'quoted', 'won', 'lost'];
const SOURCES = ['manual', 'phone', 'whatsapp', 'email', 'website', 'walk_in'];
interface Row { id: string; number: string; subject: string; status: string; customer: string | null; contact_name: string | null; assignee: string | null; source: string; created_at: string }
interface Full extends Omit<Row, 'customer'> { chat_id: string | null; customer: Named | null; contact_phone: string | null; contact_email: string | null; notes: string | null; lost_reason: string | null; assigned_to: string | null; items: { id: string; item_id: string | null; unit_id: string | null; description: string; quantity: string; item: { name: string; sku: string } | null; unit: string | null }[]; quotations: { id: string; number: string; status: string }[] }

export default function Enquiries() {
  const { date } = useMe();
  const who = (r: Row) => r.customer ?? r.contact_name ?? '–';
  return <Records<Row> module="enquiries" path="/enquiries" title="Enquiries" one="enquiry" name={(r) => r.number}
    columns={[{ head: 'Number', sort: 'number', cell: (r) => r.number }, { head: 'Subject', sort: 'subject', cell: (r) => <span className="block max-w-80 truncate">{r.subject}</span> }, { head: 'From', cell: who }, { head: 'Status', sort: 'status', cell: (r) => <Status value={r.status} /> }, { head: 'Handled by', sort: 'assignee', cell: (r) => r.assignee }, { head: 'Received', sort: 'created_at', cell: (r) => date(r.created_at) }]}
    line={(r) => ({ title: r.subject, sub: `${who(r)} · ${date(r.created_at)}`, subEnd: <Status value={r.status} /> })} filter={{ name: 'status', options: STATUSES.map((s) => [s, words(s)]) }}
    filters={[{ name: 'source', label: 'Came by', options: SOURCES.map((s) => [s, s === 'manual' ? 'Other' : words(s)]) }, { name: 'assigned_to', label: 'Handled by', from: { path: '/enquiries/assignees' } }, { name: 'from', label: 'From date', date: true }, { name: 'to', label: 'To date', date: true }]}
    board={(args) => <Board args={args} />} detail={(id, changed) => <Detail id={id} changed={changed} />} form={(id) => <Load key={id} id={id} />} empty="Write down what a customer asks for, then turn it into a quotation." />;
}
interface Card { id: string; number: string; subject: string; contact_name: string | null; customer: string | null; assignee: string | null; source: string; status: string; created_at: string; items: number }
/** Enquiries by step. A card is dragged to the next step, or moved with its menu on a phone. */
function Board({ args }: { args: string }) {
  const { t, can, date } = useMe();
  const { data, error, reload } = useLoad<{ columns: { status: string; total: number; rows: Card[] }[] }>(`/enquiries/board?${args}`);
  const [over, setOver] = useState<string | null>(null);
  const [lost, setLost] = useState<string | null>(null);
  const { run, error: failed } = useAction();
  if (!data) return <Loading error={error} />;
  const move = async (id: string, status: string, lost_reason?: string) => { await api('POST', `/enquiries/${id}/status`, { status, ...(lost_reason && { lost_reason }) }); await reload(); };
  const to = (id: string, from: string, status: string) => { if (from === status) return; if (status === 'lost') setLost(id); else void run(() => move(id, status)); };
  return <div className="border-t border-line">
    {failed && <div className="p-5 pb-0"><ErrorNote error={failed} /></div>}
    <div className="flex snap-x gap-3 overflow-x-auto p-5">{data.columns.map((c) => <section key={c.status} aria-label={words(c.status)} className={cx('w-72 shrink-0 snap-start rounded-md border p-2', over === c.status ? 'border-brand bg-brand-soft' : 'border-line bg-side')}
      onDragOver={(e) => { if (can('enquiries:edit')) { e.preventDefault(); setOver(c.status); } }} onDragLeave={() => setOver(null)} onDrop={(e) => { e.preventDefault(); setOver(null); const [id, from] = e.dataTransfer.getData('text/plain').split(' '); if (id && from) to(id, from, c.status); }}>
      <h2 className="flex items-center justify-between px-2 pt-1 pb-2 font-semibold">{t(words(c.status))}<span className="text-muted tabular-nums">{c.total}</span></h2>
      <ul className="space-y-2">{c.rows.map((r) => <li key={r.id} draggable={can('enquiries:edit')} onDragStart={(e) => { e.dataTransfer.setData('text/plain', `${r.id} ${r.status}`); e.dataTransfer.effectAllowed = 'move'; }} className="rounded-md border border-line bg-white p-3">
        <Link href={`/enquiries/${r.id}`} className="line-clamp-2 font-medium break-words hover:text-brand">{r.subject}</Link>
        <p className="mt-1 truncate text-[13px] text-muted">{r.customer ?? r.contact_name ?? '–'}</p>
        <div className="mt-2 flex items-center justify-between gap-2 text-xs text-muted"><span className="truncate">{date(r.created_at)}{r.assignee && ` · ${r.assignee}`}</span>
          {can('enquiries:edit') && <select aria-label={`${t('Status')} ${r.number}`} className="shrink-0 rounded border border-line bg-white px-1 py-0.5 text-ink" value={r.status} onChange={(e) => to(r.id, r.status, e.target.value)}>{STATUSES.map((s) => <option key={s} value={s}>{t(words(s))}</option>)}</select>}</div>
      </li>)}</ul>
      {c.total > c.rows.length && <Link href={`/enquiries?status=${c.status}`} className="block px-2 pt-2 text-brand hover:underline">{t('Show all')} ({c.total})</Link>}
    </section>)}</div>
    {lost && <Reason title="Why was it lost?" action="Mark as lost" onClose={() => setLost(null)} onSave={(r) => move(lost, 'lost', r)} />}
  </div>;
}
function Detail({ id, changed }: { id: string; changed: () => void }) {
  const { t, can, date } = useMe();
  const router = useRouter();
  const { data: e, error, reload } = useLoad<Full>(`/enquiries/${id}`);
  const [ask, setAsk] = useState<'lost' | 'delete' | null>(null);
  const { run, error: failed } = useAction();
  if (!e) return <Loading error={error} />;
  const mark = async (status: string, lost_reason?: string) => { await api('POST', `/enquiries/${id}/status`, { status, ...(lost_reason && { lost_reason }) }); await reload(); changed(); };
  return <>
    <RecordHeader title={e.number} onClose={() => router.push('/enquiries')}>
      {can('quotations:create') && e.status !== 'won' && <Link href={`/quotations/new?enquiry=${id}`} className={primaryLink}>Make quotation</Link>}
      {e.chat_id && <Link href={`/inbox/${e.chat_id}`} className={linkButton}>Open the chat</Link>}
      {can('enquiries:edit') && <><Link href={`/enquiries/${id}/edit`} className={linkButton}>{t('Edit')}</Link><Menu label="Status">{STATUSES.filter((s) => s !== e.status).map((s) => <button key={s} onClick={() => (s === 'lost' ? setAsk('lost') : void run(() => mark(s)))}>{words(s)}</button>)}</Menu></>}
      {can('enquiries:delete') && <Button variant="danger" onClick={() => setAsk('delete')}>{t('Delete')}</Button>}
    </RecordHeader>
    {failed && <div className="p-5 pb-0"><ErrorNote error={failed} /></div>}
    <div className="border-b border-line px-5 py-6"><h2 className="text-lg font-semibold">{e.subject}</h2>{e.notes && <p className="mt-2 max-w-3xl whitespace-pre-line">{e.notes}</p>}
      <dl className="mt-5 grid gap-x-8 gap-y-4 sm:grid-cols-3"><Fact label={t('Status')}><Status value={e.status} /></Fact><Fact label="Customer">{e.customer && <Link className="text-brand hover:underline" href={`/customers/${e.customer.id}`}>{e.customer.name}</Link>}</Fact><Fact label="Asked by">{e.contact_name}</Fact><Fact label={t('Phone')}>{e.contact_phone && <a dir="ltr" className="text-brand" href={`tel:${e.contact_phone}`}>{e.contact_phone}</a>}</Fact><Fact label={t('Email')}>{e.contact_email && <a dir="ltr" className="text-brand" href={`mailto:${e.contact_email}`}>{e.contact_email}</a>}</Fact><Fact label="Came by">{words(e.source)}</Fact><Fact label="Handled by">{e.assignee}</Fact><Fact label="Received">{date(e.created_at, true)}</Fact><Fact label="Lost because">{e.lost_reason}</Fact></dl></div>
    {!!e.items.length && <Table head={['Item', 'Quantity']}>{e.items.map((i) => <tr key={i.id}><Td>{i.item ? <>{i.item.name}<p className="text-xs text-muted">{i.item.sku}</p></> : <>{i.description}<p className="text-xs text-amber-900">Not matched to an item</p></>}</Td><Td>{Number(i.quantity)} {i.unit}</Td></tr>)}</Table>}
    {!!e.quotations.length && <Section title="Quotations"><ul className="space-y-2">{e.quotations.map((q) => <li key={q.id} className="flex items-center gap-3"><Link className="font-medium text-brand hover:underline" href={`/quotations/${q.id}`}>{q.number}</Link><Status value={q.status} /></li>)}</ul></Section>}
    {ask === 'lost' && <Reason title="Why was it lost?" action="Mark as lost" onClose={() => setAsk(null)} onSave={(r) => mark('lost', r)} />}
    {ask === 'delete' && <Confirm t={t} danger title={`Delete ${e.number}?`} action={t('Delete')} onClose={() => setAsk(null)} onConfirm={async () => { await api('DELETE', `/enquiries/${id}`); changed(); router.push('/enquiries'); }}>You can bring it back from Trash for 30 days.</Confirm>}
  </>;
}
function Load({ id }: { id: string | null }) {
  const preset = useSearchParams().get('customer');
  const { data, error } = useLoad<Full>(id ? `/enquiries/${id}` : null);
  const customer = useLoad<Customer>(!id && preset ? `/customers/${preset}` : null);
  if ((id && !data) || (!id && preset && !customer.data)) return <Loading error={error ?? customer.error} />;
  return <Form id={id} e={data} preset={customer.data} />;
}
interface Line { item_id: string | null; name: string; units: { id: string; symbol: string }[]; unit_id: string | null; description: string; quantity: string }
function Form({ id, e, preset }: { id: string | null; e: Full | null; preset: Named | null }) {
  const { t, can } = useMe();
  const router = useRouter();
  const people = useLoad<Named[]>('/enquiries/assignees');
  const [customer, setCustomer] = useState<Named | null>(e?.customer ?? preset);
  const [adding, setAdding] = useState<string | null>(null);
  const [v, setV] = useState({ subject: e?.subject ?? '', contact_name: e?.contact_name ?? '', contact_phone: e?.contact_phone ?? '', contact_email: e?.contact_email ?? '', source: e?.source ?? 'manual', assigned_to: e?.assigned_to ?? '', notes: e?.notes ?? '' });
  const [lines, setLines] = useState<Line[]>((e?.items ?? []).map((i) => ({ item_id: i.item_id, name: i.item?.name ?? '', units: i.unit_id ? [{ id: i.unit_id, symbol: i.unit ?? '' }] : [], unit_id: i.unit_id, description: i.description, quantity: String(Number(i.quantity)) })));
  const { run, busy, error, fields } = useAction();
  const f = (k: keyof typeof v, label: string, required = false, type?: string) => <Field label={label} required={required} error={fields[k]}>{(p) => <Input {...p} type={type} required={required} value={v[k]} onChange={(x) => setV({ ...v, [k]: x.target.value })} />}</Field>;
  const change = (i: number, c: Partial<Line>) => setLines(lines.map((x, k) => (k === i ? { ...x, ...c } : x)));
  return (
    <FormPage title={id ? `Edit ${e!.number}` : 'New enquiry'} back={id ? `/enquiries/${id}` : '/enquiries'}>
      <form className="form-body space-y-6" onSubmit={(x) => { x.preventDefault(); void run(async () => { const r = await api<{ id: string }>(id ? 'PATCH' : 'POST', id ? `/enquiries/${id}` : '/enquiries', { ...v, assigned_to: v.assigned_to || null, customer_id: customer?.id ?? null, items: lines.map(({ item_id, unit_id, description, quantity }) => ({ item_id, unit_id, description, quantity })) }); router.push(`/enquiries/${r.id}`); }); }}>
        <div className="grid gap-x-10 gap-y-4 lg:grid-cols-2">
          <div className="lg:col-span-2">{f('subject', 'What do they need?', true)}</div>
          <Field label="Customer" hint="Leave empty for someone new.">{(p) => <Picker<Customer> {...p} clearable path="/customers?active=true" value={customer} onChange={setCustomer} onCreate={can('customers:create') ? setAdding : undefined} />}</Field>{f('contact_name', 'Name of the person', !customer)}{f('contact_phone', t('Phone'), false, 'tel')}{f('contact_email', t('Email'), false, 'email')}
          <Field label="Came by">{(p) => <Select {...p} value={v.source} onChange={(x) => setV({ ...v, source: x.target.value })}>{SOURCES.map((s) => <option key={s} value={s}>{s === 'manual' ? 'Other' : words(s)}</option>)}</Select>}</Field>
          <Field label="Handled by">{(p) => <Select {...p} value={v.assigned_to} onChange={(x) => setV({ ...v, assigned_to: x.target.value })}><option value="">Me</option>{people.data?.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select>}</Field>
        </div>
        <Field label="Notes">{(p) => <Textarea {...p} rows={4} value={v.notes} onChange={(x) => setV({ ...v, notes: x.target.value })} />}</Field>
        <div className="space-y-3"><h2 className="text-base font-semibold">Items asked for</h2>
          {lines.map((l, i) => <div key={i} className="grid grid-cols-[1fr_6rem_6rem_auto] items-end gap-3">
            {l.item_id ? <p className="self-center font-medium">{l.name}</p> : <Input aria-label={`Item ${i + 1}`} required placeholder="Describe the item" value={l.description} onChange={(x) => change(i, { description: x.target.value })} />}
            <Input aria-label={`Quantity ${i + 1}`} required inputMode="decimal" value={l.quantity} onChange={(x) => change(i, { quantity: x.target.value })} />
            {l.item_id ? <Select aria-label={`Unit ${i + 1}`} value={l.unit_id ?? ''} onChange={(x) => change(i, { unit_id: x.target.value })}>{l.units.map((u) => <option key={u.id} value={u.id}>{u.symbol}</option>)}</Select> : <span />}
            <Button variant="quiet" aria-label={`Remove item ${i + 1}`} onClick={() => setLines(lines.filter((_, k) => k !== i))}><Trash2 size={16} /></Button>
          </div>)}
          <ItemScan onItem={(s) => { const same = lines.findIndex((l) => l.item_id === s.item.id && l.unit_id === s.unit_id); if (same >= 0) change(same, { quantity: String((Number(lines[same]!.quantity) || 0) + 1) }); else setLines([...lines, { item_id: s.item.id, name: s.item.name, units: unitsOf(s.item), unit_id: s.unit_id, description: s.item.name, quantity: '1' }]); }} />
          <div className="flex flex-wrap gap-2"><div className="w-80"><Picker<Item> aria-label="Add an item" placeholder="Add an item from your list" path="/items?active=true" value={null} detail={(i) => i.sku} onChange={(i) => { if (i) setLines([...lines, { item_id: i.id, name: i.name, units: unitsOf(i), unit_id: i.base_unit_id, description: i.name, quantity: '1' }]); }} /></div><Button onClick={() => setLines([...lines, { item_id: null, name: '', units: [], unit_id: null, description: '', quantity: '1' }])}><Plus size={16} />Write another item</Button></div>
        </div>
        <ErrorNote error={error} />
        <FormFoot><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button><Button onClick={() => router.back()}>{t('Cancel')}</Button></FormFoot>
      </form>
      {adding !== null && <QuickCustomer name={adding} onClose={() => setAdding(null)} onDone={setCustomer} />}
    </FormPage>
  );
}
