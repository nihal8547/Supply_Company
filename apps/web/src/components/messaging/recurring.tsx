'use client';
import { Pencil } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useMe } from '../me';
import { History, type Event } from '../paper';
import { Picker } from '../picker';
import { FormPage, Records } from '../records';
import { Button, Checkbox, Confirm, ErrorNote, Fact, Field, FormFoot, Input, linkButton, Loading, NextStep, RecordHeader, Select, Status, useAction, useDebounced, useLoad, words } from '../ui';

type Kind = 'invoice' | 'journal';
interface Row { id: string; title: string; name: string | null; template_id: string; template_number: string; party?: string; memo?: string; amount: string; period: string; every_n: number; starts_on: string; ends_on: string | null; next_run_on: string; last_run_on: string | null; is_active: boolean; auto_submit: boolean; last_error: string | null }
interface Full extends Row { last_document: { id: string; number: string; status: string } | null; history: Event[] }
const KINDS = {
  invoice: { module: 'recurring_invoices', path: '/recurring-invoices', title: 'Recurring Invoices', one: 'recurring invoice', docs: '/invoices', list: '/invoices?sort=-doc_date', empty: 'For rent, contracts and everything else that you invoice again and again. Start from an invoice that exists.', post: 'Post each invoice by itself', hint: 'Otherwise each one waits as a draft until someone posts it.' },
  journal: { module: 'recurring_journals', path: '/recurring-journals', title: 'Recurring Journals', one: 'recurring journal', docs: '/journals', list: '/journals?source=manual&status=posted&sort=-journal_date', empty: 'For depreciation, prepaid rent and other entries that come back. Start from a journal that exists.', post: 'Post each journal by itself', hint: 'Otherwise each one waits as a draft until someone posts it.' },
};
export const rhythm = (n: number, period: string) => (n === 1 ? `Every ${period}` : `Every ${n} ${period}s`);
const state = (r: Row) => <Status value={r.last_error ? 'overdue' : r.is_active ? 'active' : 'paused'}>{r.last_error ? 'Needs you' : r.is_active ? 'Active' : 'Paused'}</Status>;

export function RecurringPage({ kind }: { kind: Kind }) {
  const x = KINDS[kind];
  const { money, date } = useMe();
  return <Records<Row> module={x.module} path={x.path} title={x.title} one={x.one} name={(r) => r.title}
    columns={[{ head: 'Name', sort: 'name', cell: (r) => r.title }, { head: kind === 'invoice' ? 'Copies invoice' : 'Copies journal', cell: (r) => r.template_number }, { head: 'How often', cell: (r) => rhythm(r.every_n, r.period) }, { head: 'Next', sort: 'next_run_on', cell: (r) => r.is_active && date(r.next_run_on) }, { head: 'Last', sort: 'last_run_on', cell: (r) => r.last_run_on && date(r.last_run_on) }, { head: 'Status', sort: 'is_active', cell: state }, { head: 'Amount', end: true, cell: (r) => money(r.amount) }]}
    line={(r) => ({ title: r.title, end: money(r.amount), sub: `${rhythm(r.every_n, r.period)}${r.is_active ? ` · next ${date(r.next_run_on)}` : ''}`, subEnd: state(r) })}
    filter={{ name: 'status', options: [['active', 'Active'], ['paused', 'Paused'], ['problem', 'Problem with']] }}
    detail={(id, changed) => <Detail kind={kind} id={id} changed={changed} />} form={(id) => <Plan key={id} kind={kind} id={id} />} empty={x.empty} />;
}
function Detail({ kind, id, changed }: { kind: Kind; id: string; changed: () => void }) {
  const x = KINDS[kind];
  const { t, can, money, date } = useMe();
  const router = useRouter();
  const { data: d, error, reload } = useLoad<Full>(`${x.path}/${id}`);
  const { run, busy, error: failed } = useAction();
  const [remove, setRemove] = useState(false);
  if (!d) return <Loading error={error} />;
  const edit = can(`${x.module}:edit`);
  const pause = (active: boolean) => run(async () => { await api('POST', `${x.path}/${id}/pause`, { active }); await reload(); changed(); });
  return <>
    <RecordHeader title={d.title} sub={words(x.one)} onClose={() => router.push(x.path)}>{edit && <Link href={`${x.path}/${id}/edit`} className={linkButton}><Pencil size={14} />{t('Edit')}</Link>}{edit && d.is_active && <Button busy={busy} onClick={() => pause(false)}>Pause</Button>}{can(`${x.module}:delete`) && <Button variant="danger" onClick={() => setRemove(true)}>{t('Delete')}</Button>}</RecordHeader>
    {failed && <div className="p-5 pb-0"><ErrorNote error={failed} /></div>}
    {d.last_error ? <NextStep action={edit && <Button variant="primary" busy={busy} onClick={() => pause(true)}>Start again</Button>}>The last one could not be made: {d.last_error}</NextStep> : !d.is_active && <NextStep action={edit && <Button variant="primary" busy={busy} onClick={() => pause(true)}>Start again</Button>}>It is paused, so nothing is made.</NextStep>}
    <dl className="grid gap-x-8 gap-y-5 border-b border-line px-5 py-6 sm:grid-cols-2 xl:grid-cols-4">
      <Fact label={t('Status')}>{state(d)}</Fact><Fact label={kind === 'invoice' ? 'Copies invoice' : 'Copies journal'}><Link className="text-brand hover:underline" href={`${x.docs}/${d.template_id}`}>{d.template_number}</Link></Fact><Fact label={kind === 'invoice' ? 'Customer' : 'What'}>{d.party ?? d.memo}</Fact><Fact label="Amount">{money(d.amount, true)}</Fact>
      <Fact label="How often">{rhythm(d.every_n, d.period)}</Fact><Fact label="Next">{d.is_active && date(d.next_run_on)}</Fact><Fact label="Starts">{date(d.starts_on)}</Fact><Fact label="Ends">{d.ends_on ? date(d.ends_on) : 'Never'}</Fact>
      <Fact label="Last one made">{d.last_document && <><Link className="text-brand hover:underline" href={`${x.docs}/${d.last_document.id}`}>{d.last_document.number}</Link> <Status value={d.last_document.status} /></>}</Fact><Fact label="Each one">{d.auto_submit ? 'Is posted by itself' : 'Waits as a draft'}</Fact></dl>
    <div className="pb-10"><History events={d.history} /></div>
    {remove && <Confirm t={t} danger title={`Delete ${d.title}?`} action={t('Delete')} onClose={() => setRemove(false)} onConfirm={async () => { await api('DELETE', `${x.path}/${id}`); changed(); router.push(x.path); }}>What it already made stays. Nothing new is made.</Confirm>}
  </>;
}
function Plan({ kind, id }: { kind: Kind; id: string | null }) {
  const x = KINDS[kind];
  const from = useSearchParams().get(kind);
  const old = useLoad<Full>(id ? `${x.path}/${id}` : null);
  const source = useLoad<{ id: string; number: string }>(!id && from ? `${x.docs}/${from}` : null);
  if ((id && !old.data) || (!id && from && !source.data)) return <Loading error={old.error ?? source.error} />;
  return <Editor kind={kind} d={old.data} source={old.data ? { id: old.data.template_id, name: old.data.template_number } : source.data ? { id: source.data.id, name: source.data.number } : null} />;
}
interface Doc { id: string; number: string; party?: { name: string } | string | null; customer?: string; memo?: string; total?: string; amount?: string }
interface Choice { id: string; name: string; about: string }
function Editor({ kind, d, source }: { kind: Kind; d: Full | null; source: { id: string; name: string } | null }) {
  const x = KINDS[kind];
  const { t, today, date, money } = useMe();
  const router = useRouter();
  const [doc, setDoc] = useState<{ id: string; name: string } | null>(source);
  const [v, set] = useState({ name: d?.name ?? '', period: d?.period ?? 'month', every_n: String(d?.every_n ?? 1), starts_on: d?.starts_on.slice(0, 10) ?? today, ends_on: d?.ends_on?.slice(0, 10) ?? '', auto_submit: d?.auto_submit ?? false });
  const { run, busy, error, fields } = useAction();
  const n = Number(v.every_n);
  const ask = useDebounced(n >= 1 && n <= 60 && v.starts_on ? `${x.path}/dates?period=${v.period}&every_n=${n}&starts_on=${v.starts_on}${!d && doc ? `&template_id=${doc.id}` : ''}` : null);
  const dates = useLoad<string[]>(ask);
  return <FormPage title={d ? `Edit ${d.title}` : `New ${x.one}`} back={d ? `${x.path}/${d.id}` : x.path}><form className="form-body space-y-5" onSubmit={(e) => { e.preventDefault(); void run(async () => {
    const r = await api<{ id: string }>(d ? 'PATCH' : 'POST', d ? `${x.path}/${d.id}` : x.path, { ...v, template_id: doc?.id ?? '', every_n: n, ends_on: v.ends_on || null, is_active: d?.is_active ?? true });
    router.push(`${x.path}/${r.id}`);
  }); }}>
    <Field label={kind === 'invoice' ? 'Invoice to repeat' : 'Journal to repeat'} required error={fields.template_id} hint="Customer, items and amounts are copied from it.">{(p) => <Picker<Choice> {...p} path={x.list} value={doc} read={(r: Doc) => ({ id: r.id, name: r.number, about: [typeof r.party === 'string' ? r.party : r.party?.name, r.customer, r.memo, money(r.total ?? r.amount, true)].filter(Boolean).join(' · ') })} detail={(r) => r.about} onChange={setDoc} />}</Field>
    <Field label={t('Name')} hint="How you call it, such as Monthly rent.">{(p) => <Input {...p} maxLength={120} value={v.name} onChange={(e) => set({ ...v, name: e.target.value })} />}</Field>
    <Field label="Repeat every" error={fields.every_n}>{(p) => <div className="flex gap-2"><Input {...p} type="number" min={1} max={60} required className="w-20" value={v.every_n} onChange={(e) => set({ ...v, every_n: e.target.value })} /><Select aria-label="Period" className="w-36" value={v.period} onChange={(e) => set({ ...v, period: e.target.value })}>{['day', 'week', 'month', 'year'].map((k) => <option key={k} value={k}>{n === 1 ? k : `${k}s`}</option>)}</Select></div>}</Field>
    <Field label="Starts on" required error={fields.starts_on}>{(p) => <Input {...p} type="date" required value={v.starts_on} onChange={(e) => set({ ...v, starts_on: e.target.value })} />}</Field>
    <Field label="Ends on" error={fields.ends_on} hint="Leave empty to go on until you stop it.">{(p) => <Input {...p} type="date" value={v.ends_on} onChange={(e) => set({ ...v, ends_on: e.target.value })} />}</Field>
    {dates.data && <p className="text-muted">Next: {dates.data.filter((x) => !v.ends_on || x.slice(0, 10) <= v.ends_on).map((x) => date(x)).join(', ') || 'nothing with these dates'}</p>}
    <Checkbox label={x.post} hint={x.hint} checked={v.auto_submit} onChange={(e) => set({ ...v, auto_submit: e.target.checked })} />
    <ErrorNote error={error} /><FormFoot><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button><Button onClick={() => router.back()}>{t('Cancel')}</Button></FormFoot>
  </form></FormPage>;
}
