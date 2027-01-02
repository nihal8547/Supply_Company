'use client';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { useMe } from '../me';
import { Badge, Button, Checkbox, Confirm, Dialog, Empty, ErrorNote, Field, Input, Loading, Menu, PageHeader, Pager, Section, Select, Spinner, Table, Tabs, Td, Textarea, useAction, useDebounced, useLoad, words } from '../ui';
import { Agreed } from './log';
import { PeoplesNumbers } from './own-number';

interface Num { id: string; phone: string; label: string | null; status: string; last_error: string | null; daily_limit: number; backup_number_id: string | null; jobs: string[]; sent_today: number; last_seen_at: string | null; events: { id: string; kind: string; detail: string | null; created_at: string }[] }
interface Rules { start_hour: number; end_hour: number; max_quotation_followups: number; max_reminders_per_week: number; email_backup: boolean; automation_paused_at: string | null; pause_reason: string | null }
export interface Data { ready: boolean; notice_ack_at: string | null; limit: number; used: number; own_numbers: boolean; numbers: Num[]; people: { id: string; user_id: string; name: string; works_here: boolean; phone: string; status: string; last_error: string | null; sent_today: number }[]; rules: Rules }
export const JOBS: [string, string][] = [['sales', 'Quotations and orders'], ['accounts', 'Invoices, receipts and reminders'], ['purchase', 'Purchase orders to suppliers'], ['van', 'Van sales']];
const STATE: Record<string, [string, 'green' | 'gray' | 'red' | 'amber']> = { connected: ['Connected', 'green'], connecting: ['Waiting for the scan', 'amber'], disconnected: ['Not connected', 'gray'], restricted: ['Restricted by WhatsApp', 'red'], banned: ['Blocked by WhatsApp', 'red'] };

export function State({ value }: { value: string }) { const [name, tone] = STATE[value] ?? [words(value), 'gray']; return <Badge tone={tone}>{name}</Badge>; }

export function WhatsAppPage() {
  const { t, can } = useMe();
  const { data, error, reload } = useLoad<Data>('/whatsapp');
  const [tab, setTab] = useState<'numbers' | 'rules' | 'texts' | 'people'>('numbers');
  const [form, setForm] = useState<Num | 'new' | null>(null);
  const edit = can('whatsapp:edit');
  const { run, busy, error: failed } = useAction();
  return <>
    <PageHeader title={t('WhatsApp')}>{tab === 'numbers' && can('whatsapp:create') && data && <Button variant="primary" disabled={data.used >= data.limit} onClick={() => setForm('new')}>Add number</Button>}</PageHeader>
    <Tabs value={tab} onChange={setTab} tabs={[['numbers', 'Numbers'], ['rules', 'Sending rules'], ['texts', 'Texts'], ['people', 'Who agreed']]} />
    {failed && <div className="p-5 pb-0"><ErrorNote error={failed} /></div>}
    {data?.rules.automation_paused_at && <div className="mx-5 mt-5 flex flex-wrap items-center gap-3 rounded-md bg-red-50 px-4 py-3 text-red-800"><p className="me-auto"><b>Automatic messages are paused.</b> {data.rules.pause_reason}. Replies in the Inbox still work.</p>{edit && <Button busy={busy} onClick={() => run(async () => { await api('POST', '/whatsapp/resume'); await reload(); })}>Start again</Button>}</div>}
    {!data ? <Loading error={error} /> : tab === 'numbers' ? <><Numbers d={data} reload={reload} onEdit={setForm} /><PeoplesNumbers d={data} reload={reload} /></>
      : tab === 'rules' ? <SendingRules d={data} reload={reload} /> : tab === 'texts' ? <Texts /> : <People />}
    {form && data && <NumberForm n={form === 'new' ? null : form} all={data.numbers} onClose={() => setForm(null)} onDone={reload} />}
  </>;
}

function Numbers({ d, reload, onEdit }: { d: Data; reload: () => Promise<void>; onEdit: (n: Num) => void }) {
  const { t, can, date } = useMe();
  const edit = can('whatsapp:edit');
  const [scan, setScan] = useState<Num | null>(null);
  const [ask, setAsk] = useState<{ n: Num; what: 'disconnect' | 'delete' | 'restricted' | 'checked' } | null>(null);
  const [notice, setNotice] = useState<Num | null>(null);
  if (!d.numbers.length) return <Empty title="No WhatsApp number yet">Add the number your customers know, then scan a QR code with that phone. Quotations and invoices go out from it, and answers come into the Inbox.</Empty>;
  return <>
    {!d.ready && <p className="mx-5 mt-5 rounded-md bg-amber-50 px-4 py-3 text-amber-900">The connection to n8n is not set up on this server yet, so nothing can be sent. Messages wait in the queue until it is.</p>}
    <ul className="divide-y divide-line border-b border-line">{d.numbers.map((n) => { const bad = ['restricted', 'banned'].includes(n.status); return (
      <li key={n.id} className="flex flex-wrap items-start gap-x-6 gap-y-3 px-5 py-5">
        <div className="min-w-56 flex-1"><p className="text-base font-semibold">{n.label ?? n.phone} <State value={n.status} /></p>{n.label && <p dir="ltr" className="text-muted rtl:text-right">{n.phone}</p>}
          <p className="mt-1 text-muted">{n.jobs.length ? n.jobs.map((j) => JOBS.find(([k]) => k === j)?.[1]).join(', ') : 'Not used for automatic messages'}</p>
          <p className="text-muted">{n.sent_today} sent in the last 24 hours, at most {n.daily_limit} new people a day{n.backup_number_id && `. Backup: ${d.numbers.find((x) => x.id === n.backup_number_id)?.label ?? 'another number'}`}</p>
          {n.last_error && <p className="mt-1 text-red-700">{n.last_error}</p>}
          {!!n.events.length && <details className="mt-1 text-muted"><summary className="text-brand">What happened lately</summary><ul className="mt-1">{n.events.map((e) => <li key={e.id}>{date(e.created_at, true)}: {words(e.kind)}</li>)}</ul></details>}</div>
        {edit && <div className="flex gap-2">
          {bad ? <Button variant="primary" onClick={() => setAsk({ n, what: 'checked' })}>I have checked it</Button> : n.status !== 'connected' && <Button variant="primary" disabled={!d.ready} onClick={() => (d.notice_ack_at ? setScan(n) : setNotice(n))}>Connect</Button>}
          <Menu label="More"><button onClick={() => onEdit(n)}>{t('Edit')}</button>{n.status === 'connected' && <button onClick={() => setAsk({ n, what: 'disconnect' })}>Disconnect</button>}{!bad && <button onClick={() => setAsk({ n, what: 'restricted' })}>WhatsApp sent a warning</button>}{can('whatsapp:delete') && n.status !== 'connected' && <button className="text-red-700" onClick={() => setAsk({ n, what: 'delete' })}>{t('Delete')}</button>}</Menu></div>}
      </li>); })}</ul>
    {notice && <Notice onClose={() => setNotice(null)} onAgree={async () => { await api('POST', '/whatsapp/notice'); await reload(); setScan(notice); }} />}
    {scan && <Scan n={scan} path={`/whatsapp/${scan.id}`} look={async () => (await api<Data>('GET', '/whatsapp')).numbers.find((x) => x.id === scan.id)} onClose={() => { setScan(null); void reload(); }} />}
    {ask && <Confirm t={t} danger={ask.what !== 'checked'} title={{ disconnect: `Disconnect ${ask.n.label ?? ask.n.phone}?`, delete: `Delete ${ask.n.label ?? ask.n.phone}?`, restricted: 'Did WhatsApp send a warning?', checked: 'Is the number in order again?' }[ask.what]} action={{ disconnect: 'Disconnect', delete: t('Delete'), restricted: 'Stop automatic messages', checked: 'Yes, it is' }[ask.what]} onClose={() => setAsk(null)} onConfirm={async () => { await (ask.what === 'delete' ? api('DELETE', `/whatsapp/${ask.n.id}`) : api('POST', `/whatsapp/${ask.n.id}/${ask.what}`)); await reload(); }}>
      {{ disconnect: 'Messages wait until it is connected again.', delete: 'Its chats and messages stay in the Inbox and the Message Log.', restricted: 'All automatic messages stop, from every number, until you say that the number is in order.', checked: 'Open WhatsApp on the phone first and look for a warning. Then connect the number again and start the automatic messages.' }[ask.what]}</Confirm>}
  </>;
}
export function Notice({ onClose, onAgree }: { onClose: () => void; onAgree: () => Promise<void> }) {
  const { t } = useMe();
  const { run, busy, error } = useAction();
  return <Dialog title="Before you connect a number" onClose={onClose}><div className="space-y-3"><p>The connection uses Evolution API, which works like WhatsApp Web on a computer. It is not an official WhatsApp service.</p><ul className="list-disc space-y-1.5 ps-5"><li>WhatsApp can restrict or block a number that sends unwanted messages.</li><li>That is why messages go only to people who wrote to you or agreed, within your hours, and slowly.</li><li>Use a business number, not somebody’s private one, and keep the phone switched on and online.</li></ul><ErrorNote error={error} /><div className="flex justify-end gap-2 pt-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button variant="primary" busy={busy} onClick={() => run(async () => { await onAgree(); onClose(); })}>I understand</Button></div></div></Dialog>;
}
/** WhatsApp changes the code about every 20 seconds, so a new one is asked for while the window is open. */
export function Scan({ n, path, look, onClose }: { n: { phone: string; label: string | null }; path: string; look: () => Promise<{ status: string; last_error: string | null } | null | undefined>; onClose: () => void }) {
  const see = useRef(look);
  useEffect(() => { see.current = look; });
  const [s, set] = useState<{ status: string; qr: string | null } | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [late, setLate] = useState(false);
  const done = s?.status === 'connected';
  useEffect(() => {
    if (done || late) return;
    let gone = false; let timer: ReturnType<typeof setTimeout>; const until = Date.now() + 3 * 60_000; let last = 0;
    const ask = async () => {
      try {
        if (Date.now() - last > 18_000) { last = Date.now(); const r = await api<{ status: string; qr: string | null }>('POST', `${path}/connect`); if (!gone) { set(r); setError(null); } }
        else { const now = await see.current(); if (!gone && now?.status === 'connected') set({ status: 'connected', qr: null }); else if (!gone && now?.last_error) setError(new Error(now.last_error)); }
      } catch (e) { if (!gone) setError(e as Error); }
      if (!gone) { if (Date.now() > until) setLate(true); else timer = setTimeout(ask, 3_000); }
    };
    void ask();
    return () => { gone = true; clearTimeout(timer); };
  }, [path, done, late]);
  return <Dialog title={`Connect ${n.label ?? n.phone}`} onClose={onClose}>
    {done ? <div className="py-8 text-center"><p className="text-lg font-semibold text-emerald-700">Connected</p><p className="mt-1 text-muted">Messages can go out now.</p><Button variant="primary" className="mt-5" onClick={onClose}>Done</Button></div> : <div className="flex flex-wrap items-center justify-center gap-6">
      <div className="grid size-64 place-items-center rounded-lg border border-line bg-white p-2">{late ? <Button onClick={() => { setLate(false); set(null); }}>Show a new code</Button> : s?.qr ? <img src={s.qr} alt="QR code to scan with WhatsApp" className="size-full object-contain" /> : <Spinner />}</div>
      <ol className="max-w-52 list-decimal space-y-2 ps-5"><li>Open WhatsApp on the phone with <b dir="ltr">{n.phone}</b></li><li>Open Settings, then Linked devices</li><li>Tap Link a device and scan this code</li></ol></div>}
    {!done && error && <div className="mt-4"><ErrorNote error={error} /></div>}
  </Dialog>;
}
function NumberForm({ n, all, onClose, onDone }: { n: Num | null; all: Num[]; onClose: () => void; onDone: () => Promise<void> }) {
  const { t } = useMe();
  const [v, set] = useState({ phone: n?.phone ?? '', label: n?.label ?? '', jobs: n?.jobs ?? (all.length ? [] : JOBS.map(([k]) => k)), backup_number_id: n?.backup_number_id ?? '', daily_limit: String(n?.daily_limit ?? 100) });
  const { run, busy, error, fields } = useAction();
  const others = all.filter((x) => x.id !== n?.id);
  return <Dialog title={n ? `Edit ${n.label ?? n.phone}` : 'Add a WhatsApp number'} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { const body = { ...v, backup_number_id: v.backup_number_id || null, daily_limit: Number(v.daily_limit) }; await (n ? api('PATCH', `/whatsapp/${n.id}`, body) : api('POST', '/whatsapp', body)); await onDone(); onClose(); }); }}>
    <Field label="WhatsApp number" required error={fields.phone}>{(p) => <Input {...p} type="tel" dir="ltr" required placeholder="+974 5555 5555" value={v.phone} onChange={(e) => set({ ...v, phone: e.target.value })} />}</Field>
    <Field label={t('Name')} hint="How you call it here, such as Sales.">{(p) => <Input {...p} maxLength={60} value={v.label} onChange={(e) => set({ ...v, label: e.target.value })} />}</Field>
    <fieldset className="space-y-2"><legend className="mb-2">Used for</legend>{JOBS.map(([k, l]) => { const taken = others.find((x) => x.jobs.includes(k)); return <Checkbox key={k} label={l} hint={taken && !v.jobs.includes(k) ? `Now sent from ${taken.label ?? taken.phone}` : undefined} checked={v.jobs.includes(k)} onChange={(e) => set({ ...v, jobs: e.target.checked ? [...v.jobs, k] : v.jobs.filter((x) => x !== k) })} />; })}</fieldset>
    {!!others.length && <Field label="Backup number" hint="Used only while this one is not connected.">{(p) => <Select {...p} value={v.backup_number_id} onChange={(e) => set({ ...v, backup_number_id: e.target.value })}><option value="">None</option>{others.map((x) => <option key={x.id} value={x.id}>{x.label ?? x.phone}</option>)}</Select>}</Field>}
    <Field label="New people a day, at most" error={fields.daily_limit} hint="Fewer is safer, above all for a new number. 100 is the most.">{(p) => <Input {...p} type="number" min={0} max={100} required value={v.daily_limit} onChange={(e) => set({ ...v, daily_limit: e.target.value })} />}</Field>
    <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>;
}
function SendingRules({ d, reload }: { d: Data; reload: () => Promise<void> }) {
  const { t, can } = useMe();
  const r = d.rules;
  const [v, set] = useState({ start_hour: r.start_hour, end_hour: r.end_hour, max_quotation_followups: r.max_quotation_followups, max_reminders_per_week: r.max_reminders_per_week, email_backup: r.email_backup });
  const [saved, setSaved] = useState(false);
  const { run, busy, error, fields } = useAction();
  const off = !can('whatsapp:edit');
  const change = (x: Partial<typeof v>) => { set({ ...v, ...x }); setSaved(false); };
  const hours = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i).map((h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>);
  const pick = (k: 'max_quotation_followups' | 'max_reminders_per_week', label: string, most: number) => <Field label={label}>{(p) => <Select {...p} disabled={off} value={v[k]} onChange={(e) => change({ [k]: Number(e.target.value) })}>{Array.from({ length: most + 1 }, (_, i) => <option key={i} value={i}>{i}</option>)}</Select>}</Field>;
  return <form className="form-rows max-w-3xl space-y-5 p-5" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('PUT', '/whatsapp/rules', v); await reload(); setSaved(true); }); }}>
    <p className="text-muted">These rules protect your numbers. They count for every automatic message; a reply in the Inbox is sent at once.</p>
    <Field label="Send from">{(p) => <Select {...p} disabled={off} value={v.start_hour} onChange={(e) => change({ start_hour: Number(e.target.value) })}>{hours(0, 23)}</Select>}</Field><Field label="Send until" error={fields.end_hour}>{(p) => <Select {...p} disabled={off} value={v.end_hour} onChange={(e) => change({ end_hour: Number(e.target.value) })}>{hours(1, 24)}</Select>}</Field>
    {pick('max_quotation_followups', 'Follow-ups for one quotation', 3)}{pick('max_reminders_per_week', 'Payment reminders in a week', 2)}
    <Checkbox disabled={off} label="Send by email when WhatsApp is not possible" hint="Only documents, and only to customers with an email address." checked={v.email_backup} onChange={(e) => change({ email_backup: e.target.checked })} />
    <ErrorNote error={error} />{!off && <div className="flex items-center gap-3"><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button>{saved && <span role="status" className="text-emerald-700">Saved</span>}{!r.automation_paused_at && <Button className="ms-auto" onClick={() => run(async () => { await api('POST', '/whatsapp/pause'); await reload(); })}>Pause automatic messages</Button>}</div>}
  </form>;
}
interface Text { key: string; marks: string[]; en: string; ar: string; changed: { en: boolean; ar: boolean } }
const MARKS: Record<string, string> = { customer: 'name', number: 'number', total: 'total', valid_until: 'valid until', company: 'your company', balance: 'balance', due_date: 'due date', list: 'list of invoices' };
function Texts() {
  const { can } = useMe();
  const { data, error, reload } = useLoad<Text[]>('/whatsapp/templates');
  const [edit, setEdit] = useState<{ x: Text; language: 'en' | 'ar' } | null>(null);
  if (!data) return <Loading error={error} />;
  return <>{data.map((x) => <Section key={x.key} title={words(x.key)}><div className="grid gap-5 lg:grid-cols-2">{(['en', 'ar'] as const).map((l) => <div key={l}><div className="mb-2 flex items-center gap-2"><b className="me-auto font-medium">{l === 'en' ? 'English' : 'Arabic'} {x.changed[l] && <Badge>Changed</Badge>}</b>{can('whatsapp:edit') && <Button variant="quiet" onClick={() => setEdit({ x, language: l })}>Edit</Button>}</div><p dir={l === 'ar' ? 'rtl' : 'ltr'} className="rounded-md border border-line bg-side px-4 py-3 break-words whitespace-pre-wrap">{x[l]}</p></div>)}</div></Section>)}
    {edit && <TextForm {...edit} onClose={() => setEdit(null)} onDone={reload} />}</>;
}
function TextForm({ x, language, onClose, onDone }: { x: Text; language: 'en' | 'ar'; onClose: () => void; onDone: () => Promise<void> }) {
  const { t } = useMe();
  const [body, setBody] = useState(x[language]);
  const { run, busy, error, fields } = useAction();
  return <Dialog title={`${words(x.key)}, ${language === 'en' ? 'English' : 'Arabic'}`} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('PUT', `/whatsapp/templates/${x.key}`, { language, body }); await onDone(); onClose(); }); }}>
    <Field label="Text" error={fields.body}>{(p) => <Textarea {...p} rows={10} required maxLength={3000} dir={language === 'ar' ? 'rtl' : 'ltr'} value={body} onChange={(e) => setBody(e.target.value)} />}</Field>
    <div><p className="mb-2 text-muted">Tap to add what is filled in by itself:</p><div className="flex flex-wrap gap-2">{x.marks.map((m) => <Button key={m} onClick={() => setBody(`${body}{{${m}}}`)}>{MARKS[m] ?? words(m)}</Button>)}</div></div>
    <ErrorNote error={error && !fields.body ? error : null} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>;
}
function People() {
  const { t, can, date } = useMe();
  const [kind, setKind] = useState<'agreed' | 'stopped'>('agreed');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [ask, setAsk] = useState(false);
  const { data, error, reload } = useLoad<{ total: number; rows: { id: string; address: string; name: string | null; note: string | null; kind: string; at: string }[] }>(`/whatsapp/people?kind=${kind}&page=${page}&q=${encodeURIComponent(useDebounced(q.trim()))}`);
  return <><div className="flex flex-wrap items-center gap-3 px-5 py-4"><Select aria-label="Show" className="w-60" value={kind} onChange={(e) => { setKind(e.target.value as typeof kind); setPage(1); }}><option value="agreed">Agreed to messages</option><option value="stopped">Asked for no messages</option></Select><Input aria-label="Search by number" type="search" placeholder="Search by number" className="w-56" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />{can('whatsapp:edit') && kind === 'agreed' && <Button className="ms-auto" onClick={() => setAsk(true)}>Someone agreed</Button>}</div>
    {!data ? <Loading error={error} /> : !data.rows.length ? <Empty title="Nobody yet">{kind === 'agreed' ? 'Everyone who writes to you is added by itself. Note here who agreed by phone or on paper.' : 'Whoever answers STOP gets no more messages.'}</Empty> : <><Table head={['Number', 'Name', 'How', 'Since']}>{data.rows.map((r) => <tr key={r.id}><Td><span dir="ltr">+{r.address}</span></Td><Td>{r.name}</Td><Td>{r.note}</Td><Td>{date(r.at)}</Td></tr>)}</Table><Pager t={t} page={page} size={25} total={data.total} onPage={setPage} /></>}
    {ask && <Agreed name="" phone onClose={() => setAsk(false)} onSave={async (evidence, phone) => { await api('POST', '/whatsapp/people/agreed', { phone, evidence }); await reload(); }} />}</>;
}
