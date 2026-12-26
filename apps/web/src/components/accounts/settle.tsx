'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useMe } from '../me';
import { pathOf } from '../paper';
import { Button, cx, Dialog, ErrorNote, Field, Input, Loading, Select, Status, Table, Td, useAction, useDebounced, useLoad } from '../ui';
import { Reason } from '../sales/detail';
import { isNumber, plain } from '../stock/parts';
import { method, METHODS, SIDES, type Account, type OpenDoc, type Refund, type Settlement, type Side, type ToConfirm } from './kinds';

/** How an amount is spread: over the oldest first, or as typed by document. */
export interface Shares { oldest: boolean; typed: Record<string, string> }
export const sharesOf = (s: Shares) => (s.oldest ? 'oldest' as const : Object.entries(s.typed).filter(([, a]) => isNumber(a)).map(([id, amount]) => ({ id, amount })));
interface Spread { rows: { id: string; amount: string }[]; amount: string; used: string; left: string; over: string[] }

/** The open invoices or bills with what goes to each. The server works out every figure. */
export function SpreadTable({ side, base, party, amount, of, currency, value, onChange }: { side: Side; /** The supplier's, when it is not the company's. */ currency?: string | null; /** The path of the payments or credits. */ base: string; party: string; amount: string; of?: string; value: Shares; onChange: (s: Shares) => void }) {
  const { money: homeMoney, date } = useMe();
  const money = (v: string) => homeMoney(v, !!currency, currency);
  const x = SIDES[side];
  const { data: docs, error } = useLoad<OpenDoc[]>(`${base}/open?party=${party}${of ? `&of=${of}` : ''}`);
  const [spread, setSpread] = useState<Spread | null>(null);
  const request = useDebounced(JSON.stringify({ party_id: party, amount: isNumber(amount) ? amount : '0', allocations: sharesOf(value), ...(of && { of }) }), 250);
  useEffect(() => {
    let old = false;
    api<Spread>('POST', `${base}/spread`, JSON.parse(request)).then((r) => { if (!old) setSpread(r); }, () => { if (!old) setSpread(null); });
    return () => { old = true; };
  }, [request, base]);
  if (!docs) return <Loading error={error} />;
  const share = (id: string) => plain(spread?.rows.find((r) => r.id === id)?.amount ?? '');
  const type = (id: string, v: string) => onChange({ oldest: false, typed: { ...(value.oldest ? Object.fromEntries((spread?.rows ?? []).map((r) => [r.id, plain(r.amount)])) : value.typed), [id]: v } });
  const over = Number(spread?.left) < 0;
  return <div>
    <div className="flex flex-wrap items-center gap-3 rounded-t-md border border-b-0 border-line bg-side px-3 py-2"><h2 className="me-auto font-semibold">Open {x.doc}s</h2>{!!docs.length && <><Button onClick={() => onChange({ oldest: true, typed: {} })}>Pay the oldest first</Button><Button onClick={() => onChange({ oldest: false, typed: {} })}>Clear</Button></>}</div>
    {docs.length ? <div className="border-x border-line"><Table head={[x.doc === 'bill' ? 'Bill' : 'Invoice', 'Due', 'Total', 'Balance', 'Pay now']}>{docs.map((d) => <tr key={d.id}><Td className="font-medium">{d.number}<p className="text-xs font-normal text-muted">{[date(d.doc_date), d.reference].filter(Boolean).join(' · ')}</p></Td><Td>{date(d.due_date)}</Td><Td className="tabular-nums">{money(d.total)}</Td><Td className="tabular-nums">{money(d.balance)}</Td>
      <Td><Input aria-label={`Amount for ${d.number}`} aria-invalid={spread?.over.includes(d.id)} className="w-32 text-end" inputMode="decimal" value={value.oldest ? share(d.id) : (value.typed[d.id] ?? '')} onChange={(e) => type(d.id, e.target.value)} />{spread?.over.includes(d.id) && <p className="mt-1 text-xs text-red-700">More than its balance</p>}</Td></tr>)}</Table></div> : <p className="border border-line px-3 py-6 text-center text-muted">No open {x.doc}s. The amount is kept as {side === 'customer' ? 'credit for the customer' : 'an advance'}.</p>}
    {spread && <dl className="ms-auto mt-4 w-full max-w-xs space-y-1.5"><div className="flex justify-between"><dt>Used</dt><dd className="tabular-nums">{money(spread.used)}</dd></div><div className={cx('flex justify-between font-semibold', over && 'text-red-700')}><dt>{over ? 'Too much used' : 'Left to use later'}</dt><dd className="tabular-nums">{money(over ? spread.left.replace('-', '') : spread.left)}</dd></div></dl>}
  </div>;
}

/** Changes where a payment or credit is used after it was recorded. */
export function UseDialog({ side, base, id, party, used, currency, onClose, onDone }: { side: Side; currency?: string | null; base: string; id: string; party: string; used: { id: string; amount: string }[]; onClose: () => void; onDone: () => Promise<void> }) {
  const { t } = useMe();
  const [v, setV] = useState<Shares>({ oldest: false, typed: Object.fromEntries(used.map((a) => [a.id, plain(a.amount)])) });
  const { run, busy, error } = useAction();
  return <Dialog wide title={`Use for ${SIDES[side].doc}s`} onClose={onClose}><div className="space-y-4"><SpreadTable side={side} base={base} party={party} amount="0" of={id} currency={currency} value={v} onChange={setV} /><ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button variant="primary" busy={busy} onClick={() => run(async () => { await api('POST', `${base}/${id}/allocations`, { allocations: sharesOf(v) }); await onDone(); onClose(); })}>{t('Save')}</Button></div></div></Dialog>;
}

export const accountsFor = (accounts: Account[], m: string) => accounts.filter((a) => (m === 'cash' ? a.kind !== 'bank' : a.kind === 'bank'));
export function AccountField({ base, method: m, value, onChange, label, error, optional }: { base: string; method: string; value: string; onChange: (id: string) => void; label: string; error?: string; optional?: string }) {
  const list = accountsFor(useLoad<{ accounts: Account[] }>(`${base}/options`).data?.accounts ?? [], m);
  return <Field label={label} error={error} required={!optional}>{(p) => <Select {...p} value={value} onChange={(e) => onChange(e.target.value)}><option value="">{optional ?? (list[0] ? `${list[0].name} (standard)` : 'Add an account in Banking first')}</option>{list.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select>}</Field>;
}

/** Money that goes back out of what was not used. */
export function RefundDialog({ side, base, id, unused, currency, onClose, onDone }: { side: Side; /** The supplier's, when it is not the company's. */ currency?: string | null; base: string; id: string; unused: string; onClose: () => void; onDone: () => Promise<void> }) {
  const { t, money, today, company } = useMe();
  const [v, setV] = useState({ amount: plain(unused), method: 'cash', bank_account_id: '', refund_date: today, reference: '', bank_amount: '' });
  const set = (c: Partial<typeof v>) => setV((o) => ({ ...o, ...c }));
  const { run, busy, error, fields } = useAction();
  return <Dialog title={side === 'customer' ? 'Give money back' : 'Money received back'} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('POST', `${base}/${id}/refunds`, { ...v, bank_account_id: v.bank_account_id || null, bank_amount: v.bank_amount || null }); await onDone(); onClose(); }); }}>
    <p className="text-muted">Up to {money(unused, true, currency)} was not used.</p>
    <div className="grid gap-4 sm:grid-cols-2"><Field label={currency ? `Amount in ${currency}` : 'Amount'} required error={fields.amount}>{(p) => <Input {...p} required inputMode="decimal" value={v.amount} onChange={(e) => set({ amount: e.target.value })} />}</Field>{currency && <Field label={`Received in ${company?.currency.code}`} required hint="What reached your account." error={fields.bank_amount}>{(p) => <Input {...p} required inputMode="decimal" value={v.bank_amount} onChange={(e) => set({ bank_amount: e.target.value })} />}</Field>}<Field label="Date" error={fields.refund_date}>{(p) => <Input {...p} type="date" value={v.refund_date} onChange={(e) => set({ refund_date: e.target.value })} />}</Field>
      <Field label="How">{(p) => <Select {...p} value={v.method} onChange={(e) => set({ method: e.target.value, bank_account_id: '' })}>{METHODS.slice(0, 3).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>}</Field><AccountField base={base} method={v.method} value={v.bank_account_id} onChange={(bank_account_id) => set({ bank_account_id })} label={side === 'customer' ? 'Paid from' : 'Received in'} error={fields.bank_account_id} /></div>
    <Field label="Reference">{(p) => <Input {...p} maxLength={100} value={v.reference} onChange={(e) => set({ reference: e.target.value })} />}</Field>
    <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>;
}
export function Refunds({ base, module, rows, currency, onDone }: { currency?: string | null; base: string; module: string; rows: Refund[]; onDone: () => Promise<void> }) {
  const { money, date, can } = useMe();
  const [ask, setAsk] = useState<Refund | null>(null);
  if (!rows.length) return null;
  return <section className="mx-auto max-w-3xl px-5 pt-8 sm:px-0"><h2 className="mb-3 font-semibold">Money given back</h2><div className="bg-white"><Table head={['Number', 'Date', 'How', 'Amount', '']}>{rows.map((r) => <tr key={r.id} className={cx(r.status === 'void' && 'text-muted line-through')}><Td>{r.number}</Td><Td>{date(r.refund_date)}</Td><Td>{method(r.method)}</Td><Td className="tabular-nums">{money(r.amount, false, currency)}</Td><Td className="text-end">{r.status === 'posted' && can(`${module}:approve`) && <Button variant="quiet" onClick={() => setAsk(r)}>Void</Button>}</Td></tr>)}</Table></div>
    {ask && <Reason title={`Void ${ask.number}?`} text="The money counts as not given back." action="Void" onClose={() => setAsk(null)} onSave={async (reason) => { await api('POST', `${base}/refunds/${ask.id}/void`, { reason }); await onDone(); }} />}</section>;
}

/** A payment that someone entered or a customer reported, and that nobody checked yet. */
export function WaitingPayments({ rows, onDone }: { rows?: ToConfirm[]; onDone: () => Promise<void> }) {
  const { money, date, can } = useMe();
  const { run, busy, error } = useAction();
  if (!rows?.length) return null;
  return <div className="mx-5 mt-5 space-y-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-amber-950" role="status">{rows.map((p) => <div key={p.id + (p.invoice?.id ?? '')} className="flex flex-wrap items-center gap-x-4 gap-y-2"><p className="me-auto"><b>Payment to check: {money(p.amount, true)}</b> by {method(p.method).toLowerCase()} on {date(p.payment_date)}{p.reference && `, reference ${p.reference}`}{p.invoice && `, for ${p.invoice.number}`}. {p.notes}<br /><span className="text-amber-900/80">The invoice stays open until someone confirms that the money came.</span></p>
    <Link href={`/payments-received/${p.id}`} className="font-medium underline">{p.number}</Link>{can('payments_received:edit') && <Button busy={busy} onClick={() => run(async () => { await api('POST', `/payments-received/${p.id}/post`); await onDone(); })}>Money received</Button>}</div>)}<ErrorNote error={error} /></div>;
}
/** The payments and credits on an invoice or bill. */
export function Settlements({ rows, currency }: { rows?: Settlement[]; currency?: string | null }) {
  const { money, date } = useMe();
  if (!rows?.length) return null;
  return <section className="mx-auto max-w-3xl px-5 pt-8 sm:px-0"><h2 className="mb-3 font-semibold">Payments and credits</h2><div className="bg-white"><Table head={['Number', 'Date', 'How', 'Status', 'Amount']}>{rows.map((r) => <tr key={r.number}><Td>{r.id ? <Link className="text-brand hover:underline" href={pathOf(r.type, r.id)!}>{r.number}</Link> : r.number}</Td><Td>{date(r.date)}</Td><Td>{r.method ? method(r.method) : 'Credit'}</Td><Td><Status value={r.status}>{r.status === 'draft' ? 'To check' : undefined}</Status></Td><Td className="tabular-nums">{money(r.amount, false, currency)}</Td></tr>)}</Table></div></section>;
}
