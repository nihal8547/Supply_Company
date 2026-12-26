'use client';
import { Pencil } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { agreed } from '@/lib/currency';
import { unitsOf, type Item, type Named } from '@/lib/types';
import { useMe } from '../me';
import { DocFacts, History, Paper, PdfMenu, Stopped, Totals } from '../paper';
import { Picker } from '../picker';
import { itemsOf } from '../purchases/form';
import { FormPage, Records } from '../records';
import { Reason } from '../sales/detail';
import { BatchSelect, dateOnly, isNumber, ItemScan, LineTable, plain, WarehouseField } from '../stock/parts';
import { Button, carry, Checkbox, Confirm, ErrorNote, Fact, Field, FormFoot, Input, linkButton, Loading, Menu, NextStep, RecordHeader, Select, Status, Textarea, useAction, useDebounced, useLoad, words } from '../ui';
import { SIDES, type Credit, type CreditRow, type Side } from './kinds';
import { RefundDialog, Refunds, UseDialog } from './settle';

export function CreditPage({ side }: { side: Side }) {
  const { money, date, company } = useMe();
  /** What the supplier's paper says, with the amount in the books under it. */
  const both = (r: CreditRow, home: string, foreign: string | null | undefined) => (r.currency !== company?.currency.code && foreign ? <>{money(foreign, true, r.currency)}<span className="block text-xs font-normal text-muted">{money(home)}</span></> : money(home));
  const x = SIDES[side];
  const k = x.credits;
  const status = (r: CreditRow) => <Status value={r.status}>{r.status === 'posted' ? (Number(r.unused) > 0 ? 'Open' : 'Used') : undefined}</Status>;
  return <Records<CreditRow> module={k.module} path={k.path} title={k.title} one={k.one} name={(r) => r.number}
    bulk={[
      { label: 'Post', need: `${k.module}:approve`, fits: (r) => r.status === 'draft', run: (r) => api('POST', `${k.path}/${r.id}/post`) },
      { label: 'Delete', need: `${k.module}:delete`, danger: true, fits: (r) => r.status === 'draft', run: (r) => api('DELETE', `${k.path}/${r.id}`) },
    ]}
    columns={[
      { head: 'Number', sort: 'number', cell: (r) => r.number }, { head: 'Date', sort: 'doc_date', cell: (r) => date(r.doc_date) }, { head: x.party, sort: 'party', cell: (r) => <span className="block max-w-72 truncate">{r.party}</span> }, { head: words(x.doc), cell: (r) => r.document },
      { head: 'Reason', cell: (r) => <span className="block max-w-60 truncate">{r.reason}</span> }, { head: 'Status', sort: 'status', cell: status }, { head: 'Not used', end: true, cell: (r) => (Number(r.unused) > 0 ? money(r.unused) : '–') }, { head: 'Total', sort: 'total', end: true, cell: (r) => both(r, r.total, r.foreign_total) },
    ]}
    line={(r) => ({ title: r.party, end: money(r.foreign_total ?? r.total, !!r.foreign_total, r.currency), sub: `${r.number} · ${date(r.doc_date)}`, subEnd: status(r) })}
    filter={{ name: 'status', options: [['draft', 'Draft'], ['unused', 'Open'], ['posted', 'Posted'], ['void', 'Void']] }}
    filters={[{ name: 'party_id', label: x.party, pick: x.parties }, { name: 'from', label: 'From date', date: true }, { name: 'to', label: 'To date', date: true }]}
    detail={(id, changed) => <CreditDetail side={side} id={id} changed={changed} />} form={(id) => <CreditForm key={id} side={side} id={id} />}
    empty={side === 'customer' ? 'For goods that come back and amounts you take off. Start from the invoice to fill in its lines.' : 'For goods you send back and amounts a supplier takes off. Start from the bill to fill in its lines.'} />;
}

function CreditDetail({ side, id, changed }: { side: Side; id: string; changed: () => void }) {
  const { t, can, money: homeMoney, date, company } = useMe();
  const router = useRouter();
  const x = SIDES[side];
  const k = x.credits;
  const url = `${k.path}/${id}`;
  const { data: saved, error, reload } = useLoad<Credit>(url);
  const d = saved && agreed(saved, company?.currency.code);
  const foreign = d?.foreign_total ? d.currency : null;
  const money = (v: string | null | undefined, code?: boolean) => homeMoney(v, code, d?.currency);
  const { run, busy, error: failed } = useAction();
  const [ask, setAsk] = useState<'use' | 'refund' | 'void' | 'delete' | null>(null);
  if (!d) return <Loading error={error} />;
  const may = (a: string) => can(`${k.module}:${a}`);
  const refresh = async () => { await reload(); changed(); };
  const spare = d.status === 'posted' && Number(d.unused) > 0;
  const more = [
    d.status === 'posted' && may('edit') && <button key="u" onClick={() => setAsk('use')}>Use for {x.doc}s</button>,
    spare && may('approve') && <button key="r" onClick={() => setAsk('refund')}>{side === 'customer' ? 'Give money back' : 'Money received back'}</button>,
    d.status === 'posted' && may('delete') && <button key="v" className="text-red-700" onClick={() => setAsk('void')}>Void this {k.one}</button>,
    d.status === 'draft' && may('delete') && <button key="x" className="text-red-700" onClick={() => setAsk('delete')}>{t('Delete')}</button>,
  ].filter(Boolean);
  const discounts = d.lines.some((l) => Number(l.discount_percent) > 0);
  return <>
    <RecordHeader title={d.number} sub={words(k.one)} onClose={() => router.push(k.path)}>{d.status === 'draft' && may('edit') && <Link href={`${url}/edit`} className={linkButton}><Pencil size={14} />{t('Edit')}</Link>}<PdfMenu url={url} />{!!more.length && <Menu label="More">{more}</Menu>}</RecordHeader>
    <div className="min-h-dvh bg-side/60 pb-10">
      {failed && <div className="px-5 pt-4"><ErrorNote error={failed} /></div>}
      {d.status === 'draft' && <NextStep action={may('approve') && <Button variant="primary" busy={busy} onClick={() => run(async () => { await api('POST', `${url}/post`); await refresh(); })}>Post</Button>}>{may('approve') ? `Post this ${k.one} to take it off what ${side === 'customer' ? 'the customer owes' : 'you owe'}.` : 'Someone who may approve has to post it.'}</NextStep>}
      {spare && may('edit') && <NextStep action={<Button onClick={() => setAsk('use')}>Use it now</Button>}>{money(d.unused, true)} is not used yet.</NextStep>}
      {d.status === 'void' && d.void_reason && <Stopped>Void: {d.void_reason}</Stopped>}
      <DocFacts related={d.related}><Fact label={t('Status')}><Status value={d.status} /></Fact>{d.status === 'posted' && <Fact label="Not used"><b>{money(d.unused, true)}</b></Fact>}{foreign && <Fact label={`Total in ${company?.currency.code}`}>{homeMoney(saved!.total, true)}</Fact>}<Fact label="Goods">{d.goods ? (side === 'customer' ? 'Come back into stock' : 'Go back to the supplier') : 'Amount only'}</Fact></DocFacts>
      <Paper company={d.company} one={k.one} number={d.number} status={d.status} party={d.party} partyLabel={side === 'customer' ? 'To' : 'From'} partyPath={x.parties} notes={d.notes} total={<Totals d={d} />}
        facts={[['Date', date(d.doc_date)], [words(x.doc), d.document && <Link key="d" className="text-brand hover:underline" href={`${x.docs}/${d.document_id}`}>{d.document}</Link>], ['Reason', d.reason], ['Warehouse', d.goods && d.warehouse]]}
        heads={['#', 'Item & description', 'Qty', 'Rate', ...(discounts ? ['Discount'] : []), 'Amount']}
        rows={d.lines.map((l, i) => <tr key={l.id}><td>{i + 1}</td><td><p>{l.description}</p><p className="text-xs text-muted">{[l.sku || l.account, l.batch_number && `Batch ${l.batch_number}`].filter(Boolean).join(' · ')}</p></td><td className="text-end tabular-nums">{Number(l.quantity)}<p className="text-xs text-muted">{l.unit}</p></td><td className="text-end tabular-nums">{money(l.unit_price)}</td>{discounts && <td className="text-end">{Number(l.discount_percent) ? `${Number(l.discount_percent)}%` : ''}</td>}<td className="text-end tabular-nums">{money(l.line_total)}</td></tr>)} />
      {!!d.allocations.length && <section className="mx-auto max-w-3xl px-5 pt-8 sm:px-0"><h2 className="font-semibold">Used for</h2><ul className="mt-3 divide-y divide-line border-y border-line bg-white">{d.allocations.map((a) => <li key={a.id} className="flex justify-between px-5 py-2.5"><Link className="text-brand hover:underline" href={`${x.docs}/${a.id}`}>{a.number}</Link><span className="tabular-nums">{money(a.amount)}</span></li>)}</ul></section>}
      <Refunds base={k.path} module={k.module} rows={d.refunds} currency={d.currency} onDone={refresh} />
      <History events={d.history} />
    </div>
    {ask === 'use' && <UseDialog side={side} base={k.path} id={id} party={d.party.id} used={d.allocations} currency={foreign} onClose={() => setAsk(null)} onDone={refresh} />}
    {ask === 'refund' && <RefundDialog side={side} base={k.path} id={id} unused={d.unused} currency={foreign} onClose={() => setAsk(null)} onDone={refresh} />}
    {ask === 'void' && <Reason title={`Void ${d.number}?`} text={`It stays in your records with a reversing entry${d.goods ? ', and the goods move back' : ''}.`} action="Void" onClose={() => setAsk(null)} onSave={async (reason) => { await api('POST', `${url}/void`, { reason }); await refresh(); }} />}
    {ask === 'delete' && <Confirm t={t} danger title={`Delete ${d.number}?`} action={t('Delete')} onClose={() => setAsk(null)} onConfirm={async () => { await api('DELETE', url); changed(); router.push(k.path); }}>It was not posted yet, so nothing changes in the accounts.</Confirm>}
  </>;
}

/** A line of an invoice or bill that can still come back, or a line typed by hand. */
interface Draft { key: number; source_line_id: string | null; left: string; track: boolean; item: Item | null; item_id: string | null; unit_id: string; unit: string; account_id: string; batch_id: string; description: string; quantity: string; unit_price: string; tax_rate_id: string | null }
interface Template { party: Named; document_id: string; source: string; warehouse_id: string | null; currency: string | null; lines: { source_line_id: string; item_id: string | null; unit_id: string | null; unit: string; sku: string; description: string; quantity: string; unit_price: string; track_expiry: boolean }[] }
interface Start { d: Credit | null; party: Named | null; source: string | null; document_id: string | null; warehouse_id: string; lines: Draft[]; currency?: string | null; rate?: string }
interface Priced { currency: string; exchange_rate: string; lines: { unit_price: string; line_total: string }[]; subtotal: string; discount_total: string; tax_total: string; total: string }
let keys = 0;
const blank = (): Draft => ({ key: ++keys, source_line_id: null, left: '', track: false, item: null, item_id: null, unit_id: '', unit: '', account_id: '', batch_id: '', description: '', quantity: '1', unit_price: '', tax_rate_id: null });

function CreditForm({ side, id }: { side: Side; id: string | null }) {
  const x = SIDES[side];
  const query = useSearchParams();
  const [from, party] = [query.get(x.doc), query.get(side)];
  const [start, setStart] = useState<Start | null>(null);
  const [error, setError] = useState<Error | null>(null);
  useEffect(() => {
    let gone = false;
    void (async (): Promise<Start> => {
      const d = id ? await api<Credit>('GET', `${x.credits.path}/${id}`) : null;
      const doc = d ? d.document_id : from;
      if (doc) {
        const s = await api<Template>('GET', `${x.credits.path}/from/${doc}${id ? `?editing=${id}` : ''}`);
        return { d, party: s.party, source: s.source, currency: s.currency, document_id: doc, warehouse_id: d?.warehouse_id ?? s.warehouse_id ?? '', lines: s.lines.map((l) => { const was = d?.lines.find((y) => y.source_line_id === l.source_line_id); return { ...blank(), source_line_id: l.source_line_id, left: plain(l.quantity), track: l.track_expiry, item_id: l.item_id, unit_id: l.unit_id ?? '', unit: l.unit, description: l.description, unit_price: plain(l.unit_price), quantity: was ? plain(was.quantity) : '', batch_id: was?.batch_id ?? '' }; }) };
      }
      if (d) {
        const items = await itemsOf(d.lines.map((l) => l.item_id));
        return { d, party: d.party, source: null, document_id: null, rate: d.foreign_total ? plain(d.exchange_rate) : '', warehouse_id: d.warehouse_id ?? '', lines: d.lines.map((l) => { const item = items.get(l.item_id ?? '') ?? null; return { ...blank(), item, item_id: l.item_id, track: !!item?.track_expiry, unit_id: l.unit_id ?? '', account_id: l.account_id ?? '', batch_id: l.batch_id ?? '', description: l.description, quantity: plain(l.quantity), unit_price: plain(l.foreign_price ?? l.unit_price), tax_rate_id: l.tax_rate_id }; }) };
      }
      return { d: null, party: party ? await api<Named>('GET', `${x.parties}/${party}`) : null, source: null, document_id: null, warehouse_id: '', lines: [blank()] };
    })().then((s) => { if (!gone) setStart(s); }, (e) => { if (!gone) setError(e as Error); });
    return () => { gone = true; };
  }, [id, from, party, x]);
  return start ? <Editor side={side} id={id} start={start} /> : <Loading error={error} />;
}
function Editor({ side, id, start }: { side: Side; id: string | null; start: Start }) {
  const { t, can, money: homeMoney, today, company } = useMe();
  const home = company?.currency.code;
  const [rate, setRate] = useState(start.rate ?? '');
  const router = useRouter();
  const x = SIDES[side];
  const k = x.credits;
  const { d, source } = start;
  const [party, setParty] = useState(start.party);
  const [lines, setLines] = useState(start.lines);
  const [v, setV] = useState({ doc_date: dateOnly(d?.doc_date) || today, reason: d?.reason ?? '', notes: d?.notes ?? '', warehouse_id: start.warehouse_id, goods: d?.goods ?? true });
  const set = (c: Partial<typeof v>) => setV((o) => ({ ...o, ...c }));
  const change = (key: number, c: Partial<Draft>) => setLines((l) => l.map((y) => (y.key === key ? { ...y, ...c } : y)));
  const accounts = useLoad<{ accounts: { id: string; code: string; name: string }[] }>(side === 'supplier' && !source && can('bills:view') ? '/bills/options' : null).data?.accounts ?? [];
  const { run, busy, error, fields } = useAction();
  const used = lines.filter((l) => (source ? l.quantity !== '' && Number(l.quantity) !== 0 : l.item || l.account_id || l.description));
  const ready = (l: Draft) => isNumber(l.quantity) && (!!l.source_line_id || (!!l.item && (!l.unit_price || isNumber(l.unit_price, true))) || (!!l.account_id && !!l.description && isNumber(l.unit_price)));
  const send = (l: Draft) => (l.source_line_id ? { source_line_id: l.source_line_id, quantity: l.quantity, batch_id: l.batch_id || null } : { ...(l.item ? { item_id: l.item.id, unit_id: l.unit_id } : { account_id: l.account_id }), batch_id: l.batch_id || null, description: l.description || null, quantity: l.quantity, unit_price: l.unit_price || null, tax_rate_id: l.tax_rate_id });
  const body = (list: Draft[]) => ({ party_id: party?.id ?? '', document_id: start.document_id, doc_date: v.doc_date || undefined, reason: v.reason.trim() || '-', notes: v.notes, warehouse_id: v.warehouse_id || null, goods: v.goods, ...(!source && isNumber(rate) && { exchange_rate: rate }), lines: list.map(send) });
  // The server works out what the credit is worth while someone types.
  const good = used.filter(ready);
  const request = useDebounced(party && good.length ? JSON.stringify(body(good)) : '', 300);
  const keysNow = useDebounced(good.map((l) => l.key).join(), 300);
  const [priced, setPriced] = useState<{ keys: string[]; data: Priced } | null>(null);
  const [priceError, setPriceError] = useState<Error | null>(null);
  useEffect(() => {
    let old = false;
    if (!request) { setPriced(null); setPriceError(null); return; }
    api<Priced>('POST', `${k.path}/calculate${id ? `?editing=${id}` : ''}`, JSON.parse(request)).then((data) => { if (!old) { setPriced({ keys: keysNow.split(','), data: agreed(data, home) }); setPriceError(null); } }, (e) => { if (!old) setPriceError(e as Error); });
    return () => { old = true; };
  }, [request, keysNow, k.path, id, home]);
  /** The supplier's currency, when it is not the company's. */
  const currency = start.currency ?? (priced && priced.data.currency !== home ? priced.data.currency : null);
  const needsRate = priceError instanceof ApiError && !!priceError.fields.exchange_rate;
  const money = (x: string | number) => homeMoney(x, false, currency);
  const result = (key: number) => { const i = priced?.keys.indexOf(String(key)) ?? -1; return i >= 0 ? priced!.data.lines[i] : undefined; };
  const save = (post: boolean) => run(async () => {
    if (!party) throw new Error(`Choose a ${side}`);
    if (!used.length) throw new Error(source ? 'Enter how much comes back on at least one line' : 'Add at least one line');
    const bad = used.find((l) => !ready(l));
    if (bad) throw new Error(`Line ${lines.indexOf(bad) + 1}: ${source ? 'enter a quantity' : `choose an item${side === 'supplier' ? ', or an account with a description and a price,' : ''} and enter a quantity above 0`}`);
    const r = await api<{ id: string }>(id ? 'PATCH' : 'POST', id ? `${k.path}/${id}` : k.path, body(used));
    if (post) await api('POST', `${k.path}/${r.id}/post`).catch(carry);
    router.push(`${k.path}/${r.id}`);
  });
  const add = (item: Item, unit_id: string) => setLines((l) => { const same = l.find((y) => y.item?.id === item.id && y.unit_id === unit_id); if (same) return l.map((y) => (y === same ? { ...y, quantity: plain(Number(y.quantity || 0) + 1) } : y)); const line = { ...blank(), item, item_id: item.id, unit_id, track: item.track_expiry }; const free = l.findIndex((y) => !y.item && !y.description && !y.account_id); return free >= 0 ? l.map((y, i) => (i === free ? line : y)) : [...l, line]; });
  const quantity = (l: Draft, n: number) => <Input key="q" aria-label={`Quantity on line ${n + 1}`} inputMode="decimal" value={l.quantity} onChange={(e) => change(l.key, { quantity: e.target.value })} />;
  const amount = (l: Draft) => { const r = result(l.key); return <p key="a" className="text-end font-medium tabular-nums md:py-2">{r ? money(r.line_total) : ''}</p>; };
  const batch = (l: Draft, n: number) => (v.goods && l.track && l.item_id ? <BatchSelect key="b" item={l.item_id} warehouse={side === 'supplier' ? v.warehouse_id || undefined : undefined} value={l.batch_id} onChange={(batch_id) => change(l.key, { batch_id })} label={`Batch on line ${n + 1}`} none={side === 'customer' ? 'The batch that was sold' : undefined} /> : null);
  const batches = v.goods && lines.some((l) => l.track);
  const total = priced?.data;
  return <FormPage title={id ? `Edit ${d!.number}` : `New ${k.one}${source ? ` for ${source}` : ''}`} back={id ? `${k.path}/${id}` : k.path}>
    <form className="space-y-7" onSubmit={(e) => { e.preventDefault(); void save(false); }}>
      <div className="-mx-5 -mt-5 border-b border-line bg-side px-5 py-5"><div className="max-w-2xl"><Field label={x.party} required error={fields.party_id}>{(p) => source ? <Input {...p} disabled value={party?.name ?? ''} /> : <Picker {...p} placeholder={`Choose a ${side}`} path={x.parties} value={party} onChange={(p) => { setParty(p); setRate(''); }} />}</Field></div></div>
      <div className="grid max-w-5xl gap-x-10 gap-y-4 lg:grid-cols-2">
        <Field label="Reason" required error={fields.reason}>{(p) => <Input {...p} required maxLength={500} placeholder="Such as damaged, or wrong item" value={v.reason} onChange={(e) => set({ reason: e.target.value })} />}</Field>
        <Field label="Date" error={fields.doc_date}>{(p) => <Input {...p} type="date" value={v.doc_date} onChange={(e) => set({ doc_date: e.target.value })} />}</Field>
        {!source && (currency || needsRate) && <Field label="Exchange rate" hint={currency ? `What 1 ${currency} is worth in ${home}. Prices below are in ${currency}.` : undefined} error={fields.exchange_rate ?? (needsRate ? priceError.message : undefined)}>{(p) => <Input {...p} inputMode="decimal" placeholder={priced ? plain(priced.data.exchange_rate) : ''} value={rate} onChange={(e) => setRate(e.target.value)} />}</Field>}
        <Checkbox label={side === 'customer' ? 'The goods come back into stock' : 'The goods go back to the supplier'} hint="Take the tick off for a price correction, or for goods that are thrown away." checked={v.goods} onChange={(e) => set({ goods: e.target.checked })} />
        {v.goods && <WarehouseField value={v.warehouse_id} onChange={(warehouse_id) => set({ warehouse_id })} error={fields.warehouse_id} />}
      </div>
      {source ? <div>
        <div className="mb-3 flex justify-end"><Button onClick={() => setLines((l) => l.map((y) => ({ ...y, quantity: y.left })))}>Everything comes back</Button></div>
        <LineTable title={`Lines of ${source}`} cols={`minmax(14rem,1fr) 8rem 7rem 7rem ${batches ? '13rem ' : ''}7rem`} heads={['Item', 'Can come back', 'Quantity', 'Rate', ...(batches ? ['Batch'] : []), 'Amount']} end={['Amount']} lines={lines}
          cells={(l, n) => [<p key="i" className="font-medium md:py-2">{l.description}</p>, <p key="l" className="tabular-nums md:py-2">{l.left} {l.unit}</p>, quantity(l, n), <p key="p" className="tabular-nums md:py-2">{money(l.unit_price)}</p>, ...(batches ? [batch(l, n)] : []), amount(l)]} />
      </div> : <div><ItemScan onItem={(s) => add(s.item, s.unit_id)} />
        <LineTable cols={`minmax(14rem,1fr) 6rem 7rem 7rem ${batches ? '13rem ' : ''}7rem`} heads={['Item', 'Quantity', 'Unit', 'Rate', ...(batches ? ['Batch'] : []), 'Amount']} end={['Amount']} lines={lines} onAdd={() => setLines((l) => [...l, blank()])} onRemove={(l) => setLines((y) => (y.length > 1 ? y.filter((z) => z.key !== l.key) : [blank()]))}
          cells={(l, n) => { const r = result(l.key); return [
            <div key="i" className="space-y-1.5">{!l.account_id && <Picker<Item> aria-label={`Item on line ${n + 1}`} path="/items?active=true" value={l.item} placeholder="Search name, SKU or barcode" detail={(i) => i.sku} onChange={(item) => { if (item) change(l.key, { item, item_id: item.id, unit_id: item.base_unit_id, track: item.track_expiry, batch_id: '', description: '', unit_price: '', tax_rate_id: null }); }} />}
              {side === 'supplier' && !l.item && <Select aria-label={`Account on line ${n + 1}`} value={l.account_id} onChange={(e) => change(l.key, { account_id: e.target.value })}><option value="">or a cost, such as freight…</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}</Select>}
              {(l.item || l.account_id) && <Input aria-label={`Description on line ${n + 1}`} className={l.item ? 'h-8 w-full border-transparent px-1 text-muted hover:border-line' : ''} maxLength={500} placeholder={l.item ? 'Description on the document' : 'What is it for?'} value={l.description} onChange={(e) => change(l.key, { description: e.target.value })} />}</div>,
            quantity(l, n), l.item && <Select key="u" aria-label={`Unit on line ${n + 1}`} value={l.unit_id} onChange={(e) => change(l.key, { unit_id: e.target.value, unit_price: '' })}>{unitsOf(l.item).map((u) => <option key={u.id} value={u.id}>{u.symbol}{Number(u.factor) !== 1 ? ` (${Number(u.factor)})` : ''}</option>)}</Select>,
            <Input key="p" aria-label={`Price on line ${n + 1}`} inputMode="decimal" placeholder={r && !l.unit_price ? plain(r.unit_price) : 'Price'} value={l.unit_price} onChange={(e) => change(l.key, { unit_price: e.target.value })} />, ...(batches ? [batch(l, n)] : []), amount(l)]; }} /></div>}
      <div className="flex flex-wrap justify-between gap-8"><div className="w-full max-w-xl"><Field label="Notes" hint="Printed on the document.">{(p) => <Textarea {...p} maxLength={2000} value={v.notes} onChange={(e) => set({ notes: e.target.value })} />}</Field></div>
        <div className="self-start rounded-lg bg-side p-5" aria-live="polite">{total ? <Totals d={total} /> : <p className="w-72 text-muted">The amount appears here.</p>}</div></div>
      <ErrorNote error={error ?? priceError} />
      <FormFoot><Button type="submit" busy={busy}>Save as draft</Button>{can(`${k.module}:approve`) && <Button variant="primary" busy={busy} onClick={() => save(true)}>Save and post</Button>}<Button onClick={() => router.back()}>{t('Cancel')}</Button></FormFoot>
    </form>
  </FormPage>;
}
