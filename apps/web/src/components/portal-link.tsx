'use client';
import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useMe } from './me';
import { Button, buttonLink, Confirm, Dialog, ErrorNote, Fact, Loading, Secret, useAction, useLoad } from './ui';

export interface PortalInfo { customer: string; link: string | null; created_at?: string; last_seen_at?: string | null }
/** The address of a customer's own page, with everything that can be done with it. */
export function PortalLink({ id, changed }: { id: string; changed?: () => void }) {
  const { t, can, date } = useMe();
  const { data: p, error, reload } = useLoad<PortalInfo>(`/customer-portal/${id}`);
  const [ask, setAsk] = useState<'renew' | 'off' | null>(null);
  const { run, busy, error: failed } = useAction();
  if (!p) return <Loading error={error} />;
  const edit = can('customer_portal:create');
  const done = async () => { await reload(); changed?.(); };
  return <div className="space-y-5">
    {failed && <ErrorNote error={failed} />}
    {p.link ? <>
      <Secret value={p.link} />
      <p className="text-muted">Whoever has this link sees the quotations, orders, invoices and statement of this customer. Give it to the customer only. It is also added to the quotations, invoices, statements and reminders that you send them.</p>
      <dl className="flex flex-wrap gap-x-10 gap-y-3"><Fact label="Made on">{date(p.created_at)}</Fact><Fact label="Last opened">{p.last_seen_at ? date(p.last_seen_at, true) : 'Not yet'}</Fact></dl>
      <div className="flex flex-wrap gap-2.5"><a href={p.link} target="_blank" rel="noopener noreferrer" className={buttonLink}><ExternalLink size={15} />Open the page</a>{edit && <><Button onClick={() => setAsk('renew')}>Make a new link</Button><Button variant="danger" onClick={() => setAsk('off')}>Switch off</Button></>}</div>
    </> : <><p className="text-muted">This customer has no page yet. With a link they can answer quotations, order again, and see their invoices and statement, without an account or a password.</p>{edit && <Button variant="primary" busy={busy} onClick={() => run(async () => { await api('POST', `/customer-portal/${id}`); await done(); })}>Make a link</Button>}</>}
    {ask === 'renew' && <Confirm t={t} title="Make a new link?" action="Make a new link" onClose={() => setAsk(null)} onConfirm={async () => { await api('POST', `/customer-portal/${id}`); await done(); }}>The link that the customer has now stops working. Send them the new one.</Confirm>}
    {ask === 'off' && <Confirm t={t} danger title="Switch off this page?" action="Switch off" onClose={() => setAsk(null)} onConfirm={async () => { await api('DELETE', `/customer-portal/${id}`); await done(); }}>The link stops working at once. Nothing else of the customer changes.</Confirm>}
  </div>;
}
export const PortalDialog = ({ id, onClose }: { id: string; onClose: () => void }) => <Dialog title="Customer portal" onClose={onClose}><PortalLink id={id} /></Dialog>;
