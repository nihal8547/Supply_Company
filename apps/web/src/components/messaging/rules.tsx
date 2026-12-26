'use client';
import { Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useMe } from '../me';
import { Button, Checkbox, cx, Dialog, Empty, ErrorNote, Input, Loading, PageHeader, Pager, Section, Select, Table, Td, useAction, useLoad } from '../ui';
import { MessageStatus } from './send';

interface Value { mode: string; after_days?: number; before_days?: number; every_days?: number }
interface Rule { key: string; name: string; value: Value }
const MODES: Record<string, string> = { off: 'No', ask: 'Yes, but ask first', auto: 'Yes, by itself' };

export function RulesPage() {
  const { t, can } = useMe();
  const { data, error, reload } = useLoad<{ rules: Rule[]; paused_at: string | null; pause_reason: string | null; limits: { followups: number; reminders: number } }>('/automation-rules');
  return <><PageHeader title={t('Rules')} />
    {data?.paused_at && <p className="mx-5 mt-5 rounded-md bg-red-50 px-4 py-3 text-red-800">Automatic messages are paused: {data.pause_reason}. {can('whatsapp:view') && <Link className="underline" href="/whatsapp">Open WhatsApp</Link>}</p>}
    {!data ? <Loading error={error} /> : <><p className="px-5 pt-5 text-muted">What the software does without being asked. “Ask first” writes the message and keeps it in Approvals until someone approves it.</p>
      <ul className="mt-4 divide-y divide-line border-y border-line">{data.rules.map((r) => <Line key={r.key} r={r} limits={data.limits} reload={reload} />)}</ul></>}</>;
}
function Line({ r, limits, reload }: { r: Rule; limits: { followups: number; reminders: number }; reload: () => Promise<void> }) {
  const { t, can } = useMe();
  const [v, set] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(r.value).map(([k, x]) => [k, String(x)])));
  const [saved, setSaved] = useState(false);
  const { run, busy, error } = useAction();
  const off = !can('automation_rules:edit');
  const save = (next: Record<string, string>) => run(async () => { await api('PUT', `/automation-rules/${r.key}`, { mode: next.mode, ...Object.fromEntries(Object.entries(next).filter(([k]) => k !== 'mode').map(([k, x]) => [k, Number(x)])) }); await reload(); setSaved(true); });
  const days = (k: string, before: string, after: string, min = 1, max = 60) => <label className="flex items-center gap-2">{before}<Input type="number" min={min} max={max} required className="w-18" disabled={off} value={v[k]} onChange={(e) => { set({ ...v, [k]: e.target.value }); setSaved(false); }} />{after}</label>;
  const changed = Object.keys(v).some((k) => k !== 'mode' && v[k] !== String((r.value as unknown as Record<string, unknown>)[k]));
  return <li className="px-5 py-4"><form className="flex flex-wrap items-center gap-x-5 gap-y-3" onSubmit={(e) => { e.preventDefault(); void save(v); }}>
    <p className="min-w-64 flex-1 font-medium">{r.name}</p>{saved && !busy && !changed && <span role="status" className="text-emerald-700">Saved</span>}
    <Select aria-label={r.name} className="w-48" disabled={off || busy} value={v.mode} onChange={(e) => { const next = { ...v, mode: e.target.value }; set(next); void save(next); }}>{(r.key === 'quotation_expiry' ? ['off', 'auto'] : ['off', 'ask', 'auto']).map((m) => <option key={m} value={m}>{MODES[m]}</option>)}</Select>
    {v.mode !== 'off' && (v.after_days ?? v.before_days) !== undefined && <div className="flex w-full flex-wrap items-center gap-x-6 gap-y-3 text-muted">
      {r.key === 'quotation_followup' ? <>{days('after_days', 'After', 'days without an answer')}<span>At most {limits.followups} for one quotation</span></> : r.key === 'payment_due_soon' ? <>{days('before_days', 'Once,', 'days before the due date', 1, 30)}<span>Counts in the {limits.reminders} reminders of a week</span></> : <>{days('after_days', 'First', 'days after the due date', 0)}{days('every_days', 'then every', 'days')}<span>At most {limits.reminders} in a week</span></>}
      {changed && <Button type="submit" busy={busy}>{t('Save')}</Button>}</div>}
    {error && <div className="w-full"><ErrorNote error={error} /></div>}</form></li>;
}

interface Report { id: string; closing_date: string; sales: string; invoices: number; receivable: string; difference: string; closed_by: string; messages: { to: string; status: string }[] }
export function DailyReportPage() {
  const { t, can, money, date } = useMe();
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<Report | null>(null);
  const { data, error, reload } = useLoad<{ rule: { mode: 'off' | 'auto'; recipients: string[] }; total: number; rows: Report[] }>(`/daily-report?page=${page}`);
  return <><PageHeader title={t('Daily Report')}>{can('day_closing:create') && <Link href="/day-closing" className="font-medium text-brand hover:underline">{t('Day Closing')}</Link>}</PageHeader>
    {!data ? <Loading error={error} /> : <><Who rule={data.rule} reload={reload} />
      {!data.rows.length ? <Empty title="No report yet">When a day is closed, its sales, money received, expenses and what customers owe go to the owner on WhatsApp.</Empty> : <><Table head={['Day', 'Sales', 'Invoices', 'Customers owe', 'Cash difference', 'Closed by', 'Sent to', '']}>{data.rows.map((r) => <tr key={r.id}><Td className="font-medium">{date(r.closing_date)}</Td><Td className="tabular-nums">{money(r.sales)}</Td><Td className="tabular-nums">{r.invoices}</Td><Td className="tabular-nums">{money(r.receivable)}</Td><Td className={cx('tabular-nums', Number(r.difference) < 0 && 'text-red-700')}>{money(r.difference)}</Td><Td>{r.closed_by}</Td><Td>{r.messages.length ? r.messages.map((m) => <p key={m.to}><span dir="ltr">{m.to}</span> <MessageStatus value={m.status} /></p>) : 'Nobody'}</Td><Td><Button variant="quiet" onClick={() => setOpen(r)}>Read</Button></Td></tr>)}</Table><Pager t={t} page={page} size={25} total={data.total} onPage={setPage} /></>}</>}
    {open && <Read r={open} onClose={() => setOpen(null)} />}</>;
}
function Read({ r, onClose }: { r: Report; onClose: () => void }) {
  const { date } = useMe();
  const { data, error } = useLoad<{ text: string }>(`/daily-report/${r.id}`);
  return <Dialog title={`Report of ${date(r.closing_date)}`} onClose={onClose}>{data ? <p dir="auto" className="break-words whitespace-pre-wrap">{data.text}</p> : <Loading error={error} />}</Dialog>;
}
function Who({ rule, reload }: { rule: { mode: 'off' | 'auto'; recipients: string[] }; reload: () => Promise<void> }) {
  const { t, can } = useMe();
  const [on, setOn] = useState(rule.mode === 'auto');
  const [list, setList] = useState(rule.recipients.length ? rule.recipients : ['']);
  const [saved, setSaved] = useState(false);
  const { run, busy, error, fields } = useAction();
  const off = !can('daily_report:edit');
  const change = (x: string[]) => { setList(x); setSaved(false); };
  return <Section title="Who gets it"><form className="max-w-xl space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('PUT', '/daily-report', { mode: on ? 'auto' : 'off', recipients: list.map((x) => x.trim()).filter(Boolean) }); await reload(); setSaved(true); }); }}>
    <Checkbox disabled={off} label="Send the report on WhatsApp when the day is closed" checked={on} onChange={(e) => { setOn(e.target.checked); setSaved(false); }} />
    {on && <div className="space-y-2">{list.map((x, i) => <div key={i} className="flex gap-2"><Input aria-label={`WhatsApp number ${i + 1}`} type="tel" dir="ltr" placeholder="+974 5555 5555" disabled={off} value={x} onChange={(e) => change(list.map((o, k) => (k === i ? e.target.value : o)))} />{!off && list.length > 1 && <Button variant="quiet" aria-label="Remove number" onClick={() => change(list.filter((_, k) => k !== i))}><Trash2 size={16} /></Button>}</div>)}{!off && list.length < 5 && <Button variant="quiet" onClick={() => change([...list, ''])}><Plus size={16} />Add number</Button>}</div>}
    <ErrorNote error={fields.recipients ?? error} />{!off && <div className="flex items-center gap-3"><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button>{saved && <span role="status" className="text-emerald-700">Saved</span>}</div>}</form></Section>;
}
