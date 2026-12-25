'use client';
import { Target } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { sorting, useList } from '@/components/filters';
import { useMe } from '@/components/me';
import { FormPage } from '@/components/records';
import { Card, Change, monthName, MonthSelect, Progress, ReportTools, SalesColumns } from '@/components/reports/parts';
import { Button, Empty, ErrorNote, Field, FormFoot, Input, linkButton, Loading, PageHeader, RecordHeader, Section, Select, Table, Td, useAction, useLoad } from '@/components/ui';
import { api } from '@/lib/api';

interface Figures { sales: string; profit?: string; collected: string; invoices: number; quotations: number; won: number; won_percent: string | null; target: string | null; achieved_percent: string | null; left: string | null; previous: string; change_percent: string | null }
interface Compared { month: string; running: boolean; compared_with: { from: string; to: string }; cost: boolean }
interface Team extends Compared { own: boolean; rows: (Figures & { id: string; name: string })[]; totals: Figures; trend: { month: string; sales: string; target: string }[] }
interface Person extends Compared { id: string; name: string; now: Figures; months: (Figures & { month: string })[]; customers: { id: string; name: string; sales: string }[] }

export default function SalesPerformance() {
  const slug = (useParams().slug as string[] | undefined)?.[0];
  return slug === 'targets' ? <Targets /> : slug ? <OnePerson id={slug} /> : <TeamPage />;
}
/** While a month runs, it is compared with the same days of the month before. */
function Against({ r }: { r: Compared }) {
  const { date } = useMe();
  return <p className="px-5 pt-4 text-muted">Sales are posted invoices without tax, less credit notes. {r.running ? `Growth compares this month so far with ${date(r.compared_with.from)} to ${date(r.compared_with.to)}.` : 'Growth compares with the month before.'}</p>;
}
function Cards({ f, cost }: { f: Figures; cost: boolean }) {
  const { money } = useMe();
  return <dl className="mt-4 grid border-y border-line sm:grid-cols-2 lg:grid-cols-4">
    <Card title="Sales">{money(f.sales, true)}<p className="mt-1 text-[13px] font-normal"><Change value={f.change_percent} /></p></Card>
    <Card title="Target">{f.target ? money(f.target, true) : 'Not set'}{f.target && <div className="mt-1.5 text-[13px] font-normal"><Progress percent={f.achieved_percent} /></div>}{Number(f.left) > 0 && <p className="mt-1 text-xs font-normal text-muted">{money(f.left, true)} to go</p>}</Card>
    <Card title="Quotations won">{f.won} of {f.quotations}{f.won_percent && <p className="mt-1 text-[13px] font-normal text-muted">{f.won_percent}%</p>}</Card>
    <Card title={cost ? 'Gross profit' : 'Collected'}>{money(cost ? f.profit : f.collected, true)}{cost && <p className="mt-1 text-xs font-normal text-muted">{money(f.collected, true)} collected</p>}</Card>
  </dl>;
}
function TeamPage() {
  const { t, can, money, today } = useMe();
  const list = useList(['month']);
  const month = list.value('month') || today.slice(0, 7);
  const path = `/sales-performance?${new URLSearchParams({ month, ...(list.sort && { sort: list.sort }) })}`;
  const { data, error } = useLoad<Team>(path);
  return <>
    <PageHeader title={t('Sales Performance')}><MonthSelect value={month} onChange={(m) => list.go({ month: m })} />{can('sales_performance:edit') && <Link href={`/sales-performance/targets?month=${month}`} className={linkButton}><Target size={16} />Set targets</Link>}<ReportTools module="sales_performance" path={path} /></PageHeader>
    {!data ? <Loading error={error} /> : <>
      <Against r={data} /><Cards f={data.totals} cost={data.cost} />
      <h2 className="px-5 pt-7 pb-3 text-base font-semibold">{data.own ? 'You' : 'Salespeople'}</h2>
      {data.rows.length ? <Table sort={sorting(list)} head={[['Name', 'name'], ['Sales', 'sales'], ['Growth', 'change_percent'], ['Target', 'target'], ['Reached', 'achieved_percent'], ['Invoices', 'invoices'], ['Quotations', 'quotations'], ['Won', 'won_percent'], ['Collected', 'collected'], ...(data.cost ? [['Profit', 'profit'] as [string, string]] : [])]}>{data.rows.map((r) => <tr key={r.id}>
        <Td className="font-medium">{r.id === 'none' ? r.name : <Link className="text-brand hover:underline" href={`/sales-performance/${r.id}?month=${month}`}>{r.name}</Link>}</Td><Td className="font-medium tabular-nums">{money(r.sales)}</Td><Td><Change value={r.change_percent} /></Td><Td className="tabular-nums">{r.target ? money(r.target) : '–'}</Td><Td><Progress percent={r.achieved_percent} /></Td><Td className="tabular-nums">{r.invoices}</Td><Td className="tabular-nums">{r.quotations}</Td><Td className="tabular-nums">{r.won_percent ? `${r.won_percent}%` : '–'}</Td><Td className="tabular-nums">{money(r.collected)}</Td>{data.cost && <Td className="tabular-nums">{money(r.profit)}</Td>}</tr>)}</Table> : <Empty title="No salespeople yet">Give people a sales role in Users & Roles. They appear here with their sales.</Empty>}
      <h2 className="px-5 pt-8 pb-4 text-base font-semibold">Last six months</h2><SalesColumns months={data.trend} />
    </>}
  </>;
}
function OnePerson({ id }: { id: string }) {
  const { money, today } = useMe();
  const router = useRouter();
  const list = useList(['month']);
  const month = list.value('month') || today.slice(0, 7);
  const { data, error } = useLoad<Person>(`/sales-performance/people/${id}?month=${month}`);
  if (!data) return <Loading error={error} />;
  return <>
    <RecordHeader title={data.name} sub="Sales performance" onClose={() => router.push(`/sales-performance?month=${month}`)}><MonthSelect value={month} onChange={(m) => list.go({ month: m })} /></RecordHeader>
    <Against r={data} /><Cards f={data.now} cost={data.cost} />
    <h2 className="px-5 pt-8 pb-4 text-base font-semibold">Twelve months</h2><SalesColumns months={data.months} />
    <Table head={['Month', 'Sales', 'Growth', 'Target', 'Reached', 'Invoices', 'Quotations won', 'Collected', ...(data.cost ? ['Profit'] : [])]}>{[...data.months].reverse().map((m) => <tr key={m.month}><Td className="font-medium">{monthName(m.month)}</Td><Td className="tabular-nums">{money(m.sales)}</Td><Td><Change value={m.change_percent} /></Td><Td className="tabular-nums">{m.target ? money(m.target) : '–'}</Td><Td><Progress percent={m.achieved_percent} /></Td><Td className="tabular-nums">{m.invoices}</Td><Td className="tabular-nums">{m.won} of {m.quotations}</Td><Td className="tabular-nums">{money(m.collected)}</Td>{data.cost && <Td className="tabular-nums">{money(m.profit)}</Td>}</tr>)}</Table>
    {!!data.customers.length && <Section title={`Best customers in ${monthName(data.month, true)}`}><Table head={['Customer', 'Sales']}>{data.customers.map((c) => <tr key={c.id}><Td><Link className="text-brand hover:underline" href={`/customers/${c.id}`}>{c.name}</Link></Td><Td className="tabular-nums">{money(c.sales)}</Td></tr>)}</Table></Section>}
  </>;
}
function Targets() {
  const { t, money, today } = useMe();
  const router = useRouter();
  const list = useList(['month']);
  const month = list.value('month') || today.slice(0, 7);
  const { data, error } = useLoad<{ month: string; rows: { user_id: string; name: string; amount: string | null; last_month: string | null }[] }>(`/sales-performance/targets?month=${month}`);
  const [v, setV] = useState<Record<string, string>>({});
  const [months, setMonths] = useState('1');
  useEffect(() => { if (data) setV(Object.fromEntries(data.rows.map((r) => [r.user_id, r.amount ? String(Number(r.amount)) : '']))); }, [data]);
  const { run, busy, error: failed } = useAction();
  const back = `/sales-performance?month=${month}`;
  return <FormPage title="Set sales targets" back={back}>
    {!data ? <Loading error={error} /> : <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('PUT', '/sales-performance/targets', { month, months: Number(months), rows: data.rows.map((r) => ({ user_id: r.user_id, amount: v[r.user_id] || null })) }); router.push(back); }); }}>
      <div className="grid max-w-2xl gap-4 sm:grid-cols-2"><Field label="From month">{() => <MonthSelect ahead={12} value={month} onChange={(m) => list.go({ month: m })} />}</Field><Field label="Use the same targets for">{(p) => <Select {...p} value={months} onChange={(e) => setMonths(e.target.value)}>{[1, 2, 3, 6, 12].map((n) => <option key={n} value={n}>{n === 1 ? 'This month only' : `${n} months`}</option>)}</Select>}</Field></div>
      <p className="text-muted">Sales to reach in a month, without tax. Leave it empty for no target.</p>
      {data.rows.length ? <Table head={['Name', 'Target', 'Month before']}>{data.rows.map((r) => <tr key={r.user_id}><Td className="font-medium">{r.name}</Td><Td><Input aria-label={`Target of ${r.name}`} className="w-40" inputMode="decimal" pattern="\d+(\.\d{1,4})?" value={v[r.user_id] ?? ''} onChange={(e) => setV({ ...v, [r.user_id]: e.target.value })} /></Td><Td className="text-muted tabular-nums">{r.last_month ? money(r.last_month) : '–'}</Td></tr>)}</Table> : <Empty title="No salespeople yet">Give people a sales role in Users & Roles first.</Empty>}
      <ErrorNote error={failed} /><FormFoot><Button type="submit" variant="primary" busy={busy} disabled={!data.rows.length}>{t('Save')}</Button><Button onClick={() => router.push(back)}>{t('Cancel')}</Button></FormFoot>
    </form>}
  </FormPage>;
}
