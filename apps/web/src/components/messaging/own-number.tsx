'use client';
import { useState, type ReactNode } from 'react';
import { api } from '@/lib/api';
import { useMe } from '../me';
import { Badge, Button, Checkbox, Confirm, cx, Dialog, ErrorNote, Field, Input, linkButton, Loading, Menu, Section, useAction, useLoad } from '../ui';
import { type Data, JOBS, Notice, Scan, State } from './whatsapp';
import Link from 'next/link';

interface Mine { ready: boolean; allowed: boolean; notice: boolean; suggested: string | null; private: { id: string; contact_name: string | null; contact_address: string }[];
  number: { id: string; phone: string; status: string; last_error: string | null; take_in: 'everyone' | 'known'; ai_on: boolean; make_enquiries: boolean } | null }
type Choices = Pick<NonNullable<Mine['number']>, 'take_in' | 'ai_on' | 'make_enquiries'>;
const BAD = ['restricted', 'banned'];

/** The company's own number, in the company's settings: add it, scan it, see that it works. */
export function CompanyWhatsApp() {
  const { t, can } = useMe();
  const { data, error, reload } = useLoad<Data>(can('whatsapp:view') ? '/whatsapp' : null);
  const [add, setAdd] = useState(false);
  const [scan, setScan] = useState<{ id: string; phone: string; label: string | null } | null>(null);
  const [notice, setNotice] = useState<typeof scan>(null);
  const { run, busy, error: failed } = useAction();
  if (!can('whatsapp:view')) return null;
  const edit = can('whatsapp:edit');
  const connect = (n: NonNullable<typeof scan>) => (data?.notice_ack_at ? setScan(n) : setNotice(n));
  return <Section title="WhatsApp" description="Connect the official number of the company. Quotations and invoices go out from it, and whoever writes to it comes into the Inbox and Enquiries." action={<Link className={linkButton} href="/whatsapp">All WhatsApp settings</Link>}>
    {!data ? <Loading error={error} /> : <div className="max-w-3xl space-y-5">
      {!data.ready && <NotReady />}
      {!data.numbers.length ? can('whatsapp:create') ? <Button variant="primary" onClick={() => setAdd(true)}>Connect the official number</Button> : <p className="text-muted">No number is connected yet.</p>
        : <ul className="divide-y divide-line rounded-md border border-line">{data.numbers.map((n, i) => <li key={n.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
          <div className="me-auto min-w-0"><p className="font-medium">{n.label ?? (i ? n.phone : 'Official number')} <State value={n.status} /></p><p dir="ltr" className="text-muted rtl:text-right">{n.phone}</p>{n.last_error && <p className="text-red-700">{n.last_error}</p>}</div>
          {edit && n.status !== 'connected' && !BAD.includes(n.status) && <Button variant="primary" disabled={!data.ready} onClick={() => connect(n)}>Scan the QR code</Button>}</li>)}</ul>}
      <div className="flex flex-wrap items-start gap-3"><div className="me-auto max-w-xl"><Checkbox disabled={!edit || busy} checked={data.own_numbers} onChange={(e) => { const on = e.target.checked; void run(async () => { await api('PUT', '/whatsapp/own-numbers', { on }); await reload(); }); }} label="Salespeople may connect their own numbers" hint="Each person does it under My account. Their chats with customers come into the Inbox too." /></div><p className="text-muted">{`${data.used} of ${data.limit} numbers used`}</p></div>
      {!!data.people.length && <p className="text-muted"><span>Own numbers</span>: <span dir="auto">{data.people.map((p) => p.name).join(', ')}</span></p>}
      <ErrorNote error={failed} /></div>}
    {add && <Official onClose={() => setAdd(false)} onDone={async (n) => { await reload(); setAdd(false); connect(n); }} />}
    {notice && <Notice onClose={() => setNotice(null)} onAgree={async () => { await api('POST', '/whatsapp/notice'); await reload(); setScan(notice); }} />}
    {scan && <Scan n={scan} path={`/whatsapp/${scan.id}`} look={async () => (await api<Data>('GET', '/whatsapp')).numbers.find((x) => x.id === scan.id)} onClose={() => { setScan(null); void reload(); }} />}
  </Section>;
}
function NotReady() { return <p className="rounded-md bg-amber-50 px-4 py-3 text-amber-900">The connection to n8n is not set up on this server yet, so a number cannot be scanned.</p>; }
function Official({ onClose, onDone }: { onClose: () => void; onDone: (n: { id: string; phone: string; label: string | null }) => Promise<void> }) {
  const { t } = useMe();
  const [phone, setPhone] = useState('');
  const { run, busy, error, fields } = useAction();
  return <Dialog title="Connect the official number" onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { const { id } = await api<{ id: string }>('POST', '/whatsapp', { phone, label: null, jobs: JOBS.map(([k]) => k) }); await onDone({ id, phone, label: null }); }); }}>
    <Field label="WhatsApp number" required hint="The number your customers know. Next, you scan a QR code with that phone." error={fields.phone}>{(p) => <Input {...p} type="tel" dir="ltr" required autoFocus placeholder="+974 5555 5555" value={phone} onChange={(e) => setPhone(e.target.value)} />}</Field>
    <ErrorNote error={error && !fields.phone ? error : null} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>Next</Button></div></form></Dialog>;
}

function Choose({ v, set, disabled }: { v: Partial<Choices>; set: (c: Partial<Choices>) => void; disabled?: boolean }) {
  const pick = (value: Choices['take_in'], label: string, hint: string): ReactNode => <label className={cx('flex items-start gap-2.5 rounded-md border px-3 py-2.5', v.take_in === value ? 'border-brand bg-brand-soft/40' : 'border-line')}><input type="radio" name="take_in" required disabled={disabled} className="mt-0.5 size-4 accent-brand" checked={v.take_in === value} onChange={() => set({ take_in: value })} /><span>{label}<span className="block text-xs text-muted">{hint}</span></span></label>;
  return <div className="space-y-4"><fieldset className="space-y-2"><legend className="mb-2 font-medium">How do you use this phone?</legend>
    {pick('everyone', 'Only for work', 'Everyone who writes comes into the Inbox, new people too.')}{pick('known', 'Also privately', 'Only chats with customers and suppliers in the lists come in. Nothing else is read or kept.')}</fieldset>
    {v.take_in !== 'known' && <Checkbox disabled={disabled} checked={!!v.make_enquiries} onChange={(e) => set({ make_enquiries: e.target.checked })} label="Make an enquiry when somebody new writes" hint="It is given to you." />}
    <Checkbox disabled={disabled} checked={!!v.ai_on} onChange={(e) => set({ ai_on: e.target.checked })} label="The AI may read these chats and prepare answers" hint="Its answers still wait for approval." /></div>;
}

/** A person's own number, on their own account page. */
export function MyWhatsApp() {
  const { t, can } = useMe();
  const on = can('inbox:send');
  const { data, error, reload } = useLoad<Mine>(on ? '/my-whatsapp' : null);
  const [add, setAdd] = useState(false);
  const [scan, setScan] = useState<{ phone: string } | null>(null);
  const [ask, setAsk] = useState<'disconnect' | 'delete' | 'checked' | null>(null);
  const { run, busy, error: failed } = useAction();
  if (!on || (data && !data.allowed && !data.number)) return null;
  const n = data?.number;
  const change = (c: Partial<Choices>) => void run(async () => { await api('PATCH', '/my-whatsapp', c); await reload(); });
  return <div id="whatsapp"><Section title="My WhatsApp" description="Connect your own work number. What you send from here then goes out from it, and your customers’ messages come into the Inbox.">
    {!data ? <Loading error={error} /> : <div className="max-w-xl space-y-5">
      {!data.ready && <NotReady />}
      {!data.allowed && <p className="rounded-md bg-amber-50 px-4 py-3 text-amber-900">Your company has switched off own numbers, so nothing comes in and nothing goes out.</p>}
      {data.allowed && !data.notice && <p className="rounded-md bg-amber-50 px-4 py-3 text-amber-900">Your manager has to accept the WhatsApp notice first, under WhatsApp in the company’s settings.</p>}
      {!n ? <Button variant="primary" disabled={!data.notice} onClick={() => setAdd(true)}>Connect my number</Button> : <>
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-line px-4 py-3"><div className="me-auto min-w-0"><p className="font-medium"><span dir="ltr">{n.phone}</span> <State value={n.status} /></p>{n.last_error && <p className="text-red-700">{n.last_error}</p>}</div>
          {BAD.includes(n.status) ? <Button variant="primary" onClick={() => setAsk('checked')}>I have checked it</Button> : n.status !== 'connected' && data.allowed && <Button variant="primary" disabled={!data.ready || !data.notice} onClick={() => setScan(n)}>Scan the QR code</Button>}
          <Menu label="More">{n.status === 'connected' ? <button onClick={() => setAsk('disconnect')}>Disconnect</button> : <button className="text-red-700" onClick={() => setAsk('delete')}>{t('Delete')}</button>}</Menu></div>
        <Choose v={n} set={change} disabled={busy} /></>}
      {!!data.private.length && <details><summary className="text-brand">{`Private people (${data.private.length})`}</summary><ul className="mt-2 divide-y divide-line border-y border-line">{data.private.map((p) => <li key={p.id} className="flex items-center gap-3 py-2"><span className="me-auto min-w-0 truncate"><span dir="auto">{p.contact_name}</span> <span dir="ltr" className="text-muted">+{p.contact_address}</span></span><Button busy={busy} onClick={() => run(async () => { await api('DELETE', `/my-whatsapp/private/${p.id}`); await reload(); })}>Take in again</Button></li>)}</ul></details>}
      <ErrorNote error={failed} /></div>}
    {add && data && <Join phone={data.suggested ?? ''} onClose={() => setAdd(false)} onDone={async (phone) => { await reload(); setAdd(false); if (data.ready) setScan({ phone }); }} />}
    {scan && <Scan n={{ phone: scan.phone, label: null }} path="/my-whatsapp" look={async () => (await api<Mine>('GET', '/my-whatsapp')).number} onClose={() => { setScan(null); void reload(); }} />}
    {ask && <Confirm t={t} danger={ask !== 'checked'} title={{ disconnect: 'Disconnect your number?', delete: 'Delete your number?', checked: 'Is the number in order again?' }[ask]} action={{ disconnect: 'Disconnect', delete: t('Delete'), checked: 'Yes, it is' }[ask]} onClose={() => setAsk(null)} onConfirm={async () => { await (ask === 'delete' ? api('DELETE', '/my-whatsapp') : api('POST', `/my-whatsapp/${ask}`)); await reload(); }}>
      {{ disconnect: 'Messages from your chats wait until it is connected again.', delete: 'The chats with customers stay in the Inbox.', checked: 'Open WhatsApp on the phone first and look for a warning. Then connect the number again.' }[ask]}</Confirm>}
  </Section></div>;
}
function Join({ phone: first, onClose, onDone }: { phone: string; onClose: () => void; onDone: (phone: string) => Promise<void> }) {
  const { t } = useMe();
  const [phone, setPhone] = useState(first);
  const [v, set] = useState<Partial<Choices>>({ ai_on: false, make_enquiries: true });
  const [agreed, setAgreed] = useState(false);
  const { run, busy, error, fields } = useAction();
  return <Dialog title="Connect my number" onClose={onClose}><form className="space-y-5" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('POST', '/my-whatsapp', { ...v, phone, agreed }); await onDone(phone); }); }}>
    <Field label="WhatsApp number" required error={fields.phone}>{(p) => <Input {...p} type="tel" dir="ltr" required placeholder="+974 5555 5555" value={phone} onChange={(e) => setPhone(e.target.value)} />}</Field>
    <Choose v={v} set={(c) => set({ ...v, ...c })} />
    <div className="rounded-md bg-side px-4 py-3"><ul className="list-disc space-y-1 ps-4 text-muted"><li>Your managers can read and answer the chats that come in.</li><li>A chat that is private can be taken out at any time: open it, then More, then Private chat.</li><li>It works like WhatsApp Web. WhatsApp can block a number that sends unwanted messages.</li></ul><div className="mt-3"><Checkbox required checked={agreed} onChange={(e) => setAgreed(e.target.checked)} label="I have read this and agree" /></div></div>
    <ErrorNote error={error && !fields.phone ? error : null} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>Next</Button></div></form></Dialog>;
}

/** On the WhatsApp page: whose own numbers are connected. They can be stopped here, but not read or scanned. */
export function PeoplesNumbers({ d, reload }: { d: Data; reload: () => Promise<void> }) {
  const { t, can } = useMe();
  const [ask, setAsk] = useState<{ p: Data['people'][number]; what: 'disconnect' | 'delete' } | null>(null);
  return <Section title="Salespeople’s own numbers" description={d.own_numbers ? 'Each person connects their number under My account.' : 'Switched off in the company’s settings.'}>
    {!d.people.length ? <p className="text-muted">Nobody has connected a number yet.</p> : <ul className="divide-y divide-line rounded-md border border-line">{d.people.map((p) => <li key={p.id} className="flex flex-wrap items-center gap-3 px-4 py-3"><div className="me-auto min-w-0"><p className="font-medium"><span dir="auto">{p.name}</span> <State value={p.status} />{!p.works_here && <> <Badge tone="amber">Blocked user</Badge></>}</p><p className="text-muted"><span dir="ltr">{p.phone}</span> · {`${p.sent_today} sent in the last 24 hours`}</p>{p.last_error && <p className="text-red-700">{p.last_error}</p>}</div>
      {can('whatsapp:edit') && p.status === 'connected' ? <Button onClick={() => setAsk({ p, what: 'disconnect' })}>Disconnect</Button> : can('whatsapp:delete') && p.status !== 'connected' && <Button onClick={() => setAsk({ p, what: 'delete' })}>{t('Delete')}</Button>}</li>)}</ul>}
    {ask && <Confirm t={t} danger title={ask.what === 'disconnect' ? `Disconnect ${ask.p.phone}?` : `Delete ${ask.p.phone}?`} action={ask.what === 'disconnect' ? 'Disconnect' : t('Delete')} onClose={() => setAsk(null)} onConfirm={async () => { await (ask.what === 'delete' ? api('DELETE', `/whatsapp/${ask.p.id}`) : api('POST', `/whatsapp/${ask.p.id}/disconnect`)); await reload(); }}>{ask.what === 'disconnect' ? 'Only its person can connect it again.' : 'The chats with customers stay in the Inbox.'}</Confirm>}
  </Section>;
}
