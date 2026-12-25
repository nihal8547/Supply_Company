'use client';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useList } from '../filters';
import { useMe } from '../me';
import { monthName } from '../reports/parts';
import { Reason } from '../sales/detail';
import { Badge, Button, cx, Dialog, Empty, ErrorNote, Field, Input, Loading, NextStep, PageHeader, Pager, Section, Table, Td, Textarea, useAction, useLoad } from '../ui';

interface Month { month: string; status: 'locked' | 'open' | 'running'; locked_at: string | null; locked_by: string | null; can_unlock: boolean }
export function PeriodClosingPage() {
  const { t, can, date } = useMe();
  const { data, error, reload } = useLoad<Month[]>('/period-closing');
  const [lock, setLock] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const may = can('period_closing:approve');
  return <>
    <PageHeader title={t('Period Closing')} />
    <p className="px-5 py-4 text-muted">Lock a month when its figures are final. Nothing with a date in it, or before it, can change after that.</p>
    {!data ? <Loading error={error} /> : <Table head={['Month', 'Status', 'Locked', '']}>{data.map((m) => <tr key={m.month}><Td className="font-medium">{monthName(m.month, true)}</Td><Td>{m.status === 'locked' ? <Badge tone="green">Locked</Badge> : <Badge>{m.status === 'running' ? 'Not over yet' : 'Open'}</Badge>}</Td><Td>{m.locked_at && `${date(m.locked_at, true)}${m.locked_by ? ` by ${m.locked_by}` : ''}`}</Td><Td className="text-end">{may && m.status === 'open' && <Button onClick={() => setLock(m.month)}>Lock</Button>}{may && m.can_unlock && <Button variant="quiet" onClick={() => setOpen(m.month)}>Unlock</Button>}</Td></tr>)}</Table>}
    {lock && <LockDialog month={lock} onClose={() => setLock(null)} onDone={reload} />}
    {open && <Reason title={`Unlock ${monthName(open, true)}?`} text="Documents of this month can change again. The change is kept in the audit log." action="Unlock" onClose={() => setOpen(null)} onSave={async (reason) => { await api('POST', '/period-closing/unlock', { month: open, reason }); await reload(); }} />}
  </>;
}
function LockDialog({ month, onClose, onDone }: { month: string; onClose: () => void; onDone: () => Promise<void> }) {
  const { t } = useMe();
  const { data, error } = useLoad<{ label: string; count: number; path: string }[]>(`/period-closing/checks?month=${month}`);
  const { run, busy, error: failed } = useAction();
  return <Dialog title={`Lock ${monthName(month, true)}?`} onClose={onClose}><div className="space-y-4">
    {!data ? <Loading error={error} /> : data.length ? <><p>These are worth a look first. They do not stop you.</p><ul className="divide-y divide-line border-y border-line">{data.map((c) => <li key={c.label} className="flex justify-between py-2.5"><Link className="text-brand hover:underline" href={c.path}>{c.label}</Link><b>{c.count}</b></li>)}</ul></> : <p>Everything of this month is posted and matched.</p>}
    <p className="text-muted">Earlier months are locked with it.</p><ErrorNote error={failed} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button variant="primary" busy={busy} disabled={!data} onClick={() => run(async () => { await api('POST', '/period-closing/lock', { month }); await onDone(); onClose(); })}>Lock</Button></div></div></Dialog>;
}

interface Summary { invoices: number; sales: string; credit_notes: string; received_cash: string; received_bank: string; received_card: string; received_cheque: string; paid_suppliers: string; expenses: string; refunds: string; receivable: string; payable: string }
interface Closing { id: string; closing_date: string; closed_by_name: string; expected_cash: string; counted_cash: string; difference: string; difference_reason: string | null; can_reopen: boolean; summary: Summary & { cash: { name: string; expected: string; counted: string; difference: string }[]; notes: string | null } }
interface Preview { date: string; closed: string | null; cash: { id: string; name: string; expected: string }[]; summary: Summary; drafts: { invoices: number; payments: number } }
const LINES: [keyof Summary, string][] = [['sales', 'Sales, with tax'], ['credit_notes', 'Credit notes'], ['received_cash', 'Received in cash'], ['received_bank', 'Received by bank transfer'], ['received_card', 'Received by card'], ['received_cheque', 'Received by cheque'], ['paid_suppliers', 'Paid to suppliers'], ['expenses', 'Expenses'], ['refunds', 'Money given back'], ['receivable', 'Customers owe'], ['payable', 'Owed to suppliers']];
function Figures({ s }: { s: Summary }) {
  const { money } = useMe();
  return <dl className="grid gap-x-10 gap-y-2 sm:grid-cols-2">{LINES.map(([k, label]) => <div key={k} className="flex justify-between border-b border-line pb-2"><dt>{label}{k === 'sales' && ` (${s.invoices} ${s.invoices === 1 ? 'invoice' : 'invoices'})`}</dt><dd className="font-medium tabular-nums">{money(s[k])}</dd></div>)}</dl>;
}
export function DayClosingPage() {
  const { t, can, money, date, today } = useMe();
  const list = useList();
  const { data, error, reload } = useLoad<{ total: number; last: string | null; today: string; rows: Closing[] }>(`/day-closing?page=${list.page}&size=25`);
  const [closing, setClosing] = useState(false);
  const [show, setShow] = useState<Closing | null>(null);
  const [open, setOpen] = useState<Closing | null>(null);
  const done = data?.last && data.last.slice(0, 10) >= today;
  return <>
    <PageHeader title={t('Day Closing')} />
    {data && can('day_closing:create') && <NextStep action={!done && <Button variant="primary" onClick={() => setClosing(true)}>Close the day</Button>}>{done ? 'Today is closed. New sales and payments count for tomorrow.' : 'Count the cash and close the day. Sales and payments of a closed day cannot change.'}</NextStep>}
    <div className="mt-5">{!data ? <Loading error={error} /> : !data.rows.length ? <Empty title="No day was closed yet">The first closing counts the cash you have now.</Empty> : <Table head={['Day', 'Closed by', 'Sales', 'Expected cash', 'Counted cash', 'Difference', '']}>{data.rows.map((c) => <tr key={c.id}><Td className="font-medium"><button className="text-brand hover:underline" onClick={() => setShow(c)}>{date(c.closing_date)}</button></Td><Td>{c.closed_by_name}</Td><Td className="tabular-nums">{money(c.summary.sales)}</Td><Td className="tabular-nums">{money(c.expected_cash)}</Td><Td className="tabular-nums">{money(c.counted_cash)}</Td><Td className={cx('tabular-nums', Number(c.difference) !== 0 && 'font-medium text-red-700')}>{Number(c.difference) ? money(c.difference) : '–'}{c.difference_reason && <p className="text-xs font-normal text-muted">{c.difference_reason}</p>}</Td><Td className="text-end">{c.can_reopen && <Button variant="quiet" onClick={() => setOpen(c)}>Reopen</Button>}</Td></tr>)}</Table>}</div>
    {data && <Pager t={t} page={list.page} size={25} total={data.total} onPage={(n) => list.go({ page: String(n) })} />}
    {closing && <CloseDialog onClose={() => setClosing(false)} onDone={reload} />}
    {show && <Dialog wide title={`Day ${date(show.closing_date)}`} onClose={() => setShow(null)}><div className="space-y-6"><Figures s={show.summary} />{!!show.summary.cash?.length && <Table head={['Cash account', 'Expected', 'Counted', 'Difference']}>{show.summary.cash.map((c) => <tr key={c.name}><Td>{c.name}</Td><Td className="tabular-nums">{money(c.expected)}</Td><Td className="tabular-nums">{money(c.counted)}</Td><Td className="tabular-nums">{money(c.difference)}</Td></tr>)}</Table>}{show.difference_reason && <p>Why the cash differed: {show.difference_reason}</p>}{show.summary.notes && <p className="whitespace-pre-line text-muted">{show.summary.notes}</p>}</div></Dialog>}
    {open && <Reason title={`Reopen ${date(open.closing_date)}?`} text="Its sales and payments can change again. A cash difference that was entered is taken back." action="Reopen" onClose={() => setOpen(null)} onSave={async (reason) => { await api('POST', `/day-closing/${open.id}/reopen`, { reason }); await reload(); }} />}
  </>;
}
function CloseDialog({ onClose, onDone }: { onClose: () => void; onDone: () => Promise<void> }) {
  const { t, money, today } = useMe();
  const [day, setDay] = useState(today);
  const { data, error } = useLoad<Preview>(`/day-closing/preview?date=${day}`);
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [v, setV] = useState({ reason: '', notes: '' });
  const { run, busy, error: failed, fields } = useAction();
  return <Dialog wide title="Close the day" onClose={onClose}><form className="space-y-6" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('POST', '/day-closing', { date: day, counts: data!.cash.map((c) => ({ bank_account_id: c.id, counted: counts[c.id] ?? '' })), reason: v.reason, notes: v.notes }); await onDone(); onClose(); }); }}>
    <Field label="Day">{(p) => <Input {...p} type="date" required className="w-44" max={today} value={day} onChange={(e) => { if (e.target.value) setDay(e.target.value); }} />}</Field>
    {!data ? <Loading error={error} /> : data.closed ? <p className="rounded-md bg-amber-50 px-3 py-2 text-amber-900">This day is already closed.</p> : <>
      {(data.drafts.invoices > 0 || data.drafts.payments > 0) && <p className="rounded-md bg-amber-50 px-3 py-2 text-amber-900">Not finished yet: {[data.drafts.invoices && `${data.drafts.invoices} invoices not posted`, data.drafts.payments && `${data.drafts.payments} payments to check`].filter(Boolean).join(', ')}. They will count for a later day.</p>}
      <Section title="Count the cash"><Table head={['Account', 'In the books', 'Counted']}>{data.cash.map((c) => <tr key={c.id}><Td className="font-medium">{c.name}</Td><Td className="tabular-nums">{money(c.expected)}</Td><Td><Input aria-label={`Counted in ${c.name}`} required className="w-36" inputMode="decimal" value={counts[c.id] ?? ''} onChange={(e) => setCounts({ ...counts, [c.id]: e.target.value })} /></Td></tr>)}</Table></Section>
      <Field label="Why the cash differs" hint="Only needed when the counted cash is not what the books say." error={fields.reason}>{(p) => <Input {...p} maxLength={500} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} />}</Field>
      <Section title="This day"><Figures s={data.summary} /></Section>
      <Field label="Notes">{(p) => <Textarea {...p} maxLength={2000} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />}</Field></>}
    <ErrorNote error={failed} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy} disabled={!data || !!data.closed}>Close the day</Button></div></form></Dialog>;
}
