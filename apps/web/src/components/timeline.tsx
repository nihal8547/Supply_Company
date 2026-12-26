'use client';
import { Banknote, CalendarClock, ClipboardList, FileText, Mail, MessageCircle, PenLine, Receipt, RotateCcw, Truck, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useMe } from './me';
import { Button, Empty, ErrorNote, Loading, Select, Status, useAction } from './ui';

interface Event { kind: string; id: string; at: string; title: string | null; status: string | null; amount: string | null; by: string | null; link: string }
interface Page { rows: Event[]; next: string | null }
const KINDS: Record<string, [string, LucideIcon]> = {
  enquiry: ['Enquiry', ClipboardList], quotation: ['Quotation', FileText], sales_order: ['Sales order', FileText], delivery_note: ['Delivery note', Truck], delivered: ['Signed by the customer', PenLine], invoice: ['Invoice', Receipt], payment: ['Payment', Banknote], credit_note: ['Credit note', RotateCcw], follow_up: ['Follow-up', CalendarClock],
  whatsapp_in: ['WhatsApp from the customer', MessageCircle], whatsapp_out: ['WhatsApp to the customer', MessageCircle], email_in: ['Email from the customer', Mail], email_out: ['Email to the customer', Mail],
};

/** Everything that happened with a customer, newest first. */
export function Timeline({ id }: { id: string }) {
  const { t, money, date, clock } = useMe();
  const [what, setWhat] = useState('');
  const [rows, setRows] = useState<Event[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const { run, busy, error } = useAction();
  const more = (before: string | null) => run(async () => {
    const p = await api<Page>('GET', `/customers/${id}/timeline?${new URLSearchParams({ ...(what && { what }), ...(before && { before }) })}`);
    setRows((x) => (before ? [...(x ?? []), ...p.rows] : p.rows)); setNext(p.next);
  });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setRows(null); void more(null); }, [id, what]);
  return <div className="space-y-4 p-5">
    <Select aria-label={t('Show')} className="w-56" value={what} onChange={(e) => setWhat(e.target.value)}><option value="">{t('Everything')}</option><option value="documents">{t('Documents and payments')}</option><option value="messages">{t('Messages')}</option></Select>
    <ErrorNote error={error} />
    {!rows ? !error && <Loading /> : !rows.length ? <Empty title={t('Nothing yet')} /> : <ol className="max-w-3xl">{rows.map((e, i) => { const [label, Icon] = KINDS[e.kind] ?? [e.kind, FileText]; const first = i === 0 || date(rows[i - 1]!.at) !== date(e.at); return (
      <li key={e.kind + e.id}>{first && <p className="pt-3 pb-1 text-xs font-semibold text-muted">{date(e.at)}</p>}
        <Link href={e.link} className="flex gap-3 rounded-md px-2 py-2 hover:bg-side"><span className="grid size-7 shrink-0 place-items-center rounded-full bg-brand-soft text-brand"><Icon size={15} /></span>
          <span className="min-w-0 flex-1"><span className="flex flex-wrap items-center gap-x-2"><span className="font-medium">{t(label)}</span>{e.status && <Status value={e.status} />}</span>{e.title && <span dir="auto" className="line-clamp-2 break-words">{e.title}</span>}<span className="text-xs text-muted">{clock(e.at)}{e.by && ` · ${e.by}`}</span></span>
          {e.amount && <span className="shrink-0 font-medium tabular-nums">{money(e.amount)}</span>}</Link></li>); })}</ol>}
    {next && <Button busy={busy} onClick={() => void more(next)}>{t('Show older')}</Button>}
  </div>;
}
