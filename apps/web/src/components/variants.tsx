'use client';
import { Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import type { Item } from '@/lib/types';
import { useMe } from './me';
import { Badge, Button, cx, Dialog, ErrorNote, Field, Input, Section, Select, Table, Td, useAction } from './ui';

type Options = Record<string, string>;
const label = (o: Options) => Object.values(o).join(' / ');
const same = (a: Options, b: Options) => Object.keys(a).every((k) => a[k]!.toLowerCase() === b[k]?.toLowerCase());
const split = (s: string) => s.split(',').map((x) => x.trim()).filter((x, i, l) => x && l.findIndex((y) => y.toLowerCase() === x.toLowerCase()) === i);

/** The same product in other sizes, colours or thicknesses. */
export function Variants({ item: i, reload }: { item: Item; reload: () => Promise<void> }) {
  const { can, money } = useMe();
  const [adding, setAdding] = useState(false);
  const may = can('items:create') && can('items:edit');
  if (!i.variants?.length && !may) return null;
  const names = Object.keys(i.variant_options ?? {});
  return <Section title="Variants" action={may && <Button onClick={() => setAdding(true)}><Plus size={16} />Add variants</Button>}>
    {i.variants?.length ? <Table head={[...names, 'SKU', 'Selling price', ...(i.track_stock && can('stock:view') ? ['In stock'] : [])]}>{i.variants.map((v) => <tr key={v.id} className={cx(v.id === i.id && 'bg-side')}>
      {names.map((n, k) => <Td key={n}>{k ? v.options[n] : v.id === i.id ? <b>{v.options[n]}</b> : <Link className="text-brand hover:underline" href={`/items/${v.id}`}>{v.options[n]}</Link>}{!k && !v.is_active && <> <Badge>Inactive</Badge></>}</Td>)}
      <Td>{v.sku}</Td><Td className="tabular-nums">{money(v.selling_price)}</Td>{i.track_stock && can('stock:view') && <Td className="tabular-nums">{Number(v.on_hand ?? 0)} {i.unit.symbol}</Td>}</tr>)}</Table>
      : <p className="text-muted">Sold in other sizes, colours or thicknesses? Add them here. Each one gets its own SKU, price and stock.</p>}
    {adding && <Add item={i} onClose={() => setAdding(false)} onDone={reload} />}
  </Section>;
}
function Add({ item: i, onClose, onDone }: { item: Item; onClose: () => void; onDone: () => Promise<void> }) {
  const { t, can_see_cost, company } = useMe();
  const known = i.variant_options;
  const [rows, setRows] = useState(known ? Object.keys(known).map((name) => ({ name, values: '' })) : [{ name: 'Size', values: '' }]);
  const [own, setOwn] = useState<Options>({});
  const [left, setLeft] = useState<string[]>([]); // the ones taken off the list
  const [prices, setPrices] = useState<Record<string, { selling_price?: string; purchase_price?: string }>>({});
  const { run, busy, error } = useAction();
  const kinds = rows.map((r) => ({ name: r.name.trim(), values: split(r.values) }));
  // With variants already there, an option left empty keeps the value of this item.
  const filled = kinds.map((k) => (known && !k.values.length ? { ...k, values: [known[k.name]!] } : k));
  const ready = filled.every((k) => k.name && k.values.length) && new Set(filled.map((k) => k.name.toLowerCase())).size === filled.length;
  const me: Options = known ?? Object.fromEntries(filled.map((k) => [k.name, k.values.includes(own[k.name]!) ? own[k.name]! : k.values[0]!]));
  const all = !ready || (known && !kinds.some((k) => k.values.length)) ? [] : filled.reduce<Options[]>((l, k) => (l.length > 500 ? l : l.flatMap((o) => k.values.map((v) => ({ ...o, [k.name]: v })))), [{}]);
  const list = all.filter((o) => !same(o, me) && !i.variants?.some((v) => same(o, v.options)) && !left.includes(label(o)));
  const change = (n: number, c: Partial<(typeof rows)[number]>) => setRows(rows.map((r, k) => (k === n ? { ...r, ...c } : r)));
  const price = (o: Options, k: 'selling_price' | 'purchase_price', name: string) => <Input aria-label={`${name}, ${label(o)}`} inputMode="decimal" className="w-28" placeholder={String(Number(i[k]))} value={prices[label(o)]?.[k] ?? ''} onChange={(e) => setPrices({ ...prices, [label(o)]: { ...prices[label(o)], [k]: e.target.value } })} />;
  const save = () => run(async () => {
    await api('POST', `/items/${i.id}/variants`, { ...(!known && { own: me }), variants: list.map((options) => { const p = prices[label(options)]; return { options, ...(p?.selling_price && { selling_price: p.selling_price }), ...(p?.purchase_price && { purchase_price: p.purchase_price }) }; }) });
    await onDone(); onClose();
  });
  return <Dialog wide title={`Variants of ${i.variant_base ?? i.name}`} onClose={onClose}><form className="space-y-5" onSubmit={(e) => { e.preventDefault(); void save(); }}>
    <div className="space-y-3">{rows.map((r, n) => <div key={n} className="flex items-end gap-3">
      <Field label="Option">{(p) => <Input {...p} list="variant-options" className="w-32" maxLength={30} required disabled={!!known} value={r.name} onChange={(e) => change(n, { name: e.target.value })} />}</Field>
      <div className="min-w-0 flex-1"><Field label="Values, with commas between">{(p) => <Input {...p} autoFocus={!n} required={!known} placeholder={known ? known[r.name] : { size: 'S, M, L', colour: 'White, Black', thickness: '40 micron, 60 micron' }[r.name.trim().toLowerCase()]} value={r.values} onChange={(e) => change(n, { values: e.target.value })} />}</Field></div>
      {!known && rows.length > 1 && <Button variant="quiet" aria-label={`Remove ${r.name || 'option'}`} onClick={() => setRows(rows.filter((_, k) => k !== n))}><Trash2 size={16} /></Button>}</div>)}
      <datalist id="variant-options">{['Size', 'Colour', 'Thickness'].map((x) => <option key={x} value={x} />)}</datalist>
      {!known && rows.length < 3 && <Button onClick={() => setRows([...rows, { name: ['Size', 'Colour', 'Thickness'].find((x) => !rows.some((r) => r.name === x)) ?? '', values: '' }])}><Plus size={16} />Add option</Button>}</div>
    {!known && ready && <fieldset><legend className="mb-2 font-semibold">This item is</legend><div className="flex flex-wrap gap-3">{filled.map((k) => <Field key={k.name} label={k.name}>{(p) => <Select {...p} className="w-40" value={me[k.name]} onChange={(e) => setOwn({ ...own, [k.name]: e.target.value })}>{k.values.map((v) => <option key={v}>{v}</option>)}</Select>}</Field>)}</div></fieldset>}
    {!!list.length && <div><p className="mb-2 font-semibold">{list.length === 1 ? 'One new item' : `${list.length} new items`}</p><Table scroll head={['Variant', `Selling price (${company?.currency.code})`, ...(can_see_cost ? [`Purchase price (${company?.currency.code})`] : []), '']}>{list.slice(0, 100).map((o) => <tr key={label(o)}><Td>{label(o)}</Td><Td>{price(o, 'selling_price', 'Selling price')}</Td>{can_see_cost && <Td>{price(o, 'purchase_price', 'Purchase price')}</Td>}<Td><Button variant="quiet" aria-label={`Leave out ${label(o)}`} onClick={() => setLeft([...left, label(o)])}><Trash2 size={16} /></Button></Td></tr>)}</Table>
      <p className="mt-2 text-muted">An empty price stays the same as this item. Unit, category, packs and tax are copied.</p></div>}
    {list.length > 100 && <p className="text-amber-900">At most 100 at a time. Use fewer values.</p>}
    <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy} disabled={!list.length || list.length > 100}>{t('Save')}</Button></div>
  </form></Dialog>;
}
