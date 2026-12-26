'use client';
import { Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useMe } from '@/components/me';
import { Picker } from '@/components/picker';
import { ItemScan } from '@/components/stock/parts';
import { FormPage, Records } from '@/components/records';
import { Badge, Button, Checkbox, Confirm, ErrorNote, Fact, Field, Input, Loading, RecordHeader, Select, Table, Td, useAction, useLoad, linkButton, FormFoot } from '@/components/ui';
import { api } from '@/lib/api';
import { unitsOf, type Item } from '@/lib/types';

interface Row { id: string; name: string; valid_from: string | null; valid_to: string | null; is_active: boolean; item_count: number; customer_count: number }
interface Full extends Row { items: { item_id: string; unit_id: string; unit: string; min_quantity: string; price: string; normal_price: string; item: Item }[] }
export default function PriceLists() {
  const { date } = useMe();
  const dates = (r: Row) => (r.valid_from || r.valid_to ? `${r.valid_from ? date(r.valid_from) : '…'} – ${r.valid_to ? date(r.valid_to) : '…'}` : 'Always');
  return <Records<Row> module="price_lists" path="/price-lists" title="Price Lists" one="price list" name={(r) => r.name} exportable={false}
    columns={[{ head: 'Name', sort: 'name', cell: (r) => r.name }, { head: 'Valid', sort: 'valid_from', cell: dates }, { head: 'Prices', cell: (r) => r.item_count }, { head: 'Customers', cell: (r) => r.customer_count }, { head: 'Status', sort: 'is_active', cell: (r) => <Badge tone={r.is_active ? 'green' : 'gray'}>{r.is_active ? 'Active' : 'Inactive'}</Badge> }]}
    line={(r) => ({ title: r.name, sub: dates(r), subEnd: `${r.item_count} prices` })} filter={{ name: 'active', options: [['true', 'Active'], ['false', 'Inactive']] }} detail={(id, changed) => <Detail id={id} changed={changed} />} form={(id) => <Load key={id} id={id} />}
    empty="Give a customer or a group their own prices. Items that are not on the list keep their normal price." />;
}
function Detail({ id, changed }: { id: string; changed: () => void }) {
  const { t, can, money, date } = useMe();
  const router = useRouter();
  const { data: p, error } = useLoad<Full>(`/price-lists/${id}`);
  const [remove, setRemove] = useState(false);
  if (!p) return <Loading error={error} />;
  return <>
    <RecordHeader title={p.name} onClose={() => router.push('/price-lists')}>{can('price_lists:edit') && <Link href={`/price-lists/${id}/edit`} className={linkButton}>{t('Edit')}</Link>}{can('price_lists:delete') && <Button variant="danger" onClick={() => setRemove(true)}>{t('Delete')}</Button>}</RecordHeader>
    <dl className="flex gap-10 border-b border-line px-5 py-5"><Fact label={t('Status')}>{p.is_active ? 'Active' : 'Inactive'}</Fact><Fact label="Valid from">{p.valid_from && date(p.valid_from)}</Fact><Fact label="Valid to">{p.valid_to && date(p.valid_to)}</Fact></dl>
    <Table head={['Item', 'Unit', 'From quantity', 'Price', 'Normal price']}>{p.items.map((r, i) => <tr key={i}><Td>{r.item.name}<p className="text-xs text-muted">{r.item.sku}</p></Td><Td>{r.unit}</Td><Td>{Number(r.min_quantity)}</Td><Td className="font-medium tabular-nums">{money(r.price)}</Td><Td className="text-muted tabular-nums">{money(r.normal_price)}</Td></tr>)}</Table>
    {remove && <Confirm t={t} danger title={`Delete ${p.name}?`} action={t('Delete')} onClose={() => setRemove(false)} onConfirm={async () => { await api('DELETE', `/price-lists/${id}`); changed(); router.push('/price-lists'); }}>You can bring it back from Trash for 30 days.</Confirm>}
  </>;
}
function Load({ id }: { id: string | null }) {
  const { data, error } = useLoad<Full>(id ? `/price-lists/${id}` : null);
  return id && !data ? <Loading error={error} /> : <Form id={id} p={data} />;
}
function Form({ id, p }: { id: string | null; p: Full | null }) {
  const { t, money } = useMe();
  const router = useRouter();
  const [v, setV] = useState({ name: p?.name ?? '', valid_from: p?.valid_from?.slice(0, 10) ?? '', valid_to: p?.valid_to?.slice(0, 10) ?? '', is_active: p?.is_active ?? true });
  const [items, setItems] = useState((p?.items ?? []).map((r) => ({ item: r.item, unit_id: r.unit_id, min_quantity: String(Number(r.min_quantity)), price: String(Number(r.price)) })));
  const { run, busy, error, fields } = useAction();
  const change = (i: number, c: Partial<(typeof items)[0]>) => setItems(items.map((x, k) => (k === i ? { ...x, ...c } : x)));
  return (
    <FormPage title={id ? `Edit ${p!.name}` : 'New price list'} back={id ? `/price-lists/${id}` : '/price-lists'}>
      <form className="form-body space-y-6" onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await api<{ id: string }>(id ? 'PATCH' : 'POST', id ? `/price-lists/${id}` : '/price-lists', { ...v, valid_from: v.valid_from || null, valid_to: v.valid_to || null, items: items.map(({ item, ...x }) => ({ ...x, item_id: item.id })) }); router.push(`/price-lists/${r.id}`); }); }}>
        <div className="stack grid gap-4 sm:grid-cols-3"><Field label={t('Name')} required error={fields.name}>{(f) => <Input {...f} required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} />}</Field><Field label="Valid from">{(f) => <Input {...f} type="date" value={v.valid_from} onChange={(e) => setV({ ...v, valid_from: e.target.value })} />}</Field><Field label="Valid to" error={fields.valid_to}>{(f) => <Input {...f} type="date" value={v.valid_to} onChange={(e) => setV({ ...v, valid_to: e.target.value })} />}</Field></div>
        <Checkbox label="Active" checked={v.is_active} onChange={(e) => setV({ ...v, is_active: e.target.checked })} />
        <div className="space-y-3"><h2 className="text-base font-semibold">Prices</h2><p className="text-muted">Add the same item again with a higher “from quantity” to give a better price for larger orders.</p>
          {items.map((r, i) => <div key={i} className="stack grid grid-cols-2 items-end gap-3 border-b border-line pb-3 sm:grid-cols-[1fr_8rem_8rem_8rem_auto]">
            <div className="max-sm:col-span-2"><p className="font-medium">{r.item.name}</p><p className="text-xs text-muted">{r.item.sku} · normally {money(r.item.selling_price)} / {r.item.unit.symbol}</p></div>
            <Field label="Unit">{(f) => <Select {...f} value={r.unit_id} onChange={(e) => change(i, { unit_id: e.target.value })}>{unitsOf(r.item).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select>}</Field>
            <Field label="From quantity" error={fields[`items.${i}.min_quantity`]}>{(f) => <Input {...f} required inputMode="decimal" value={r.min_quantity} onChange={(e) => change(i, { min_quantity: e.target.value })} />}</Field>
            <Field label="Price" error={fields[`items.${i}.price`]}>{(f) => <Input {...f} required inputMode="decimal" value={r.price} onChange={(e) => change(i, { price: e.target.value })} />}</Field>
            <Button variant="quiet" aria-label={`Remove ${r.item.name}`} onClick={() => setItems(items.filter((_, k) => k !== i))}><Trash2 size={16} /></Button>
          </div>)}
          <ItemScan onItem={(s) => setItems([...items, { item: s.item, unit_id: s.unit_id, min_quantity: '1', price: '' }])} />
          <div className="max-w-md"><Picker<Item> aria-label="Add an item" placeholder="Add an item" path="/items?active=true" value={null} detail={(i) => `${i.sku} · ${money(i.selling_price)}`} onChange={(item) => { if (item) setItems([...items, { item, unit_id: item.base_unit_id, min_quantity: '1', price: '' }]); }} /></div>
        </div>
        <ErrorNote error={error} />
        <FormFoot><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button><Button onClick={() => router.back()}>{t('Cancel')}</Button></FormFoot>
      </form>
    </FormPage>
  );
}
