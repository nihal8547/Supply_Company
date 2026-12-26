'use client';
import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { useMe } from '@/components/me';
import { cx, Loading, useLoad } from '@/components/ui';

interface Sum { count: number; total: string; open: string }
interface Data { receivable?: Sum; current?: { open: string; late_percent: string }; overdue?: Sum; sales_today?: Sum; sales_month?: Sum; enquiries?: number; quotations?: number; sales_orders?: number; purchase_orders?: number; payable?: string; deliveries?: number; low_stock?: { count: number; items: { id: string; name: string; unit: string; on_hand: string }[] }; expiring?: number; papers?: { id: string; type: 'vehicle' | 'driver'; kind: string; name: string; expires_on: string; days_left: number }[]; to_confirm?: number; cheques_due?: number; money?: string; tasks?: { id: string; title: string; due_at: string | null }[]; set_up: boolean }

const STEPS = [
  { need: 'company:edit', href: '/company', title: 'Company details', text: 'Name, CR number, currency, branches and document numbers.' },
  { need: 'users:view', href: '/users', title: 'Users & Roles', text: 'Add your team and decide what each person can see and do.' },
  { need: 'modules:edit', href: '/modules', title: 'Modules & Sidebar', text: 'Switch off what you do not use. It disappears from every page.' },
  { need: 'items:create', href: '/items/import', title: 'Import your items', text: 'From Excel or CSV, with prices and barcodes. Or add them one by one.' },
  { need: 'customers:create', href: '/customers/import', title: 'Import your customers', text: 'With their credit limits and payment terms.' },
  { need: 'approval_rules:view', href: '/approval-rules', title: 'Approval Rules', text: 'Everything needs a person’s approval until you add rules here.' },
];
export default function Dashboard() {
  const { user, company, can, t, money, date } = useMe();
  const router = useRouter();
  const { data, error } = useLoad<Data>(user.is_platform_admin ? null : '/dashboard');
  useEffect(() => { if (user.is_platform_admin) router.replace('/platform/companies'); }, [user, router]);
  if (user.is_platform_admin) return null;
  if (!data) return <Loading error={error} />;
  const steps = data.set_up ? [] : STEPS.filter((s) => can(s.need));
  const open = ([['Open enquiries', data.enquiries, '/enquiries'], ['Quotations waiting for an answer', data.quotations, '/quotations'], ['Orders to deliver or invoice', data.sales_orders, '/sales-orders'], ['Deliveries on the way', data.deliveries, '/delivery-notes?status=open'], ['Purchase orders to receive', data.purchase_orders, '/purchase-orders?status=open'], ['Payments to check', data.to_confirm, '/payments-received?status=draft'], ['Cheques due within 7 days', data.cheques_due, '/cheques?status=open'], ['Batches that expire within 30 days', data.expiring, '/batches?show=expiring&days=30']] as const).filter(([, n]) => n !== undefined);
  const count = (n: number) => `${n} ${n === 1 ? 'invoice' : 'invoices'}`;
  const card = 'overflow-hidden rounded-lg border border-line bg-white';
  const head = 'border-b border-line bg-side px-5 py-3 text-[15px] font-semibold';
  return (
    <div className="min-h-full">
      <header className="flex items-center gap-4 border-b border-line bg-side px-6 py-6"><span aria-hidden className="grid size-11 place-items-center rounded-md border border-line bg-white text-lg font-semibold text-brand">{company?.name[0]}</span><div><h1 className="text-lg font-semibold">Hello, {user.name}</h1><p className="text-muted">{company?.name}</p></div></header>
      <div className="grid items-start gap-5 p-6 max-md:p-4 lg:grid-cols-2">
        {data.receivable && <section className={card}><h2 className={head}>Total receivables</h2><div className="p-5">
          <p className="text-muted">Unpaid invoices: <b className="text-ink">{money(data.receivable.open, true)}</b></p>
          <div role="img" aria-label={`${data.current!.late_percent}% is overdue`} className="mt-3 flex h-2.5 overflow-hidden rounded-full bg-line">{Number(data.receivable.open) > 0 && <><span className="flex-1 bg-brand" /><span className="bg-orange-500" style={{ width: `${data.current!.late_percent}%` }} /></>}</div>
          <dl className="mt-5 grid grid-cols-2"><Link href="/invoices?status=posted"><dt className="text-xs font-medium text-brand uppercase">Current</dt><dd className="mt-1 text-xl font-medium tabular-nums">{money(data.current!.open)}</dd></Link><Link href="/invoices?status=overdue" className="border-s border-line ps-5"><dt className="text-xs font-medium text-orange-700 uppercase">Overdue</dt><dd className="mt-1 text-xl font-medium tabular-nums">{money(data.overdue?.open)}</dd></Link></dl></div></section>}
        {data.sales_month && <section className={card}><h2 className={head}>Sales</h2><dl className="grid grid-cols-2 p-5"><div><dt className="text-muted">Today</dt><dd className="mt-1 text-xl font-medium tabular-nums">{money(data.sales_today?.total)}</dd><dd className="mt-1 text-xs text-muted">{count(data.sales_today?.count ?? 0)}</dd></div><div className="border-s border-line ps-5"><dt className="text-muted">This month</dt><dd className="mt-1 text-xl font-medium tabular-nums">{money(data.sales_month.total)}</dd><dd className="mt-1 text-xs text-muted">{count(data.sales_month.count)}</dd></div></dl></section>}
        {data.payable !== undefined && <section className={card}><h2 className={head}>Total payables</h2><Link href="/bills?status=unpaid" className="block p-5"><span className="text-muted">Unpaid bills: </span><b className="tabular-nums">{money(data.payable, true)}</b></Link></section>}
        {data.money !== undefined && <section className={card}><h2 className={head}>Cash and bank</h2><Link href="/banking" className="block p-5"><span className="text-muted">Balance in the books: </span><b className="tabular-nums">{money(data.money, true)}</b></Link></section>}
        {!!open.length && <section className={card}><h2 className={head}>In progress</h2><ul className="divide-y divide-line px-5">{open.map(([name, n, href]) => <li key={href}><Link href={href} className="flex justify-between py-3 hover:text-brand"><span>{name}</span><b className="tabular-nums">{n}</b></Link></li>)}</ul></section>}
        {!!data.low_stock?.count && <section className={card}><h2 className={cx(head, 'flex')}>Running low<Link href="/stock?show=low" className="ms-auto text-[13px] font-normal text-brand">See all {data.low_stock.count}</Link></h2><ul className="divide-y divide-line px-5">{data.low_stock.items.map((x) => <li key={x.id}><Link href={`/stock/${x.id}?show=low`} className="flex justify-between gap-4 py-3 hover:text-brand"><span className="truncate">{x.name}</span><span className="shrink-0 text-orange-700 tabular-nums">{Number(x.on_hand)} {x.unit}</span></Link></li>)}</ul></section>}
        {!!data.papers?.length && <section className={card}><h2 className={head}>Vehicle papers to renew</h2><ul className="divide-y divide-line px-5">{data.papers.map((x) => <li key={x.id + x.kind}><Link href={`/${x.type}s/${x.id}`} className="flex justify-between gap-4 py-3 hover:text-brand"><span className="truncate">{x.name}: {x.kind}</span><span className={cx('shrink-0', x.days_left < 0 ? 'text-red-700' : 'text-amber-700')}>{x.days_left < 0 ? 'expired' : 'until'} {date(x.expires_on)}</span></Link></li>)}</ul></section>}
        {data.tasks && <section className={card}><h2 className={head}>Your tasks</h2>{data.tasks.length ? <ul className="divide-y divide-line px-5">{data.tasks.map((x) => <li key={x.id}><Link href="/tasks" className="flex justify-between gap-4 py-3 hover:text-brand"><span className="truncate">{x.title}</span><span className={cx('shrink-0', x.due_at && new Date(x.due_at) < new Date() ? 'text-red-700' : 'text-muted')}>{x.due_at ? date(x.due_at) : ''}</span></Link></li>)}</ul> : <p className="p-5 text-muted">Nothing to do right now.</p>}</section>}
        {!!steps.length && <section className={cx(card, 'lg:col-span-2')}><h2 className={head}>Set up your company</h2><ul className="divide-y divide-line px-5">{steps.map((s) => <li key={s.href}><Link href={s.href} className="group flex items-center gap-4 py-3.5"><div className="me-auto"><p className="font-medium group-hover:text-brand">{t(s.title)}</p><p className="text-muted">{s.text}</p></div><ArrowRight size={17} className="text-muted rtl:rotate-180" /></Link></li>)}</ul></section>}
      </div>
    </div>
  );
}
