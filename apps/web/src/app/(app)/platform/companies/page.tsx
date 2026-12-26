'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { FilterButton, FilterChips, sorting, useList, type Filter } from '@/components/filters';
import { useMe } from '@/components/me';
import { Ends, LoginGiven, type NewLogin, type Plan } from '@/components/platform';
import { Badge, Button, Dialog, Empty, ErrorNote, Field, Input, Loading, PageHeader, Pager, Select, Table, Td, useAction, useLoad } from '@/components/ui';
import { api } from '@/lib/api';

interface Company { id: string; name: string; sector: string; status: 'active' | 'suspended'; created_at: string; ends_on: string | null; plan: Plan | null; owner: { name: string; email: string; last_login_at: string | null } | null; support: { reason: string } | null; user_count: number }
interface Options { sectors: { key: string; name: string }[]; currencies: string[] }
export default function Companies() {
  const { t, date } = useMe();
  const router = useRouter();
  const plans = useLoad<Plan[]>('/platform/plans');
  const options = useLoad<Options>('/platform/options');
  const filters: Filter[] = [{ name: 'status', label: 'Status', options: [['active', 'Active'], ['suspended', 'Suspended']] }, { name: 'plan_id', label: 'Plan', from: { path: '/platform/plans' } }, { name: 'ends', label: 'Plan end', options: [['soon', 'Within 30 days'], ['over', 'Ended']] }];
  const list = useList(filters.map((f) => f.name));
  const [q, setQ] = useState(list.q);
  const { data, error, reload } = useLoad<{ total: number; rows: Company[] }>(`/platform/companies?${list.args}`);
  const [creating, setCreating] = useState(useSearchParams().get('new') === '1');
  const [login, setLogin] = useState<NewLogin | null>(null);
  return (
    <>
      <PageHeader title={t('Companies')}><form role="search" className="w-full max-w-xs max-sm:order-last" onSubmit={(e) => { e.preventDefault(); list.go({ q: q.trim() }); }}><Input type="search" aria-label={t('Search')} placeholder={t('Name, owner or email')} value={q} onChange={(e) => setQ(e.target.value)} /></form><FilterButton list={list} filters={filters} sorts={[['name', 'Name'], ['plan', 'Plan'], ['ends_on', 'Plan end'], ['users', 'Users'], ['status', 'Status'], ['created_at', 'Created']]} /><Button variant="primary" disabled={!plans.data || !options.data} onClick={() => setCreating(true)}>{t('New company')}</Button></PageHeader>
      <FilterChips list={list} filters={filters} className="border-b border-line px-5 py-3" />
      {!data ? <Loading error={error} /> : !data.rows.length ? <Empty title={t(list.kept ? 'No company matches' : 'No companies yet')}>{!list.kept && t('Create the first one. Its owner gets a temporary password.')}</Empty> :
        <Table sort={sorting(list)} head={[[t('Name'), 'name'], t('Owner'), [t('Plan'), 'plan'], [t('Plan end'), 'ends_on'], [t('Users'), 'users'], [t('Status'), 'status'], [t('Created'), 'created_at']]}>{data.rows.map((c) => <tr key={c.id}><Td><Link href={`/platform/companies/${c.id}`} className="font-medium text-brand hover:underline">{c.name}</Link><p className="text-muted">{options.data?.sectors.find((s) => s.key === c.sector)?.name}</p></Td><Td><div><p>{c.owner?.name}</p><p className="text-muted">{c.owner?.email}</p></div></Td>
          <Td>{c.plan?.name}</Td><Td><Ends on={c.ends_on} /></Td><Td className="tabular-nums">{c.user_count} / {c.plan?.max_users}</Td><Td>{c.status === 'active' ? <Badge tone="green">{t('Active')}</Badge> : <Badge tone="red">{t('Suspended')}</Badge>}{c.support && <span className="ms-1.5" title={c.support.reason}><Badge tone="amber">{t('Support allowed')}</Badge></span>}</Td><Td>{date(c.created_at)}</Td></tr>)}</Table>}
      {data && <Pager t={t} page={list.page} size={25} total={data.total} onPage={(n) => list.go({ page: String(n) })} />}
      {creating && plans.data && options.data && <NewCompany plans={plans.data.filter((p) => p.is_active)} options={options.data} onClose={() => { setCreating(false); router.replace('/platform/companies'); }} onSaved={async (s) => { setCreating(false); setLogin({ title: t('Company created'), email: s.owner_email, temporary_password: s.temporary_password }); await reload(); }} />}
      {login && <LoginGiven login={login} onClose={() => { setLogin(null); router.replace('/platform/companies'); }} />}
    </>
  );
}
function NewCompany({ plans, options, onClose, onSaved }: { plans: Plan[]; options: Options; onClose: () => void; onSaved: (s: { owner_email: string; temporary_password: string }) => Promise<void> }) {
  const { t } = useMe();
  const [v, set] = useState({ name: '', sector: 'general', currency: 'QAR', plan_id: plans[0]?.id ?? '', ends_on: '', owner_name: '', owner_email: '' });
  const { run, busy, error, fields } = useAction();
  const text = (k: 'name' | 'owner_name' | 'owner_email', label: string, type = 'text') => <Field label={t(label)} required error={fields[k]}>{(p) => <Input {...p} type={type} required value={v[k]} onChange={(e) => set({ ...v, [k]: e.target.value })} />}</Field>;
  const pick = (k: 'sector' | 'currency' | 'plan_id', label: string, list: [string, string][], hint?: string) => <Field label={t(label)} hint={hint && t(hint)} error={fields[k]}>{(p) => <Select {...p} value={v[k]} onChange={(e) => set({ ...v, [k]: e.target.value })}>{list.map(([a, b]) => <option key={a} value={a}>{b}</option>)}</Select>}</Field>;
  return <Dialog title={t('New company')} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => onSaved(await api('POST', '/platform/companies', { ...v, ends_on: v.ends_on || null }))); }}>{text('name', 'Company name')}{pick('sector', 'Sector', options.sectors.map((s) => [s.key, t(s.name)]), 'Sets which modules start switched on. The company can change them.')}{pick('currency', 'Currency', options.currencies.map((c) => [c, c]))}{pick('plan_id', 'Plan', plans.map((p) => [p.id, p.name]))}<Field label={t('Paid until')} hint={t('Leave empty for no end date')} error={fields.ends_on}>{(p) => <Input {...p} type="date" value={v.ends_on} onChange={(e) => set({ ...v, ends_on: e.target.value })} />}</Field>{text('owner_name', 'Owner’s name')}{text('owner_email', 'Owner’s email', 'email')}<ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Create company')}</Button></div></form></Dialog>;
}
