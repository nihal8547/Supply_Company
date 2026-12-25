'use client';
import { useState } from 'react';
import { useMe } from '@/components/me';
import { Badge, Button, Confirm, Dialog, Empty, ErrorNote, Field, Input, Loading, PageHeader, Pager, Secret, Select, Table, Td, useAction, useDebounced, useLoad } from '@/components/ui';
import { api } from '@/lib/api';

interface Plan { id: string; name: string; is_active: boolean }
interface Company { id: string; name: string; sector: string; status: 'active' | 'suspended'; created_at: string; plan: { id: string; name: string; max_users: number } | null; owner: { name: string; email: string } | null; support: { expires_at: string; reason: string } | null; user_count: number }
interface Options { sectors: { key: string; name: string }[]; currencies: string[] }
export default function Companies() {
  const { t, date } = useMe();
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const search = useDebounced(q);
  const { data, error, reload } = useLoad<{ total: number; rows: Company[] }>(`/platform/companies?page=${page}&q=${encodeURIComponent(search)}`);
  const plans = useLoad<Plan[]>('/platform/plans');
  const options = useLoad<Options>('/platform/options');
  const [creating, setCreating] = useState(false);
  const [suspend, setSuspend] = useState<Company | null>(null);
  const [secret, setSecret] = useState<{ owner_email: string; temporary_password: string } | null>(null);
  const change = useAction();
  return (
    <>
      <PageHeader title={t('Companies')}><Input aria-label={t('Search')} placeholder={t('Search')} className="max-w-56" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} /><Button variant="primary" disabled={!plans.data || !options.data} onClick={() => setCreating(true)}>{t('New company')}</Button></PageHeader>
      {change.error && <div className="p-5"><ErrorNote error={change.error} /></div>}
      {!data ? <Loading error={error} /> : !data.rows.length ? <Empty title={q ? 'No company matches' : 'No companies yet'}>{!q && 'Create the first one. Its owner gets a temporary password.'}</Empty> :
        <Table head={[t('Name'), t('Owner'), 'Plan', t('Users'), t('Status'), 'Created', '']}>{data.rows.map((c) => <tr key={c.id}><Td><p className="font-medium">{c.name}</p><p className="text-muted">{options.data?.sectors.find((s) => s.key === c.sector)?.name}</p></Td><Td><p>{c.owner?.name}</p><p className="text-muted">{c.owner?.email}</p></Td>
          <Td><Select aria-label={`Plan of ${c.name}`} className="w-36" disabled={change.busy} value={c.plan?.id ?? ''} onChange={(e) => change.run(async () => { await api('PATCH', `/platform/companies/${c.id}`, { plan_id: e.target.value }); await reload(); })}>{plans.data?.filter((p) => p.is_active || p.id === c.plan?.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Td>
          <Td className="tabular-nums">{c.user_count} / {c.plan?.max_users}</Td><Td>{c.status === 'active' ? <Badge tone="green">{t('Active')}</Badge> : <Badge tone="red">Suspended</Badge>}{c.support && <span className="ms-1.5" title={c.support.reason}><Badge tone="amber">Support allowed</Badge></span>}</Td><Td>{date(c.created_at)}</Td>
          <Td className="text-end">{c.status === 'active' ? <Button variant="quiet" onClick={() => setSuspend(c)}>Suspend</Button> : <Button variant="quiet" disabled={change.busy} onClick={() => change.run(async () => { await api('PATCH', `/platform/companies/${c.id}`, { status: 'active' }); await reload(); })}>Activate</Button>}</Td></tr>)}</Table>}
      {data && <Pager t={t} page={page} size={25} total={data.total} onPage={setPage} />}
      {creating && <NewCompany plans={plans.data!.filter((p) => p.is_active)} options={options.data!} onClose={() => setCreating(false)} onSaved={async (s) => { setCreating(false); setSecret(s); await reload(); }} />}
      {suspend && <Confirm t={t} danger title={`Suspend ${suspend.name}?`} action="Suspend" onClose={() => setSuspend(null)} onConfirm={async () => { await api('PATCH', `/platform/companies/${suspend.id}`, { status: 'suspended' }); await reload(); }}>Nobody in this company can work until you activate it again. No data is lost.</Confirm>}
      {secret && <Dialog title="Company created" onClose={() => setSecret(null)}><div className="space-y-4"><p>Sign-in for the owner, <strong>{secret.owner_email}</strong>:</p><Secret value={secret.temporary_password} /><p className="text-muted">Give it to them now; it is not shown again. They choose their own password when they sign in.</p><div className="flex justify-end"><Button variant="primary" onClick={() => setSecret(null)}>Done</Button></div></div></Dialog>}
    </>
  );
}
function NewCompany({ plans, options, onClose, onSaved }: { plans: Plan[]; options: Options; onClose: () => void; onSaved: (s: { owner_email: string; temporary_password: string }) => Promise<void> }) {
  const { t } = useMe();
  const [v, set] = useState({ name: '', sector: 'general', currency: 'QAR', plan_id: plans[0]?.id ?? '', owner_name: '', owner_email: '' });
  const { run, busy, error, fields } = useAction();
  const text = (k: 'name' | 'owner_name' | 'owner_email', label: string, type = 'text') => <Field label={label} required error={fields[k]}>{(p) => <Input {...p} type={type} required value={v[k]} onChange={(e) => set({ ...v, [k]: e.target.value })} />}</Field>;
  const pick = (k: 'sector' | 'currency' | 'plan_id', label: string, list: [string, string][], hint?: string) => <Field label={label} hint={hint} error={fields[k]}>{(p) => <Select {...p} value={v[k]} onChange={(e) => set({ ...v, [k]: e.target.value })}>{list.map(([a, b]) => <option key={a} value={a}>{b}</option>)}</Select>}</Field>;
  return <Dialog title={t('New company')} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => onSaved(await api('POST', '/platform/companies', v))); }}>{text('name', 'Company name')}{pick('sector', 'Sector', options.sectors.map((s) => [s.key, s.name]), 'Sets which modules start switched on. The company can change them.')}<div className="grid grid-cols-2 gap-4">{pick('currency', t('Currency'), options.currencies.map((c) => [c, c]))}{pick('plan_id', 'Plan', plans.map((p) => [p.id, p.name]))}</div>{text('owner_name', 'Owner’s name')}{text('owner_email', 'Owner’s email', 'email')}<ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>Create company</Button></div></form></Dialog>;
}
