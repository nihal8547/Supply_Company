'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { useMe } from '@/components/me';
import { Ends, LoginGiven, type NewLogin, type Plan } from '@/components/platform';
import { Badge, Button, Confirm, cx, Dialog, ErrorNote, Field, Input, Loading, PageHeader, Section, Select, Table, Td, useAction, useLoad } from '@/components/ui';
import { api } from '@/lib/api';
import { openSupport } from '@/lib/support';

interface User { id: string; name: string; email: string; is_owner: boolean; status: string; last_login_at: string | null; locked: boolean; must_change_password: boolean }
interface Company {
  id: string; name: string; sector: string; status: 'active' | 'suspended'; phone: string | null; email: string | null; cr_number: string | null; created_at: string; currency: string | null;
  plan: (Plan & { max_whatsapp_numbers: number; monthly_ai_budget: string }) | null; starts_on: string | null; ends_on: string | null; support: { expires_at: string; reason: string } | null;
  users: User[]; usage: { month: string; tokens: string; cost: string }[]; used: { users: number; whatsapp_numbers: number; ai: string; messages: number };
}
type Open = 'plan' | 'name' | 'owner' | 'suspend' | 'activate' | 'reset' | null;
const n = (v: string | number) => Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 });
export default function CompanyPage() {
  const { t, date } = useMe();
  const { id } = useParams<{ id: string }>();
  const { data: c, error, reload } = useLoad<Company>(`/platform/companies/${id}`);
  const options = useLoad<{ sectors: { key: string; name: string }[] }>('/platform/options');
  const [open, setOpen] = useState<Open>(null);
  const [login, setLogin] = useState<NewLogin | null>(null);
  const close = () => setOpen(null);
  const save = async (body: object, path = '') => { await api('PATCH', `/platform/companies/${id}${path}`, body); await reload(); };
  if (!c) return <Loading error={error} />;
  const owner = c.users.find((u) => u.is_owner);
  const row = (label: string, value: React.ReactNode) => <div className="flex justify-between gap-4 py-2.5"><dt className="text-muted">{t(label)}</dt><dd className="text-end">{value || '–'}</dd></div>;
  const limit = (label: string, used: string | number, max: string | number, unit = '') => { const share = Number(max) ? Math.min(1, Number(used) / Number(max)) : Number(used) ? 1 : 0; return <div><div className="flex justify-between gap-4"><span>{t(label)}</span><span className="tabular-nums">{unit}{n(used)} {t('of')} {unit}{n(max)}</span></div><div className="mt-1.5 h-1.5 overflow-hidden rounded bg-line"><div className={cx('h-full', share >= 1 ? 'bg-amber-600' : 'bg-brand')} style={{ width: `${share * 100}%` }} /></div></div>; };
  return (
    <>
      <PageHeader title={c.name}>{c.support && <Button onClick={() => openSupport(c.id)}>{t('Open the company')}</Button>}<Button onClick={() => setOpen('name')}>{t('Edit')}</Button>{c.status === 'active' ? <Button variant="danger" onClick={() => setOpen('suspend')}>{t('Suspend')}</Button> : <Button variant="primary" onClick={() => setOpen('activate')}>{t('Activate')}</Button>}</PageHeader>
      <div className="border-b border-line px-5 py-2.5"><Link href="/platform/companies" className="text-brand hover:underline">{t('Companies')}</Link></div>
      <div className="grid lg:grid-cols-2 lg:divide-x lg:divide-line rtl:lg:divide-x-reverse">
        <Section title={t('Company')}><dl className="divide-y divide-line">{row('Status', c.status === 'active' ? <Badge tone="green">{t('Active')}</Badge> : <Badge tone="red">{t('Suspended')}</Badge>)}{row('Sector', options.data?.sectors.find((s) => s.key === c.sector)?.name)}{row('Currency', c.currency)}{row('CR number', c.cr_number)}{row('Phone', c.phone && <span dir="ltr">{c.phone}</span>)}{row('Email', c.email)}{row('Created', date(c.created_at))}{row('Support access', c.support ? `${t('until')} ${date(c.support.expires_at, true)}: ${c.support.reason}` : t('Not allowed. The owner can allow it in Settings, Support access.'))}</dl></Section>
        <Section title={t('Plan')} action={<Button onClick={() => setOpen('plan')}>{t('Change')}</Button>}><dl className="divide-y divide-line">{row('Plan', c.plan?.name)}{row('From', c.starts_on && date(`${c.starts_on.slice(0, 10)}T12:00:00Z`))}{row('Paid until', <Ends on={c.ends_on} />)}</dl>{c.plan && <div className="mt-5 space-y-4">{limit('Users', c.used.users, c.plan.max_users)}{limit('WhatsApp numbers', c.used.whatsapp_numbers, c.plan.max_whatsapp_numbers)}{limit('AI this month', c.used.ai, c.plan.monthly_ai_budget, '$')}</div>}</Section>
      </div>
      <Section title={t('Users')} action={owner && <div className="flex flex-wrap gap-2"><Button onClick={() => setOpen('owner')}>{t('Change the owner')}</Button><Button onClick={() => setOpen('reset')}>{t('New password for the owner')}</Button></div>}>
        <div className="-mx-5"><Table head={[t('Name'), t('Email'), t('Status'), t('Last sign-in')]}>{c.users.map((u) => <tr key={u.id}><Td className="font-medium">{u.name}{u.is_owner && <span className="ms-1.5"><Badge>{t('Owner')}</Badge></span>}</Td><Td>{u.email}</Td><Td>{u.status !== 'active' ? <Badge tone="red">{t('Blocked')}</Badge> : u.locked ? <Badge tone="amber">{t('Locked after wrong passwords')}</Badge> : <Badge tone="green">{t('Active')}</Badge>}</Td><Td>{u.last_login_at ? date(u.last_login_at, true) : t('Never')}</Td></tr>)}</Table></div>
      </Section>
      <Section title={t('Use')} description={t('Only how much is used. What is inside stays private to the company.')}><p className="mb-4">{t('Messages sent this month')}: <b className="tabular-nums">{c.used.messages}</b></p>{!!c.usage.length && <div className="-mx-5"><Table head={[t('Month'), t('AI (tokens)'), t('Cost')]}>{c.usage.map((u) => <tr key={u.month}><Td>{u.month}</Td><Td className="tabular-nums">{n(u.tokens)}</Td><Td className="tabular-nums">${Number(u.cost).toFixed(2)}</Td></tr>)}</Table></div>}</Section>

      {open === 'plan' && <PlanForm c={c} onClose={close} onSave={save} />}
      {open === 'name' && <Small title="Edit" fields={[['name', 'Company name', c.name]]} onClose={close} onSave={save} />}
      {open === 'owner' && owner && <Small title="Change the owner" note="If the email changes, the owner is signed out and signs in with the new email and the same password." fields={[['name', 'Owner’s name', owner.name], ['email', 'Owner’s email', owner.email]]} onClose={close} onSave={(b) => save(b, '/owner')} />}
      {open === 'suspend' && <Confirm t={t} danger title={`${t('Suspend')} ${c.name}?`} action={t('Suspend')} onClose={close} onConfirm={() => save({ status: 'suspended' })}>{t('Nobody in this company can work until you activate it again. No data is lost.')}</Confirm>}
      {open === 'activate' && <Confirm t={t} title={`${t('Activate')} ${c.name}?`} action={t('Activate')} onClose={close} onConfirm={() => save({ status: 'active' })}>{t('Everyone in this company can sign in and work again.')}</Confirm>}
      {open === 'reset' && owner && <Confirm t={t} title={t('New password for the owner')} action={t('Make a temporary password')} onClose={close} onConfirm={async () => { const r = await api<{ email: string; temporary_password: string }>('POST', `/platform/companies/${id}/reset-owner`); setLogin({ title: t('New temporary password'), ...r }); await reload(); }}>{owner.name} ({owner.email}): {t('the old password stops working and every device is signed out.')}</Confirm>}
      {login && <LoginGiven login={login} onClose={() => setLogin(null)} />}
    </>
  );
}
function PlanForm({ c, onClose, onSave }: { c: Company; onClose: () => void; onSave: (b: object) => Promise<void> }) {
  const { t } = useMe();
  const plans = useLoad<Plan[]>('/platform/plans');
  const [v, set] = useState({ plan_id: c.plan?.id ?? '', ends_on: c.ends_on?.slice(0, 10) ?? '' });
  const { run, busy, error, fields } = useAction();
  const next = plans.data?.find((p) => p.id === v.plan_id);
  return <Dialog title={t('Plan')} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await onSave({ ...v, ends_on: v.ends_on || null }); onClose(); }); }}>
    <Field label={t('Plan')} hint={next && next.max_users < c.used.users ? t('This plan allows fewer users than the company has. They keep working, but no new user can be added.') : undefined}>{(p) => <Select {...p} value={v.plan_id} onChange={(e) => set({ ...v, plan_id: e.target.value })}>{plans.data?.filter((x) => x.is_active || x.id === c.plan?.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>}</Field>
    <Field label={t('Paid until')} error={fields.ends_on} hint={t('Leave empty for no end date. The owner is told 14 days before. Nothing stops by itself: suspend the company if it does not pay.')}>{(p) => <Input {...p} type="date" value={v.ends_on} onChange={(e) => set({ ...v, ends_on: e.target.value })} />}</Field>
    <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>;
}
function Small({ title, note, fields: list, onClose, onSave }: { title: string; note?: string; fields: [key: string, label: string, value: string][]; onClose: () => void; onSave: (b: object) => Promise<void> }) {
  const { t } = useMe();
  const [v, set] = useState<Record<string, string>>(Object.fromEntries(list.map(([k, , x]) => [k, x])));
  const { run, busy, error, fields } = useAction();
  return <Dialog title={t(title)} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await onSave(v); onClose(); }); }}>{note && <p className="text-muted">{t(note)}</p>}{list.map(([k, label]) => <Field key={k} label={t(label)} required error={fields[k]}>{(p) => <Input {...p} type={k === 'email' ? 'email' : 'text'} required value={v[k]} onChange={(e) => set({ ...v, [k]: e.target.value })} />}</Field>)}<ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>;
}
