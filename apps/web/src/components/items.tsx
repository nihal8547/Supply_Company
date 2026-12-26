'use client';
import { Image as ImageIcon, Plus, Trash2, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import type { Item, Named, Unit } from '@/lib/types';
import { useMe } from './me';
import { Variants } from './variants';
import { FormPage } from './records';
import { Picker } from './picker';
import { smallPhoto } from './sales/deliveries';
import { ScanInput } from './scanner';
import { ItemBatches } from './stock/batches';
import { ItemStock } from './stock/levels';
import { Badge, Button, Checkbox, Confirm, Dialog, ErrorNote, Fact, Field, Input, Loading, RecordHeader, Section, Select, Table, Tabs, Td, Textarea, useAction, useLoad, words, linkButton, FormFoot } from './ui';

interface Options { categories: (Named & { track_expiry_default: boolean })[]; brands: Named[]; units: Unit[]; tax_rates: (Named & { percent: string })[] }

export function ItemDetail({ id, changed }: { id: string; changed: () => void }) {
  const { t, can, can_see_cost, money, date } = useMe();
  const router = useRouter();
  const { data: i, error, reload } = useLoad<Item>(`/items/${id}`);
  const [tab, setTab] = useState<'overview' | 'stock' | 'batches'>('overview');
  const [remove, setRemove] = useState(false);
  const [label, setLabel] = useState<string | null>(null);
  const { run, busy, error: failed } = useAction();
  if (!i) return <Loading error={error} />;
  return (
    <>
      <RecordHeader title={i.name} onClose={() => router.push('/items')}>
        {can('items:edit') && can_see_cost && <Link href={`/items/${id}/edit`} className={linkButton}>{t('Edit')}</Link>}
        {can('items:delete') && <Button variant="danger" onClick={() => setRemove(true)}>{t('Delete')}</Button>}
      </RecordHeader>
      {i.track_stock && can('stock:view') && <Tabs value={tab} onChange={setTab} tabs={[['overview', 'Overview'], ['stock', 'Stock'], ...(i.track_expiry && can('batches:view') ? [['batches', 'Batches'] as ['batches', string]] : [])]} />}
      {tab === 'stock' && <ItemStock id={id} movements />}{tab === 'batches' && <ItemBatches id={id} />}
      {tab === 'overview' && <><div className="flex flex-wrap gap-6 border-b border-line px-5 py-6">
        {i.photo_url && <img src={i.photo_url} alt="" className="size-28 rounded-md border border-line object-contain" />}
        <dl className="grid flex-1 gap-x-8 gap-y-4 sm:grid-cols-2 xl:grid-cols-3">
          <Fact label="SKU">{i.sku}</Fact><Fact label={t('Status')}><Badge tone={i.is_active ? 'green' : 'gray'}>{i.is_active ? 'Active' : 'Inactive'}</Badge></Fact><Fact label="Name in Arabic">{i.name_ar && <span dir="rtl">{i.name_ar}</span>}</Fact>
          <Fact label="Selling price"><span className="text-base font-semibold">{money(i.selling_price, true)}</span> / {i.unit.symbol}</Fact><Fact label="Purchase price">{i.purchase_price && <>{money(i.purchase_price, true)} / {i.unit.symbol}</>}</Fact>
          <Fact label="Category">{i.category.name}</Fact><Fact label="Brand">{i.brand?.name}</Fact><Fact label="Expiry dates">{i.track_expiry ? 'Tracked by batch' : 'Not tracked'}</Fact><Fact label="Reorder level">{Number(i.reorder_level) > 0 && `${Number(i.reorder_level)} ${i.unit.symbol}`}</Fact>
          <Fact label="Storage">{i.storage && words(i.storage)}</Fact><Fact label="Country of origin">{i.origin_country}</Fact><Fact label="HS code">{i.hs_code}</Fact><Fact label="Part number">{i.part_number}</Fact><Fact label="Warranty">{i.warranty_months && `${i.warranty_months} months`}</Fact><Fact label="Weight">{i.weight_kg && `${Number(i.weight_kg)} kg`}</Fact><Fact label="Size (cm)">{(i.length_cm || i.width_cm || i.height_cm) && [i.length_cm, i.width_cm, i.height_cm].map((x) => (x ? Number(x) : '–')).join(' × ')}</Fact><Fact label="Description">{i.description}</Fact>
        </dl>
      </div>
      {!!i.packs.length && <Section title="Packs"><Table head={['Pack', 'Holds', 'Price']}>{i.packs.map((p) => <tr key={p.unit_id}><Td>{p.name}</Td><Td>{Number(p.factor)} {i.unit.symbol}</Td><Td>{p.selling_price ? money(p.selling_price) : `${money(p.price)} (from unit price)`}</Td></tr>)}</Table></Section>}
      <Variants item={i} reload={async () => { await reload(); changed(); }} />
      {!!i.alternatives?.length && <Section title="Can be given instead"><Table head={[t('Name'), 'SKU', 'Selling price', ...(i.alternatives.some((x) => x.on_hand !== null) ? ['In stock', 'Free to sell'] : [])]}>{i.alternatives.map((x) => <tr key={x.id}><Td><Link href={`/items/${x.id}`} className="text-brand hover:underline">{x.name}</Link>{!x.is_active && <span className="text-muted"> (Inactive)</span>}</Td><Td>{x.sku}</Td><Td>{money(x.selling_price)} / {x.unit}</Td>{i.alternatives!.some((y) => y.on_hand !== null) && <><Td>{x.on_hand !== null && Number(x.on_hand)}</Td><Td>{x.free !== null && Number(x.free)}</Td></>}</tr>)}</Table></Section>}
      <Section title="Barcodes" action={can('items:edit') && <Button busy={busy} onClick={() => run(async () => { await api('POST', `/items/${id}/barcode`); await reload(); })}>Make a barcode</Button>}>
        <ErrorNote error={failed} />
        {i.barcodes.length ? <ul className="divide-y divide-line">{i.barcodes.map((b) => <li key={b.barcode} className="flex items-center gap-3 py-2"><code dir="ltr">{b.barcode}</code><span className="me-auto text-muted">{i.packs.find((p) => p.unit_id === b.unit_id)?.name ?? i.unit.name}</span><Button variant="quiet" onClick={() => setLabel(b.barcode)}>Print label</Button></li>)}</ul> : <p className="text-muted">No barcode yet. Edit the item to scan one, or make your own.</p>}
      </Section>
      {!!i.price_history?.length && <Section title="Price changes"><Table head={['Date', 'Price', 'Before', 'After']}>{i.price_history.map((h) => <tr key={h.id}><Td>{date(h.created_at, true)}</Td><Td>{words(h.field)}</Td><Td>{money(h.old_value)}</Td><Td>{money(h.new_value)}</Td></tr>)}</Table></Section>}</>}
      {remove && <Confirm t={t} danger title={`Delete ${i.name}?`} action={t('Delete')} onClose={() => setRemove(false)} onConfirm={async () => { await api('DELETE', `/items/${id}`); changed(); router.push('/items'); }}>You can bring it back from Trash for 30 days.</Confirm>}
      {label && <Label item={i} code={label} onClose={() => setLabel(null)} />}
    </>
  );
}

function Label({ item, code, onClose }: { item: Item; code: string; onClose: () => void }) {
  const { money, company, t } = useMe();
  const [copies, setCopies] = useState(1);
  const pack = item.packs.find((p) => item.barcodes.some((b) => b.barcode === code && b.unit_id === p.unit_id));
  const price = pack ? pack.price : item.selling_price;
  const source = useRef<SVGSVGElement>(null);
  const [svg, setSvg] = useState('');
  useEffect(() => { void import('jsbarcode').then(({ default: draw }) => { draw(source.current, code, { format: /^\d{13}$/.test(code) ? 'EAN13' : 'CODE128', height: 48, width: 1.6, fontSize: 13, margin: 2, valid: (ok) => { if (!ok) draw(source.current, code, { format: 'CODE128', height: 48, width: 1.6, fontSize: 13, margin: 2 }); } }); setSvg(`data:image/svg+xml;utf8,${encodeURIComponent(new XMLSerializer().serializeToString(source.current!))}`); }); }, [code]);
  const n = Math.max(1, Math.min(copies || 1, 100));
  return (
    <Dialog title="Print label" onClose={onClose}>
      <svg ref={source} className="hidden" />
      <div className="space-y-4">
        <Field label="Copies">{(p) => <Input {...p} type="number" min={1} max={100} className="w-28" value={copies} onChange={(e) => setCopies(e.target.valueAsNumber)} />}</Field>
        <div className="print-area flex max-h-72 flex-wrap gap-2 overflow-y-auto">{svg && Array.from({ length: n }, (_, k) => <div key={k} className="label w-48 rounded border border-line bg-white p-2 text-center text-ink"><p className="truncate text-xs text-muted">{company?.name}</p><p className="truncate font-medium">{item.name}</p><img src={svg} alt={code} className="mx-auto h-16" /><p className="font-semibold">{money(price, true)}</p></div>)}</div>
        <style>{'@page { size: auto; margin: 0 }'}</style><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Close')}</Button><Button variant="primary" onClick={() => print()}>Print</Button></div>
      </div>
    </Dialog>
  );
}

const EMPTY = { sku: '', name: '', name_ar: '', description: '', category_id: '', brand_id: '', base_unit_id: '', selling_price: '', purchase_price: '', track_expiry: false, track_stock: true, shelf_life_days: '', storage: '', origin_country: '', weight_kg: '', hs_code: '', part_number: '', warranty_months: '', length_cm: '', width_cm: '', height_cm: '', photo_url: '', reorder_level: '0', reorder_quantity: '0', tax_rate_id: '', is_active: true, barcodes: [] as { barcode: string; unit_id: string | null }[], packs: [] as { unit_id: string; factor: string; selling_price: string }[] };
type Draft = typeof EMPTY;

export function ItemForm({ id }: { id: string | null }) {
  const { data: item, error } = useLoad<Item>(id ? `/items/${id}` : null);
  const options = useLoad<Options>('/items/options');
  if (!options.data || (id && !item)) return <Loading error={error ?? options.error} />;
  const start: Draft = item
    ? { ...EMPTY, ...Object.fromEntries(Object.keys(EMPTY).map((k) => [k, (item as unknown as Record<string, unknown>)[k] ?? (EMPTY as Record<string, unknown>)[k]])), packs: item.packs.map((p) => ({ unit_id: p.unit_id, factor: p.factor, selling_price: p.selling_price ?? '' })), shelf_life_days: item.shelf_life_days ? String(item.shelf_life_days) : '', warranty_months: item.warranty_months ? String(item.warranty_months) : '' }
    : { ...EMPTY, category_id: options.data.categories.find((c) => c.name === 'General')?.id ?? '', base_unit_id: options.data.units[0]?.id ?? '' };
  return <Form id={id} start={start} others={(item?.alternatives ?? []).map(({ id, name }) => ({ id, name }))} options={options.data} reloadOptions={options.reload} />;
}

function Form({ id, start, others, options, reloadOptions }: { id: string | null; start: Draft; others: Named[]; options: Options; reloadOptions: () => Promise<void> }) {
  const { t, company } = useMe();
  const router = useRouter();
  const barcode = useSearchParams().get('barcode');
  const [v, setV] = useState<Draft>(id || !barcode ? start : { ...start, barcodes: [{ barcode, unit_id: null }] });
  const [instead, setInstead] = useState(others);
  /** Undefined: the photo stays. */
  const [photo, setPhoto] = useState<string | null | undefined>();
  const kept = v.photo_url.startsWith('/api/');
  const [adding, setAdding] = useState<'categories' | 'brands' | null>(null);
  const [scanNote, setScanNote] = useState('');
  const { run, busy, error, fields } = useAction();
  const set = (c: Partial<Draft>) => setV((x) => ({ ...x, ...c }));
  const field = (k: keyof Draft, label: string, o: { required?: boolean; hint?: string; decimal?: boolean; rtl?: boolean; max?: number } = {}) => (
    <Field label={label} required={o.required} hint={o.hint} error={fields[k]}>{(p) => <Input {...p} required={o.required} maxLength={o.max} dir={o.rtl ? 'rtl' : undefined} inputMode={o.decimal ? 'decimal' : undefined} value={v[k] as string} onChange={(e) => set({ [k]: e.target.value })} />}</Field>
  );
  const unitName = (x: string) => options.units.find((u) => u.id === x)?.symbol ?? '';
  const scan = async (code: string) => {
    if (v.barcodes.some((b) => b.barcode === code)) return setScanNote('This barcode is already on the item.');
    const other = await api<{ item: Item }>('GET', `/items/barcode/${encodeURIComponent(code)}`).catch(() => null);
    if (other && other.item.id !== id) return setScanNote(`${other.item.name} already has this barcode.`);
    setScanNote('');
    setV((x) => ({ ...x, barcodes: [...x.barcodes, { barcode: code, unit_id: null }] }));
  };
  const save = () => run(async () => {
    const blank = (s: string) => s || null;
    const body = { ...v, sku: v.sku || undefined, brand_id: blank(v.brand_id), storage: blank(v.storage), origin_country: blank(v.origin_country.toUpperCase()), weight_kg: blank(v.weight_kg), part_number: blank(v.part_number), warranty_months: v.warranty_months ? Number(v.warranty_months) : null, length_cm: blank(v.length_cm), width_cm: blank(v.width_cm), height_cm: blank(v.height_cm), photo_url: kept ? undefined : blank(v.photo_url), alternatives: instead.map((x) => x.id), tax_rate_id: blank(v.tax_rate_id), shelf_life_days: v.shelf_life_days ? Number(v.shelf_life_days) : null, reorder_level: v.reorder_level || '0', reorder_quantity: v.reorder_quantity || '0', packs: v.packs.map((p) => ({ ...p, selling_price: p.selling_price || null })) };
    const r = await api<{ id: string }>(id ? 'PATCH' : 'POST', id ? `/items/${id}` : '/items', body);
    if (photo || (photo === null && kept)) await api(photo ? 'PUT' : 'DELETE', `/items/${r.id}/photo`, photo ? { photo } : undefined);
    router.push(`/items/${r.id}`);
  });
  return (
    <FormPage title={id ? `Edit ${start.name}` : 'New item'} back={id ? `/items/${id}` : '/items'}>
      <form className="form-body space-y-8" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <div className="grid gap-x-10 gap-y-4 lg:grid-cols-2">
          {field('name', t('Name'), { required: true, max: 200 })}{field('name_ar', 'Name in Arabic', { rtl: true, max: 200 })}
          {field('sku', 'SKU', { hint: id ? undefined : 'Leave empty to number it automatically.', max: 60 })}
          <Field label="Unit" required error={fields.base_unit_id} hint="The smallest unit you count this item in.">{(p) => <Select {...p} required value={v.base_unit_id} onChange={(e) => set({ base_unit_id: e.target.value })}>{options.units.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.symbol})</option>)}</Select>}</Field>
          {field('selling_price', `Selling price (${company?.currency.code})`, { required: true, decimal: true })}{field('purchase_price', `Purchase price (${company?.currency.code})`, { required: true, decimal: true })}
          <Field label="Category" required error={fields.category_id}>{(p) => <div className="flex gap-2"><Select {...p} required value={v.category_id} onChange={(e) => set({ category_id: e.target.value, ...(!id && { track_expiry: options.categories.find((c) => c.id === e.target.value)?.track_expiry_default ?? false }) })}><option value="" disabled>Choose</option>{options.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select><Button aria-label="New category" onClick={() => setAdding('categories')}><Plus size={16} /></Button></div>}</Field>
          <Field label="Brand">{(p) => <div className="flex gap-2"><Select {...p} value={v.brand_id} onChange={(e) => set({ brand_id: e.target.value })}><option value="">None</option>{options.brands.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select><Button aria-label="New brand" onClick={() => setAdding('brands')}><Plus size={16} /></Button></div>}</Field>
        </div>
        <Photo now={photo === undefined ? v.photo_url || null : photo} onChange={(p) => { setPhoto(p); if (!kept) set({ photo_url: '' }); }} />
        <fieldset className="space-y-3"><legend className="mb-3 text-base font-semibold">Barcodes</legend>
          <div className="max-w-md"><ScanInput onScan={(c) => void scan(c)} label="Scan or type a barcode, then Enter" /></div>{scanNote && <p role="status" className="text-amber-900">{scanNote}</p>}<ErrorNote error={Object.entries(fields).find(([k]) => k.startsWith('barcodes'))?.[1]} />
          <ul className="max-w-xl space-y-2">{v.barcodes.map((b, n) => <li key={b.barcode} className="flex items-center gap-2"><code dir="ltr" className="me-auto">{b.barcode}</code><Select aria-label="Barcode is on" className="w-36" value={b.unit_id ?? ''} onChange={(e) => set({ barcodes: v.barcodes.map((x, k) => (k === n ? { ...x, unit_id: e.target.value || null } : x)) })}><option value="">{unitName(v.base_unit_id)}</option>{v.packs.map((p) => <option key={p.unit_id} value={p.unit_id}>{unitName(p.unit_id)}</option>)}</Select><Button variant="quiet" aria-label="Remove barcode" onClick={() => set({ barcodes: v.barcodes.filter((_, k) => k !== n) })}><Trash2 size={16} /></Button></li>)}</ul>
        </fieldset>
        <fieldset className="space-y-3"><legend className="mb-1 text-base font-semibold">Packs</legend><p className="text-muted">For items you also sell by the box or carton.</p>
          {v.packs.map((p, n) => { const change = (c: Partial<typeof p>) => set({ packs: v.packs.map((x, k) => (k === n ? { ...x, ...c } : x)) }); return (
            <div key={n} className="stack flex flex-wrap items-end gap-3">
              <Field label="Pack">{(f) => <Select {...f} className="w-40" value={p.unit_id} onChange={(e) => change({ unit_id: e.target.value })}>{options.units.filter((u) => u.id !== v.base_unit_id && (u.id === p.unit_id || !v.packs.some((x) => x.unit_id === u.id))).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select>}</Field>
              <Field label={`Holds (${unitName(v.base_unit_id)})`} error={fields[`packs.${n}.factor`]}>{(f) => <Input {...f} required className="w-28" inputMode="decimal" value={p.factor} onChange={(e) => change({ factor: e.target.value })} />}</Field>
              <Field label="Price of the pack" error={fields[`packs.${n}.selling_price`]}>{(f) => <Input {...f} className="w-40" inputMode="decimal" placeholder={Number(p.factor) && Number(v.selling_price) ? String(+(Number(p.factor) * Number(v.selling_price)).toFixed(4)) : ''} value={p.selling_price} onChange={(e) => change({ selling_price: e.target.value })} />}</Field>
              <Button variant="quiet" aria-label="Remove pack" onClick={() => set({ packs: v.packs.filter((_, k) => k !== n), barcodes: v.barcodes.map((b) => (b.unit_id === p.unit_id ? { ...b, unit_id: null } : b)) })}><Trash2 size={16} /></Button>
            </div>); })}
          <Button onClick={() => { const free = options.units.find((u) => u.id !== v.base_unit_id && !v.packs.some((p) => p.unit_id === u.id)); if (free) set({ packs: [...v.packs, { unit_id: free.id, factor: '', selling_price: '' }] }); }}><Plus size={16} />Add pack</Button>
        </fieldset>
        <fieldset className="space-y-4"><legend className="mb-3 text-base font-semibold">Stock</legend>
          <Checkbox label="Track expiry dates" hint="Each delivery you receive will ask for a batch and expiry date." checked={v.track_expiry} onChange={(e) => set({ track_expiry: e.target.checked })} />
          <Checkbox label="Count stock" hint="Switch off for services and charges." checked={v.track_stock} onChange={(e) => set({ track_stock: e.target.checked })} />
          <div className="grid gap-x-10 gap-y-4 lg:grid-cols-2">{field('reorder_level', 'Reorder when stock is at', { decimal: true })}{field('reorder_quantity', 'Quantity to reorder', { decimal: true })}{v.track_expiry && field('shelf_life_days', 'Shelf life (days)', { decimal: true })}</div>
        </fieldset>
        <details><summary className="inline-block font-medium text-brand">More details</summary><div className="mt-4 grid gap-x-10 gap-y-4 lg:grid-cols-2">
          <Field label="Storage">{(p) => <Select {...p} value={v.storage} onChange={(e) => set({ storage: e.target.value })}><option value="">Not set</option><option value="dry">Dry</option><option value="chilled">Chilled</option><option value="frozen">Frozen</option></Select>}</Field>
          <Field label="Tax">{(p) => <Select {...p} value={v.tax_rate_id} onChange={(e) => set({ tax_rate_id: e.target.value })}><option value="">Company default</option>{options.tax_rates.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select>}</Field>
          {field('origin_country', 'Country of origin', { hint: 'Two letters, such as QA or IN.', max: 2 })}{field('weight_kg', 'Weight (kg)', { decimal: true })}{field('hs_code', 'HS code')}{field('length_cm', 'Length (cm)', { decimal: true })}{field('width_cm', 'Width (cm)', { decimal: true })}{field('height_cm', 'Height (cm)', { decimal: true })}{field('part_number', 'Part number', { hint: 'The number the maker gave it.', max: 60 })}{field('warranty_months', 'Warranty (months)', { decimal: true })}{!kept && !photo && field('photo_url', 'Photo link (https)', { hint: 'Or choose a photo above.' })}
          <div className="lg:col-span-2"><Field label="Can be given instead" hint="Offered when this item is not in stock. It counts both ways.">{(p) => <div className="space-y-2"><Picker<Item> {...p} placeholder="Add an item" path="/items?active=true" value={null} detail={(i) => i.sku} onChange={(i) => { if (i && i.id !== id && !instead.some((x) => x.id === i.id)) setInstead([...instead, { id: i.id, name: i.name }]); }} />{!!instead.length && <ul className="flex flex-wrap gap-2">{instead.map((x) => <li key={x.id} className="flex items-center gap-1 rounded-full bg-brand-soft py-0.5 ps-3 pe-1">{x.name}<button type="button" aria-label={`Remove ${x.name}`} className="rounded-full p-1 hover:bg-black/5" onClick={() => setInstead(instead.filter((y) => y.id !== x.id))}><X size={13} /></button></li>)}</ul>}</div>}</Field></div>
          <div className="lg:col-span-2"><Field label="Description">{(p) => <Textarea {...p} value={v.description} onChange={(e) => set({ description: e.target.value })} />}</Field></div>
        </div></details>
        {id && <Checkbox label="Active" hint="Inactive items cannot be added to new documents." checked={v.is_active} onChange={(e) => set({ is_active: e.target.checked })} />}
        <ErrorNote error={error} />
        <FormFoot><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button><Button onClick={() => router.back()}>{t('Cancel')}</Button></FormFoot>
      </form>
      {adding && <QuickName title={adding === 'categories' ? 'New category' : 'New brand'} onClose={() => setAdding(null)} onSave={async (name) => { const r = await api<Named>('POST', `/items/${adding}`, { name }); await reloadOptions(); set(adding === 'categories' ? { category_id: r.id } : { brand_id: r.id }); }} />}
    </FormPage>
  );
}
/** The picture of the item, taken with the phone or chosen from a file. */
function Photo({ now, onChange }: { now: string | null; onChange: (p: string | null) => void }) {
  const { run, busy, error } = useAction();
  return <div className="flex flex-wrap items-center gap-4">{now ? <img src={now} alt="Photo of the item" className="size-24 rounded-md border border-line object-contain" /> : <span className="grid size-24 place-items-center rounded-md border border-dashed border-line text-muted"><ImageIcon size={26} /></span>}
    <div className="space-y-2"><div className="flex gap-2"><label className="inline-flex cursor-pointer items-center rounded border border-line px-3 py-1.5 font-medium hover:bg-side has-focus-visible:outline-2">{now ? 'Change photo' : 'Choose a photo'}<input type="file" accept="image/*" className="sr-only" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void run(async () => onChange(await smallPhoto(f))); }} /></label>{now && <Button onClick={() => onChange(null)}>Remove</Button>}</div><ErrorNote error={error} /></div></div>;
}
export function QuickName({ title, onSave, onClose }: { title: string; onSave: (name: string) => Promise<void>; onClose: () => void }) {
  const { t } = useMe();
  const [name, setName] = useState('');
  const { run, busy, error } = useAction();
  return <Dialog title={title} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await onSave(name); onClose(); }); }}><Field label={t('Name')} required>{(p) => <Input {...p} autoFocus required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />}</Field><ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>;
}
