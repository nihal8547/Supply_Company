'use client';
import { Settings } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useMe } from '@/components/me';
import { Picker } from '@/components/picker';
import { PortalLink, type PortalInfo } from '@/components/portal-link';
import { FormPage, Records } from '@/components/records';
import { Badge, Button, Checkbox, ErrorNote, Field, FormFoot, Loading, RecordHeader, linkButton, useAction, useLoad } from '@/components/ui';
import { api } from '@/lib/api';

interface Row { id: string; customer: string; code: string; phone: string | null; is_active: boolean; created_at: string; last_seen_at: string | null }
export default function CustomerPortal() {
  const { date, can } = useMe();
  const opened = (r: Row) => (r.last_seen_at ? date(r.last_seen_at, true) : 'Not yet');
  return <Records<Row> module="customer_portal" path="/customer-portal" title="Customer portals" one="portal link" name={(r) => r.customer} exportable={false}
    columns={[{ head: 'Customer', sort: 'customer', cell: (r) => r.customer }, { head: 'Code', cell: (r) => r.code }, { head: 'Phone', cell: (r) => r.phone && <span dir="ltr">{r.phone}</span> }, { head: 'Made on', sort: 'created_at', cell: (r) => date(r.created_at) }, { head: 'Last opened', sort: 'last_seen_at', cell: opened }, { head: 'Status', cell: (r) => <Badge tone={r.is_active ? 'green' : 'gray'}>{r.is_active ? 'Active' : 'Inactive'}</Badge> }]}
    line={(r) => ({ title: r.customer, sub: r.code, subEnd: opened(r) })} filter={{ name: 'state', whole: true, options: [['opened', 'Opened by the customer'], ['new', 'Not opened yet']] }}
    menu={can('customer_portal:edit') ? <Link href="/customer-portal/settings"><Settings size={15} className="me-2 inline" />What customers see</Link> : undefined} extra={{ settings: <What /> }}
    detail={(id, changed) => <Detail id={id} changed={changed} />} form={() => <New />}
    empty="Give a customer their own page. They open it with a link, answer quotations, order again, and see their invoices and statement." />;
}
function Detail({ id, changed }: { id: string; changed: () => void }) {
  const router = useRouter();
  const { can } = useMe();
  const { data, error } = useLoad<PortalInfo>(`/customer-portal/${id}`);
  if (!data) return <Loading error={error} />;
  return <><RecordHeader title={data.customer} onClose={() => router.push('/customer-portal')}>{can('customers:view') && <Link href={`/customers/${id}`} className={linkButton}>Open the customer</Link>}</RecordHeader><div className="max-w-2xl p-5"><PortalLink id={id} changed={changed} /></div></>;
}
function New() {
  const router = useRouter();
  const [c, setC] = useState<{ id: string; name: string } | null>(null);
  const { run, busy, error } = useAction();
  return <FormPage title="New portal link" back="/customer-portal"><form className="form-body space-y-6" onSubmit={(e) => { e.preventDefault(); if (c) void run(async () => { const now = await api<PortalInfo>('GET', `/customer-portal/${c.id}`); if (!now.link) await api('POST', `/customer-portal/${c.id}`); router.push(`/customer-portal/${c.id}`); }); }}>
    <Field label="Customer" required>{(p) => <Picker<{ id: string; name: string }> {...p} path="/customers" value={c} onChange={setC} placeholder="Choose a customer" />}</Field>
    {error && <ErrorNote error={error} />}
    <FormFoot><Button type="submit" variant="primary" busy={busy} disabled={!c}>Make a link</Button><Link href="/customer-portal" className={linkButton}>Cancel</Link></FormFoot>
  </form></FormPage>;
}
interface Choice { portal_catalogue: boolean; portal_prices: boolean; portal_orders: boolean }
function What() {
  const { data, error } = useLoad<Choice>('/customer-portal/settings');
  return data ? <Choices start={data} /> : <Loading error={error} />;
}
function Choices({ start }: { start: Choice }) {
  const router = useRouter();
  const [v, set] = useState(start);
  const { run, busy, error } = useAction();
  const box = (k: keyof Choice, label: string, hint: string) => <Checkbox label={label} hint={hint} checked={v[k]} onChange={(e) => set({ ...v, [k]: e.target.checked })} />;
  return <FormPage title="What customers see" back="/customer-portal"><form className="form-body space-y-6" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('PATCH', '/customer-portal/settings', v); router.push('/customer-portal'); }); }}>
    {box('portal_catalogue', 'Show the item list', 'All active items, with photos. Never cost or stock.')}
    {box('portal_prices', 'Show prices in the item list', 'Each customer sees their own prices.')}
    {box('portal_orders', 'Let customers order', 'An order comes in as a draft sales order. Someone checks it before anything happens.')}
    <p className="text-muted">Quotations are shown after they were sent, invoices after they were posted.</p>
    {error && <ErrorNote error={error} />}
    <FormFoot><Button type="submit" variant="primary" busy={busy}>Save</Button><Link href="/customer-portal" className={linkButton}>Cancel</Link></FormFoot>
  </form></FormPage>;
}
