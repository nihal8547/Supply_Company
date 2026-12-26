'use client';
import { Pencil } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useQueue } from '@/lib/offline';
import type { Named } from '@/lib/types';
import { useMe } from '../me';
import { DocFacts, History, Paper, Stopped, type Event } from '../paper';
import { FormPage, Records } from '../records';
import { Reason } from '../sales/detail';
import { isNumber, LineTable, plain } from '../stock/parts';
import { Button, Checkbox, Confirm, cx, ErrorNote, Fact, Field, FormFoot, Input, linkButton, Loading, Menu, NextStep, RecordHeader, Select, Status, Textarea, useAction, useDebounced, useLoad, words } from '../ui';

interface Row { id: string; number: string; status: string; settlement_date: string; vehicle: string; salesman: string; expected_cash: string; counted_cash: string; cash_difference: string; cheque_total: string; stock_difference_value?: string }
interface Money { id: string; number: string; method: string; amount: string; payment_date: string; customer: string; cheque: { cheque_number: string; bank_name: string; due_on: string } | null }
interface Full extends Row {
  vehicle_id: string; bank_account_id: string | null; cash_account: string | null; approved_by_name: string | null; approved_at: string | null; difference_reason: string | null; notes: string | null; void_reason: string | null; decision_note: string | null; can_decide: boolean; payments: Money[]; history: Event[];
  lines: { id: string; item_id: string; batch_id: string | null; description: string; sku: string; unit: string; batch_number: string | null; expires_on: string | null; expected_quantity: string; counted_quantity: string; difference: string }[];
}
interface Options { vans: (Named & { registration: string })[]; cash_accounts: Named[] }
/** Short in red, over in amber, with a sign so that it never depends on the colour. */
function Off({ value, text }: { value: string | number; text: string }) { const n = Number(value); return <span className={n < 0 ? 'text-red-700' : n > 0 ? 'text-amber-700' : undefined}>{n > 0 && '+'}{text}</span>; }

export function VanSettlementPage() {
  const { date, money, can_see_cost } = useMe();
  return <Records<Row> module="van_settlement" path="/van-settlement" title="Van Settlement" one="settlement" name={(r) => r.number} exportable={false}
    bulk={[{ label: 'Accept', need: 'van_settlement:approve', fits: (r) => r.status === 'pending_approval', run: (r) => api('POST', `/van-settlement/${r.id}/decide`, { approve: true }) }]}
    columns={[{ head: 'Number', sort: 'number', cell: (r) => r.number }, { head: 'Date', sort: 'settlement_date', cell: (r) => date(r.settlement_date) }, { head: 'Van', sort: 'vehicle', cell: (r) => r.vehicle }, { head: 'Salesperson', sort: 'salesman', cell: (r) => r.salesman }, { head: 'Cash in the books', sort: 'expected_cash', end: true, cell: (r) => money(r.expected_cash) }, { head: 'Cash counted', sort: 'counted_cash', end: true, cell: (r) => money(r.counted_cash) }, { head: 'Difference', end: true, cell: (r) => <Off value={r.cash_difference} text={money(r.cash_difference)} /> }, { head: 'Cheques', sort: 'cheque_total', end: true, cell: (r) => money(r.cheque_total) }, ...(can_see_cost ? [{ head: 'Stock difference', sort: 'stock_difference_value', end: true, cell: (r: Row) => <Off value={r.stock_difference_value ?? 0} text={money(r.stock_difference_value)} /> }] : []), { head: 'Status', sort: 'status', cell: (r) => <Status value={r.status} /> }]}
    line={(r) => ({ title: r.vehicle, end: money(r.counted_cash), sub: `${r.number} · ${date(r.settlement_date)}`, subEnd: <Status value={r.status} /> })}
    filter={{ name: 'status', options: [['pending_approval', 'Waiting'], ['approved', 'Approved'], ['rejected', 'Sent back'], ['void', 'Void']] }}
    filters={[{ name: 'vehicle_id', label: 'Van', from: { path: '/van-settlement/options', rows: (d: never) => (d as Options).vans } }, { name: 'from', label: 'From date', date: true }, { name: 'to', label: 'To date', date: true }]}
    detail={(id, changed) => <Detail id={id} changed={changed} />} form={(id) => <Load key={id} id={id} />} empty="At the end of the day, count the cash, cheques and stock of the van. The office takes the money and accepts." />;
}
function Detail({ id, changed }: { id: string; changed: () => void }) {
  const { t, can, date, money, can_see_cost } = useMe();
  const router = useRouter();
  const url = `/van-settlement/${id}`;
  const { data: d, error, reload } = useLoad<Full>(url);
  const [ask, setAsk] = useState<'delete' | 'void' | 'back' | null>(null);
  const { run, busy, error: failed } = useAction();
  if (!d) return <Loading error={error} />;
  const refresh = async () => { await reload(); changed(); };
  const waiting = ['pending_approval', 'rejected'].includes(d.status);
  const batches = d.lines.some((l) => l.batch_number);
  const row = (label: string, v: string, off = false) => <div className="flex justify-between gap-6 py-1.5"><dt>{label}</dt><dd className="tabular-nums">{off ? <Off value={v} text={money(v)} /> : money(v)}</dd></div>;
  return <>
    <RecordHeader title={d.number} sub="Van settlement" onClose={() => router.push('/van-settlement')}>
      {d.status === 'rejected' && can('van_settlement:edit') && <Link href={`${url}/edit`} className={linkButton}><Pencil size={14} />Count again</Link>}<Button onClick={() => print()}>Print</Button>
      {can('van_settlement:delete') && d.status !== 'void' && <Menu label="More">{waiting ? <button className="text-red-700" onClick={() => setAsk('delete')}>{t('Delete')}</button> : <button className="text-red-700" onClick={() => setAsk('void')}>Void this settlement</button>}</Menu>}
    </RecordHeader>
    <div className="min-h-dvh bg-side/60 pb-10">
      {failed && <div className="px-5 pt-4"><ErrorNote error={failed} /></div>}
      {d.status === 'pending_approval' && <NextStep action={d.can_decide && <span className="flex gap-2"><Button variant="primary" busy={busy} onClick={() => run(async () => { await api('POST', `${url}/decide`, { approve: true }); await refresh(); })}>Accept</Button><Button busy={busy} onClick={() => setAsk('back')}>Send back</Button></span>}>{d.can_decide ? `Take ${money(d.counted_cash, true)}${Number(d.cheque_total) ? ` and cheques of ${money(d.cheque_total, true)}` : ''} from ${d.salesman}, then accept.` : 'Someone in the office takes the money and accepts. The van cannot sell until then.'}</NextStep>}
      {d.status === 'rejected' && <Stopped>Sent back: {d.decision_note}</Stopped>}{d.status === 'void' && d.void_reason && <Stopped>Void: {d.void_reason}</Stopped>}
      <DocFacts related={[]}><Fact label={t('Status')}><Status value={d.status} /></Fact><Fact label="Accepted by">{d.approved_by_name && `${d.approved_by_name}, ${date(d.approved_at, true)}`}</Fact><Fact label="Money went to">{d.cash_account}</Fact></DocFacts>
      <Paper company={null} one="settlement" number={d.number} status={d.status} notes={d.notes} facts={[['Date', date(d.settlement_date)], ['Van', `${d.vehicle}`], ['Salesperson', d.salesman]]} heads={['#', 'Item', ...(batches ? ['Batch'] : []), 'In the books', 'Counted', 'Difference']}
        rows={d.lines.map((l, i) => <tr key={l.id}><td>{i + 1}</td><td><p>{l.description}</p><p className="text-xs text-muted">{l.sku}</p></td>{batches && <td className="text-end">{l.batch_number}</td>}<td className="text-end tabular-nums">{Number(l.expected_quantity)}</td><td className="text-end tabular-nums">{Number(l.counted_quantity)} {l.unit}</td><td className="text-end tabular-nums">{Number(l.difference) !== 0 && <Off value={l.difference} text={String(Number(l.difference))} />}</td></tr>)}
        total={<dl className="w-80 max-w-full divide-y divide-line">{row('Cash in the books', d.expected_cash)}{row('Cash counted', d.counted_cash)}{Number(d.cash_difference) !== 0 && row('Cash difference', d.cash_difference, true)}{Number(d.cheque_total) > 0 && row('Cheques handed over', d.cheque_total)}{can_see_cost && Number(d.stock_difference_value) !== 0 && row('Value of the stock difference', d.stock_difference_value!, true)}</dl>}>
        {d.difference_reason && <div className="mt-6"><p className="text-muted">Why it differs</p><p>{d.difference_reason}</p></div>}
        {!!d.payments.length && <div className="mt-8"><h3 className="mb-2 font-semibold">Payments in this settlement</h3><Payments rows={d.payments} link={can('payments_received:view')} /></div>}
      </Paper>
      <History events={d.history} />
    </div>
    {ask === 'delete' && <Confirm t={t} danger title={`Delete ${d.number}?`} action={t('Delete')} onClose={() => setAsk(null)} onConfirm={async () => { await api('DELETE', url); changed(); router.push('/van-settlement'); }}>The van can sell again, and can be counted again later.</Confirm>}
    {ask === 'void' && <Reason title={`Void ${d.number}?`} text="The cash and stock go back to the van, as before the settlement." action="Void settlement" onClose={() => setAsk(null)} onSave={async (reason) => { await api('POST', `${url}/void`, { reason }); await refresh(); }} />}
    {ask === 'back' && <Reason title={`Send ${d.number} back?`} text={`${d.salesman} counts again, with your reason shown.`} action="Send back" onClose={() => setAsk(null)} onSave={async (note) => { await api('POST', `${url}/decide`, { approve: false, note }); await refresh(); }} />}
  </>;
}
const Payments = ({ rows, link }: { rows: Money[]; link: boolean }) => { const { money } = useMe(); return <ul className="divide-y divide-line">{rows.map((p) => <li key={p.id} className="flex justify-between gap-4 py-2"><span>{link ? <Link className="text-brand hover:underline" href={`/payments-received/${p.id}`}>{p.number}</Link> : p.number} · {p.customer}<span className="block text-xs text-muted">{words(p.method)}{p.cheque && ` ${p.cheque.cheque_number}, ${p.cheque.bank_name}`}</span></span><span className="tabular-nums">{money(p.amount)}</span></li>)}</ul>; };

interface Expected { van: Named & { registration: string }; waiting: { id: string; number: string } | null; cash: string; unfinished: { id: string; number: string; status: string }[]; last: { approved_at: string; number: string } | null; payments: Money[]; stock: { item_id: string; batch_id: string | null; name: string; sku: string; unit: string; batch_number: string | null; expires_on: string | null; quantity: string }[] }
function Load({ id }: { id: string | null }) {
  const { user } = useMe();
  const { data: d, error } = useLoad<Full>(id ? `/van-settlement/${id}` : null);
  const { data: options, error: failed } = useLoad<Options>('/van-settlement/options');
  const [van, setVan] = useState('');
  const { rows, busy, sync } = useQueue(user.id);
  const chosen = d?.vehicle_id ?? (van || (options?.vans.length === 1 ? options.vans[0]!.id : ''));
  const { data: now, error: wrong } = useLoad<Expected>(chosen && rows?.length === 0 ? `/van-settlement/expected?vehicle_id=${chosen}` : null);
  if ((id && !d) || !options || !rows) return <Loading error={error ?? failed} />;
  const back = id ? `/van-settlement/${id}` : '/van-settlement';
  const say = (body: React.ReactNode) => <FormPage title="Settle a van" back={back}>{body}</FormPage>;
  if (rows.length) return say(<div className="space-y-3"><p>{rows.length} {rows.length === 1 ? 'sale or payment is' : 'sales or payments are'} still only on this phone. Send them first, so that the count is right.</p>{rows.filter((r) => r.error).map((r) => <ErrorNote key={r.ref} error={`${r.customer}: ${r.error}`} />)}<div className="flex gap-2.5"><Button variant="primary" busy={busy} onClick={() => void sync()}>Send now</Button><Link className={linkButton} href="/van-sales">See them</Link></div></div>);
  if (!options.vans.length) return say(<p>No van sells yet, or none is assigned to you. Choose the salesperson of a van in Vehicles.</p>);
  const picker = !id && options.vans.length > 1 && <Field label="Van" required>{(p) => <Select {...p} value={van} onChange={(e) => setVan(e.target.value)}><option value="">Choose</option>{options.vans.map((v) => <option key={v.id} value={v.id}>{v.name} · {v.registration}</option>)}</Select>}</Field>;
  if (!chosen) return say(<div className="max-w-lg">{picker}</div>);
  if (!now) return say(<><div className="max-w-lg">{picker}</div><Loading error={wrong} /></>);
  if (now.waiting) return say(<div className="space-y-4"><div className="max-w-lg">{picker}</div><p>{now.van.name} was counted already. <Link className="text-brand hover:underline" href={`/van-settlement/${now.waiting.id}`}>{now.waiting.number}</Link> is waiting to be accepted.</p></div>);
  return <CountForm key={chosen} d={d} now={now} options={options} picker={picker} back={back} />;
}
interface Counted { key: number; item_id: string; batch_id: string | null; name: string; sku: string; unit: string; batch: string | null; expected: string; counted: string }
function CountForm({ d, now, options, picker, back }: { d: Full | null; now: Expected; options: Options; picker: React.ReactNode; back: string }) {
  const { t, money, date } = useMe();
  const router = useRouter();
  const [v, setV] = useState({ counted_cash: '', difference_reason: d?.difference_reason ?? '', notes: d?.notes ?? '', bank_account_id: d?.bank_account_id ?? '' });
  const cheques = now.payments.filter((p) => p.method === 'cheque');
  const others = now.payments.filter((p) => p.method !== 'cheque');
  const [handed, setHanded] = useState<Set<string>>(() => new Set(cheques.map((c) => c.id)));
  const [lines, setLines] = useState<Counted[]>(() => now.stock.map((s, i) => ({ key: i, item_id: s.item_id, batch_id: s.batch_id, name: s.name, sku: s.sku, unit: s.unit, batch: s.batch_number && `${s.batch_number}${s.expires_on ? ` · ${date(s.expires_on)}` : ''}`, expected: s.quantity, counted: plain(s.quantity) })));
  const { run, busy, error, fields } = useAction();
  const wrong = lines.find((l) => !isNumber(l.counted, true));
  const body = { vehicle_id: now.van.id, counted_cash: isNumber(v.counted_cash, true) ? v.counted_cash : '0', cheque_ids: [...handed], lines: lines.map((l) => ({ item_id: l.item_id, batch_id: l.batch_id, counted_quantity: isNumber(l.counted, true) ? l.counted : '0' })) };
  const asked = useDebounced(JSON.stringify(body), 300);
  const [diff, setDiff] = useState<{ cash_difference: string; stock_difference: number; stock_value?: string; cheque_total: string } | null>(null);
  useEffect(() => { let old = false; void api<typeof diff>('POST', '/van-settlement/check', JSON.parse(asked)).then((r) => { if (!old) setDiff(r); }, () => {}); return () => { old = true; }; }, [asked]);
  const off = !!diff && v.counted_cash !== '' && (Number(diff.cash_difference) !== 0 || diff.stock_difference > 0);
  return <FormPage title={d ? `Count again: ${d.number}` : 'Settle a van'} back={back}><form className="space-y-7" onSubmit={(e) => { e.preventDefault(); void run(async () => {
    if (!isNumber(v.counted_cash, true)) throw new Error('Enter the cash you counted. Enter 0 if there is none.');
    if (wrong) throw new Error(`${wrong.name}: enter the quantity you counted, or 0`);
    const r = await api<{ id: string }>(d ? 'PATCH' : 'POST', d ? `/van-settlement/${d.id}` : '/van-settlement', { ...body, difference_reason: v.difference_reason || null, notes: v.notes || null, bank_account_id: v.bank_account_id || null });
    router.push(`/van-settlement/${r.id}`);
  }); }}>
    {!!now.unfinished.length && <ErrorNote error={`Not finished yet: ${now.unfinished.map((u) => u.number).join(', ')}. ${now.unfinished.some((u) => u.status === 'pending_approval') ? 'Have them approved first.' : 'Submit or delete them first.'}`} />}
    <div className="grid max-w-5xl gap-x-10 gap-y-4 lg:grid-cols-2">{picker}
      <Field label="Cash counted" required error={fields.counted_cash} hint={`In the books: ${money(now.cash, true)}`}>{(p) => <Input {...p} required inputMode="decimal" value={v.counted_cash} onChange={(e) => setV({ ...v, counted_cash: e.target.value })} />}</Field>
      {options.cash_accounts.length > 1 && <Field label="Money goes to">{(p) => <Select {...p} value={v.bank_account_id} onChange={(e) => setV({ ...v, bank_account_id: e.target.value })}><option value="">Main cash account</option>{options.cash_accounts.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}</Field>}
    </div>
    {!!cheques.length && <section><h2 className="mb-2 font-semibold">Cheques handed over</h2><div className="max-w-xl space-y-3">{cheques.map((c) => <Checkbox key={c.id} checked={handed.has(c.id)} onChange={() => setHanded((x) => { const n = new Set(x); if (!n.delete(c.id)) n.add(c.id); return n; })} label={`${c.customer}, ${money(c.amount)}`} hint={`${c.cheque?.cheque_number}, ${c.cheque?.bank_name}, ${date(c.cheque?.due_on)}`} />)}</div></section>}
    <div className="max-w-5xl"><LineTable title="Stock in the van" cols="minmax(14rem,1fr) 12rem 8rem 8rem" heads={['Item', 'Batch', 'In the books', 'Counted']} lines={lines} cells={(l) => [<div key="n"><p>{l.name}</p><p className="text-xs text-muted">{l.sku}</p></div>, l.batch && <p key="b" className="md:py-2">{l.batch}</p>, <p key="e" className="tabular-nums md:py-2">{Number(l.expected)} {l.unit}</p>, <Input key="c" aria-label={`Counted ${l.name}${l.batch ? ` ${l.batch}` : ''}`} inputMode="decimal" className={cx(isNumber(l.counted, true) && Number(l.counted) !== Number(l.expected) && 'border-amber-500')} value={l.counted} onChange={(e) => setLines((x) => x.map((y) => (y.key === l.key ? { ...y, counted: e.target.value } : y)))} />]} />{!lines.length && <p className="border border-line px-3 py-4 text-muted">The van is empty.</p>}</div>
    {!!others.length && <section className="max-w-xl"><h2 className="font-semibold">Other payments of this van</h2><Payments rows={others} link={false} /></section>}
    {off && <div role="status" className="max-w-xl rounded-md bg-amber-50 px-4 py-3 text-amber-900">{Number(diff.cash_difference) !== 0 && <p>Cash {Number(diff.cash_difference) < 0 ? 'short' : 'over'}: <b className="tabular-nums">{money(Math.abs(Number(diff.cash_difference)), true)}</b></p>}{diff.stock_difference > 0 && <p>{diff.stock_difference} {diff.stock_difference === 1 ? 'item differs' : 'items differ'} from the books{diff.stock_value !== undefined && ` (${money(diff.stock_value, true)})`}</p>}</div>}
    <div className="stack max-w-xl space-y-4"><Field label="Why does it differ?" required={off} error={fields.difference_reason}>{(p) => <Textarea {...p} rows={2} required={off} maxLength={500} value={v.difference_reason} onChange={(e) => setV({ ...v, difference_reason: e.target.value })} />}</Field><Field label="Notes">{(p) => <Textarea {...p} rows={2} maxLength={1000} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />}</Field></div>
    <ErrorNote error={error} /><FormFoot><Button type="submit" variant="primary" busy={busy} disabled={!!now.unfinished.length}>Settle</Button><Button onClick={() => router.back()}>{t('Cancel')}</Button></FormFoot>
  </form></FormPage>;
}
