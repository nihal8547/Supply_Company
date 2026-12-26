'use client';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import type { Item } from '@/lib/types';
import { useMe } from '../me';
import { Picker } from '../picker';
import { FormPage, Records } from '../records';
import { DocStatus } from '../sales/detail';
import { StatementTab } from '../statement';
import { Badge, Button, Checkbox, Confirm, Empty, ErrorNote, Fact, Field, FormFoot, Input, linkButton, Loading, Menu, RecordHeader, Section, Select, Status, Table, Tabs, Td, Textarea, useAction, useLoad } from '../ui';
import type { Row as DocRow } from './kinds';

interface Contact { name: string; designation: string | null; email: string | null; phone: string | null; whatsapp: string | null; is_primary: boolean }
interface Row { id: string; code: string; name: string; phone: string | null; email: string | null; group_name: string | null; payment_terms_days: number; lead_time_days: number; is_active: boolean; balance: string }
interface Full extends Row { currency: string | null; exchange_rate: string | null; whatsapp: string | null; cr_number: string | null; tax_number: string | null; address: string | null; notes: string | null; contacts: Contact[]; items: { item_id: string; name: string; sku: string; unit: string; supplier_code: string | null; price?: string | null; min_quantity: string; is_preferred: boolean }[] }

export function SuppliersPage() {
  const { money } = useMe();
  return <Records<Row> module="suppliers" path="/suppliers" title="Suppliers" one="supplier" name={(r) => r.name}
    columns={[{ head: 'Name', sort: 'name', cell: (r) => r.name }, { head: 'Code', sort: 'code', cell: (r) => r.code }, { head: 'Phone', cell: (r) => r.phone && <span dir="ltr">{r.phone}</span> }, { head: 'Group', sort: 'group_name', cell: (r) => r.group_name }, { head: 'Delivers in', sort: 'lead_time_days', cell: (r) => (r.lead_time_days ? `${r.lead_time_days} days` : '') }, { head: 'Payment terms', sort: 'payment_terms_days', cell: (r) => (r.payment_terms_days ? `${r.payment_terms_days} days` : 'Cash') }, { head: 'You owe', end: true, cell: (r) => money(r.balance) }]}
    line={(r) => ({ title: r.name, end: Number(r.balance) ? money(r.balance) : '', sub: r.phone ?? r.code, subEnd: !r.is_active && 'Inactive' })}
    filter={{ name: 'active', options: [['true', 'Active'], ['false', 'Inactive']] }} filters={[{ name: 'item_id', label: 'Sells the item', pick: '/items' }]}
    bulk={[{ label: 'Delete', need: 'suppliers:delete', danger: true, fits: () => true, run: (r) => api('DELETE', `/suppliers/${r.id}`) }]}
    detail={(id, changed) => <Detail id={id} changed={changed} />} form={(id) => <Load key={id} id={id} />} empty="Add the companies you buy from, with the items and prices they offer." />;
}
function Detail({ id, changed }: { id: string; changed: () => void }) {
  const { t, can, can_see_cost, money, company } = useMe();
  const router = useRouter();
  const { data: s, error } = useLoad<Full>(`/suppliers/${id}`);
  const [tab, setTab] = useState<'overview' | 'items' | 'orders' | 'bills' | 'statement'>('overview');
  const [remove, setRemove] = useState(false);
  if (!s) return <Loading error={error} />;
  const make = [['purchase_orders', 'Purchase order'], ['bills', 'Bill'], ['payments_made', 'Payment'], ['supplier_credits', 'Supplier credit']].filter(([m]) => can(`${m}:create`));
  return <>
    <RecordHeader title={s.name} onClose={() => router.push('/suppliers')}>
      {s.is_active && !!make.length && <Menu label={<><Plus size={16} />{t('New')}</>}>{make.map(([m, name]) => <Link key={m} href={`/${m!.replace('_', '-')}/new?supplier=${id}`}>{name}</Link>)}</Menu>}
      {can('suppliers:edit') && can_see_cost && <Link href={`/suppliers/${id}/edit`} className={linkButton}><Pencil size={14} />{t('Edit')}</Link>}
      {can('suppliers:delete') && <Button variant="danger" onClick={() => setRemove(true)}>{t('Delete')}</Button>}
    </RecordHeader>
    <dl className="grid grid-cols-2 gap-5 border-b border-line px-5 py-5 sm:grid-cols-4 [&_dd]:text-base [&_dd]:font-semibold"><Fact label="You owe now">{money(s.balance, true)}</Fact><Fact label="Payment terms">{s.payment_terms_days ? `${s.payment_terms_days} days` : 'Cash'}</Fact><Fact label="Delivers in">{s.lead_time_days > 0 && `${s.lead_time_days} days`}</Fact></dl>
    <Tabs value={tab} onChange={setTab} tabs={[['overview', 'Overview'], ['items', `Items (${s.items.length})`], ...(can('purchase_orders:view') ? [['orders', 'Purchase orders'] as ['orders', string]] : []), ...(can('bills:view') ? [['bills', 'Bills'] as ['bills', string], ['statement', 'Statement'] as ['statement', string]] : [])]} />
    {tab === 'overview' && <>
      <dl className="grid gap-x-8 gap-y-4 border-b border-line px-5 py-6 sm:grid-cols-2 xl:grid-cols-3">
        <Fact label="Code">{s.code}</Fact><Fact label={t('Status')}><Badge tone={s.is_active ? 'green' : 'gray'}>{s.is_active ? 'Active' : 'Inactive'}</Badge></Fact><Fact label="Group">{s.group_name}</Fact>
        <Fact label={t('Phone')}>{s.phone && <a dir="ltr" className="text-brand" href={`tel:${s.phone}`}>{s.phone}</a>}</Fact><Fact label="WhatsApp">{s.whatsapp && <span dir="ltr">{s.whatsapp}</span>}</Fact><Fact label={t('Email')}>{s.email && <a className="text-brand" href={`mailto:${s.email}`}>{s.email}</a>}</Fact>
        {s.currency && <Fact label="Currency">{s.currency}{s.exchange_rate && ` · 1 = ${Number(s.exchange_rate)} ${company?.currency.code}`}</Fact>}<Fact label="CR number">{s.cr_number}</Fact><Fact label="Tax number">{s.tax_number}</Fact><Fact label="Address">{s.address && <span className="whitespace-pre-line">{s.address}</span>}</Fact><Fact label="Notes">{s.notes && <span className="whitespace-pre-line">{s.notes}</span>}</Fact>
      </dl>
      {!!s.contacts.length && <Section title="Contacts"><Table head={[t('Name'), 'Role', t('Phone'), t('Email')]}>{s.contacts.map((x, i) => <tr key={i}><Td>{x.name} {x.is_primary && <Badge>Main</Badge>}</Td><Td>{x.designation}</Td><Td dir="ltr">{x.phone}</Td><Td>{x.email}</Td></tr>)}</Table></Section>}
    </>}
    {tab === 'items' && (s.items.length ? <Table head={['Item', 'Their code', ...(can_see_cost ? ['Their price'] : []), 'At least']}>{s.items.map((i) => <tr key={i.item_id}><Td><Link className="text-brand hover:underline" href={`/items/${i.item_id}`}>{i.name}</Link> {i.is_preferred && <Badge tone="green">Preferred</Badge>}<p className="text-xs font-normal text-muted">{i.sku}</p></Td><Td>{i.supplier_code}</Td>{can_see_cost && <Td className="tabular-nums">{i.price ? `${money(i.price)} / ${i.unit}` : ''}</Td>}<Td>{Number(i.min_quantity)} {i.unit}</Td></tr>)}</Table> : <Empty title="No items yet">Edit the supplier to add what they sell. New purchase orders then use their prices.</Empty>)}
    {tab === 'orders' && <Docs path="/purchase-orders" supplier={s} />}
    {tab === 'bills' && <Docs path="/bills" supplier={s} />}
    {tab === 'statement' && <StatementTab side="suppliers" id={id} />}
    {remove && <Confirm t={t} danger title={`Delete ${s.name}?`} action={t('Delete')} onClose={() => setRemove(false)} onConfirm={async () => { await api('DELETE', `/suppliers/${id}`); changed(); router.push('/suppliers'); }}>You can bring them back from Trash for 30 days.</Confirm>}
  </>;
}
function Docs({ path, supplier }: { path: string; supplier: Row }) {
  const { date, money } = useMe();
  const { data, error } = useLoad<{ total: number; rows: DocRow[] }>(`${path}?supplier_id=${supplier.id}`);
  if (!data) return <Loading error={error} />;
  if (!data.rows.length) return <Empty title="Nothing here yet" />;
  return <><Table head={['Number', 'Date', 'Status', 'Total']}>{data.rows.map((r) => <tr key={r.id}><Td><Link className="text-brand hover:underline" href={`${path}/${r.id}`}>{r.number}</Link></Td><Td>{date(r.doc_date)}</Td><Td>{path === '/bills' ? <DocStatus r={r} /> : <Status value={r.status} />}</Td><Td className="tabular-nums">{money(r.foreign_total ?? r.total, !!r.foreign_total, r.currency)}</Td></tr>)}</Table>
    {data.total > data.rows.length && <p className="px-5 py-3"><Link className="text-brand hover:underline" href={`${path}?supplier_id=${supplier.id}~${encodeURIComponent(supplier.name)}`}>See all {data.total}</Link></p>}</>;
}

const EMPTY = { code: '', name: '', phone: '', whatsapp: '', email: '', cr_number: '', tax_number: '', address: '', group_name: '', payment_terms_days: '0', lead_time_days: '0', notes: '', currency: '', exchange_rate: '', is_active: true };
type Draft = typeof EMPTY;
interface Offer { item_id: string; name: string; sku: string; unit: string; supplier_code: string; price: string; min_quantity: string; is_preferred: boolean }
function Load({ id }: { id: string | null }) {
  const { data, error } = useLoad<Full>(id ? `/suppliers/${id}` : null);
  return id && !data ? <Loading error={error} /> : <Form id={id} s={data} />;
}
function Form({ id, s }: { id: string | null; s: Full | null }) {
  const { t, can_see_cost, company } = useMe();
  const home = company?.currency.code;
  const currencies = useLoad<{ code: string; name: string }[]>('/suppliers/currencies').data ?? [];
  const router = useRouter();
  const [v, setV] = useState<Draft>(s ? { ...EMPTY, ...Object.fromEntries(Object.entries(EMPTY).map(([k, d]) => { const x = (s as unknown as Record<string, unknown>)[k]; return [k, x == null ? d : typeof d === 'boolean' ? x : String(x)]; })) } : EMPTY);
  const [contacts, setContacts] = useState<Contact[]>((s?.contacts ?? []).map(({ name, designation, email, phone, whatsapp, is_primary }) => ({ name, designation, email, phone, whatsapp, is_primary })));
  const [items, setItems] = useState<Offer[]>((s?.items ?? []).map((i) => ({ item_id: i.item_id, name: i.name, sku: i.sku, unit: i.unit, supplier_code: i.supplier_code ?? '', price: i.price ? String(Number(i.price)) : '', min_quantity: String(Number(i.min_quantity)), is_preferred: i.is_preferred })));
  const { run, busy, error, fields } = useAction();
  const f = (k: keyof Draft, label: string, o: { required?: boolean; hint?: string; type?: string; ltr?: boolean } = {}) => <Field label={label} required={o.required} hint={o.hint} error={fields[k]}>{(p) => <Input {...p} required={o.required} type={o.type} min={o.type === 'number' ? 0 : undefined} dir={o.ltr ? 'ltr' : undefined} value={v[k] as string} onChange={(e) => setV({ ...v, [k]: e.target.value })} />}</Field>;
  const edit = <T,>(list: T[], setList: (l: T[]) => void, i: number, x: Partial<T>) => setList(list.map((o, k) => (k === i ? { ...o, ...x } : o)));
  const cell = (label: string, value: string | null, onChange: (x: string) => void, required = false, err?: string) => <Field label={label} required={required} error={err}>{(p) => <Input {...p} required={required} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />}</Field>;
  return (
    <FormPage title={id ? `Edit ${s!.name}` : 'New supplier'} back={id ? `/suppliers/${id}` : '/suppliers'}>
      <form className="form-body space-y-8" onSubmit={(e) => { e.preventDefault(); void run(async () => {
        const r = await api<{ id: string }>(id ? 'PATCH' : 'POST', id ? `/suppliers/${id}` : '/suppliers', { ...v, code: v.code || undefined, currency: v.currency || null, exchange_rate: v.currency ? v.exchange_rate || null : null, payment_terms_days: Number(v.payment_terms_days || 0), lead_time_days: Number(v.lead_time_days || 0), contacts, items: items.map(({ item_id, supplier_code, price, min_quantity, is_preferred }) => ({ item_id, supplier_code, price: price || null, min_quantity, is_preferred })) });
        router.push(`/suppliers/${r.id}`);
      }); }}>
        <div className="grid gap-x-10 gap-y-4 lg:grid-cols-2">
          {f('name', t('Name'), { required: true })}{f('code', 'Code', { hint: id ? undefined : 'Leave empty to number it automatically.' })}
          {f('phone', t('Phone'), { type: 'tel', ltr: true })}{f('whatsapp', 'WhatsApp', { type: 'tel', ltr: true })}{f('email', t('Email'), { type: 'email' })}{f('group_name', 'Group', { hint: 'For approval rules, such as “Imports”.' })}
          {f('payment_terms_days', 'Payment terms (days)', { type: 'number', hint: '0 means cash.' })}{f('lead_time_days', 'Delivers in (days)', { type: 'number', hint: 'Fills in the expected date on purchase orders.' })}{f('cr_number', 'CR number')}{f('tax_number', 'Tax number')}
          <Field label="Currency" hint="Orders, bills and payments of this supplier are entered in it. Your books stay in your own currency." error={fields.currency}>{(p) => <Select {...p} value={v.currency || home} onChange={(e) => setV({ ...v, currency: e.target.value === home ? '' : e.target.value, exchange_rate: '' })}>{[...currencies].sort((a, b) => Number(b.code === home) - Number(a.code === home)).map((c) => <option key={c.code} value={c.code}>{c.code} · {c.name}</option>)}</Select>}</Field>
          {v.currency && f('exchange_rate', 'Exchange rate', { hint: `What 1 ${v.currency} is worth in ${home} today. Each order and bill can have its own rate.` })}
        </div>
        <fieldset className="space-y-3"><legend className="mb-1 text-base font-semibold">What they sell</legend><p className="text-muted">Their price is used on new purchase orders. The preferred supplier gets the order when an item runs low.</p>
          {items.map((i, n) => <div key={i.item_id} className="stack grid grid-cols-2 items-end gap-3 border-b border-line pb-3 sm:grid-cols-[1fr_8rem_8rem_7rem_7rem_auto]">
            <p className="self-center font-medium max-sm:col-span-2">{i.name}<span className="block text-xs font-normal text-muted">{i.sku}</span></p>
            {cell('Their code', i.supplier_code, (x) => edit(items, setItems, n, { supplier_code: x }))}{can_see_cost && cell(`Price / ${i.unit}${v.currency ? ` (${home})` : ''}`, i.price, (x) => edit(items, setItems, n, { price: x }), false, fields[`items.${n}.price`])}{cell(`At least (${i.unit})`, i.min_quantity, (x) => edit(items, setItems, n, { min_quantity: x }), true, fields[`items.${n}.min_quantity`])}
            <div className="pb-2"><Checkbox label="Preferred" checked={i.is_preferred} onChange={(e) => edit(items, setItems, n, { is_preferred: e.target.checked })} /></div><Button variant="quiet" aria-label={`Remove ${i.name}`} onClick={() => setItems(items.filter((_, k) => k !== n))}><Trash2 size={16} /></Button>
          </div>)}
          <div className="max-w-md"><Picker<Item> aria-label="Add an item" placeholder="Add an item" path="/items?active=true" value={null} detail={(i) => i.sku} onChange={(i) => { if (i && !items.some((x) => x.item_id === i.id)) setItems([...items, { item_id: i.id, name: i.name, sku: i.sku, unit: i.unit.symbol, supplier_code: '', price: '', min_quantity: '1', is_preferred: false }]); }} /></div>
        </fieldset>
        <fieldset className="space-y-3"><legend className="mb-3 text-base font-semibold">Contacts</legend>
          {contacts.map((c, i) => <div key={i} className="stack grid grid-cols-2 items-end gap-3 sm:grid-cols-[1fr_1fr_1fr_1fr_auto]">{cell(t('Name'), c.name, (x) => edit(contacts, setContacts, i, { name: x }), true, fields[`contacts.${i}.name`])}{cell('Role', c.designation, (x) => edit(contacts, setContacts, i, { designation: x }))}{cell(t('Phone'), c.phone, (x) => edit(contacts, setContacts, i, { phone: x }), false, fields[`contacts.${i}.phone`])}{cell(t('Email'), c.email, (x) => edit(contacts, setContacts, i, { email: x }), false, fields[`contacts.${i}.email`])}<Button variant="quiet" aria-label={`Remove contact ${i + 1}`} onClick={() => setContacts(contacts.filter((_, k) => k !== i))}><Trash2 size={16} /></Button></div>)}
          <Button onClick={() => setContacts([...contacts, { name: '', designation: '', email: '', phone: '', whatsapp: '', is_primary: !contacts.length }])}><Plus size={16} />Add contact</Button>
        </fieldset>
        <div className="grid gap-x-10 gap-y-4 lg:grid-cols-2"><Field label="Address">{(p) => <Textarea {...p} value={v.address} onChange={(e) => setV({ ...v, address: e.target.value })} />}</Field><Field label="Notes">{(p) => <Textarea {...p} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />}</Field></div>
        {id && <Checkbox label="Active" hint="Inactive suppliers cannot be used on new documents." checked={v.is_active} onChange={(e) => setV({ ...v, is_active: e.target.checked })} />}
        <ErrorNote error={error} />
        <FormFoot><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button><Button onClick={() => router.back()}>{t('Cancel')}</Button></FormFoot>
      </form>
    </FormPage>
  );
}
