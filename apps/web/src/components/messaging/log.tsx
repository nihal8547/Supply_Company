'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useMe } from '../me';
import { pathOf } from '../paper';
import { Records } from '../records';
import { Button, Dialog, ErrorNote, Fact, Field, Input, linkButton, Loading, NextStep, RecordHeader, Textarea, useAction, useLoad } from '../ui';
import { Reason } from '../sales/detail';
import { MessageStatus } from './send';

interface Row { id: string; party_name: string | null; recipient: string; purpose_name: string; document_number: string | null; status: string; delivery: string | null; via: string; body: string; blocked_reason: string | null; created_at: string; sent_at: string | null }
interface Full extends Row { note: string | null; subject: string | null; document_type: string | null; document_id: string | null; with_pdf: boolean; number: string | null; by: string | null; agreed: boolean; attempts: number; steps: { id: string; status: string; error: string | null; at: string }[]; approval: { id: string; status: string; reason: string | null; note: string | null; decided_by: string | null } | null }
export const address = (via: string, a: string) => (via === 'email' || !a ? a : `+${a}`);
export const PURPOSES: [string, string][] = [['quotation', 'Quotation'], ['sales_order', 'Sales order'], ['invoice', 'Invoice'], ['payment_received', 'Payment receipt'], ['purchase_order', 'Purchase order'], ['quotation_followup', 'Quotation follow-up'], ['payment_due_soon', 'Payment due soon'], ['payment_reminder', 'Payment reminder'], ['statement', 'Statement'], ['owner_report', 'Daily report'], ['reply', 'Reply']];

export function MessageLogPage() {
  const { date } = useMe();
  const status = (r: Row) => <MessageStatus value={r.delivery ?? r.status} />;
  return <Records<Row> module="message_log" path="/message-log" title="Messages" one="message" name={(r) => r.party_name ?? r.recipient}
    columns={[{ head: 'To', sort: 'party_name', cell: (r) => r.party_name ?? address(r.via, r.recipient) }, { head: 'What', sort: 'purpose', cell: (r) => r.purpose_name }, { head: 'Document', sort: 'document_number', cell: (r) => r.document_number }, { head: 'With', sort: 'via', cell: (r) => (r.via === 'email' ? 'Email' : 'WhatsApp') }, { head: 'Status', sort: 'status', cell: (r) => <>{status(r)}{!r.sent_at && r.blocked_reason && <p className="max-w-80 truncate text-xs text-muted">{r.blocked_reason}</p>}</> }, { head: 'Made on', sort: 'created_at', cell: (r) => date(r.created_at, true) }, { head: 'Sent on', sort: 'sent_at', cell: (r) => (r.sent_at ? date(r.sent_at, true) : '') }]}
    line={(r) => ({ title: r.party_name ?? address(r.via, r.recipient), end: undefined, sub: `${r.purpose_name}${r.document_number ? ` ${r.document_number}` : ''} · ${date(r.sent_at ?? r.created_at, true)}`, subEnd: status(r) })}
    filter={{ name: 'status', options: [['draft', 'Waiting for approval:'], ['queued', 'On their way:'], ['sent', 'Sent'], ['failed', 'Failed'], ['blocked', 'Stopped'], ['cancelled', 'Cancelled']] }}
    filters={[{ name: 'purpose', label: 'What', options: PURPOSES }, { name: 'via', label: 'With', options: [['whatsapp', 'WhatsApp'], ['email', 'Email']] }, { name: 'from', label: 'From date', date: true }, { name: 'to', label: 'To date', date: true }]}
    detail={(id, changed) => <Detail id={id} changed={changed} />} empty="Everything that is sent on WhatsApp or by email is written down here, with what became of it." />;
}
function Detail({ id, changed }: { id: string; changed: () => void }) {
  const { t, can, date } = useMe();
  const router = useRouter();
  const { data: m, error, reload } = useLoad<Full>(`/message-log/${id}`);
  const { run, busy, error: failed } = useAction();
  const [ask, setAsk] = useState<'edit' | 'refuse' | 'agreed' | null>(null);
  if (!m) return <Loading error={error} />;
  const url = `/message-log/${id}`;
  const may = can('message_log:approve');
  const refresh = async () => { await reload(); changed(); };
  const act = (path: string, body: unknown = {}) => run(async () => { await api('POST', path, body); await refresh(); });
  const document = m.document_type && m.document_id ? pathOf(m.document_type, m.document_id) : null;
  const waiting = m.status === 'draft' && m.approval?.status === 'pending' && can('approvals:approve') && may;
  return <>
    <RecordHeader title={m.party_name ?? address(m.via, m.recipient)} sub={m.purpose_name} onClose={() => router.push('/message-log')}>
      {m.status === 'draft' && may && <Button onClick={() => setAsk('edit')}>{t('Edit')}</Button>}
      {document && <Link href={document} className={linkButton}>Open {m.document_number}</Link>}
      {['draft', 'queued', 'blocked', 'failed'].includes(m.status) && may && <Button busy={busy} onClick={() => act(`${url}/cancel`)}>Do not send</Button>}
    </RecordHeader>
    <div className="min-h-dvh bg-side/60 pb-10">
      {failed && <div className="px-5 pt-4"><ErrorNote error={failed} /></div>}
      {waiting && <NextStep action={<span className="flex gap-2"><Button variant="primary" busy={busy} onClick={() => act(`/approvals/${m.approval!.id}`, { approve: true })}>Approve and send</Button><Button onClick={() => setAsk('refuse')}>Do not send</Button></span>}>Read the message. It goes out only after you approve it.</NextStep>}
      {m.status === 'blocked' && !m.agreed && m.recipient && may && <NextStep action={<Button variant="primary" onClick={() => setAsk('agreed')}>They agreed</Button>}>{m.blocked_reason}. If they agreed by phone or on paper, note it and the message goes out.</NextStep>}
      {(m.status === 'failed' || (m.status === 'blocked' && m.agreed)) && may && <NextStep action={<Button variant="primary" busy={busy} onClick={() => act(`${url}/retry`)}>Send again</Button>}>{m.blocked_reason}</NextStep>}
      <dl className="mx-auto flex max-w-3xl flex-wrap gap-x-10 gap-y-3 px-5 py-5"><Fact label={t('Status')}><MessageStatus value={m.steps.some((s) => s.status === 'read') ? 'read' : m.steps.some((s) => s.status === 'delivered') ? 'delivered' : m.status} /></Fact><Fact label="To"><span dir="ltr">{address(m.via, m.recipient)}</span></Fact><Fact label="From">{m.number}</Fact><Fact label="Sent on">{m.sent_at && date(m.sent_at, true)}</Fact><Fact label="By">{m.by}</Fact><Fact label="Approved by">{m.approval?.status === 'approved' && m.approval.decided_by}</Fact><Fact label="Why">{['queued', 'cancelled'].includes(m.status) && m.blocked_reason}</Fact><Fact label="Note">{m.note}</Fact></dl>
      <div className="mx-auto max-w-3xl px-5"><div dir="auto" className="rounded-lg border border-line bg-white px-5 py-4 break-words whitespace-pre-wrap shadow-xs">{m.body}</div>{m.with_pdf && <p className="mt-2 text-muted">With the PDF of {m.document_number}</p>}
        {!!m.steps.length && <><h2 className="mt-8 font-semibold">What happened</h2><ul className="mt-3 space-y-2">{m.steps.map((s) => <li key={s.id} className="flex flex-wrap gap-x-3"><MessageStatus value={s.status} /><span className="text-muted">{date(s.at, true)}</span>{s.error && <span>{s.error}</span>}</li>)}</ul></>}</div>
    </div>
    {ask === 'edit' && <EditBody m={m} onClose={() => setAsk(null)} onDone={refresh} />}
    {ask === 'refuse' && m.approval && <Reason title="Do not send this message?" action="Do not send" onClose={() => setAsk(null)} onSave={async (note) => { await api('POST', `/approvals/${m.approval!.id}`, { approve: false, note }); await refresh(); }} />}
    {ask === 'agreed' && <Agreed name={m.party_name ?? ''} onClose={() => setAsk(null)} onSave={async (evidence) => { await api('POST', `${url}/agreed`, { evidence }); await refresh(); }} />}
  </>;
}
function EditBody({ m, onClose, onDone }: { m: Full; onClose: () => void; onDone: () => Promise<void> }) {
  const { t } = useMe();
  const [body, setBody] = useState(m.body);
  const { run, busy, error } = useAction();
  return <Dialog title="Change the message" onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('PATCH', `/message-log/${m.id}`, { body: body.trim() }); await onDone(); onClose(); }); }}><Field label="Message">{(p) => <Textarea {...p} rows={10} required maxLength={4000} dir="auto" value={body} onChange={(e) => setBody(e.target.value)} />}</Field><ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>;
}
export function Agreed({ name, phone, onClose, onSave }: { name: string; /** Asks for the number as well. */ phone?: boolean; onClose: () => void; onSave: (evidence: string, phone: string) => Promise<unknown> }) {
  const { t } = useMe();
  const [v, set] = useState({ evidence: '', phone: '' });
  const { run, busy, error, fields } = useAction();
  return <Dialog title={name ? `${name} agreed to WhatsApp messages` : 'Someone agreed to WhatsApp messages'} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await onSave(v.evidence.trim(), v.phone.trim()); onClose(); }); }}>
    {phone && <Field label="WhatsApp number" required error={fields.phone}>{(p) => <Input {...p} type="tel" dir="ltr" required value={v.phone} onChange={(e) => set({ ...v, phone: e.target.value })} />}</Field>}
    <Field label="How did they agree?" required hint="For example: signed the customer form on 3 May, or asked for it by phone.">{(p) => <Input {...p} required maxLength={300} value={v.evidence} onChange={(e) => set({ ...v, evidence: e.target.value })} />}</Field>
    <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>;
}
