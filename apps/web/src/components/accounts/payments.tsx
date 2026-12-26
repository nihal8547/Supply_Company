'use client';
import { Pencil } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { agreed } from '@/lib/currency';
import type { Named } from '@/lib/types';
import { useMe } from '../me';
import { SendButton, SentLine, useSending, type Claim } from '../messaging/send';
import { DocFacts, History, Paper, PdfMenu, Stopped } from '../paper';
import { Picker } from '../picker';
import { FormPage, Records } from '../records';
import { Reason } from '../sales/detail';
import { SalespersonField } from '../sales/salesperson';
import { dateOnly, isNumber, plain } from '../stock/parts';
import { Button, Confirm, Dialog, ErrorNote, Fact, Field, FormFoot, Input, linkButton, Loading, Menu, NextStep, RecordHeader, Select, Status, Textarea, useAction, useLoad } from '../ui';
import { method, METHODS, OPENING, SIDES, type Payment, type PaymentRow, type Side } from './kinds';
import { AccountField, RefundDialog, Refunds, sharesOf, SpreadTable, UseDialog, type Shares } from './settle';

export function PaymentPage({ side }: { side: Side }) {
  const { money, date, company } = useMe();
  /** What the supplier gets, with what the bank took under it. */
  const both = (r: PaymentRow, home: string, foreign: string | null | undefined) => (r.currency !== company?.currency.code && foreign ? <>{money(foreign, true, r.currency)}<span className="block text-xs font-normal text-muted">{money(home)}</span></> : money(home));
  const x = SIDES[side];
  const k = x.payments;
  const status = (r: PaymentRow) => <Status value={r.status}>{r.status === 'draft' ? 'To check' : r.status === 'posted' ? (Number(r.unused) > 0 ? 'Partly unused' : 'Recorded') : undefined}</Status>;
  return <Records<PaymentRow> module={k.module} path={k.path} title={k.title} one={k.one} name={(r) => r.number}
    bulk={[
      { label: side === 'customer' ? 'Money received' : 'Record', need: `${k.module}:edit`, fits: (r) => r.status === 'draft', run: (r) => api('POST', `${k.path}/${r.id}/post`) },
      { label: 'Delete', need: `${k.module}:delete`, danger: true, fits: (r) => r.status === 'draft', run: (r) => api('DELETE', `${k.path}/${r.id}`) },
    ]}
    columns={[
      { head: 'Number', sort: 'number', cell: (r) => r.number }, { head: 'Date', sort: 'payment_date', cell: (r) => date(r.payment_date) }, { head: x.party, sort: 'party', cell: (r) => <span className="block max-w-72 truncate">{r.party}</span> }, { head: 'How', sort: 'method', cell: (r) => <>{method(r.method)}{r.cheque && <span className="text-muted"> {r.cheque.cheque_number}</span>}</> },
      { head: 'Reference', cell: (r) => r.reference }, { head: 'Status', sort: 'status', cell: status }, { head: 'Not used', end: true, cell: (r) => (Number(r.unused) > 0 ? both(r, r.unused, r.foreign_unused) : '–') }, { head: 'Amount', sort: 'amount', end: true, cell: (r) => both(r, r.amount, r.foreign_amount) },
    ]}
    line={(r) => ({ title: r.party, end: money(r.foreign_amount ?? r.amount, !!r.foreign_amount, r.currency), sub: `${r.number} · ${date(r.payment_date)}`, subEnd: status(r) })}
    filter={{ name: 'status', whole: true, options: [['draft', side === 'customer' ? 'Payments to check' : 'Drafts'], ['unused', 'Not fully used'], ['posted', 'Recorded'], ['void', 'Void']] }}
    filters={[{ name: 'party_id', label: x.party, pick: x.parties }, { name: 'method', label: 'How', options: [...METHODS, OPENING] }, ...(side === 'customer' ? [{ name: 'salesman_id', label: 'Salesperson', from: { path: '/customers/options', rows: (d: never) => (d as { salesmen: Named[] }).salesmen } }] : []), { name: 'from', label: 'From date', date: true }, { name: 'to', label: 'To date', date: true }]}
    detail={(id, changed) => <PaymentDetail side={side} id={id} changed={changed} />} form={(id) => <PaymentForm key={id} side={side} id={id} />}
    empty={side === 'customer' ? 'Record the money customers pay you. One payment can cover several invoices, and what is left stays as credit.' : 'Record what you pay your suppliers. One payment can cover several bills.'} />;
}

function PaymentDetail({ side, id, changed }: { side: Side; id: string; changed: () => void }) {
  const { t, can, money: homeMoney, date, company } = useMe();
  const router = useRouter();
  const x = SIDES[side];
  const k = x.payments;
  const url = `${k.path}/${id}`;
  const { data: saved, error, reload } = useLoad<Payment>(url);
  const d = saved && agreed(saved, company?.currency.code);
  const foreign = d?.foreign_amount ? d.currency : null;
  const money = (v: string | null | undefined, code?: boolean) => homeMoney(v, code, d?.currency);
  const { run, busy, error: failed } = useAction();
  const sending = useSending('payment_received', id, side === 'customer' ? d?.status : undefined);
  const [ask, setAsk] = useState<'use' | 'refund' | 'void' | 'delete' | 'notes' | null>(null);
  if (!d) return <Loading error={error} />;
  const may = (a: string) => can(`${k.module}:${a}`);
  const refresh = async () => { await Promise.all([reload(), sending.reload()]); changed(); };
  const spare = d.status === 'posted' && Number(d.unused) > 0;
  const more = [
    d.status === 'posted' && may('edit') && <button key="u" onClick={() => setAsk('use')}>Use for other {x.doc}s</button>,
    spare && may('approve') && <button key="r" onClick={() => setAsk('refund')}>{side === 'customer' ? 'Give money back' : 'Money received back'}</button>,
    d.status === 'posted' && may('delete') && <button key="v" className="text-red-700" onClick={() => setAsk('void')}>Void this payment</button>,
    d.status === 'draft' && may('delete') && <button key="x" className="text-red-700" onClick={() => setAsk('delete')}>{t('Delete')}</button>,
  ].filter(Boolean);
  return <>
    <RecordHeader title={d.number} sub={k.title} onClose={() => router.push(k.path)}>
      {may('edit') && (d.status === 'draft' ? <Link href={`${url}/edit`} className={linkButton}><Pencil size={14} />{t('Edit')}</Link> : d.status === 'posted' && <Button onClick={() => setAsk('notes')}><Pencil size={14} />{t('Edit')}</Button>)}
      <SendButton type="payment_received" id={id} data={sending.data} onDone={refresh} /><PdfMenu url={url} />{!!more.length && <Menu label="More">{more}</Menu>}
    </RecordHeader>
    <div className="min-h-dvh bg-side/60 pb-10">
      {failed && <div className="px-5 pt-4"><ErrorNote error={failed} /></div>}
      {d.status === 'draft' && <NextStep action={may('edit') && <Button variant="primary" busy={busy} onClick={() => run(async () => { await api('POST', `${url}/post`); await refresh(); })}>{side === 'customer' ? 'Money received' : 'Record payment'}</Button>}>{side === 'customer' ? 'Check that the money really came. The invoices stay open until then.' : 'Record this payment once it is made.'}</NextStep>}
      {spare && may('edit') && <NextStep action={<Button onClick={() => setAsk('use')}>Use it now</Button>}>{money(d.unused, true)} of this payment is not used yet.</NextStep>}
      {d.status === 'void' && d.void_reason && <Stopped>Void: {d.void_reason}</Stopped>}
      <SentLine data={sending.data} />
      <DocFacts related={[]}><Fact label={t('Status')}><Status value={d.status}>{d.status === 'draft' ? 'To check' : d.status === 'posted' ? 'Recorded' : undefined}</Status></Fact>{d.status === 'posted' && <Fact label="Not used"><b>{money(d.unused, true)}</b></Fact>}{foreign && <Fact label="Paid by the bank">{homeMoney(saved!.amount, true)}</Fact>}<Fact label="Salesperson">{d.salesman}</Fact><Fact label="Entered by">{d.collector}</Fact></DocFacts>
      <Paper company={d.company} one={side === 'customer' ? 'Receipt' : 'Payment'} number={d.number} status={d.status} party={d.party} partyLabel={side === 'customer' ? 'Received from' : 'Paid to'} partyPath={x.parties} notes={d.notes}
        facts={[['Date', date(d.payment_date)], ['How', method(d.method)], [side === 'customer' ? 'Received in' : 'Paid from', d.account], ['Cheque number', d.cheque?.cheque_number], ['Bank of the cheque', d.cheque?.bank_name], ['Date on the cheque', d.cheque && date(d.cheque.due_on)], ['Cheque', d.cheque && <Status key="s" value={d.cheque.status} />], ['Reference', d.reference]]}
        heads={['#', x.doc === 'invoice' ? 'Invoice' : 'Bill', 'Total', 'Paid now']}
        rows={d.allocations.length ? d.allocations.map((a, i) => <tr key={a.id}><td>{i + 1}</td><td><Link className="text-brand hover:underline" href={`${x.docs}/${a.id}`}>{a.number}</Link></td><td className="text-end tabular-nums">{money(a.total)}</td><td className="text-end tabular-nums">{money(a.amount)}</td></tr>) : <tr><td colSpan={4} className="text-center text-muted">Not used for {x.doc === 'invoice' ? 'an invoice' : 'a bill'} yet</td></tr>}
        total={<dl className="w-72"><div className="flex justify-between rounded bg-side px-3 py-2 font-semibold"><dt>Amount</dt><dd className="tabular-nums">{money(d.amount, true)}</dd></div></dl>} />
      <Refunds base={k.path} module={k.module} rows={d.refunds} currency={d.currency} onDone={refresh} />
      <History events={d.history} />
    </div>
    {ask === 'use' && <UseDialog side={side} base={k.path} id={id} party={d.party.id} used={d.allocations} currency={foreign} onClose={() => setAsk(null)} onDone={refresh} />}
    {ask === 'refund' && <RefundDialog side={side} base={k.path} id={id} unused={d.unused} currency={foreign} onClose={() => setAsk(null)} onDone={refresh} />}
    {ask === 'notes' && <NotesDialog d={d} url={url} onClose={() => setAsk(null)} onDone={refresh} />}
    {ask === 'void' && <Reason title={`Void ${d.number}?`} text={`It stays in your records with a reversing entry. The ${x.doc}s it paid are open again.`} action="Void payment" onClose={() => setAsk(null)} onSave={async (reason) => { await api('POST', `${url}/void`, { reason }); await refresh(); }} />}
    {ask === 'delete' && <Confirm t={t} danger title={`Delete ${d.number}?`} action={t('Delete')} onClose={() => setAsk(null)} onConfirm={async () => { await api('DELETE', url); changed(); router.push(k.path); }}>It was not recorded yet, so nothing changes in the accounts.</Confirm>}
  </>;
}
function NotesDialog({ d, url, onClose, onDone }: { d: Payment; url: string; onClose: () => void; onDone: () => Promise<void> }) {
  const { t } = useMe();
  const [v, setV] = useState({ reference: d.reference ?? '', notes: d.notes ?? '' });
  const { run, busy, error } = useAction();
  return <Dialog title={`Change ${d.number}`} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('PATCH', `${url}/notes`, v); await onDone(); onClose(); }); }}><p className="text-muted">The amount of a recorded payment cannot change. Void it and enter it again instead.</p><Field label="Reference">{(p) => <Input {...p} maxLength={100} value={v.reference} onChange={(e) => setV({ ...v, reference: e.target.value })} />}</Field><Field label="Notes">{(p) => <Textarea {...p} maxLength={2000} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />}</Field><ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>;
}

interface Start { d: Payment | null; party: Named | null; amount: string; bank_amount?: string; shares: Shares; claim?: Claim | null }
/** Starts from the draft, from an invoice or bill that is being paid, or from a customer or supplier. */
function PaymentForm({ side, id }: { side: Side; id: string | null }) {
  const x = SIDES[side];
  const query = useSearchParams();
  const [doc, party, claim] = [query.get(x.doc), query.get(side), side === 'customer' ? query.get('claim') : null];
  const [start, setStart] = useState<Start | null>(null);
  const [error, setError] = useState<Error | null>(null);
  useEffect(() => {
    let gone = false;
    void (async (): Promise<Start> => {
      const c = claim ? await api<Claim>('GET', `/payment-claims/${claim}`) : null;
      if (id) { const saved = await api<Payment>('GET', `${x.payments.path}/${id}`); const d = saved.foreign_amount ? agreed(saved, '') : saved; return { d, party: d.party, amount: plain(d.amount), bank_amount: saved.foreign_amount ? plain(saved.amount) : '', shares: { oldest: false, typed: Object.fromEntries(d.allocations.map((a) => [a.id, plain(a.amount)])) } }; }
      if (doc) { const i = await api<{ balance: string | null; foreign_balance?: string | null; customer?: Named; supplier?: Named }>('GET', `${x.docs}/${doc}`); i.balance = i.foreign_balance ?? i.balance; return { d: null, party: (i.customer ?? i.supplier)!, amount: c?.amount ? plain(c.amount) : plain(i.balance), shares: c?.amount && Number(c.amount) > Number(i.balance) ? { oldest: true, typed: {} } : { oldest: false, typed: { [doc]: c?.amount ? plain(c.amount) : plain(i.balance) } }, claim: c }; }
      return { d: null, party: party ? await api<Named>('GET', `${x.parties}/${party}`) : null, amount: c?.amount ? plain(c.amount) : '', shares: { oldest: true, typed: {} }, claim: c };
    })().then((s) => { if (!gone) setStart(s); }, (e) => { if (!gone) setError(e as Error); });
    return () => { gone = true; };
  }, [id, doc, party, claim, x]);
  return start ? <Editor side={side} id={id} start={start} /> : <Loading error={error} />;
}
function Editor({ side, id, start }: { side: Side; id: string | null; start: Start }) {
  const { t, can, today, company } = useMe();
  const home = company?.currency.code;
  const router = useRouter();
  const x = SIDES[side];
  const k = x.payments;
  const d = start.d;
  const [party, setParty] = useState(start.party);
  const [shares, setShares] = useState(start.shares);
  const [v, setV] = useState({ payment_date: dateOnly(d?.payment_date) || dateOnly(start.claim?.paid_on) || today, method: d?.method ?? start.claim?.method ?? 'cash', amount: start.amount, bank_amount: start.bank_amount ?? '', bank_account_id: d?.bank_account_id ?? '', reference: d?.reference ?? start.claim?.reference ?? '', notes: d?.notes ?? '', salesman_id: d?.salesman_id ?? '', number: d?.cheque?.cheque_number ?? '', bank_name: d?.cheque?.bank_name ?? '', due_on: dateOnly(d?.cheque?.due_on) });
  const set = (c: Partial<typeof v>) => setV((o) => ({ ...o, ...c }));
  /** Coming from one invoice, a part payment goes to that invoice until someone changes the list. */
  const [first] = Object.entries(start.shares.typed);
  const amount = (a: string) => {
    if (!id && first && !shares.oldest && Object.keys(shares.typed).length === 1 && [v.amount, first[1]].includes(shares.typed[first[0]]!)) setShares({ oldest: false, typed: { [first[0]]: Number(a) > Number(first[1]) ? first[1] : a } });
    set({ amount: a });
  };
  const { run, busy, error, fields } = useAction();
  const cheque = v.method === 'cheque';
  const abroad = useLoad<{ currency: string | null; exchange_rate: string | null }>(side === 'supplier' && party ? `${k.path}/currency?party=${party.id}` : null).data;
  const currency = abroad?.currency ?? null;
  const save = (draft: boolean) => run(async () => {
    if (!party) throw new Error(`Choose a ${side}`);
    if (!isNumber(v.amount)) throw new Error('Enter an amount above 0');
    const bad = !shares.oldest && Object.values(shares.typed).some((a) => a && !isNumber(a, true));
    if (bad) throw new Error('An amount in the list is not a number');
    const r = await api<{ id: string }>(id ? 'PATCH' : 'POST', id ? `${k.path}/${id}` : k.path, { party_id: party.id, payment_date: v.payment_date || undefined, method: v.method, amount: v.amount, ...(currency && { bank_amount: v.bank_amount || null }), bank_account_id: v.bank_account_id || null, reference: v.reference, notes: v.notes, ...(side === 'customer' && { salesman_id: v.salesman_id || null }), ...(cheque && { cheque: { number: v.number, bank_name: v.bank_name, due_on: v.due_on } }), allocations: sharesOf(shares), ...(start.claim && { claim_id: start.claim.id }), draft });
    router.push(`${k.path}/${r.id}`);
  });
  return <FormPage title={id ? `Edit ${d!.number}` : side === 'customer' ? 'Record a payment received' : 'Record a payment made'} back={id ? `${k.path}/${id}` : k.path}>
    <form className="space-y-7" onSubmit={(e) => { e.preventDefault(); void save(false); }}>
      <div className="-mx-5 -mt-5 border-b border-line bg-side px-5 py-5"><div className="max-w-2xl"><Field label={x.party} required error={fields.party_id}>{(p) => <Picker {...p} placeholder={`Choose a ${side}`} path={x.parties} value={party} onChange={(c) => { setParty(c); set({ bank_amount: '' }); setShares({ oldest: true, typed: {} }); }} />}</Field></div></div>
      <div className="grid max-w-5xl gap-x-10 gap-y-4 lg:grid-cols-2">
        <Field label={currency ? `Amount in ${currency}` : 'Amount'} required error={fields.amount}>{(p) => <Input {...p} required inputMode="decimal" value={v.amount} onChange={(e) => amount(e.target.value)} />}</Field>
        {currency && <Field label={`Taken from your account in ${home}`} required={!abroad?.exchange_rate} hint={abroad?.exchange_rate ? `Empty: at the last rate, 1 ${currency} = ${Number(abroad.exchange_rate)} ${home}. A difference from the bills is booked as exchange gain or loss.` : undefined} error={fields.bank_amount ?? fields.exchange_rate}>{(p) => <Input {...p} required={!abroad?.exchange_rate} inputMode="decimal" placeholder={abroad?.exchange_rate && isNumber(v.amount) ? (Number(v.amount) * Number(abroad.exchange_rate)).toFixed(company?.currency.decimals) : ''} value={v.bank_amount} onChange={(e) => set({ bank_amount: e.target.value })} />}</Field>}
        <Field label="Date" error={fields.payment_date}>{(p) => <Input {...p} type="date" value={v.payment_date} onChange={(e) => set({ payment_date: e.target.value })} />}</Field>
        <Field label="How" required>{(p) => <Select {...p} value={v.method} onChange={(e) => set({ method: e.target.value, bank_account_id: '' })}>{METHODS.filter(([m]) => m !== 'cheque' || can('cheques:view') || cheque || !can('banking:view')).map(([m, l]) => <option key={m} value={m}>{l}</option>)}</Select>}</Field>
        <AccountField base={k.path} method={v.method} value={v.bank_account_id} onChange={(bank_account_id) => set({ bank_account_id })} label={side === 'customer' ? 'Received in' : 'Paid from'} optional={cheque ? 'Decide when it is paid in' : undefined} error={fields.bank_account_id} />
        {cheque && <><Field label="Cheque number" required error={fields['cheque.number']}>{(p) => <Input {...p} required maxLength={40} value={v.number} onChange={(e) => set({ number: e.target.value })} />}</Field><Field label="Bank of the cheque" required error={fields['cheque.bank_name']}>{(p) => <Input {...p} required maxLength={100} value={v.bank_name} onChange={(e) => set({ bank_name: e.target.value })} />}</Field><Field label="Date on the cheque" required error={fields['cheque.due_on']}>{(p) => <Input {...p} type="date" required value={v.due_on} onChange={(e) => set({ due_on: e.target.value })} />}</Field></>}
        <Field label="Reference" hint={v.method === 'bank' ? 'The number on the transfer.' : undefined}>{(p) => <Input {...p} maxLength={100} value={v.reference} onChange={(e) => set({ reference: e.target.value })} />}</Field>
        {side === 'customer' && <SalespersonField none="From the customer or the invoice" value={v.salesman_id} name={d?.salesman} onChange={(salesman_id) => set({ salesman_id })} error={fields.salesman_id} />}
      </div>
      {party && <SpreadTable key={party.id} side={side} base={k.path} party={party.id} amount={v.amount} currency={currency} value={shares} onChange={setShares} />}
      <div className="max-w-xl"><Field label="Notes">{(p) => <Textarea {...p} maxLength={2000} value={v.notes} onChange={(e) => set({ notes: e.target.value })} />}</Field></div>
      <ErrorNote error={error} />
      <FormFoot><Button type="submit" variant="primary" busy={busy}>{side === 'customer' ? 'Money received' : 'Record payment'}</Button><Button busy={busy} onClick={() => save(true)}>{side === 'customer' ? 'Save to check later' : 'Save as draft'}</Button><Button onClick={() => router.back()}>{t('Cancel')}</Button></FormFoot>
    </form>
  </FormPage>;
}
