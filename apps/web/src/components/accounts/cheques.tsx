'use client';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { FilterButton, FilterChips, sorting, useList, type Filter } from '../filters';
import { useMe } from '../me';
import { Reason } from '../sales/detail';
import { Badge, Button, cx, Dialog, Empty, ErrorNote, Fact, Field, Input, Loading, PageHeader, Pager, Select, Status, Table, Td, useAction, useLoad } from '../ui';

interface Cheque { id: string; direction: string; cheque_number: string; bank_name: string | null; due_on: string; amount: string; status: string; party: string | null; account: string | null; bank_account_id: string | null; payment: { id: string; number: string } | null }
const FILTERS: Filter[] = [{ name: 'direction', label: 'Kind', options: [['received', 'From customers'], ['issued', 'To suppliers']] }, { name: 'status', label: 'Status', options: [['open', 'Waiting for the bank'], ['pending', 'In hand'], ['deposited', 'At the bank'], ['cleared', 'Paid by the bank'], ['bounced', 'Returned'], ['cancelled', 'Cancelled']] }, { name: 'from', label: 'Due from', date: true }, { name: 'to', label: 'Due until', date: true }];
const NAMES: Record<string, string> = { pending: 'In hand', deposited: 'At the bank', cleared: 'Paid', bounced: 'Returned' };

export function ChequesPage() {
  const { t, can, money, date, today } = useMe();
  const list = useList(FILTERS.map((f) => f.name));
  const { data, error, reload } = useLoad<{ total: number; open: { received?: string; issued?: string }; rows: Cheque[] }>(`/cheques?${list.args}`);
  const [ask, setAsk] = useState<{ c: Cheque; what: 'deposit' | 'clear' | 'bounce' } | null>(null);
  const write = can('cheques:edit');
  return <>
    <PageHeader title={t('Cheques (PDC)')}><FilterButton list={list} filters={FILTERS} sorts={[['due_on', 'Date on the cheque'], ['amount', 'Amount'], ['cheque_number', 'Number'], ['bank_name', 'Bank'], ['status', 'Status']]} /></PageHeader>
    {data && <dl className="grid grid-cols-2 gap-5 border-b border-line px-5 py-4 [&_dd]:text-base [&_dd]:font-semibold sm:max-w-2xl"><Fact label="To come in from customers">{money(data.open.received ?? 0, true)}</Fact><Fact label="To be paid to suppliers">{money(data.open.issued ?? 0, true)}</Fact></dl>}
    <FilterChips list={list} filters={FILTERS} className="px-5 py-3" />
    {!data ? <Loading error={error} /> : !data.rows.length ? <Empty title="No cheques">Cheques appear here when you record a payment by cheque.</Empty> : <Table sort={sorting(list)} head={[['Cheque', 'cheque_number'], ['Date on it', 'due_on'], 'From or to', ['Bank', 'bank_name'], ['Status', 'status'], ['Amount', 'amount'], 'Payment', '']}>{data.rows.map((c) => { const open = ['pending', 'deposited'].includes(c.status); const due = c.due_on.slice(0, 10) <= today; const paid = c.payment && `/${c.direction === 'received' ? 'payments-received' : 'payments-made'}/${c.payment.id}`; return <tr key={c.id}>
      <Td className="font-medium">{c.cheque_number}<p className="text-xs font-normal text-muted">{c.direction === 'received' ? 'From a customer' : 'To a supplier'}</p></Td><Td className={cx(open && due && 'font-medium text-orange-700')}>{date(c.due_on)}</Td><Td>{c.party}</Td><Td>{c.bank_name}{c.account && <p className="text-xs text-muted">{c.direction === 'received' ? 'Into' : 'From'} {c.account}</p>}</Td>
      <Td>{c.status === 'pending' && c.direction === 'issued' ? <Badge>Given out</Badge> : <Status value={c.status === 'cleared' ? 'paid' : c.status === 'bounced' ? 'rejected' : c.status}>{NAMES[c.status]}</Status>}</Td><Td className="font-medium tabular-nums">{money(c.amount)}</Td><Td>{paid && <Link className="text-brand hover:underline" href={paid}>{c.payment!.number}</Link>}</Td>
      <Td className="text-end whitespace-nowrap">{write && open && due && c.direction === 'received' && c.status === 'pending' && <Button onClick={() => setAsk({ c, what: 'deposit' })}>Take to bank</Button>} {write && open && due && <Button onClick={() => setAsk({ c, what: 'clear' })}>Paid by bank</Button>} {write && (open || c.status === 'cleared') && <Button variant="quiet" onClick={() => setAsk({ c, what: 'bounce' })}>Returned</Button>}</Td></tr>; })}</Table>}
    {data && <Pager t={t} page={list.page} size={25} total={data.total} onPage={(n) => list.go({ page: String(n) })} />}
    {ask && ask.what !== 'bounce' && <MoveDialog c={ask.c} what={ask.what} onClose={() => setAsk(null)} onDone={reload} />}
    {ask?.what === 'bounce' && <Reason title={`Cheque ${ask.c.cheque_number} was returned?`} text={`The payment is taken back, and the ${ask.c.direction === 'received' ? 'invoices' : 'bills'} it paid are open again.`} action="Cheque returned" onClose={() => setAsk(null)} onSave={async (reason) => { await api('POST', `/cheques/${ask.c.id}/bounce`, { reason }); await reload(); }} />}
  </>;
}
function MoveDialog({ c, what, onClose, onDone }: { c: Cheque; what: 'deposit' | 'clear'; onClose: () => void; onDone: () => Promise<void> }) {
  const { t, money, today } = useMe();
  const accounts = useLoad<{ id: string; name: string; kind: string; is_active: boolean }[]>('/banking').data?.filter((a) => a.kind === 'bank' && a.is_active) ?? [];
  const [v, setV] = useState({ bank_account_id: c.bank_account_id ?? '', date: today });
  const { run, busy, error, fields } = useAction();
  return <Dialog title={what === 'deposit' ? `Take cheque ${c.cheque_number} to the bank` : `The bank paid cheque ${c.cheque_number}`} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('POST', `/cheques/${c.id}/${what}`, { bank_account_id: v.bank_account_id || null, date: v.date || undefined }); await onDone(); onClose(); }); }}>
    <p className="text-muted">{money(c.amount, true)}. {what === 'deposit' ? 'The money counts once the bank has paid it.' : 'The money moves to your bank account in the books.'}</p>
    <Field label="Bank account" error={fields.bank_account_id}>{(p) => <Select {...p} value={v.bank_account_id} onChange={(e) => setV({ ...v, bank_account_id: e.target.value })}><option value="">{accounts[0] ? `${accounts[0].name} (standard)` : 'Add a bank account in Banking first'}</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select>}</Field>
    <Field label="Date" error={fields.date}>{(p) => <Input {...p} type="date" value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} />}</Field>
    <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>;
}
