'use client';
import Link from 'next/link';
import { useMe } from '@/components/me';
import { cx, Loading, PageHeader, useLoad } from '@/components/ui';

interface Brief { id: string; name: string }
interface Data {
  companies: { active: number; suspended: number; new: number; in_use: number }; users: number;
  months: { month: string; added: number }[]; plans: { id: string; name: string; companies: number }[];
  ai: { month: string; last_month: string; top: (Brief & { cost: string })[] };
  paid: (Brief & { plan: string; ends_on: string })[]; quiet: (Brief & { last_seen_at: string | null })[]; full: (Brief & { users: number; max_users: number })[];
  services: { messages: boolean; ai: boolean; ai_held: 'limit' | 'problem' | null; ai_near: boolean }; recent: { id: string; summary: string; user_name: string; created_at: string }[];
}
const card = 'rounded-lg border border-line bg-white';
const head = 'border-b border-line px-5 py-3 text-base font-medium';
const usd = (v: string) => `$${Number(v).toFixed(2)}`;
export default function PlatformDashboard() {
  const { t, date, user, today } = useMe();
  const { data, error } = useLoad<Data>('/platform/dashboard');
  if (!data) return <><PageHeader title={t('Dashboard')} /><Loading error={error} /></>;
  const { companies: c } = data;
  const most = Math.max(1, ...data.months.map((m) => m.added));
  const tiles: [string, number | string, string, string][] = [
    ['Active companies', c.active, `${c.new} ${t('new this month')}`, '/platform/companies?status=active'],
    ['Used in the last 7 days', c.in_use, `${t('of')} ${c.active} ${t('active')}`, '/platform/companies?status=active'],
    ['Users', data.users, t('in active companies'), '/platform/companies?sort=-users'],
    ['Suspended', c.suspended, t('cannot sign in'), '/platform/companies?status=suspended'],
  ];
  const list = <T extends Brief>(title: string, rows: T[], side: (r: T) => [string, string?], more?: string) => !!rows.length && <section className={card}><h2 className={cx(head, 'flex')}>{t(title)}{more && <Link href={more} className="ms-auto text-[13px] font-normal text-brand">{t('See all')}</Link>}</h2><ul className="divide-y divide-line px-5">{rows.map((r) => { const [text, tone] = side(r); return <li key={r.id}><Link href={`/platform/companies/${r.id}`} className="flex justify-between gap-4 py-3 hover:text-brand"><span className="truncate">{r.name}</span><span className={cx('shrink-0 tabular-nums', tone ?? 'text-muted')}>{text}</span></Link></li>; })}</ul></section>;
  const missing = [!data.services.messages && 'WhatsApp and email are not connected yet, so nothing can be sent. The README says how to connect them.', !data.services.ai && 'The AI key is not set yet, so Ask and the agents do not work. Set it under AI.', data.services.ai && data.services.ai_held === 'limit' && 'The AI reached a limit and stands still for every company. Look under AI.', data.services.ai && data.services.ai_held === 'problem' && 'The AI service refuses the key or does not answer. Look under AI.', data.services.ai && data.services.ai_near && 'More than 80% of a limit of the AI is used. Look under AI.'].filter((x) => x !== false);
  return (
    <>
      <PageHeader title={`${t('Hello')}, ${user.name}`}><Link href="/platform/companies?new=1" className="inline-flex h-8.5 shrink-0 items-center rounded-md bg-brand px-3 font-medium text-white hover:bg-brand-dark">{t('New company')}</Link></PageHeader>
      <div className="grid gap-5 p-5 lg:grid-cols-2">
        <dl className={cx(card, 'grid grid-cols-2 lg:col-span-2 lg:grid-cols-4')}>{tiles.map(([label, n, note, href], i) => <Link key={label} href={href} className={cx('p-5 hover:bg-side', i % 2 === 1 && 'border-s border-line', i > 1 && 'border-t border-line lg:border-t-0', i === 2 && 'lg:border-s')}><dt className="text-muted">{t(label)}</dt><dd className="mt-1 text-xl font-medium tabular-nums">{n}</dd><dd className="mt-1 text-xs text-muted">{note}</dd></Link>)}</dl>
        {!!missing.length && <section className="rounded-lg border border-amber-200 bg-amber-50 px-5 py-4 text-amber-900 lg:col-span-2"><ul className="space-y-1">{missing.map((x) => <li key={x}>{t(x)}</li>)}</ul></section>}
        <section className={card}><h2 className={head}>{t('New companies')}</h2><ol className="flex h-44 items-end gap-3 px-5 pt-6 pb-3">{data.months.map((m) => <li key={m.month} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end"><span className="mb-1 text-xs tabular-nums">{m.added}</span><span aria-hidden className="w-full max-w-10 rounded-t bg-brand" style={{ height: `${(m.added / most) * 70}%`, minHeight: m.added ? 4 : 1 }} /><span className="mt-2 text-xs text-muted">{new Date(`${m.month}-15`).toLocaleDateString(user.language === 'ar' ? 'ar-QA' : 'en-GB', { month: 'short' })}</span></li>)}</ol></section>
        <section className={card}><h2 className={cx(head, 'flex')}>{t('Companies on each plan')}<Link href="/platform/plans" className="ms-auto text-[13px] font-normal text-brand">{t('Plans')}</Link></h2><ul className="divide-y divide-line px-5">{data.plans.map((p) => <li key={p.id}><Link href={`/platform/companies?plan_id=${p.id}`} className="flex justify-between gap-4 py-3 hover:text-brand"><span className="truncate">{p.name}</span><b className="tabular-nums">{p.companies}</b></Link></li>)}</ul></section>
        {list('Plans ending', data.paid, (r) => { const over = r.ends_on.slice(0, 10) < today; return [`${t(over ? 'ended' : 'until')} ${date(`${r.ends_on.slice(0, 10)}T12:00:00Z`)}`, over ? 'text-red-700' : 'text-amber-700']; }, '/platform/companies?sort=ends_on')}
        {list('At the limit of users', data.full, (r) => [`${r.users} / ${r.max_users}`, 'text-amber-700'])}
        {list('Not used for 14 days', data.quiet, (r) => [r.last_seen_at ? date(r.last_seen_at) : t('never')])}
        <section className={card}><h2 className={cx(head, 'flex')}>{t('AI cost')}<Link href="/platform/usage" className="ms-auto text-[13px] font-normal text-brand">{t('Usage')}</Link></h2><dl className="grid grid-cols-2 p-5"><div><dt className="text-muted">{t('This month')}</dt><dd className="mt-1 text-xl font-medium tabular-nums">{usd(data.ai.month)}</dd></div><div className="border-s border-line ps-5"><dt className="text-muted">{t('Last month')}</dt><dd className="mt-1 text-xl font-medium tabular-nums">{usd(data.ai.last_month)}</dd></div></dl>{!!data.ai.top.length && <ul className="divide-y divide-line border-t border-line px-5">{data.ai.top.map((r) => <li key={r.id}><Link href={`/platform/companies/${r.id}`} className="flex justify-between gap-4 py-3 hover:text-brand"><span className="truncate">{r.name}</span><span className="tabular-nums">{usd(r.cost)}</span></Link></li>)}</ul>}</section>
        {!!data.recent.length && <section className={card}><h2 className={cx(head, 'flex')}>{t('Latest activity')}<Link href="/platform/activity" className="ms-auto text-[13px] font-normal text-brand">{t('See all')}</Link></h2><ul className="divide-y divide-line px-5">{data.recent.map((r) => <li key={r.id} className="py-3"><p>{r.summary}</p><p className="text-xs text-muted">{r.user_name}, {date(r.created_at, true)}</p></li>)}</ul></section>}
      </div>
    </>
  );
}
