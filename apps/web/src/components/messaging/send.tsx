'use client';
import { Mail, MessageCircle, Send } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useMe } from '../me';
import { Button, Dialog, ErrorNote, Field, Input, NextStep, primaryLink, Select, Status, Textarea, useAction, useEvery, useLoad } from '../ui';
import { Reason } from '../sales/detail';

export interface Claim { id: string; customer_id: string; customer: string; invoice_id: string | null; invoice: string | null; amount: string | null; paid_on: string | null; method: string | null; reference: string | null; notes: string | null; source: string; status: string; message_id: string | null; chat_id: string | null; has_file: boolean; message: string | null; payment_id: string | null; created_at: string }
interface Sent { id: string; purpose: string; status: string; reason: string | null; via: 'whatsapp' | 'email'; recipient: string; sent_at: string | null; created_at: string }
export interface Sending { can_send: boolean; party: { name: string; phone: string | null; email: string | null }; agreed: boolean; text: string | null; messages: Sent[]; claims: Claim[] }
export const MESSAGE: Record<string, [string, string]> = { draft: ['waiting', 'Waits for approval'], queued: ['in_progress', 'On its way'], sending: ['in_progress', 'On its way'], sent: ['sent', 'Sent'], delivered: ['delivered', 'Delivered'], read: ['delivered', 'Read'], failed: ['rejected', 'Not sent'], blocked: ['rejected', 'Not sent'], cancelled: ['cancelled', 'Cancelled'] };
export const MessageStatus = ({ value }: { value: string }) => <Status value={MESSAGE[value]?.[0] ?? value}>{MESSAGE[value]?.[1]}</Status>;

/** What was sent about a document, and the button that sends it. */
export function useSending(type: string, id: string, status: string | undefined, query?: string) {
  const { modules } = useMe();
  const sending = useLoad<Sending>(status && modules.includes('whatsapp') && !['draft', 'pending_approval'].includes(status) ? `/send/${type}/${id}${query ? `?${query}` : ''}` : null);
  useEvery(10_000, sending.reload); // it goes out a little later, and is delivered and read after that
  return sending;
}
export function SendButton({ type, id, data, extra, onDone }: { type: string; id: string; data: Sending | null; /** What else says what is sent, such as the dates of a statement. */ extra?: Record<string, string>; onDone: () => Promise<void> }) {
  const { t } = useMe();
  const [open, setOpen] = useState(false);
  if (!data?.can_send) return null;
  return <><Button onClick={() => setOpen(true)}><Send size={14} />{t('Send')}</Button>{open && <SendDialog type={type} id={id} d={data} extra={extra} onClose={() => setOpen(false)} onDone={onDone} />}</>;
}
function SendDialog({ type, id, d, extra, onClose, onDone }: { type: string; id: string; d: Sending; extra?: Record<string, string>; onClose: () => void; onDone: () => Promise<void> }) {
  const { t, can } = useMe();
  const { phone, email, name } = d.party;
  const [via, setVia] = useState<'whatsapp' | 'email'>(phone && (d.agreed || !email) ? 'whatsapp' : 'email');
  const [body, setBody] = useState(d.text ?? '');
  const [again, setAgain] = useState('');
  const { run, busy, error } = useAction();
  const go = (twice: boolean) => run(async () => {
    try { await api('POST', `/send/${type}/${id}`, { via, body: body.trim(), again: twice, ...extra }); } catch (e) { if ((e as ApiError).body?.code === 'ALREADY_SENT') return setAgain((e as ApiError).message); throw e; }
    await onDone(); onClose();
  });
  if (!phone && !email) return <Dialog title={`Send to ${name}`} onClose={onClose}><p className="text-muted">{name} has no WhatsApp number and no email address. Add one first, then send.</p><div className="mt-5 flex justify-end"><Button onClick={onClose}>{t('Close')}</Button></div></Dialog>;
  return <Dialog title={`Send to ${name}`} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void go(!!again); }}>
    <Field label="Send with">{(p) => <Select {...p} value={via} onChange={(e) => setVia(e.target.value as typeof via)}>{phone && <option value="whatsapp">WhatsApp, +{phone}</option>}{email && <option value="email">Email, {email}</option>}</Select>}</Field>
    {via === 'whatsapp' && !d.agreed && <p className="rounded-md bg-amber-50 px-3 py-2 text-amber-900">{name} has not written to you on WhatsApp yet. {email ? 'It will go by email instead.' : 'The message waits in the Message Log until they agree.'}{can('message_log:approve') && ' You can note their agreement there.'}</p>}
    <Field label="Message" hint="The PDF is attached.">{(p) => <Textarea {...p} rows={8} required maxLength={3000} dir="auto" value={body} onChange={(e) => setBody(e.target.value)} />}</Field>
    {again && <p className="rounded-md bg-amber-50 px-3 py-2 text-amber-900">{again}. Send it once more?</p>}
    <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}><Send size={14} />{again ? 'Send again' : t('Send')}</Button></div>
  </form></Dialog>;
}
/** The last thing that was sent, in one line above the document. */
export function SentLine({ data }: { data: Sending | null }) {
  const { date, can } = useMe();
  const m = data?.messages[0];
  if (!m) return null;
  const Icon = m.via === 'email' ? Mail : MessageCircle;
  const body = <><Icon size={14} className="shrink-0 text-muted" /><span>{m.purpose} to {m.via === 'email' ? m.recipient : m.recipient && `+${m.recipient}`}</span><MessageStatus value={m.status} />{m.sent_at && <span className="text-muted">{date(m.sent_at, true)}</span>}{!m.sent_at && m.reason && <span className="text-muted">{m.reason}</span>}</>;
  const className = 'mx-auto flex max-w-3xl flex-wrap items-center gap-x-2.5 gap-y-1 px-5 pt-4';
  return can('message_log:view') ? <Link href={`/message-log/${m.id}`} className={`${className} hover:text-brand`}>{body}</Link> : <p className={className}>{body}</p>;
}
/** "The customer says it is paid": staff look, then record the payment or take the mark off. */
export function Claims({ data, onDone }: { data: Sending | null; onDone: () => Promise<void> }) {
  const { money, date, can } = useMe();
  const [wrong, setWrong] = useState<Claim | null>(null);
  return <>{(data?.claims ?? []).map((c) => (
    <NextStep key={c.id} action={can('payments_received:create') && <span className="flex flex-wrap gap-2">{c.has_file && can('inbox:view') && <a className="inline-flex h-8.5 items-center px-2 text-brand hover:underline" href={`/api/v1/inbox/files/${c.message_id}`} target="_blank" rel="noopener">See the proof</a>}{c.payment_id ? <Link href={`/payments-received/${c.payment_id}`} className={primaryLink}>Check the payment</Link> : <><Button onClick={() => setWrong(c)}>Not paid</Button><Link href={`/payments-received/new?${c.invoice_id ? `invoice=${c.invoice_id}` : `customer=${c.customer_id}`}&claim=${c.id}`} className={primaryLink}>Record payment</Link></>}</span>}>
      <b className="text-amber-800">{c.customer} says {c.invoice ? 'this' : 'an invoice'} is paid{c.amount ? `: ${money(c.amount, true)}` : ''}.</b> Check that the money came. <span className="text-muted">{[c.reference && `Reference ${c.reference}`, c.paid_on && date(c.paid_on), c.notes].filter(Boolean).join(' · ')}</span>{c.chat_id && can('inbox:view') && <> <Link className="text-brand hover:underline" href={`/inbox/${c.chat_id}`}>Open the chat</Link></>}
    </NextStep>))}
    {wrong && <Reason title="Take the mark off?" text="The invoice stays open. Reminders can go out again." action="Not paid" onClose={() => setWrong(null)} onSave={async (note) => { await api('POST', `/payment-claims/${wrong.id}/dismiss`, { note }); await onDone(); }} />}
  </>;
}
/** Written down by staff: what the customer said about a payment. The invoice stays open. */
export function ClaimDialog({ customer, invoice, message, amount = '', onClose, onDone }: { customer: string; invoice?: string; message?: string; amount?: string; onClose: () => void; onDone: () => Promise<void> }) {
  const { t, money, today } = useMe();
  const open = useLoad<{ rows: { id: string; number: string; balance: string; status: string }[] }>(invoice ? null : `/invoices?customer_id=${customer}&status=unpaid&size=100`);
  const [v, set] = useState({ invoice_id: invoice ?? '', amount: Number(amount) ? String(Number(amount)) : '', paid_on: today, method: 'bank', reference: '', notes: '' });
  const { run, busy, error, fields } = useAction();
  return <Dialog title="The customer says it is paid" onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('POST', '/payment-claims', { customer_id: customer, message_id: message ?? null, ...v, invoice_id: v.invoice_id || null, amount: v.amount || null, paid_on: v.paid_on || null }); await onDone(); onClose(); }); }}>
    <p className="text-muted">This puts a mark on the invoice and its quotation. The invoice stays open until someone checks the money and records the payment.</p>
    {!invoice && <Field label="Invoice">{(p) => <Select {...p} value={v.invoice_id} onChange={(e) => set({ ...v, invoice_id: e.target.value })}><option value="">Not sure which one</option>{open.data?.rows.map((i) => <option key={i.id} value={i.id}>{i.number}, {money(i.balance, true)} open</option>)}</Select>}</Field>}
    <Field label="Amount" error={fields.amount}>{(p) => <Input {...p} inputMode="decimal" value={v.amount} onChange={(e) => set({ ...v, amount: e.target.value })} />}</Field>
    <Field label="How">{(p) => <Select {...p} value={v.method} onChange={(e) => set({ ...v, method: e.target.value })}><option value="bank">Bank transfer</option><option value="cash">Cash</option><option value="card">Card</option></Select>}</Field>
    <Field label="Paid on">{(p) => <Input {...p} type="date" value={v.paid_on} onChange={(e) => set({ ...v, paid_on: e.target.value })} />}</Field>
    <Field label="Reference">{(p) => <Input {...p} maxLength={100} value={v.reference} onChange={(e) => set({ ...v, reference: e.target.value })} />}</Field>
    <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>Put the mark</Button></div>
  </form></Dialog>;
}
