'use client';
import { Plus, Trash2 } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { unitsOf, type Customer, type Item, type Named } from '@/lib/types';
import { QuickCustomer } from '../customers';
import { useMe } from '../me';
import { Picker } from '../picker';
import { FormPage } from '../records';
import { ScanInput } from '../scanner';
import { WarehouseField } from '../stock/parts';
import { Button, cx, ErrorNote, Field, FormFoot, Input, Loading, Select, Textarea, useAction, useDebounced, useLoad, carry } from '../ui';
import { SalespersonField } from './salesperson';
import { KINDS, type Doc, type Kind } from './kinds';

interface Draft { key: number; item: Item | null; unit_id: string; description: string; quantity: string; unit_price: string; discount_percent: string; tax_rate_id: string | null; sales_order_item_id?: string }
interface Priced { lines: { unit_price: string; line_total: string; tax_amount: string }[]; subtotal: string; discount_total: string; tax_total: string; total: string; margin_percent?: string | null; below_cost?: boolean }
interface Start { customer: Named | null; lines: Draft[]; enquiry_id: string | null; doc: Doc | null }
let keys = 0;
const blank = (): Draft => ({ key: ++keys, item: null, unit_id: '', description: '', quantity: '1', unit_price: '', discount_percent: '', tax_rate_id: null });
const ready = (l: Draft) => !!l.item && Number(l.quantity) > 0 && /^\d+(\.\d{1,4})?$/.test(l.quantity) && /^(\d+(\.\d{1,4})?)?$/.test(l.unit_price) && /^(\d+(\.\d{1,4})?)?$/.test(l.discount_percent) && Number(l.discount_percent) <= 100;
const send = (l: Draft) => ({ item_id: l.item!.id, unit_id: l.unit_id, description: l.description || null, quantity: l.quantity, unit_price: l.unit_price || null, discount_percent: l.discount_percent || '0', tax_rate_id: l.tax_rate_id, ...(l.sales_order_item_id && { sales_order_item_id: l.sales_order_item_id }) });

/** Loads what the form starts from: the saved draft, an enquiry, or a chosen customer. */
export function DocumentForm({ kind, id }: { kind: Kind; id: string | null }) {
  const query = useSearchParams();
  const [start, setStart] = useState<Start | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const enquiry = query.get('enquiry');
  const customer = query.get('customer');
  useEffect(() => {
    let gone = false;
    void (async () => {
      const item = (x: string) => api<Item>('GET', `/items/${x}`).catch((e) => { if (e instanceof ApiError && e.status === 404) return null; throw e; });
      if (id) {
        const doc = await api<Doc>('GET', `${KINDS[kind].path}/${id}`);
        const items = new Map((await Promise.all([...new Set(doc.lines.map((l) => l.item_id))].map(item))).map((i) => [i?.id, i]));
        return { doc, customer: doc.customer, enquiry_id: doc.enquiry_id ?? null, lines: doc.lines.map((l) => ({ key: ++keys, item: items.get(l.item_id) ?? null, unit_id: l.unit_id, description: l.description, quantity: String(Number(l.quantity)), unit_price: String(Number(l.unit_price)), discount_percent: Number(l.discount_percent) ? String(Number(l.discount_percent)) : '', tax_rate_id: l.tax_rate_id, sales_order_item_id: l.sales_order_item_id ?? undefined })) };
      }
      if (enquiry) {
        const e = await api<{ customer: Named | null; items: { item_id: string | null; unit_id: string | null; description: string; quantity: string }[] }>('GET', `/enquiries/${enquiry}`);
        const lines = await Promise.all(e.items.map(async (l) => { const i = l.item_id ? await item(l.item_id) : null; return { ...blank(), item: i, unit_id: l.unit_id && i && unitsOf(i).some((u) => u.id === l.unit_id) ? l.unit_id : (i?.base_unit_id ?? ''), description: i ? '' : l.description, quantity: String(Number(l.quantity)) }; }));
        return { doc: null, customer: e.customer, enquiry_id: enquiry, lines: lines.length ? lines : [blank()] };
      }
      return { doc: null, customer: customer ? await api<Customer>('GET', `/customers/${customer}`) : null, enquiry_id: null, lines: [blank()] };
    })().then((s) => { if (!gone) setStart(s); }, (e) => { if (!gone) setError(e as Error); });
    return () => { gone = true; };
  }, [id, kind, enquiry, customer]);
  return start ? <Editor kind={kind} id={id} start={start} /> : <Loading error={error} />;
}

function Editor({ kind, id, start }: { kind: Kind; id: string | null; start: Start }) {
  const { t, can, money, today, can_see_cost } = useMe();
  const router = useRouter();
  const k = KINDS[kind];
  const d = start.doc;
  const [customer, setCustomer] = useState<Named | null>(start.customer);
  const [adding, setAdding] = useState<string | null>(null);
  const [lines, setLines] = useState<Draft[]>(start.lines);
  const [note, setNote] = useState('');
  const [v, setV] = useState({ doc_date: d?.doc_date.slice(0, 10) ?? today, valid_until: d?.valid_until?.slice(0, 10) ?? '', due_date: d?.due_date?.slice(0, 10) ?? '', delivery_date: d?.delivery_date?.slice(0, 10) ?? '', customer_reference: d?.customer_reference ?? '', notes: d?.notes ?? '', terms: d?.terms ?? '', warehouse_id: d?.warehouse_id ?? '', salesman_id: d?.salesman_id ?? '' });
  const { run, busy, error, fields } = useAction();
  const set = (c: Partial<typeof v>) => setV((x) => ({ ...x, ...c }));
  const change = (key: number, c: Partial<Draft>) => setLines((x) => x.map((l) => (l.key === key ? { ...l, ...c } : l)));
  const fixed = !!d?.sales_order_id; // billed against an order: its items stay, only quantities and prices may change

  // The server prices the document while someone types. Older answers are dropped.
  const good = lines.filter(ready);
  const request = useDebounced(JSON.stringify({ customer_id: customer?.id ?? null, doc_date: v.doc_date || undefined, lines: good.map(send) }), 300);
  const order = useDebounced(good.map((l) => l.key).join(), 300);
  const [priced, setPriced] = useState<{ keys: string[]; data: Priced } | null>(null);
  const [priceError, setPriceError] = useState<Error | null>(null);
  useEffect(() => {
    let old = false;
    const body = JSON.parse(request) as { lines: unknown[] };
    if (!body.lines.length) { setPriced(null); setPriceError(null); return; }
    api<Priced>('POST', `${k.path}/calculate`, body).then((data) => { if (!old) { setPriced({ keys: order.split(','), data }); setPriceError(null); } }, (e) => { if (!old) setPriceError(e as Error); });
    return () => { old = true; };
  }, [request, order, k.path]);
  const result = (key: number) => { const i = priced?.keys.indexOf(String(key)) ?? -1; return i >= 0 ? priced!.data.lines[i] : undefined; };

  const scan = async (code: string) => {
    try {
      const { item, unit_id } = await api<{ item: Item; unit_id: string }>('GET', `/items/barcode/${encodeURIComponent(code)}`);
      setNote(`${item.name} added`);
      setLines((x) => {
        const same = x.find((l) => l.item?.id === item.id && l.unit_id === unit_id);
        if (same) return x.map((l) => (l === same ? { ...l, quantity: String((Number(l.quantity) || 0) + 1) } : l));
        const line = { ...blank(), item, unit_id };
        const free = x.findIndex((l) => !l.item && !l.description);
        return free >= 0 ? x.map((l, i) => (i === free ? line : l)) : [...x, line];
      });
    } catch (e) { setNote(e instanceof ApiError && e.status === 404 ? `No item has the barcode ${code}` : (e as Error).message); }
  };
  const save = (submit: boolean) => run(async () => {
    const used = lines.filter((l) => l.item || l.description);
    const bad = used.findIndex((l) => !ready(l));
    if (!customer) throw new Error('Choose a customer');
    if (bad >= 0) throw new Error(`Line ${bad + 1}: choose an item and enter a quantity above 0`);
    if (!used.length) throw new Error('Add at least one item');
    const extra = kind === 'quotation' ? { valid_until: v.valid_until || null, enquiry_id: start.enquiry_id } : kind === 'invoice' ? { due_date: v.due_date || null } : { delivery_date: v.delivery_date || null, customer_reference: v.customer_reference };
    const body = { ...(kind !== 'quotation' && { warehouse_id: v.warehouse_id || null }), customer_id: customer.id, doc_date: v.doc_date || undefined, ...(d && { branch_id: d.branch_id }), salesman_id: v.salesman_id || null, notes: v.notes, ...(v.terms && { terms: v.terms }), lines: used.map(send), ...extra };
    const r = await api<{ id: string }>(id ? 'PATCH' : 'POST', id ? `${k.path}/${id}` : k.path, body);
    // Saved from here on: a problem while submitting is shown on the document itself, not on a form that would save it twice.
    if (submit) await api('POST', `${k.path}/${r.id}/submit`).catch(carry);
    router.push(`${k.path}/${r.id}`);
  });
  const date = (key: 'doc_date' | 'valid_until' | 'due_date' | 'delivery_date', label: string, hint?: string) => <Field label={label} hint={hint} error={fields[key]}>{(p) => <Input {...p} type="date" value={v[key]} onChange={(e) => set({ [key]: e.target.value })} />}</Field>;
  const total = priced?.data;
  return (
    <FormPage title={id ? `Edit ${d!.number}` : `New ${k.one}`} back={id ? `${k.path}/${id}` : k.path}>
      <form className="space-y-7" onSubmit={(e) => { e.preventDefault(); void save(false); }}>
        <div className="-mx-5 -mt-5 border-b border-line bg-side px-5 py-5"><div className="max-w-2xl"><Field label="Customer" required error={fields.customer_id}>{(p) => d?.quotation_id || fixed ? <Input {...p} disabled value={customer?.name ?? ''} /> : <Picker<Customer> {...p} placeholder="Choose or add a customer" path="/customers?active=true" value={customer} onChange={setCustomer} detail={(c) => [c.code, c.phone].filter(Boolean).join(' · ')} onCreate={can('customers:create') ? setAdding : undefined} />}</Field></div></div>
        <div className="grid max-w-5xl gap-x-10 gap-y-4 lg:grid-cols-2">
          {date('doc_date', 'Date')}
          {kind === 'quotation' && date('valid_until', 'Valid until', 'Empty: your standard number of days.')}{kind === 'invoice' && date('due_date', 'Due date', 'Empty: from the customer’s payment terms.')}
          {kind === 'sales_order' && <>{date('delivery_date', 'Delivery date')}<Field label="Customer’s reference" hint="Their purchase order number.">{(p) => <Input {...p} maxLength={100} value={v.customer_reference} onChange={(e) => set({ customer_reference: e.target.value })} />}</Field></>}
          <SalespersonField value={v.salesman_id} name={d?.salesman} onChange={(salesman_id) => set({ salesman_id })} error={fields.salesman_id} />
          {kind !== 'quotation' && <WarehouseField value={v.warehouse_id} onChange={(warehouse_id) => set({ warehouse_id })} error={fields.warehouse_id} />}
        </div>
        <div>
          {!fixed && <div className="mb-4 max-w-md"><ScanInput onScan={(c) => void scan(c)} />{note && <p role="status" className="mt-1.5 text-muted">{note}</p>}</div>}
          <h2 className="rounded-t-md border border-b-0 border-line bg-side px-3 py-2.5 font-semibold">Item table</h2><div className="hidden gap-3 border border-line px-3 py-2 text-[11px] font-semibold tracking-wide text-muted uppercase md:grid md:grid-cols-[minmax(14rem,1fr)_6rem_7rem_7rem_5rem_7rem_2.5rem]"><span>Item</span><span>Quantity</span><span>Unit</span><span>Rate</span><span>Disc. %</span><span className="text-end">Amount</span><span /></div>
          <ul className="divide-y divide-line border border-line max-md:px-3 md:border-t-0">{lines.map((l, n) => { const r = result(l.key); return (
            <li key={l.key} className="grid grid-cols-2 items-start gap-3 py-3 md:grid-cols-[minmax(14rem,1fr)_6rem_7rem_7rem_5rem_7rem_2.5rem] md:px-3">
              <div className="col-span-2 space-y-1.5 md:col-span-1">
                {fixed && l.item ? <p className="py-2 font-medium">{l.item.name}</p> : <Picker<Item> aria-label={`Item on line ${n + 1}`} path="/items?active=true" value={l.item} placeholder={l.item ? undefined : l.description || 'Search name, SKU or barcode'} detail={(i) => `${i.sku} · ${money(i.selling_price)} / ${i.unit.symbol}`}
                  onChange={(item) => { if (!item) return; change(l.key, { item, unit_id: item.base_unit_id, description: '', unit_price: '', tax_rate_id: null }); if (n === lines.length - 1) setLines((x) => [...x, blank()]); }} />}
                {l.item && <Input aria-label={`Description on line ${n + 1}`} className="h-8 w-full border-transparent px-1 text-muted hover:border-line" maxLength={500} placeholder="Description on the document" value={l.description} onChange={(e) => change(l.key, { description: e.target.value })} />}
              </div>
              <Input aria-label={`Quantity on line ${n + 1}`} inputMode="decimal" aria-invalid={!!l.item && !(Number(l.quantity) > 0)} value={l.quantity} onChange={(e) => change(l.key, { quantity: e.target.value })} />
              <Select aria-label={`Unit on line ${n + 1}`} disabled={!l.item || fixed} value={l.unit_id} onChange={(e) => change(l.key, { unit_id: e.target.value, unit_price: '' })}>{l.item && unitsOf(l.item).map((u) => <option key={u.id} value={u.id}>{u.symbol}{Number(u.factor) !== 1 ? ` (${Number(u.factor)})` : ''}</option>)}</Select>
              <Input aria-label={`Price on line ${n + 1}`} title="Leave empty to use this customer’s price" inputMode="decimal" placeholder={r && !l.unit_price ? String(Number(r.unit_price)) : 'Price'} value={l.unit_price} onChange={(e) => change(l.key, { unit_price: e.target.value })} />
              <Input aria-label={`Discount on line ${n + 1}`} inputMode="decimal" placeholder="0" value={l.discount_percent} onChange={(e) => change(l.key, { discount_percent: e.target.value })} />
              <span className="self-center text-end font-medium tabular-nums md:py-2">{r ? money(r.line_total) : ''}</span>
              <Button variant="quiet" aria-label={`Remove line ${n + 1}`} onClick={() => setLines((x) => (x.length > 1 ? x.filter((y) => y.key !== l.key) : [blank()]))}><Trash2 size={16} className="shrink-0" /></Button>
            </li>); })}</ul>
          {!fixed && <Button className="mt-3" onClick={() => setLines((x) => [...x, blank()])}><Plus size={16} />Add line</Button>}
        </div>
        <div className="flex flex-wrap justify-between gap-8">
          <div className="stack w-full max-w-xl space-y-4"><Field label="Notes" hint="Printed on the document.">{(p) => <Textarea {...p} maxLength={2000} value={v.notes} onChange={(e) => set({ notes: e.target.value })} />}</Field><Field label="Terms" hint={kind === 'sales_order' ? undefined : 'Empty: the text from Templates.'}>{(p) => <Textarea {...p} maxLength={5000} value={v.terms} onChange={(e) => set({ terms: e.target.value })} />}</Field></div>
          <dl className="w-full max-w-md space-y-3 self-start rounded-lg bg-side p-5" aria-live="polite">{([['Subtotal', total?.subtotal], ['Discount', Number(total?.discount_total) > 0 ? `-${total!.discount_total}` : null], ['Tax', Number(total?.tax_total) > 0 ? total!.tax_total : null]] as const).map(([n, x]) => x != null && <div key={n} className="flex justify-between"><dt>{n}</dt><dd className="tabular-nums">{money(x)}</dd></div>)}<div className="flex justify-between border-t border-line pt-3 text-base font-semibold"><dt>Total</dt><dd className="tabular-nums">{money(total?.total ?? 0, true)}</dd></div>{can_see_cost && total?.margin_percent != null && <div className={cx('flex justify-between', total.below_cost ? 'text-red-700' : 'text-muted')}><dt>{total.below_cost ? 'Margin (an item is below cost)' : 'Margin'}</dt><dd>{Number(total.margin_percent).toFixed(1)}%</dd></div>}</dl>
        </div>
        <ErrorNote error={error ?? priceError} />
        <FormFoot><Button type="submit" busy={busy}>Save as draft</Button>{can(`${k.module}:edit`) && <Button variant="primary" busy={busy} onClick={() => save(true)}>{kind === 'invoice' ? 'Save and post' : 'Save and submit'}</Button>}<Button onClick={() => router.back()}>{t('Cancel')}</Button><span className="ms-auto text-end max-sm:hidden"><span className="text-muted">Total </span><b className="tabular-nums">{money(total?.total ?? 0, true)}</b></span></FormFoot>
      </form>
      {adding !== null && <QuickCustomer name={adding} onClose={() => setAdding(null)} onDone={setCustomer} />}
    </FormPage>
  );
}
