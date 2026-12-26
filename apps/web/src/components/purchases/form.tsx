'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { unitsOf, type Item, type Named } from '@/lib/types';
import { useMe } from '../me';
import { Picker } from '../picker';
import { FormPage } from '../records';
import { dateOnly, isNumber, ItemScan, LineTable, plain, WarehouseField } from '../stock/parts';
import { Button, ErrorNote, Field, FormFoot, Input, Loading, Select, Textarea, useAction, useDebounced, useLoad, carry } from '../ui';
import { agreed } from '@/lib/currency';
import { KINDS, type Doc, type Kind } from './kinds';

interface Draft { key: number; item: Item | null; unit_id: string; account_id: string; description: string; quantity: string; unit_price: string; discount_percent: string; tax_rate_id: string | null; purchase_order_item_id: string | null; goods_receipt_item_id: string | null }
interface Priced { currency: string; exchange_rate: string; foreign_total: string | null; home_total?: string; lines: { unit_price: string; line_total: string }[]; subtotal: string; discount_total: string; tax_total: string; total: string }
interface Start { supplier: Named | null; lines: Draft[]; doc: Doc | null; purchase_order_id: string | null; goods_receipt_id: string | null; invoice_number: string; source: string | null; rate: string }
interface Template { supplier: Named; purchase_order_id: string | null; goods_receipt_id: string | null; supplier_invoice_number: string; source: string; exchange_rate: string | null; lines: { item_id: string; unit_id: string; description: string; quantity: string; unit_price: string; discount_percent: string; tax_rate_id: string | null; purchase_order_item_id: string | null; goods_receipt_item_id: string | null }[] }
let keys = 0;
const blank = (): Draft => ({ key: ++keys, item: null, unit_id: '', account_id: '', description: '', quantity: '1', unit_price: '', discount_percent: '', tax_rate_id: null, purchase_order_item_id: null, goods_receipt_item_id: null });
const ready = (l: Draft) => (!!l.item || (!!l.account_id && !!l.description && isNumber(l.unit_price))) && isNumber(l.quantity) && (!l.unit_price || isNumber(l.unit_price, true)) && (!l.discount_percent || (isNumber(l.discount_percent, true) && Number(l.discount_percent) <= 100));
/** Items of saved lines, for their units and names. One that was deleted meanwhile is left out. */
export async function itemsOf(ids: (string | null)[]) {
  const found = await Promise.all([...new Set(ids.filter((x) => x !== null))].map((x) => api<Item>('GET', `/items/${x}`).catch((e) => { if (e instanceof ApiError && e.status === 404) return null; throw e; })));
  return new Map(found.map((i) => [i?.id, i]));
}

/** Purchase orders and bills start from the saved draft, from an order or a goods receipt, or from a supplier. */
export function PurchaseForm({ kind, id }: { kind: Kind; id: string | null }) {
  const query = useSearchParams();
  const [start, setStart] = useState<Start | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [order, receipt, supplier, again] = [query.get('order'), query.get('receipt'), query.get('supplier'), query.get('item')];
  useEffect(() => {
    let gone = false;
    void (async (): Promise<Start> => {
      const none = { doc: null, purchase_order_id: null, goods_receipt_id: null, invoice_number: '', source: null, rate: '' };
      if (id) {
        const doc = await api<Doc>('GET', `${KINDS[kind].path}/${id}`);
        const items = await itemsOf(doc.lines.map((l) => l.item_id));
        return { ...none, doc, rate: doc.foreign_total ? plain(doc.exchange_rate) : '', supplier: doc.supplier, invoice_number: doc.supplier_invoice_number ?? '', lines: doc.lines.map((l) => ({ key: ++keys, item: items.get(l.item_id ?? '') ?? null, unit_id: l.unit_id ?? '', account_id: l.account_id ?? '', description: l.description, quantity: plain(l.quantity), unit_price: plain(l.foreign_price ?? l.unit_price), discount_percent: Number(l.discount_percent) ? plain(l.discount_percent) : '', tax_rate_id: l.tax_rate_id, purchase_order_item_id: l.purchase_order_item_id ?? null, goods_receipt_item_id: l.goods_receipt_item_id ?? null })) };
      }
      if (order || receipt) {
        const s = await api<Template>('GET', `/bills/template?from=${order ? 'purchase_order' : 'goods_receipt'}&id=${order ?? receipt}`);
        const items = await itemsOf(s.lines.map((l) => l.item_id));
        return { doc: null, supplier: s.supplier, purchase_order_id: s.purchase_order_id, goods_receipt_id: s.goods_receipt_id, invoice_number: s.supplier_invoice_number, source: s.source, rate: s.exchange_rate ? plain(s.exchange_rate) : '', lines: s.lines.map((l) => ({ key: ++keys, item: items.get(l.item_id) ?? null, unit_id: l.unit_id, account_id: '', description: l.description, quantity: plain(l.quantity), unit_price: plain(l.unit_price), discount_percent: Number(l.discount_percent) ? plain(l.discount_percent) : '', tax_rate_id: l.tax_rate_id, purchase_order_item_id: l.purchase_order_item_id, goods_receipt_item_id: l.goods_receipt_item_id })) };
      }
      const item = again ? (await itemsOf([again])).get(again) : null;
      return { ...none, supplier: supplier ? await api<Named>('GET', `/suppliers/${supplier}`) : null, lines: item ? [{ ...blank(), item, unit_id: item.base_unit_id }, blank()] : [blank()] };
    })().then((s) => { if (!gone) setStart(s); }, (e) => { if (!gone) setError(e as Error); });
    return () => { gone = true; };
  }, [id, kind, order, receipt, supplier, again]);
  return start ? <Editor kind={kind} id={id} start={start} /> : <Loading error={error} />;
}

function Editor({ kind, id, start }: { kind: Kind; id: string | null; start: Start }) {
  const { t, can, money: homeMoney, today, company } = useMe();
  const home = company?.currency.code;
  const router = useRouter();
  const k = KINDS[kind];
  const bill = kind === 'bill';
  const d = start.doc;
  const [supplier, setSupplier] = useState<Named | null>(start.supplier);
  const [lines, setLines] = useState<Draft[]>(start.lines);
  const [v, setV] = useState({ doc_date: dateOnly(d?.doc_date) || today, expected_on: dateOnly(d?.expected_on), due_date: dateOnly(d?.due_date), supplier_invoice_number: start.invoice_number, warehouse_id: d?.warehouse_id ?? '', notes: d?.notes ?? '', terms: d?.terms ?? '' });
  const accounts = useLoad<{ accounts: { id: string; code: string; name: string }[] }>(bill ? '/bills/options' : null).data?.accounts ?? [];
  const { run, busy, error, fields } = useAction();
  const set = (c: Partial<typeof v>) => setV((x) => ({ ...x, ...c }));
  const change = (key: number, c: Partial<Draft>) => setLines((x) => x.map((l) => (l.key === key ? { ...l, ...c } : l)));
  const [rate, setRate] = useState(start.rate);
  const from = !!(start.source || d?.purchase_order_id || d?.goods_receipt_id); // made from another document: the supplier stays

  const send = (l: Draft) => ({ ...(l.item ? { item_id: l.item.id, unit_id: l.unit_id } : { account_id: l.account_id }), ...(bill && l.purchase_order_item_id && { purchase_order_item_id: l.purchase_order_item_id }), ...(bill && l.goods_receipt_item_id && { goods_receipt_item_id: l.goods_receipt_item_id }), description: l.description || null, quantity: l.quantity, unit_price: l.unit_price || null, discount_percent: l.discount_percent || '0', tax_rate_id: l.tax_rate_id });
  const good = lines.filter(ready);
  const request = useDebounced(JSON.stringify({ supplier_id: supplier?.id ?? null, ...(isNumber(rate) && { exchange_rate: rate }), lines: good.map(send) }), 300);
  const keysNow = useDebounced(good.map((l) => l.key).join(), 300);
  const [priced, setPriced] = useState<{ keys: string[]; data: Priced } | null>(null);
  const [priceError, setPriceError] = useState<Error | null>(null);
  useEffect(() => {
    let old = false;
    const body = JSON.parse(request) as { supplier_id: string | null; lines: unknown[] };
    if (!body.lines.length && !body.supplier_id) { setPriced(null); setPriceError(null); return; }
    api<Priced>('POST', `${k.path}/calculate`, body).then((data) => { if (!old) { setPriced({ keys: keysNow.split(','), data: { ...agreed(data, home), home_total: data.total } }); setPriceError(null); } }, (e) => { if (!old) setPriceError(e as Error); });
    return () => { old = true; };
  }, [request, keysNow, k.path, home]);
  /** The supplier's currency, when it is not the company's. */
  const currency = priced && priced.data.currency !== home ? priced.data.currency : null;
  const needsRate = priceError instanceof ApiError && !!priceError.fields.exchange_rate;
  const money = (x: string | number, code?: boolean) => homeMoney(x, code, currency);
  const result = (key: number) => { const i = priced?.keys.indexOf(String(key)) ?? -1; return i >= 0 ? priced!.data.lines[i] : undefined; };

  const add = (item: Item, unit_id: string) => setLines((x) => {
    const same = x.find((l) => l.item?.id === item.id && l.unit_id === unit_id);
    if (same) return x.map((l) => (l === same ? { ...l, quantity: String((Number(l.quantity) || 0) + 1) } : l));
    const line = { ...blank(), item, unit_id };
    const free = x.findIndex((l) => !l.item && !l.description);
    return free >= 0 ? x.map((l, i) => (i === free ? line : l)) : [...x, line];
  });
  const save = (submit: boolean) => run(async () => {
    const used = lines.filter((l) => l.item || l.description || l.account_id);
    const bad = used.findIndex((l) => !ready(l));
    if (!supplier) throw new Error('Choose a supplier');
    if (bad >= 0) throw new Error(bill ? `Line ${bad + 1}: choose an item, or an account with a description and a price, and a quantity above 0` : `Line ${bad + 1}: choose an item and enter a quantity above 0`);
    if (!used.length) throw new Error('Add at least one line');
    const shared = { supplier_id: supplier.id, doc_date: v.doc_date || undefined, notes: v.notes, ...((currency || needsRate) && { exchange_rate: rate || priced?.data.exchange_rate || null }), ...(d && { branch_id: d.branch_id }), lines: used.map(send) };
    const body = bill ? { ...shared, supplier_invoice_number: v.supplier_invoice_number, due_date: v.due_date || null, ...(!d && { purchase_order_id: start.purchase_order_id, goods_receipt_id: start.goods_receipt_id }) } : { ...shared, expected_on: v.expected_on || null, warehouse_id: v.warehouse_id || null, terms: v.terms };
    const r = await api<{ id: string }>(id ? 'PATCH' : 'POST', id ? `${k.path}/${id}` : k.path, body);
    // Saved from here on: what stops the next step is shown on the document, not on a form that would save it twice.
    if (submit) await api('POST', `${k.path}/${r.id}/${bill ? 'post' : 'submit'}`, bill ? {} : undefined).catch(carry);
    router.push(`${k.path}/${r.id}`);
  });
  const date = (key: 'doc_date' | 'expected_on' | 'due_date', label: string, hint?: string) => <Field label={label} hint={hint} error={fields[key]}>{(p) => <Input {...p} type="date" value={v[key]} onChange={(e) => set({ [key]: e.target.value })} />}</Field>;
  const total = priced?.data;
  return (
    <FormPage title={id ? `Edit ${d!.number}` : `New ${k.one}${start.source ? ` from ${start.source}` : ''}`} back={id ? `${k.path}/${id}` : k.path}>
      <form className="space-y-7" onSubmit={(e) => { e.preventDefault(); void save(false); }}>
        <div className="-mx-5 -mt-5 border-b border-line bg-side px-5 py-5"><div className="max-w-2xl"><Field label="Supplier" required error={fields.supplier_id}>{(p) => from ? <Input {...p} disabled value={supplier?.name ?? ''} /> : <Picker {...p} placeholder="Choose a supplier" path="/suppliers?active=true" value={supplier} onChange={(s) => { setSupplier(s); setRate(''); }} />}</Field></div></div>
        <div className="grid max-w-5xl gap-x-10 gap-y-4 lg:grid-cols-2">
          {bill && <Field label="Supplier’s invoice no." required error={fields.supplier_invoice_number}>{(p) => <Input {...p} required maxLength={60} value={v.supplier_invoice_number} onChange={(e) => set({ supplier_invoice_number: e.target.value })} />}</Field>}
          {date('doc_date', bill ? 'Bill date' : 'Date')}
          {bill ? date('due_date', 'Due date', 'Empty: from the supplier’s payment terms.') : date('expected_on', 'Expected on', 'Empty: from the supplier’s delivery time.')}
          {(currency || needsRate) && <Field label="Exchange rate" required hint={currency ? `What 1 ${currency} is worth in ${home}. Prices below are in ${currency}.` : undefined} error={fields.exchange_rate ?? (needsRate ? priceError.message : undefined)}>{(p) => <Input {...p} required={needsRate} inputMode="decimal" placeholder={currency ? plain(priced!.data.exchange_rate) : ''} value={rate} onChange={(e) => setRate(e.target.value)} />}</Field>}
          {!bill && <WarehouseField label="Deliver to" value={v.warehouse_id} onChange={(warehouse_id) => set({ warehouse_id })} error={fields.warehouse_id} />}
        </div>
        <div>
          <ItemScan onItem={(s) => add(s.item, s.unit_id)} />
          <LineTable cols="minmax(14rem,1fr) 6rem 7rem 7rem 5rem 7rem" heads={['Item', 'Quantity', 'Unit', 'Rate', 'Disc. %', 'Amount']} end={['Amount']} lines={lines}
            onRemove={(l) => setLines((x) => (x.length > 1 ? x.filter((y) => y.key !== l.key) : [blank()]))} onAdd={() => setLines((x) => [...x, blank()])}
            cells={(l, n) => { const r = result(l.key); const linked = !!(l.purchase_order_item_id || l.goods_receipt_item_id); return [
              <div key="i" className="space-y-1.5">
                {linked && l.item ? <p className="py-2 font-medium">{l.item.name}</p> : !l.account_id && <Picker<Item> aria-label={`Item on line ${n + 1}`} path="/items?active=true" value={l.item} placeholder={(!l.item && l.description) || 'Search name, SKU or barcode'} detail={(i) => i.sku}
                  onChange={(item) => { if (!item) return; change(l.key, { item, unit_id: item.base_unit_id, description: '', unit_price: '', tax_rate_id: null }); if (n === lines.length - 1) setLines((x) => [...x, blank()]); }} />}
                {bill && !l.item && <Select aria-label={`Account on line ${n + 1}`} value={l.account_id} onChange={(e) => change(l.key, { account_id: e.target.value })}><option value="">or a cost, such as freight…</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}</Select>}
                {(l.item || l.account_id) && <Input aria-label={`Description on line ${n + 1}`} className={l.item ? 'h-8 w-full border-transparent px-1 text-muted hover:border-line' : ''} maxLength={500} placeholder={l.item ? 'Description on the document' : 'What is it for?'} value={l.description} onChange={(e) => change(l.key, { description: e.target.value })} />}
              </div>,
              <Input key="q" aria-label={`Quantity on line ${n + 1}`} inputMode="decimal" aria-invalid={!!l.item && !(Number(l.quantity) > 0)} value={l.quantity} onChange={(e) => change(l.key, { quantity: e.target.value })} />,
              l.item && <Select key="u" aria-label={`Unit on line ${n + 1}`} disabled={linked} value={l.unit_id} onChange={(e) => change(l.key, { unit_id: e.target.value, unit_price: '' })}>{unitsOf(l.item).map((u) => <option key={u.id} value={u.id}>{u.symbol}{Number(u.factor) !== 1 ? ` (${Number(u.factor)})` : ''}</option>)}</Select>,
              <Input key="p" aria-label={`Price on line ${n + 1}`} title="Leave empty to use this supplier’s price" inputMode="decimal" placeholder={r && !l.unit_price ? plain(r.unit_price) : 'Price'} value={l.unit_price} onChange={(e) => change(l.key, { unit_price: e.target.value })} />,
              <Input key="d" aria-label={`Discount on line ${n + 1}`} inputMode="decimal" placeholder="0" value={l.discount_percent} onChange={(e) => change(l.key, { discount_percent: e.target.value })} />,
              <p key="a" className="text-end font-medium tabular-nums max-md:py-2 md:py-2">{r ? money(r.line_total) : ''}</p>,
            ]; }} />
        </div>
        <div className="flex flex-wrap justify-between gap-8">
          <div className="stack w-full max-w-xl space-y-4"><Field label="Notes" hint={bill ? undefined : 'Printed on the document.'}>{(p) => <Textarea {...p} maxLength={2000} value={v.notes} onChange={(e) => set({ notes: e.target.value })} />}</Field>{!bill && <Field label="Terms">{(p) => <Textarea {...p} maxLength={5000} value={v.terms} onChange={(e) => set({ terms: e.target.value })} />}</Field>}</div>
          <dl className="w-full max-w-md space-y-3 self-start rounded-lg bg-side p-5" aria-live="polite">{([['Subtotal', total?.subtotal], ['Discount', Number(total?.discount_total) > 0 ? `-${total!.discount_total}` : null], ['Tax', Number(total?.tax_total) > 0 ? total!.tax_total : null]] as const).map(([n, x]) => x != null && <div key={n} className="flex justify-between"><dt>{n}</dt><dd className="tabular-nums">{money(x)}</dd></div>)}<div className="flex justify-between border-t border-line pt-3 text-base font-semibold"><dt>Total</dt><dd className="tabular-nums">{money(total?.total ?? 0, true)}</dd></div>{currency && !!total?.foreign_total && <div className="flex justify-between text-muted"><dt>In {home}</dt><dd className="tabular-nums">{homeMoney(total.home_total, true)}</dd></div>}</dl>
        </div>
        <ErrorNote error={error ?? (needsRate ? null : priceError)} />
        <FormFoot><Button type="submit" busy={busy}>Save as draft</Button>{can(`${k.module}:edit`) && <Button variant="primary" busy={busy} onClick={() => save(true)}>{bill ? 'Save and post' : 'Save and submit'}</Button>}<Button onClick={() => router.back()}>{t('Cancel')}</Button><span className="ms-auto text-end max-sm:hidden"><span className="text-muted">Total </span><b className="tabular-nums">{money(total?.total ?? 0, true)}</b></span></FormFoot>
      </form>
    </FormPage>
  );
}
