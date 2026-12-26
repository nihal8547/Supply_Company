'use client';
import { MapPin, MessageCircle, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import type { Customer, Named } from '@/lib/types';
import { QuickName } from './items';
import { useMe } from './me';
import { FormPage } from './records';
import { place } from './sales/deliveries';
import { Badge, Button, Checkbox, Confirm, cx, Dialog, Empty, ErrorNote, Fact, Field, Input, Loading, Menu, RecordHeader, Section, Select, Table, Tabs, Td, Textarea, useAction, useLoad, words, linkButton, FormFoot } from './ui';

interface Contact { name: string; designation: string | null; email: string | null; phone: string | null; whatsapp: string | null; is_primary: boolean }
interface Address { label: string; line1: string; city: string | null; latitude: string | number | null; longitude: string | number | null; is_default: boolean }
interface Full extends Customer { contacts: Contact[]; addresses: Address[]; group: string | null; price_list: string | null; credit: { net: string; ordered: string; overdue: string; left: string | null } }
interface Statement { opening: string; closing: string; lines: { date: string; kind: string; number: string; debit: string; credit: string; balance: string }[] }

export function CustomerDetail({ id, changed }: { id: string; changed: () => void }) {
  const { t, can, money } = useMe();
  const router = useRouter();
  const { data: c, error } = useLoad<Full>(`/customers/${id}`);
  const [tab, setTab] = useState<'overview' | 'statement'>('overview');
  const [remove, setRemove] = useState(false);
  const { run, busy, error: failed } = useAction();
  if (!c) return <Loading error={error} />;
  const make = [['quotations', 'Quotation'], ['sales_orders', 'Sales order'], ['delivery_notes', 'Delivery note'], ['invoices', 'Invoice'], ['payments_received', 'Payment'], ['credit_notes', 'Credit note'], ['enquiries', 'Enquiry']].filter(([m]) => can(`${m}:create`));
  return (
    <>
      <RecordHeader title={c.name} onClose={() => router.push('/customers')}>
        {c.is_active && !!make.length && <Menu label={<><Plus size={16} />{t('New')}</>}>{make.map(([m, name]) => <Link key={m} href={`/${m!.replace('_', '-')}/new?customer=${id}`}>{name}</Link>)}</Menu>}
        {(c.whatsapp || c.phone) && can('inbox:send') && <Button busy={busy} onClick={() => run(async () => { const r = await api<{ id: string }>('POST', '/inbox', { customer_id: id }); router.push(`/inbox/${r.id}`); })}><MessageCircle size={15} />Chat</Button>}
        {can('customers:edit') && <Link href={`/customers/${id}/edit`} className={linkButton}>{t('Edit')}</Link>}
        {can('customers:delete') && <Button variant="danger" onClick={() => setRemove(true)}>{t('Delete')}</Button>}
      </RecordHeader>
      {failed && <div className="p-5"><ErrorNote error={failed} /></div>}
      <dl className="grid grid-cols-2 gap-5 border-b border-line px-5 py-5 sm:grid-cols-4 [&_dd]:text-base [&_dd]:font-semibold">
        <Fact label="Owes now">{money(c.credit.net, true)}</Fact><Fact label="Overdue"><span className={cx(Number(c.credit.overdue) > 0 && 'text-red-700')}>{money(c.credit.overdue, true)}</span></Fact><Fact label="Approved orders not invoiced">{money(c.credit.ordered, true)}</Fact>
        <Fact label="Credit left">{c.credit.left != null ? <span className={cx(Number(c.credit.left) < 0 && 'text-red-700')}>{money(c.credit.left, true)}</span> : 'No credit given'}</Fact>
      </dl>
      {can('invoices:view') && <Tabs value={tab} onChange={setTab} tabs={[['overview', 'Overview'], ['statement', 'Statement']]} />}
      {tab === 'statement' ? <StatementTab id={id} /> : <>
        <dl className="grid gap-x-8 gap-y-4 border-b border-line px-5 py-6 sm:grid-cols-2 xl:grid-cols-3">
          <Fact label="Code">{c.code}</Fact><Fact label={t('Status')}><Badge tone={c.is_active ? 'green' : 'gray'}>{c.is_active ? 'Active' : 'Inactive'}</Badge></Fact><Fact label="Name in Arabic">{c.name_ar && <span dir="rtl">{c.name_ar}</span>}</Fact>
          <Fact label={t('Phone')}>{c.phone && <a dir="ltr" className="text-brand" href={`tel:${c.phone}`}>{c.phone}</a>}</Fact><Fact label="WhatsApp">{c.whatsapp && <span dir="ltr">{c.whatsapp}</span>}</Fact><Fact label={t('Email')}>{c.email && <a className="text-brand" href={`mailto:${c.email}`}>{c.email}</a>}</Fact>
          <Fact label="CR number">{c.cr_number}</Fact><Fact label="Tax number">{c.tax_number}</Fact><Fact label="Salesperson">{c.salesman}</Fact><Fact label="Group">{c.group}</Fact><Fact label="Price list">{c.price_list}</Fact>
          <Fact label="Credit limit">{money(c.credit_limit, true)}</Fact><Fact label="Payment terms">{c.payment_terms_days ? `${c.payment_terms_days} days` : 'Cash'}</Fact><Fact label="Document language">{c.document_language && (c.document_language === 'ar' ? 'Arabic' : 'English')}</Fact><Fact label="Notes">{c.notes && <span className="whitespace-pre-line">{c.notes}</span>}</Fact>
        </dl>
        {!!c.contacts.length && <Section title="Contacts"><Table head={[t('Name'), 'Role', t('Phone'), t('Email')]}>{c.contacts.map((x, i) => <tr key={i}><Td>{x.name} {x.is_primary && <Badge>Main</Badge>}</Td><Td>{x.designation}</Td><Td dir="ltr">{x.phone}</Td><Td>{x.email}</Td></tr>)}</Table></Section>}
        {!!c.addresses.length && <Section title="Addresses"><ul className="space-y-3">{c.addresses.map((a, i) => <li key={i}><p className="font-medium">{a.label} {a.is_default && <Badge>Default</Badge>}</p><p className="text-muted">{[a.line1, a.city].filter(Boolean).join(', ')}</p></li>)}</ul></Section>}
      </>}
      {remove && <Confirm t={t} danger title={`Delete ${c.name}?`} action={t('Delete')} onClose={() => setRemove(false)} onConfirm={async () => { await api('DELETE', `/customers/${id}`); changed(); router.push('/customers'); }}>You can bring them back from Trash for 30 days.</Confirm>}
    </>
  );
}
function StatementTab({ id }: { id: string }) {
  const { money, date } = useMe();
  const [r, setR] = useState({ from: '', to: '' });
  const { data, error } = useLoad<Statement>(`/customers/${id}/statement?${new URLSearchParams(Object.entries(r).filter(([, v]) => v))}`);
  return (
    <div className="space-y-4 py-5">
      <div className="flex flex-wrap items-end gap-3 px-5"><Field label="From">{(p) => <Input {...p} type="date" className="w-40" value={r.from} onChange={(e) => setR({ ...r, from: e.target.value })} />}</Field><Field label="To">{(p) => <Input {...p} type="date" className="w-40" value={r.to} onChange={(e) => setR({ ...r, to: e.target.value })} />}</Field></div>
      {!data ? <Loading error={error} /> : !data.lines.length && !Number(data.opening) ? <Empty title="Nothing in this period" /> : <Table scroll head={['Date', 'Document', 'Invoiced', 'Received', 'Balance']}>
        {Number(data.opening) !== 0 && <tr><Td colSpan={4}>Opening balance</Td><Td className="tabular-nums">{money(data.opening)}</Td></tr>}
        {data.lines.map((l) => <tr key={l.kind + l.number}><Td>{date(l.date)}</Td><Td>{words(l.kind)} {l.number}</Td><Td className="tabular-nums">{Number(l.debit) ? money(l.debit) : ''}</Td><Td className="tabular-nums">{Number(l.credit) ? money(l.credit) : ''}</Td><Td className="tabular-nums">{money(l.balance)}</Td></tr>)}
        <tr className="font-semibold"><Td colSpan={4}>Closing balance</Td><Td className="tabular-nums">{money(data.closing, true)}</Td></tr>
      </Table>}
    </div>
  );
}

interface Options { groups: Named[]; price_lists: Named[]; salesmen: Named[]; branches: Named[]; locked: boolean }
const EMPTY = { code: '', name: '', name_ar: '', phone: '', whatsapp: '', email: '', cr_number: '', tax_number: '', group_id: '', price_list_id: '', salesman_id: '', branch_id: '', payment_terms_days: '0', credit_limit: '0', document_language: '', notes: '', is_active: true };
type Draft = typeof EMPTY;

export function CustomerForm({ id }: { id: string | null }) {
  const { data: c, error } = useLoad<Full>(id ? `/customers/${id}` : null);
  const options = useLoad<Options>('/customers/options');
  if (!options.data || (id && !c)) return <Loading error={error ?? options.error} />;
  return <Form id={id} c={c} options={options.data} reload={options.reload} />;
}
function Form({ id, c, options, reload }: { id: string | null; c: Full | null; options: Options; reload: () => Promise<void> }) {
  const { t, company } = useMe();
  const router = useRouter();
  const [v, setV] = useState<Draft>(c ? { ...EMPTY, ...Object.fromEntries(Object.entries(EMPTY).map(([k, d]) => { const x = (c as unknown as Record<string, unknown>)[k]; return [k, x == null ? d : typeof d === 'boolean' ? x : String(x)]; })) } : EMPTY);
  const [contacts, setContacts] = useState<Contact[]>((c?.contacts ?? []).map(({ name, designation, email, phone, whatsapp, is_primary }) => ({ name, designation, email, phone, whatsapp, is_primary })));
  const [addresses, setAddresses] = useState<Address[]>((c?.addresses ?? []).map(({ label, line1, city, latitude, longitude, is_default }) => ({ label, line1, city, latitude, longitude, is_default })));
  /** The place of each address on the map as it is typed: "25.28, 51.53". */
  const [places, setPlaces] = useState<string[]>(() => (c?.addresses ?? []).map((a) => (a.latitude != null && a.longitude != null ? `${Number(a.latitude)}, ${Number(a.longitude)}` : '')));
  const [group, setGroup] = useState(false);
  const { run, busy, error, fields } = useAction();
  const set = (x: Partial<Draft>) => setV((o) => ({ ...o, ...x }));
  const f = (k: keyof Draft, label: string, o: { required?: boolean; hint?: string; type?: string; rtl?: boolean; ltr?: boolean } = {}) => <Field label={label} required={o.required} hint={o.hint} error={fields[k]}>{(p) => <Input {...p} required={o.required} type={o.type} dir={o.rtl ? 'rtl' : o.ltr ? 'ltr' : undefined} value={v[k] as string} onChange={(e) => set({ [k]: e.target.value })} />}</Field>;
  const pick = (k: keyof Draft, label: string, list: Named[], none = 'None') => <Field label={label} error={fields[k]}>{(p) => <Select {...p} value={v[k] as string} onChange={(e) => set({ [k]: e.target.value })}><option value="">{none}</option>{list.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>}</Field>;
  const edit = <T,>(list: T[], setList: (l: T[]) => void, i: number, x: Partial<T>) => setList(list.map((o, k) => (k === i ? { ...o, ...x } : o)));
  const cell = (label: string, value: string | null, onChange: (v: string) => void, required = false, error?: string) => <Field label={label} required={required} error={error}>{(p) => <Input {...p} required={required} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />}</Field>;
  return (
    <FormPage title={id ? `Edit ${c!.name}` : 'New customer'} back={id ? `/customers/${id}` : '/customers'}>
      <form className="form-body space-y-8" onSubmit={(e) => { e.preventDefault(); void run(async () => {
        const none = (s: string) => s || null;
        const located = addresses.map((a, i) => { const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(places[i] ?? ''); if (places[i]?.trim() && !m) throw new Error(`${a.label || 'Address'}: write the map location like 25.2854, 51.5310`); return { ...a, latitude: m ? Number(m[1]) : null, longitude: m ? Number(m[2]) : null }; });
        const r = await api<{ id: string }>(id ? 'PATCH' : 'POST', id ? `/customers/${id}` : '/customers', { ...v, code: v.code || undefined, group_id: none(v.group_id), price_list_id: none(v.price_list_id), salesman_id: none(v.salesman_id), branch_id: none(v.branch_id), document_language: none(v.document_language), payment_terms_days: Number(v.payment_terms_days || 0), credit_limit: v.credit_limit || '0', contacts, addresses: located });
        router.push(`/customers/${r.id}`);
      }); }}>
        <div className="grid gap-x-10 gap-y-4 lg:grid-cols-2">{f('name', t('Name'), { required: true })}{f('name_ar', 'Name in Arabic', { rtl: true })}{f('phone', t('Phone'), { type: 'tel', ltr: true })}{f('whatsapp', 'WhatsApp', { type: 'tel', ltr: true, hint: 'Quotations and invoices will be sent here.' })}{f('email', t('Email'), { type: 'email', ltr: true })}{f('code', 'Code', { hint: id ? undefined : 'Leave empty to number it automatically.' })}{f('cr_number', 'CR number')}{f('tax_number', 'Tax number')}</div>
        {!options.locked && <fieldset><legend className="mb-3 text-base font-semibold">Prices and credit</legend><div className="grid gap-x-10 gap-y-4 lg:grid-cols-2">
          {f('credit_limit', `Credit limit (${company?.currency.code})`, { hint: 'With 0, every sale on credit needs approval.' })}{f('payment_terms_days', 'Payment due after (days)', { type: 'number' })}
          {pick('price_list_id', 'Price list', options.price_lists)}<Field label="Group">{(p) => <div className="flex gap-2"><Select {...p} value={v.group_id} onChange={(e) => set({ group_id: e.target.value })}><option value="">None</option>{options.groups.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select><Button aria-label="New group" onClick={() => setGroup(true)}><Plus size={16} /></Button></div>}</Field>
          {pick('salesman_id', 'Salesperson', options.salesmen)}{options.branches.length > 1 && pick('branch_id', 'Branch', options.branches, 'All branches')}
        </div></fieldset>}
        <fieldset className="space-y-3"><legend className="mb-3 text-base font-semibold">Addresses</legend>
          {addresses.map((a, i) => <div key={i} className="stack grid items-end gap-3 sm:grid-cols-[7rem_1fr_7rem_11rem_auto]">{cell('Label', a.label, (x) => edit(addresses, setAddresses, i, { label: x }), true)}{cell('Address', a.line1, (x) => edit(addresses, setAddresses, i, { line1: x }), true)}{cell('City', a.city, (x) => edit(addresses, setAddresses, i, { city: x }))}<Field label="Map location">{(p) => <div className="flex gap-1"><Input {...p} placeholder="25.2854, 51.5310" value={places[i] ?? ''} onChange={(e) => setPlaces(addresses.map((_, k) => (k === i ? e.target.value : places[k] ?? '')))} /><Button className="px-2" aria-label="Use where I am now" title="Use where I am now" onClick={() => void run(async () => { const w = await place(); if (!w) throw new Error('This device does not give its location'); setPlaces((x) => addresses.map((_, k) => (k === i ? `${w.coords.latitude.toFixed(6)}, ${w.coords.longitude.toFixed(6)}` : x[k] ?? ''))); })}><MapPin size={15} /></Button></div>}</Field><div className="flex h-9 items-center gap-2"><Checkbox label="Default" checked={a.is_default} onChange={() => setAddresses(addresses.map((o, k) => ({ ...o, is_default: k === i })))} /><Button variant="quiet" aria-label="Remove address" onClick={() => { setAddresses(addresses.filter((_, k) => k !== i)); setPlaces(places.filter((_, k) => k !== i)); }}><Trash2 size={16} /></Button></div></div>)}
          <Button onClick={() => setAddresses([...addresses, { label: addresses.length ? '' : 'Main', line1: '', city: '', latitude: null, longitude: null, is_default: !addresses.length }])}><Plus size={16} />Add address</Button>
        </fieldset>
        <fieldset className="space-y-3"><legend className="mb-3 text-base font-semibold">Contacts</legend>
          {contacts.map((x, i) => <div key={i} className="stack grid items-end gap-3 sm:grid-cols-[1fr_8rem_9rem_1fr_auto]">{cell('Name', x.name, (y) => edit(contacts, setContacts, i, { name: y }), true)}{cell('Role', x.designation, (y) => edit(contacts, setContacts, i, { designation: y }))}{cell('Phone', x.phone, (y) => edit(contacts, setContacts, i, { phone: y }), false, fields[`contacts.${i}.phone`])}{cell('Email', x.email, (y) => edit(contacts, setContacts, i, { email: y }), false, fields[`contacts.${i}.email`])}<Button variant="quiet" aria-label="Remove contact" onClick={() => setContacts(contacts.filter((_, k) => k !== i))}><Trash2 size={16} /></Button></div>)}
          <Button onClick={() => setContacts([...contacts, { name: '', designation: '', email: '', phone: '', whatsapp: '', is_primary: !contacts.length }])}><Plus size={16} />Add contact</Button>
        </fieldset>
        <div className="grid gap-x-10 gap-y-4 lg:grid-cols-2"><Field label="Document language">{(p) => <Select {...p} value={v.document_language} onChange={(e) => set({ document_language: e.target.value })}><option value="">Company default</option><option value="en">English</option><option value="ar">Arabic</option></Select>}</Field><Field label="Notes">{(p) => <Textarea {...p} value={v.notes} onChange={(e) => set({ notes: e.target.value })} />}</Field></div>
        {id && <Checkbox label="Active" hint="Inactive customers cannot be used on new documents." checked={v.is_active} onChange={(e) => set({ is_active: e.target.checked })} />}
        <ErrorNote error={error} />
        <FormFoot><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button><Button onClick={() => router.back()}>{t('Cancel')}</Button></FormFoot>
      </form>
      {group && <QuickName title="New group" onClose={() => setGroup(false)} onSave={async (name) => { const g = await api<Named>('POST', '/customers/groups', { name }); await reload(); set({ group_id: g.id }); }} />}
    </FormPage>
  );
}

/** Adds a customer without leaving the document being written. */
export function QuickCustomer({ name, onDone, onClose }: { name: string; onDone: (c: Named) => void; onClose: () => void }) {
  const { t } = useMe();
  const [v, set] = useState({ name, phone: '' });
  const { run, busy, error, fields } = useAction();
  return <Dialog title="New customer" onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); void run(async () => { onDone(await api<Named>('POST', '/customers', { name: v.name, phone: v.phone, whatsapp: v.phone })); onClose(); }); }}>
    <Field label={t('Name')} required error={fields.name}>{(p) => <Input {...p} required value={v.name} onChange={(e) => set({ ...v, name: e.target.value })} />}</Field><Field label="Phone / WhatsApp" error={fields.phone}>{(p) => <Input {...p} type="tel" dir="ltr" value={v.phone} onChange={(e) => set({ ...v, phone: e.target.value })} />}</Field>
    <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>;
}
