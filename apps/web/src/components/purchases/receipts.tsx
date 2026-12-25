'use client';
import { Pencil } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { unitsOf, type Item, type Named } from '@/lib/types';
import { useMe } from '../me';
import { DocFacts, History, Paper, Stopped } from '../paper';
import { Picker } from '../picker';
import { FormPage, Records } from '../records';
import { Reason } from '../sales/detail';
import { dateOnly, isNumber, ItemScan, LineTable, plain, useWarehouses, WarehouseField, type Scanned } from '../stock/parts';
import { Button, Confirm, ErrorNote, Fact, Field, FormFoot, Input, linkButton, Loading, Menu, NextStep, primaryLink, RecordHeader, Select, Status, Textarea, useAction, useLoad, carry } from '../ui';
import { itemsOf } from './form';
import type { Receipt } from './kinds';

interface Row { id: string; number: string; status: string; doc_date: string; supplier: string; warehouse: string; purchase_order: string | null; supplier_reference: string | null }
export function ReceiptsPage() {
  const { date } = useMe();
  return <Records<Row> module="goods_receipts" path="/goods-receipts" title="Goods Receipts" one="goods receipt" name={(r) => r.number}
    bulk={[
      { label: 'Put into stock', need: 'goods_receipts:edit', fits: (r) => r.status === 'draft', run: (r) => api('POST', `/goods-receipts/${r.id}/post`) },
      { label: 'Delete', need: 'goods_receipts:delete', danger: true, fits: (r) => r.status === 'draft', run: (r) => api('DELETE', `/goods-receipts/${r.id}`) },
    ]}
    columns={[{ head: 'Number', sort: 'number', cell: (r) => r.number }, { head: 'Date', sort: 'doc_date', cell: (r) => date(r.doc_date) }, { head: 'Supplier', sort: 'supplier', cell: (r) => <span className="block max-w-72 truncate">{r.supplier}</span> }, { head: 'Purchase order', cell: (r) => r.purchase_order }, { head: 'Supplier’s note', sort: 'supplier_reference', cell: (r) => r.supplier_reference }, { head: 'Warehouse', cell: (r) => r.warehouse }, { head: 'Status', sort: 'status', cell: (r) => <Status value={r.status} /> }]}
    line={(r) => ({ title: r.supplier, sub: `${r.number} · ${date(r.doc_date)}`, subEnd: <Status value={r.status} /> })}
    filter={{ name: 'status', options: [['draft', 'Draft'], ['posted', 'Posted'], ['void', 'Void']] }}
    filters={[{ name: 'supplier_id', label: 'Supplier', pick: '/suppliers' }, { name: 'from', label: 'From date', date: true }, { name: 'to', label: 'To date', date: true }]}
    detail={(id, changed) => <Detail id={id} changed={changed} />} form={(id) => <Load key={id} id={id} />} empty="Record goods when they arrive. Start from a purchase order to fill in the lines." />;
}

function Detail({ id, changed }: { id: string; changed: () => void }) {
  const { t, can, can_see_cost, money, date } = useMe();
  const router = useRouter();
  const url = `/goods-receipts/${id}`;
  const { data: d, error, reload } = useLoad<Receipt>(url);
  const [ask, setAsk] = useState<'delete' | 'void' | null>(null);
  const { run, busy, error: failed } = useAction();
  if (!d) return <Loading error={error} />;
  const refresh = async () => { await reload(); changed(); };
  const damaged = d.lines.some((l) => Number(l.damaged_quantity) > 0);
  const batches = d.lines.some((l) => l.batch_number);
  const more = [
    d.status === 'posted' && can('goods_receipts:delete') && <button key="v" className="text-red-700" onClick={() => setAsk('void')}>Void this receipt</button>,
    d.status === 'draft' && can('goods_receipts:delete') && <button key="x" className="text-red-700" onClick={() => setAsk('delete')}>{t('Delete')}</button>,
  ].filter(Boolean);
  return <>
    <RecordHeader title={d.number} sub="Goods receipt" onClose={() => router.push('/goods-receipts')}>
      {d.status === 'draft' && can('goods_receipts:edit') && <Link href={`${url}/edit`} className={linkButton}><Pencil size={14} />{t('Edit')}</Link>}
      {!!more.length && <Menu label="More">{more}</Menu>}
    </RecordHeader>
    <div className="min-h-dvh bg-side/60 pb-10">
      {failed && <div className="px-5 pt-4"><ErrorNote error={failed} /></div>}
      {d.status === 'draft' && can('goods_receipts:edit') && <NextStep action={<Button variant="primary" busy={busy} onClick={() => run(async () => { await api('POST', `${url}/post`); await refresh(); })}>Put into stock</Button>}>Check the quantities, then put the goods into stock.</NextStep>}
      {d.status === 'posted' && !d.billed && can('bills:create') && <NextStep action={<Link href={`/bills/new?receipt=${id}`} className={primaryLink}>Enter the bill</Link>}>Enter the supplier’s invoice for these goods.</NextStep>}
      {d.status === 'void' && <Stopped>Void: the goods were taken out of stock again.</Stopped>}
      <DocFacts related={d.related}><Fact label={t('Status')}><Status value={d.status} /></Fact>{can_see_cost && <Fact label="Value of the goods">{money(d.goods_value, true)}</Fact>}{can_see_cost && Number(d.landed_cost) > 0 && <Fact label="Freight and customs">{money(d.landed_cost, true)}</Fact>}</DocFacts>
      <Paper company={null} one="goods receipt" number={d.number} status={d.status} party={d.supplier} partyLabel="From" partyPath="/suppliers" notes={d.notes}
        facts={[['Date', date(d.doc_date)], ['Supplier’s note', d.supplier_reference], ['Warehouse', d.warehouse]]}
        heads={['#', 'Item', ...(batches ? ['Batch'] : []), 'Received', ...(damaged ? ['Damaged'] : []), ...(can_see_cost ? ['Cost'] : [])]}
        rows={d.lines.map((l, i) => <tr key={l.id}><td>{i + 1}</td><td><p>{l.description}</p><p className="text-xs text-muted">{l.sku}</p></td>{batches && <td className="text-end">{l.batch_number}{l.expires_on && <p className="text-xs whitespace-nowrap text-muted">{date(l.expires_on)}</p>}</td>}<td className="text-end tabular-nums">{Number(l.quantity)}<p className="text-xs text-muted">{l.unit}</p></td>{damaged && <td className="text-end text-red-700 tabular-nums">{Number(l.damaged_quantity) || ''}</td>}{can_see_cost && <td className="text-end tabular-nums">{money(l.unit_cost)}</td>}</tr>)} />
      <History events={d.history} />
    </div>
    {ask === 'delete' && <Confirm t={t} danger title={`Delete ${d.number}?`} action={t('Delete')} onClose={() => setAsk(null)} onConfirm={async () => { await api('DELETE', url); changed(); router.push('/goods-receipts'); }}>You can bring it back from Trash for 30 days.</Confirm>}
    {ask === 'void' && <Reason title={`Void ${d.number}?`} text="The goods leave the stock again. This is not possible once some of them were sold." action="Void receipt" onClose={() => setAsk(null)} onSave={async (reason) => { await api('POST', `${url}/void`, { reason }); await refresh(); }} />}
  </>;
}

interface Draft { key: number; item: Item | null; unit_id: string; quantity: string; damaged_quantity: string; unit_cost: string; batch_number: string; expires_on: string; manufactured_on: string; purchase_order_item_id: string | null }
interface Start { supplier: Named | null; purchase_order_id: string | null; bill_id: string | null; source: string | null; warehouse_id: string; doc: Receipt | null; lines: Draft[] }
let keys = 0;
const blank = (): Draft => ({ key: ++keys, item: null, unit_id: '', quantity: '', damaged_quantity: '', unit_cost: '', batch_number: '', expires_on: '', manufactured_on: '', purchase_order_item_id: null });

function Load({ id }: { id: string | null }) {
  const query = useSearchParams();
  const [order, bill] = [query.get('order'), query.get('bill')];
  const [start, setStart] = useState<Start | null>(null);
  const [error, setError] = useState<Error | null>(null);
  useEffect(() => {
    let gone = false;
    void (async (): Promise<Start> => {
      if (id) {
        const doc = await api<Receipt>('GET', `/goods-receipts/${id}`);
        const items = await itemsOf(doc.lines.map((l) => l.item_id));
        return { doc, supplier: doc.supplier, purchase_order_id: doc.purchase_order_id, bill_id: null, source: null, warehouse_id: doc.warehouse_id, lines: doc.lines.map((l) => ({ key: ++keys, item: items.get(l.item_id) ?? null, unit_id: l.unit_id, quantity: plain(l.quantity), damaged_quantity: Number(l.damaged_quantity) ? plain(l.damaged_quantity) : '', unit_cost: plain(l.unit_cost), batch_number: l.batch_number ?? '', expires_on: dateOnly(l.expires_on), manufactured_on: dateOnly(l.manufactured_on), purchase_order_item_id: l.purchase_order_item_id })) };
      }
      if (order || bill) {
        const s = await api<{ supplier: Named; warehouse_id: string | null; purchase_order_id: string | null; bill_id: string | null; source: string; lines: { item_id: string; unit_id: string; quantity: string; unit_cost?: string; purchase_order_item_id: string | null }[] }>('GET', `/goods-receipts/template?from=${order ? 'purchase_order' : 'bill'}&id=${order ?? bill}`);
        const items = await itemsOf(s.lines.map((l) => l.item_id));
        return { ...s, doc: null, warehouse_id: s.warehouse_id ?? '', lines: s.lines.map((l) => ({ ...blank(), item: items.get(l.item_id) ?? null, unit_id: l.unit_id, quantity: plain(l.quantity), unit_cost: plain(l.unit_cost), purchase_order_item_id: l.purchase_order_item_id })) };
      }
      return { doc: null, supplier: null, purchase_order_id: null, bill_id: null, source: null, warehouse_id: '', lines: [blank()] };
    })().then((s) => { if (!gone) setStart(s); }, (e) => { if (!gone) setError(e as Error); });
    return () => { gone = true; };
  }, [id, order, bill]);
  return start ? <Form id={id} start={start} /> : <Loading error={error} />;
}
function Form({ id, start }: { id: string | null; start: Start }) {
  const { t, can, can_see_cost, today } = useMe();
  const router = useRouter();
  const d = start.doc;
  const [supplier, setSupplier] = useState<Named | null>(start.supplier);
  const [lines, setLines] = useState<Draft[]>(start.lines);
  const [v, setV] = useState({ doc_date: dateOnly(d?.doc_date) || today, supplier_reference: d?.supplier_reference ?? '', warehouse_id: start.warehouse_id, landed_cost: Number(d?.landed_cost) ? plain(d?.landed_cost) : '', notes: d?.notes ?? '' });
  const { run, busy, error, fields } = useAction();
  const several = useWarehouses().length > 1;
  const set = (c: Partial<typeof v>) => setV((x) => ({ ...x, ...c }));
  const change = (key: number, c: Partial<Draft>) => setLines((x) => x.map((l) => (l.key === key ? { ...l, ...c } : l)));
  const from = !!(start.source || d?.purchase_order_id);
  const batches = lines.some((l) => l.item?.track_expiry || l.batch_number);
  const scan = (s: Scanned): string | void => {
    const batch = { batch_number: s.batch_number ?? '', expires_on: dateOnly(s.expires_on), manufactured_on: dateOnly(s.manufactured_on) };
    const same = (l: Draft) => l.item?.id === s.item.id && (!batch.batch_number || !l.batch_number || l.batch_number === batch.batch_number);
    setLines((x) => {
      const hit = x.find(same);
      if (hit && (from || hit.batch_number === batch.batch_number)) return x.map((l) => (l === hit ? { ...l, ...(batch.batch_number && batch), ...(from ? {} : { quantity: String((Number(l.quantity) || 0) + 1) }) } : l));
      const line = { ...blank(), item: s.item, unit_id: s.unit_id, quantity: s.quantity ? plain(s.quantity) : '1', ...batch };
      const free = x.findIndex((l) => !l.item);
      return free >= 0 ? x.map((l, i) => (i === free ? line : l)) : [...x, line];
    });
    if (batch.batch_number) return `${s.item.name}: batch ${batch.batch_number}`;
    if (from && lines.some(same)) return `${s.item.name} is on this list`;
  };
  const save = (post: boolean) => run(async () => {
    const used = lines.filter((l) => l.item && (Number(l.quantity) || Number(l.damaged_quantity)));
    if (!supplier) throw new Error('Choose a supplier');
    if (!used.length) throw new Error('Enter what arrived');
    const bad = lines.findIndex((l) => l.item && (!isNumber(l.quantity || '0', true) || !isNumber(l.damaged_quantity || '0', true)));
    if (bad >= 0) throw new Error(`Line ${bad + 1}: enter a quantity`);
    const r = await api<{ id: string }>(id ? 'PATCH' : 'POST', id ? `/goods-receipts/${id}` : '/goods-receipts', {
      supplier_id: supplier.id, warehouse_id: v.warehouse_id || null, doc_date: v.doc_date || undefined, supplier_reference: v.supplier_reference, landed_cost: v.landed_cost || '0', notes: v.notes, purchase_order_id: start.purchase_order_id, bill_id: start.bill_id,
      lines: used.map((l) => ({ item_id: l.item!.id, unit_id: l.unit_id, quantity: l.quantity || '0', damaged_quantity: l.damaged_quantity || '0', ...(can_see_cost && { unit_cost: l.unit_cost || null }), purchase_order_item_id: l.purchase_order_item_id, batch_number: l.batch_number, expires_on: l.expires_on || null, manufactured_on: l.manufactured_on || null })),
    });
    if (post) await api('POST', `/goods-receipts/${r.id}/post`).catch(carry);
    router.push(`/goods-receipts/${r.id}`);
  });
  return (
    <FormPage title={id ? `Edit ${d!.number}` : `New goods receipt${start.source ? ` from ${start.source}` : ''}`} back={id ? `/goods-receipts/${id}` : '/goods-receipts'}>
      <form className="space-y-7" onSubmit={(e) => { e.preventDefault(); void save(false); }}>
        <div className="-mx-5 -mt-5 border-b border-line bg-side px-5 py-5"><div className="max-w-2xl"><Field label="Supplier" required error={fields.supplier_id}>{(p) => from ? <Input {...p} disabled value={supplier?.name ?? ''} /> : <Picker {...p} placeholder="Choose a supplier" path="/suppliers?active=true" value={supplier} onChange={setSupplier} />}</Field></div></div>
        <div className="grid max-w-5xl gap-x-10 gap-y-4 lg:grid-cols-2">
          <Field label="Date" error={fields.doc_date}>{(p) => <Input {...p} type="date" value={v.doc_date} onChange={(e) => set({ doc_date: e.target.value })} />}</Field>
          <Field label="Supplier’s note no." hint="The number on their delivery note or invoice.">{(p) => <Input {...p} maxLength={100} value={v.supplier_reference} onChange={(e) => set({ supplier_reference: e.target.value })} />}</Field>
          {several && <WarehouseField label="Into warehouse" value={v.warehouse_id} onChange={(warehouse_id) => set({ warehouse_id })} />}
          {can_see_cost && <Field label="Freight and customs" error={fields.landed_cost} hint="Shared over the items by their value and added to their cost.">{(p) => <Input {...p} inputMode="decimal" placeholder="0" value={v.landed_cost} onChange={(e) => set({ landed_cost: e.target.value })} />}</Field>}
        </div>
        <div>
          <ItemScan onItem={scan} />
          <LineTable cols={`minmax(13rem,1fr) 6rem 6rem 6.5rem ${can_see_cost ? '6.5rem ' : ''}${batches ? '8rem 9rem' : ''}`} heads={['Item', 'Received', 'Damaged', 'Unit', ...(can_see_cost ? ['Unit cost'] : []), ...(batches ? ['Batch', 'Expiry date'] : [])]} lines={lines}
            onRemove={(l) => setLines((x) => (x.length > 1 ? x.filter((y) => y.key !== l.key) : [blank()]))} onAdd={() => setLines((x) => [...x, blank()])} addLabel="Add another item"
            cells={(l, n) => [
              l.purchase_order_item_id && l.item ? <p key="i" className="py-2 font-medium">{l.item.name}<span className="block text-xs font-normal text-muted">{l.item.sku}</span></p> : <Picker<Item> key="i" aria-label={`Item on line ${n + 1}`} path="/items?active=true" value={l.item} placeholder="Search name, SKU or barcode" detail={(i) => i.sku} onChange={(item) => { if (item) change(l.key, { item, unit_id: item.base_unit_id, unit_cost: '' }); }} />,
              <Input key="q" aria-label={`Received on line ${n + 1}`} inputMode="decimal" placeholder="0" value={l.quantity} onChange={(e) => change(l.key, { quantity: e.target.value })} />,
              <Input key="d" aria-label={`Damaged on line ${n + 1}`} title="Not put into stock" inputMode="decimal" placeholder="0" value={l.damaged_quantity} onChange={(e) => change(l.key, { damaged_quantity: e.target.value })} />,
              l.item && <Select key="u" aria-label={`Unit on line ${n + 1}`} disabled={!!l.purchase_order_item_id} value={l.unit_id} onChange={(e) => change(l.key, { unit_id: e.target.value, unit_cost: '' })}>{unitsOf(l.item).map((u) => <option key={u.id} value={u.id}>{u.symbol}{Number(u.factor) !== 1 ? ` (${Number(u.factor)})` : ''}</option>)}</Select>,
              ...(can_see_cost ? [<Input key="c" aria-label={`Unit cost on line ${n + 1}`} inputMode="decimal" placeholder="Usual" value={l.unit_cost} onChange={(e) => change(l.key, { unit_cost: e.target.value })} />] : []),
              ...(batches ? [
                l.item && <Input key="b" aria-label={`Batch on line ${n + 1}`} aria-invalid={!!fields[`lines.${n}.batch_number`]} maxLength={60} value={l.batch_number} onChange={(e) => change(l.key, { batch_number: e.target.value })} />,
                l.item && <Input key="e" type="date" aria-label={`Expiry date on line ${n + 1}`} aria-invalid={!!fields[`lines.${n}.expires_on`]} value={l.expires_on} onChange={(e) => change(l.key, { expires_on: e.target.value })} />,
              ] : []),
            ]} />
          {lines.some((l) => l.item) && <p className="mt-3 text-muted">Goods with two batches need a line for each. <button type="button" className="text-brand hover:underline" onClick={() => setLines((x) => { const l = [...x].reverse().find((y) => y.item)!; return [...x, { ...l, key: ++keys, quantity: '', damaged_quantity: '', batch_number: '', expires_on: '', manufactured_on: '' }]; })}>Repeat the last item</button></p>}
        </div>
        <div className="stack max-w-xl"><Field label="Notes">{(p) => <Textarea {...p} maxLength={2000} value={v.notes} onChange={(e) => set({ notes: e.target.value })} />}</Field></div>
        <ErrorNote error={Object.entries(fields).find(([k]) => k.startsWith('lines'))?.[1] ?? error} />
        <FormFoot><Button type="submit" busy={busy}>Save as draft</Button>{can('goods_receipts:edit') && <Button variant="primary" busy={busy} onClick={() => save(true)}>Save and put into stock</Button>}<Button onClick={() => router.back()}>{t('Cancel')}</Button></FormFoot>
      </form>
    </FormPage>
  );
}
