'use client';
import { ArrowLeft, Check, CheckCheck, Download, FileText, Info, Mic, SendHorizontal, Sparkles, UserRound, X } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { Decide } from '../ai/agents';
import { useList } from '../filters';
import { useMe } from '../me';
import { Picker } from '../picker';
import { Button, Confirm, cx, Dialog, Empty, ErrorNote, Fact, Field, Input, linkButton, Loading, Menu, Pager, Select, Status, Textarea, useAction, useEvery, useLoad } from '../ui';
import { address, Agreed } from './log';
import { ClaimDialog, MessageStatus } from './send';

interface Chat { id: string; name: string | null; contact_address: string; via: string; last_body: string | null; last_direction: string | null; last_message_at: string; unread_count: number; assignee: string | null; /** Whose own number it came in on. */ number_of: string | null }
interface Message { id: string; direction: 'in' | 'out'; kind: string; subject: string | null; body: string | null; status: string | null; file_name: string | null; mime_type: string | null; author_name: string | null; sent_at: string; claim: { id: string; status: string } | null; document: { module: string; id: string; number: string } | null }
interface Doc { id: string; number: string; status: string; total: string; amount_paid?: string }
interface Full extends Chat { is_mine: boolean; enquiry: { id: string; number: string; status: string } | null; customer_id: string | null; supplier_id: string | null; assigned_to: string | null; is_archived: boolean; customer: { id: string; name: string; phone: string | null } | null; supplier: { id: string; name: string } | null; stopped: boolean; agreed: boolean; balance: string | null; documents: Record<'quotations' | 'sales_orders' | 'invoices', Doc[]> | null; more: boolean; messages: Message[]; waiting: { id: string; body: string; status: string; reason: string | null; purpose: string; created_at: string }[]; suggestions: { id: string; name: string | null; title: string | null; details: string[] }[] }
const SHOW: [string, string][] = [['', 'All chats'], ['unread', 'Unread'], ['mine', 'Mine'], ['unassigned', 'Nobody’s'], ['company', 'Official number'], ['people', 'Salespeople’s numbers'], ['archived', 'Put away']];
const nameOf = (c: { name: string | null; via: string; contact_address: string }) => c.name ?? address(c.via, c.contact_address);

export function InboxPage() {
  const { t, date, clock } = useMe();
  const open = (useParams().slug as string[] | undefined)?.[0];
  const list = useList(['show'], () => {});
  const { data, error, reload } = useLoad<{ total: number; unread: number; rows: Chat[] }>(`/inbox?${list.args}`);
  useEvery(10_000, reload);
  const show = list.value('show');
  const when = (d: string) => (date(d) === date(new Date()) ? clock(d) : date(d));
  return <div className="flex h-full">
    <aside aria-label="Chats" className={cx('w-full shrink-0 flex-col border-e border-line lg:flex lg:w-76', open ? 'hidden' : 'flex')}>
      <div className="flex h-15 shrink-0 items-center gap-2 border-b border-line px-4"><Menu bare label={<h1 className="text-[15px] font-semibold">{SHOW.find(([k]) => k === show)?.[1]}{!show && !!data?.unread && <span className="ms-2 rounded-full bg-brand px-2 py-0.5 text-xs text-white">{data.unread}</span>}</h1>}>{SHOW.map(([k, l]) => <button key={k} onClick={() => list.go({ show: k })}>{l}</button>)}</Menu></div>
      {!data ? <Loading error={error} /> : !data.rows.length ? <Empty title={list.q || show ? 'Nothing found' : 'No chats yet'}>{!list.q && !show && 'Messages that customers send to your WhatsApp number or by email come in here.'}</Empty> : <ul className="flex-1 divide-y divide-line overflow-y-auto">{data.rows.map((c) => <li key={c.id}><Link href={`/inbox/${c.id}${list.kept}`} aria-current={c.id === open || undefined} className={cx('block px-4 py-3', c.id === open ? 'bg-line/60' : 'hover:bg-side')}>
        <span className="flex justify-between gap-3"><span dir="auto" className={cx('truncate', c.unread_count ? 'font-semibold' : 'font-medium')}>{nameOf(c)}</span><span className={cx('shrink-0 text-xs', c.unread_count ? 'text-brand' : 'text-muted')}>{when(c.last_message_at)}</span></span>
        <span className="mt-0.5 flex items-center justify-between gap-3 text-[13px] text-muted"><span dir="auto" className="truncate">{c.last_direction === 'out' && 'You: '}{c.last_body}</span>{!!c.unread_count && <span className="shrink-0 rounded-full bg-brand px-1.5 text-xs font-medium text-white"><span className="sr-only">Unread: </span>{c.unread_count}</span>}</span>{c.number_of && <span dir="auto" className="mt-0.5 block truncate text-xs text-muted">{c.number_of}</span>}</Link></li>)}</ul>}
      {data && <Pager t={t} page={list.page} size={25} total={data.total} onPage={(n) => list.go({ page: n > 1 ? String(n) : '' })} />}
    </aside>
    <div className={cx('min-w-0 flex-1', !open && 'max-lg:hidden')}>{open ? <ChatView key={open} id={open} back={`/inbox${list.kept}`} changed={reload} /> : <Empty title="Choose a chat" />}</div>
  </div>;
}

function ChatView({ id, back, changed }: { id: string; back: string; changed: () => Promise<void> }) {
  const { t, can, date, clock } = useMe();
  const router = useRouter();
  const { data: c, error, reload } = useLoad<Full>(`/inbox/${id}`);
  const [older, setOlder] = useState<{ list: Message[]; more: boolean } | null>(null);
  const [info, setInfo] = useState(false);
  const [ask, setAsk] = useState<'enquiry' | 'agreed' | 'private' | { claim: Message } | null>(null);
  const { run, busy, error: failed } = useAction();
  const box = useRef<HTMLDivElement>(null);
  const read = useCallback(async () => { await api('POST', `/inbox/${id}/read`).catch(() => {}); dispatchEvent(new Event('notices')); await changed(); }, [id, changed]);
  useEvery(5_000, reload);
  const unread = !!c?.unread_count;
  useEffect(() => { if (unread && !document.hidden) void read(); }, [unread, read]);
  // A message that was the newest a moment ago can fall out of the last fifty while someone looks at older ones.
  const all = c ? [...new Map([...(older?.list ?? []), ...c.messages].map((m) => [m.id, m])).values()] : [];
  // Stays at the newest message while messages come in and pictures load, unless someone scrolled up.
  const low = useRef(true);
  const ready = !!c;
  useLayoutEffect(() => {
    const [outer, inner] = [box.current, box.current?.firstElementChild];
    if (!ready || !outer || !inner) return;
    const watch = new ResizeObserver(() => { if (low.current) outer.scrollTop = outer.scrollHeight; });
    watch.observe(inner);
    return () => watch.disconnect();
  }, [ready]);
  if (!c) return <Loading error={error} />;
  const send = can('inbox:send');
  const refresh = async () => { await reload(); await changed(); };
  const change = (body: object) => run(async () => { await api('PATCH', `/inbox/${id}`, body); await refresh(); });
  const earlier = () => run(async () => { const r = await api<Full>('GET', `/inbox/${id}?before=${encodeURIComponent(all[0]!.sent_at)}`); const top = box.current; const was = top?.scrollHeight ?? 0; setOlder({ list: [...r.messages, ...all], more: r.more }); requestAnimationFrame(() => { if (top) top.scrollTop += top.scrollHeight - was; }); });
  let day = '';
  return <div className="flex h-full">
    <section aria-label={`Chat with ${nameOf(c)}`} className="flex min-w-0 flex-1 flex-col">
      <header className="flex min-h-15 shrink-0 items-center gap-2 border-b border-line px-4 py-2"><Link href={back} aria-label="Back to the chats" className="p-1.5 text-muted lg:hidden"><ArrowLeft size={18} className="rtl:rotate-180" /></Link>
        <div className="me-auto min-w-0"><h2 dir="auto" className="truncate text-base font-semibold">{nameOf(c)}</h2><p className="truncate text-xs text-muted"><span dir="ltr">{address(c.via, c.contact_address)}</span>{c.assignee && ` · ${c.assignee}`}</p>{c.number_of && !c.is_mine && <p className="truncate text-xs text-muted">{`${c.number_of}’s number`}</p>}</div>
        {send && <Menu label="More"><button onClick={() => void change({ is_archived: !c.is_archived })}>{c.is_archived ? 'Bring back' : 'Put away'}</button><button onClick={() => void run(async () => { await api('PATCH', `/inbox/${id}`, { read: false }); await changed(); router.push(back); })}>Mark as unread</button>{can('enquiries:create') && <button onClick={() => setAsk('enquiry')}>Make an enquiry</button>}{c.is_mine && !c.customer_id && !c.supplier_id && <button className="text-red-700" onClick={() => setAsk('private')}>Private chat</button>}</Menu>}
        <Button aria-label="About this person" className="px-2 xl:hidden" onClick={() => setInfo(true)}><Info size={17} /></Button></header>
      <div ref={box} onScroll={(e) => { const x = e.currentTarget; low.current = x.scrollHeight - x.scrollTop - x.clientHeight < 80; }} className="flex-1 overflow-y-auto bg-side/60"><div className="space-y-2 px-4 py-4">
        {(older ? older.more : c.more) && <div className="text-center"><Button busy={busy} onClick={earlier}>Show earlier messages</Button></div>}
        {!all.length && !c.waiting.length && <p className="py-10 text-center text-muted">Nothing was written yet.</p>}
        {all.map((m) => { const d = date(m.sent_at); const head = d !== day; day = d; return <div key={m.id} className="space-y-2">{head && <p className="py-1 text-center text-xs text-muted">{d}</p>}<Bubble m={m} time={clock(m.sent_at)}>{m.direction === 'in' && c.customer && can('payments_received:create') && !m.claim && ['image', 'document'].includes(m.kind) && <button className="mt-1 text-xs font-medium text-brand hover:underline" onClick={() => setAsk({ claim: m })}>This is a payment proof</button>}</Bubble></div>; })}
        {c.waiting.map((w) => <div key={w.id} className="flex justify-end"><div className="max-w-[80%] rounded-lg border border-dashed border-control bg-white px-3 py-2"><p dir="auto" className="break-words whitespace-pre-wrap">{w.body}</p><p className="mt-1 text-end text-xs text-muted"><MessageStatus value={w.status} />{w.reason && ` ${w.reason}`}{can('message_log:view') && <> <Link className="text-brand hover:underline" href={`/message-log/${w.id}`}>Open</Link></>}</p></div></div>)}
        {c.suggestions.map((s) => <div key={s.id} className="flex justify-end"><div className="max-w-[80%] rounded-lg border border-brand/40 bg-white px-3 py-2"><p className="flex items-center gap-1.5 text-xs text-muted"><Sparkles size={13} className="text-brand" />The AI suggests: {s.name}</p><p dir="auto" className="mt-0.5 font-medium">{s.title}</p>{s.details.filter((d) => d !== s.title).map((d, i) => <p key={i} dir="auto" className="break-words whitespace-pre-wrap">{d}</p>)}<Decide id={s.id} onDone={refresh} /></div></div>)}
      </div></div>
      {failed && <div className="p-3"><ErrorNote error={failed} /></div>}
      {c.stopped ? <p className="border-t border-line px-4 py-3 text-muted">This person asked not to get messages.</p> : send && (c.via === 'whatsapp' && !c.agreed ? <div className="flex flex-wrap items-center gap-3 border-t border-line px-4 py-3"><p className="me-auto text-muted">You can write once they have written to you or agreed to messages.</p>{can('whatsapp:edit') && <Button onClick={() => setAsk('agreed')}>They agreed</Button>}</div> : <Reply id={id} onSent={async () => { low.current = true; await refresh(); }} />)}
    </section>
    <aside aria-label="About this person" className="hidden w-72 shrink-0 overflow-y-auto border-s border-line xl:block"><About c={c} change={change} /></aside>
    {info && <Dialog title={nameOf(c)} onClose={() => setInfo(false)}><div className="-m-5"><About c={c} change={change} /></div></Dialog>}
    {ask === 'enquiry' && <Enquiry id={id} text={[...all].reverse().find((m) => m.direction === 'in' && m.body)?.body ?? ''} onClose={() => setAsk(null)} />}
    {ask === 'private' && <Confirm t={t} danger title="Is this chat private?" action="Delete it here" onClose={() => setAsk(null)} onConfirm={async () => { await api('POST', `/my-whatsapp/private/${id}`); await changed(); router.push(back); }}>Its messages are deleted from here for everyone, and nothing more comes in from this person. On your phone everything stays.</Confirm>}
    {ask === 'agreed' && <Agreed name={nameOf(c)} onClose={() => setAsk(null)} onSave={async (evidence) => { await api('POST', '/whatsapp/people/agreed', { phone: `+${c.contact_address}`, evidence }); await refresh(); }} />}
    {typeof ask === 'object' && ask && c.customer && <ClaimDialog customer={c.customer.id} message={ask.claim.id} onClose={() => setAsk(null)} onDone={refresh} />}
  </div>;
}

function Bubble({ m, time, children }: { m: Message; time: string; children?: React.ReactNode }) {
  const mine = m.direction === 'out';
  const url = `/api/v1/inbox/files/${m.id}`;
  const file = !!m.mime_type && !m.document;
  return <div className={cx('flex', mine && 'justify-end')}><div className={cx('max-w-[80%] min-w-24 rounded-lg px-3 py-2 shadow-xs', mine ? 'bg-brand-soft' : 'bg-white')}>
    {file && (m.kind === 'image' || m.kind === 'sticker' ? <a href={url} target="_blank" rel="noopener"><Picture url={url} /></a> : m.kind === 'audio' ? <audio controls preload="none" src={url} className="h-10 w-64 max-w-full" aria-label="Voice message" /> : <a href={url} target="_blank" rel="noopener" className="flex items-center gap-2 font-medium text-brand hover:underline"><FileText size={17} />{m.file_name ?? 'File'}<Download size={14} /></a>)}
    {m.document && <Link href={`/${m.document.module.replaceAll('_', '-')}/${m.document.id}`} className="mb-1 flex items-center gap-2 font-medium text-brand hover:underline"><FileText size={15} />{m.document.number}</Link>}
    {m.subject && !mine && <p dir="auto" className="mb-1 border-b border-line pb-1 font-medium break-words">{m.subject}</p>}{m.body && <p dir="auto" className="break-words whitespace-pre-wrap">{m.body}</p>}{!m.body && !file && !m.document && <p className="flex items-center gap-1.5 text-muted">{m.kind === 'audio' && <Mic size={14} />}A {m.kind} that can only be seen on the phone</p>}
    {m.claim && <p className="mt-1 text-xs font-medium text-emerald-700">{m.claim.status === 'confirmed' ? 'Payment recorded' : 'Marked as a payment proof'}</p>}{children}
    <p className="mt-0.5 flex items-center justify-end gap-1 text-[11px] text-muted">{mine && m.author_name && <span>{m.author_name}</span>}<span>{time}</span>{mine && (m.status === 'read' ? <CheckCheck size={14} className="text-sky-600" aria-label="Read" /> : m.status === 'delivered' ? <CheckCheck size={14} aria-label="Delivered" /> : <Check size={14} aria-label="Sent" />)}</p></div></div>;
}
function Picture({ url }: { url: string }) {
  const [bad, setBad] = useState(false);
  return bad ? <span className="flex items-center gap-2 text-muted"><FileText size={16} />Picture could not be loaded. Tap to try again.</span> : <img src={url} alt="Picture from the chat" loading="lazy" onError={() => setBad(true)} className="mb-1 max-h-72 min-h-16 max-w-full rounded" />;
}
function Reply({ id, onSent }: { id: string; onSent: () => Promise<void> }) {
  const { t } = useMe();
  // What was typed stays when someone looks at another chat and comes back.
  const key = `reply:${id}`;
  const [body, setBody] = useState(() => sessionStorage.getItem(key) ?? '');
  const type = (s: string) => { setBody(s); if (s) sessionStorage.setItem(key, s); else sessionStorage.removeItem(key); };
  /** Kept when sending fails, so that trying again cannot send it twice. */
  const ref = useRef('');
  const { run, busy, error } = useAction();
  const send = () => { if (!body.trim() || busy) return; ref.current ||= crypto.randomUUID(); void run(async () => {
    try { await api('POST', `/inbox/${id}/messages`, { body: body.trim(), client_ref: ref.current }); } catch (e) { if (e instanceof ApiError && e.status >= 400 && e.status < 500) ref.current = ''; throw e; }
    ref.current = ''; type(''); await onSent();
  }); };
  return <form className="border-t border-line p-3" onSubmit={(e) => { e.preventDefault(); send(); }}>{error && <div className="mb-2"><ErrorNote error={error} /></div>}<div className="flex items-end gap-2"><Textarea aria-label="Message" placeholder="Write a message" rows={Math.min(6, Math.max(1, body.split('\n').length))} dir="auto" maxLength={4000} value={body} onChange={(e) => type(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); send(); } }} /><Button type="submit" variant="primary" busy={busy} disabled={!body.trim()} aria-label={t('Send')}><SendHorizontal size={17} className="rtl:rotate-180" /></Button></div></form>;
}
function About({ c, change }: { c: Full; change: (b: object) => Promise<void> }) {
  const { can, money } = useMe();
  const send = can('inbox:send');
  const people = useLoad<{ id: string; name: string }[]>(send ? '/inbox/people' : null);
  const party = c.customer ?? c.supplier;
  const make = c.customer ? [['quotations', 'New quotation'], ['sales_orders', 'New sales order']].filter(([m]) => can(`${m}:create`)) : [];
  return <div className="space-y-5 p-5">
    {send && people.data && <Field label="Looked after by">{(p) => <Select {...p} value={c.assigned_to ?? ''} onChange={(e) => void change({ assigned_to: e.target.value || null })}><option value="">Nobody yet</option>{c.assigned_to && !people.data!.some((x) => x.id === c.assigned_to) && <option value={c.assigned_to}>{c.assignee}</option>}{people.data!.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>}</Field>}
    {party ? <div><p className="text-xs text-muted">{c.customer ? 'Customer' : 'Supplier'}</p><div className="flex items-start gap-1"><Link className="me-auto font-medium text-brand hover:underline" href={`/${c.customer ? 'customers' : 'suppliers'}/${party.id}`}>{party.name}</Link>{send && <Button variant="quiet" className="-my-1.5 px-1.5" aria-label="Not this one" title="Not this one" onClick={() => void change(c.customer ? { customer_id: null } : { supplier_id: null })}><X size={15} /></Button>}</div></div>
      : <div className="space-y-3"><p className="flex items-center gap-2 text-muted"><UserRound size={16} />{c.via === 'email' ? 'This address' : 'This number'} is not in your lists.</p>{send && can('customers:view') && <Field label="Belongs to the customer">{(p) => <Picker {...p} path="/customers" value={null} onChange={(x) => x && void change({ customer_id: x.id })} />}</Field>}{send && can('suppliers:view') && <Field label="Or to the supplier">{(p) => <Picker {...p} path="/suppliers" value={null} onChange={(x) => x && void change({ supplier_id: x.id })} />}</Field>}{can('customers:create') && <Link className={linkButton} href="/customers/new">New customer</Link>}</div>}
    {c.enquiry && <div><p className="text-xs text-muted">Enquiry</p><div className="flex items-center justify-between gap-3"><Link className="font-medium text-brand hover:underline" href={`/enquiries/${c.enquiry.id}`}>{c.enquiry.number}</Link><Status value={c.enquiry.status} /></div></div>}
    {c.balance != null && <dl><Fact label="Owes now"><b className="text-base">{money(c.balance, true)}</b></Fact></dl>}
    {!!make.length && <div className="flex flex-wrap gap-2">{make.map(([m, l]) => <Link key={m} className={linkButton} href={`/${m!.replace('_', '-')}/new?customer=${c.customer!.id}`}>{l}</Link>)}</div>}
    {c.documents && ([['quotations', 'Quotations'], ['sales_orders', 'Sales orders'], ['invoices', 'Invoices']] as const).map(([k, l]) => !!c.documents![k].length && <div key={k}><p className="mb-1.5 text-xs text-muted">{l}</p><ul className="space-y-1.5">{c.documents![k].map((d) => <li key={d.id}><Link href={`/${k.replace('_', '-')}/${d.id}`} className="flex justify-between gap-3 hover:text-brand"><span className="text-brand">{d.number}</span><span className="tabular-nums">{money(d.total)}</span></Link><Status value={k === 'invoices' && d.status === 'posted' ? (Number(d.amount_paid) >= Number(d.total) ? 'paid' : 'waiting') : d.status}>{k === 'invoices' && d.status === 'posted' ? (Number(d.amount_paid) >= Number(d.total) ? 'Paid' : 'Open') : undefined}</Status></li>)}</ul></div>)}
  </div>;
}
function Enquiry({ id, text, onClose }: { id: string; text: string; onClose: () => void }) {
  const { t } = useMe();
  const router = useRouter();
  const [v, set] = useState({ subject: text.split('\n')[0]!.slice(0, 120), notes: text });
  const { run, busy, error, fields } = useAction();
  return <Dialog title="Make an enquiry" onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await api<{ id: string }>('POST', `/inbox/${id}/enquiry`, v); router.push(`/enquiries/${r.id}`); }); }}>
    <Field label="Subject" required error={fields.subject}>{(p) => <Input {...p} required maxLength={200} dir="auto" value={v.subject} onChange={(e) => set({ ...v, subject: e.target.value })} />}</Field><Field label="Notes">{(p) => <Textarea {...p} rows={5} maxLength={5000} dir="auto" value={v.notes} onChange={(e) => set({ ...v, notes: e.target.value })} />}</Field>
    <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>;
}
