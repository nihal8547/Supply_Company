'use client';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import { FilterButton, FilterChips, sorting, useList, type Filter, type List, type SortKey } from '../filters';
import { useMe } from '../me';
import { pathOf } from '../paper';
import { cx, Empty, Input, Loading, PageHeader, Pager, Select, Table, Tabs, Td, useLoad } from '../ui';
import { monthName, ReportTools } from './parts';

const DATES: Filter[] = [{ name: 'from', label: 'From date', date: true }, { name: 'to', label: 'To date', date: true }];
const link = 'text-brand hover:underline';
const query = (o: Record<string, string>) => { const q = new URLSearchParams(Object.entries(o).filter(([, v]) => v)).toString(); return q && `?${q}`; };

/** The report as it is printed: company, name and period in the middle, figures under it. */
function Sheet({ title, period, page = 1, total = 0, children }: { title: string; period: string; page?: number; /** Rows of the whole report, when it comes in pages. */ total?: number; children: ReactNode }) {
  const { company } = useMe();
  return <article className="paper report pb-10"><header className="px-5 py-6 text-center"><p className="text-muted">{company?.name}</p><h2 className="mt-1 text-lg font-semibold">{title}</h2><p className="mt-1 text-muted">{period}</p></header>{children}{total > 100 && <p className="mt-3 hidden text-center text-muted print:block">Rows {(page - 1) * 100 + 1} to {Math.min(page * 100, total)} of {total}. The Excel file has all of them.</p>}</article>;
}
/** Common periods in one step. The dates are the company's own. */
function Period({ list, year = true }: { list: List; year?: boolean }) {
  const { today } = useMe();
  const [y, m] = today.split('-').map(Number) as [number, number];
  const at = (month: number, d: number) => new Date(Date.UTC(y, month, d)).toISOString().slice(0, 10);
  const quarter = Math.floor((m - 1) / 3) * 3;
  const choices: [string, string, string][] = [['This month', at(m - 1, 1), at(m, 0)], ['Last month', at(m - 2, 1), at(m - 1, 0)], ['This quarter', at(quarter, 1), at(quarter + 3, 0)], ['Last quarter', at(quarter - 3, 1), at(quarter, 0)], ['This year', at(0, 1), at(12, 0)], ['Last year', at(-12, 1), at(0, 0)]];
  const [from, to] = [list.value('from'), list.value('to')];
  const now = choices.findIndex(([, a, b]) => a === from && b === to);
  return <Select aria-label="Period" className="w-52 max-sm:w-40" value={!from && !to ? '' : now < 0 ? 'own' : now} onChange={(e) => { if (e.target.value !== 'own') { const c = choices[Number(e.target.value)]; list.go(e.target.value === '' ? { from: '', to: '' } : { from: c![1], to: c![2] }); } }}><option value="">{year ? 'Financial year so far' : 'This month so far'}</option>{choices.map(([label], i) => <option key={label} value={i}>{label}</option>)}{now < 0 && (from || to) && <option value="own">Own dates</option>}</Select>;
}
function useBetween() { const { date } = useMe(); return (d: { from: string; to: string }) => `${date(d.from)} to ${date(d.to)}`; }

// Financial
type Tab = 'profit-loss' | 'balance-sheet' | 'trial-balance' | 'cash-flow' | 'general-ledger';
const TABS: [Tab, string][] = [['profit-loss', 'Profit and Loss'], ['balance-sheet', 'Balance Sheet'], ['trial-balance', 'Trial Balance'], ['cash-flow', 'Cash Flow'], ['general-ledger', 'General Ledger']];
interface Row { id: string | null; code: string; name: string; amount: string }
interface Profit { from: string; to: string; income: Row[]; cost_of_sales: Row[]; expenses: Row[]; total_income: string; total_cost: string; gross_profit: string; total_expenses: string; net_profit: string; before: Profit | null }
interface Sheets { to: string; assets: Row[]; liabilities: Row[]; equity: Row[]; total_assets: string; total_liabilities: string; total_equity: string; total_claims: string }
interface Trial { to: string; rows: (Row & { debit: string; credit: string })[]; debit: string; credit: string }
interface Cash { from: string; to: string; opening: string; closing: string; change: string; money_in: Row[]; money_out: Row[] }
interface Ledger { from: string; to: string; account: { id: string; code: string; name: string }; opening: string; closing: string; total: number; lines: { journal_id: string; date: string; number: string; memo: string; source_type: string; source_id: string; party: string | null; debit: string; credit: string; balance: string }[] }

export function FinancialReportsPage() {
  const { t } = useMe();
  const router = useRouter();
  const slug = (useParams().slug as string[] | undefined)?.[0];
  const tab = TABS.find(([k]) => k === slug)?.[0] ?? 'profit-loss';
  const list = useList(['from', 'to', 'compare', 'account_id']);
  const v = (k: string) => list.value(k).split('~')[0]!;
  const range = { from: v('from'), to: v('to') };
  const at = tab === 'balance-sheet' || tab === 'trial-balance';
  const args = at ? { to: range.to } : tab === 'profit-loss' ? { ...range, compare: v('compare') } : tab === 'general-ledger' ? { ...range, account_id: v('account_id') } : range;
  const path = `/financial-reports/${tab}${query(args)}`;
  const ledger = tab === 'general-ledger';
  const ready = tab !== 'general-ledger' || !!v('account_id');
  const filters: Filter[] = at ? [{ name: 'to', label: 'As of', date: true }] : tab === 'profit-loss' ? [...DATES, { name: 'compare', label: 'Compare with', options: [['previous', 'The period before'], ['year', 'Same period last year']] }] : tab === 'general-ledger' ? [{ name: 'account_id', label: 'Account', from: { path: '/financial-reports/accounts' } }, ...DATES] : DATES;
  const { data, error } = useLoad<unknown>(ready ? (ledger ? `${path}&page=${list.page}` : path) : null);
  return <>
    <PageHeader title={t('Financial')}>{at ? <Input aria-label="As of" type="date" className="w-40" value={range.to} onChange={(e) => list.go({ to: e.target.value })} /> : <Period list={list} />}<FilterButton list={list} filters={filters} sorts={[]} />{ready && <ReportTools module="financial_reports" path={path} />}</PageHeader>
    <div className="overflow-x-auto whitespace-nowrap print:hidden"><Tabs value={tab} onChange={(k) => router.push(`/financial-reports/${k}${query(range)}`)} tabs={TABS} /></div>
    <FilterChips list={list} filters={filters} className="px-5 py-3 print:hidden" />
    {!ready ? <PickAccount list={list} /> : !data ? <Loading error={error} /> : <><Body key={path} tab={tab} data={data} page={list.page} />{ledger && <Pages list={list} total={(data as Ledger).total} />}</>}
  </>;
}
function PickAccount({ list }: { list: List }) {
  const { data, error } = useLoad<{ id: string; code: string; name: string }[]>('/financial-reports/accounts');
  if (!data) return <Loading error={error} />;
  return <div className="p-5"><p className="mb-3 text-muted">Choose the account whose entries you want to see.</p><Select aria-label="Account" className="max-w-sm" value="" onChange={(e) => { const a = data.find((x) => x.id === e.target.value); if (a) list.go({ account_id: `${a.id}~${a.name}` }); }}><option value="">Choose an account</option>{data.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}</Select></div>;
}
/** Pages of a hundred rows. The totals above them are always of everything. A printed page says what it holds. */
function Pages({ list, total }: { list: List; total: number }) {
  const { t } = useMe();
  return <div className="print:hidden"><Pager t={t} page={list.page} size={100} total={total} onPage={(n) => list.go({ page: String(n) })} /></div>;
}
function Body({ tab, data, page }: { tab: Tab; data: unknown; page: number }) {
  const { money, date, can } = useMe();
  const between = useBetween();
  const ledger = (r: Row, span: { from?: string; to: string }) => (r.id ? <Link className={link} href={`/financial-reports/general-ledger${query({ account_id: `${r.id}~${r.name}`, ...span })}`}>{r.name}</Link> : r.name);
  const day = (d: string) => d.slice(0, 10);
  const narrow = 'mx-auto max-w-3xl px-5';
  const figure = (v: string) => <td className={cx('py-2 ps-6 text-end tabular-nums', Number(v) < 0 && 'text-red-700')}>{money(v)}</td>;
  if (tab === 'profit-loss') {
    const d = data as Profit;
    const b = d.before;
    const part = (title: string, key: 'income' | 'cost_of_sales' | 'expenses') => {
      const ids = new Map([...d[key], ...(b?.[key] ?? [])].map((r) => [r.id, r]));
      return <><tr><th colSpan={b ? 3 : 2} className="pt-5 pb-1 text-start font-semibold">{title}</th></tr>{[...ids.values()].map((r) => <tr key={r.id}><td className="py-2 ps-4">{ledger(r, { from: day(d.from), to: day(d.to) })}</td>{figure(d[key].find((x) => x.id === r.id)?.amount ?? '0')}{b && figure(b[key].find((x) => x.id === r.id)?.amount ?? '0')}</tr>)}{!ids.size && <tr><td className="py-2 ps-4 text-muted" colSpan={3}>Nothing in this period</td></tr>}</>;
    };
    const sum = (title: string, key: 'total_income' | 'total_cost' | 'gross_profit' | 'total_expenses' | 'net_profit', strong = false) => <tr className={cx('border-t border-line font-semibold', strong && 'bg-side text-[15px]')}><td className={cx('py-2', strong && 'px-3')}>{title}</td>{figure(d[key])}{b && figure(b[key])}</tr>;
    return <Sheet title="Profit and Loss" period={between(d)}><div className={cx(narrow, 'overflow-x-auto')}><table className="w-full"><thead className="text-xs text-muted"><tr className="border-b border-line"><th className="py-2 text-start font-medium">Account</th><th className="py-2 text-end font-medium">{b ? between(d) : 'Amount'}</th>{b && <th className="py-2 ps-6 text-end font-medium">{between(b)}</th>}</tr></thead><tbody>{part('Income', 'income')}{sum('Total income', 'total_income')}{part('Cost of sales', 'cost_of_sales')}{sum('Total cost of sales', 'total_cost')}{sum('Gross profit', 'gross_profit', true)}{part('Expenses', 'expenses')}{sum('Total expenses', 'total_expenses')}{sum('Net profit', 'net_profit', true)}</tbody></table></div></Sheet>;
  }
  const block = (title: string, rows: Row[], label: string, total: string | null, span: { from?: string; to: string }) => <tbody><tr><th colSpan={2} className="pt-5 pb-1 text-start font-semibold">{title}</th></tr>{rows.map((r) => <tr key={r.code + r.name}><td className="py-2 ps-4">{ledger(r, span)}</td>{figure(r.amount)}</tr>)}{!rows.length && <tr><td className="py-2 ps-4 text-muted">None</td></tr>}{total !== null && <tr className="border-t border-line font-semibold"><td className="py-2">{label}</td>{figure(total)}</tr>}</tbody>;
  if (tab === 'balance-sheet') {
    const d = data as Sheets;
    const span = { to: day(d.to) };
    return <Sheet title="Balance Sheet" period={`As of ${date(d.to)}`}><div className={narrow}><table className="w-full">{block('Assets', d.assets, 'Total assets', d.total_assets, span)}{block('Liabilities', d.liabilities, 'Total liabilities', d.total_liabilities, span)}{block('Equity', d.equity, 'Total equity', d.total_equity, span)}<tbody><tr className="bg-side text-[15px] font-semibold"><td className="px-3 py-2.5">Total liabilities and equity</td>{figure(d.total_claims)}</tr></tbody></table></div></Sheet>;
  }
  if (tab === 'trial-balance') {
    const d = data as Trial;
    return <Sheet title="Trial Balance" period={`As of ${date(d.to)}`}><Table head={['Code', 'Account', 'Debit', 'Credit']}>{d.rows.map((r) => <tr key={r.id}><Td className="tabular-nums">{r.code}</Td><Td className="font-medium">{ledger(r, { to: day(d.to) })}</Td><Td className="tabular-nums">{Number(r.debit) ? money(r.debit) : ''}</Td><Td className="tabular-nums">{Number(r.credit) ? money(r.credit) : ''}</Td></tr>)}<tr className="bg-side font-semibold"><Td>{''}</Td><Td>Total</Td><Td className="tabular-nums">{money(d.debit)}</Td><Td className="tabular-nums">{money(d.credit)}</Td></tr></Table></Sheet>;
  }
  if (tab === 'cash-flow') {
    const d = data as Cash;
    const span = { from: day(d.from), to: day(d.to) };
    const line = (label: string, v: string) => <tbody><tr className="bg-side font-semibold"><td className="px-3 py-2.5">{label}</td>{figure(v)}</tr></tbody>;
    return <Sheet title="Cash Flow" period={between(d)}><div className={narrow}><table className="w-full">{line('Cash and bank at the start', d.opening)}{block('Money in', d.money_in, '', null, span)}{block('Money out', d.money_out, '', null, span)}<tbody><tr className="border-t border-line font-semibold"><td className="py-2.5">Change in this period</td>{figure(d.change)}</tr></tbody>{line('Cash and bank at the end', d.closing)}</table></div></Sheet>;
  }
  const d = data as Ledger;
  return <Sheet title={`${d.account.code} · ${d.account.name}`} period={between(d)} page={page} total={d.total}>
    <Table head={['Date', 'What', 'Number', 'Debit', 'Credit', 'Balance']}>{page === 1 && <tr className="bg-side font-medium"><Td>{date(d.from)}</Td><Td>Opening balance</Td><Td>{''}</Td><Td>{''}</Td><Td>{''}</Td><Td className="tabular-nums">{money(d.opening)}</Td></tr>}{d.lines.map((l, i) => { const to = pathOf(l.source_type, l.source_id) ?? (can('journals:view') ? `/journals/${l.journal_id}` : null); return <tr key={i}><Td>{date(l.date)}</Td><Td className="max-w-96">{to ? <Link className={link} href={to}>{l.memo}</Link> : l.memo}{l.party && <p className="text-xs text-muted">{l.party}</p>}</Td><Td>{l.number}</Td><Td className="tabular-nums">{Number(l.debit) ? money(l.debit) : ''}</Td><Td className="tabular-nums">{Number(l.credit) ? money(l.credit) : ''}</Td><Td className="font-medium tabular-nums">{money(l.balance)}</Td></tr>; })}{page * 100 >= d.total && <tr className="bg-side font-semibold"><Td>{date(d.to)}</Td><Td>Closing balance</Td><Td>{''}</Td><Td>{''}</Td><Td>{''}</Td><Td className="tabular-nums">{money(d.closing)}</Td></tr>}</Table>
    </Sheet>;
}

// Receivables and payables
interface Age { id: string; name: string; phone: string | null; current: string; d30: string; d60: string; d90: string; over: string; credit: string; balance: string }
const AGES: [keyof Age & string, string][] = [['current', 'Not due yet'], ['d30', '1 to 30 days'], ['d60', '31 to 60 days'], ['d90', '61 to 90 days'], ['over', 'Over 90 days'], ['credit', 'Unused credit'], ['balance', 'Balance']];
export function AgeingReportsPage() {
  const { t, money, date, pages } = useMe();
  const list = useList(['side']);
  const payables = list.value('side') === 'payables';
  const path = `/ageing-reports/${payables ? 'payables' : 'receivables'}${query({ q: list.q, sort: list.sort })}`;
  const { data, error } = useLoad<{ as_of: string; total: number; rows: Age[]; totals: Omit<Age, 'id' | 'name' | 'phone'> }>(`${path}${path.includes('?') ? '&' : '?'}page=${list.page}`);
  const who = payables ? 'Supplier' : 'Customer';
  const cells = (r: Omit<Age, 'id' | 'name' | 'phone'>) => AGES.map(([k]) => <Td key={k} className={cx('tabular-nums', k === 'balance' && 'font-semibold', k === 'over' && Number(r.over) > 0 && 'text-red-700')}>{Number(r[k as 'over']) ? money(r[k as 'over']) : '–'}</Td>);
  return <>
    <PageHeader title={t('Receivables & Payables')}><FilterButton list={list} filters={[]} sorts={[['name', who], ...AGES]} /><ReportTools module="ageing_reports" path={path} /></PageHeader>
    {pages.some((p) => p.key === 'bills') && <div className="print:hidden"><Tabs value={payables ? 'payables' : 'receivables'} onChange={(side) => list.go({ side: side === 'payables' ? side : '', sort: '' })} tabs={[['receivables', 'Customers owe you'], ['payables', 'You owe suppliers']]} /></div>}
    <FilterChips list={list} filters={[]} className="px-5 py-3 print:hidden" />
    {!data ? <Loading error={error} /> : <Sheet page={list.page} total={data.total} title={payables ? 'Payables by Age' : 'Receivables by Age'} period={`As of ${date(data.as_of)}, by days after the due date`}>{!data.rows.length ? <Empty title="Nothing is owed" /> : <Table sort={sorting(list)} head={[[who, 'name'], ...AGES.map(([k, l]): SortKey => [l, k])]}><tr className="bg-side font-semibold"><Td>Total</Td>{cells(data.totals)}</tr>{data.rows.map((r) => <tr key={r.id}><Td className="font-medium"><Link className={link} href={`/${payables ? 'suppliers' : 'customers'}/${r.id}`}>{r.name}</Link>{r.phone && <p className="text-xs font-normal text-muted"><bdi>{r.phone}</bdi></p>}</Td>{cells(r)}</tr>)}</Table>}</Sheet>}
    {data && <Pages list={list} total={data.total} />}
  </>;
}

// Sales
interface SalesRow { id: string; name: string; documents: number; quantity: string; sold: string; returned: string; net: string; profit?: string; profit_percent?: string | null }
const BY: [string, string][] = [['customer', 'Customer'], ['item', 'Item'], ['salesman', 'Salesperson'], ['category', 'Category'], ['month', 'Month']];
export function SalesReportsPage() {
  const { t, money, can } = useMe();
  const between = useBetween();
  const list = useList(['from', 'to', 'by']);
  const by = BY.find(([k]) => k === list.value('by')) ?? BY[0]!;
  const path = `/sales-reports${query({ by: by[0], from: list.value('from'), to: list.value('to'), q: list.q, sort: list.sort })}`;
  const { data, error } = useLoad<{ from: string; to: string; cost: boolean; total: number; rows: SalesRow[]; totals: { sold: string; returned: string; net: string; profit?: string } }>(`${path}&page=${list.page}`);
  const quantity = by[0] === 'item';
  const heads: SortKey[] = [['name', by[1]], ['documents', 'Invoices'], ...(quantity ? [['quantity', 'Quantity'] as SortKey] : []), ['sold', 'Sold'], ['returned', 'Credited'], ['net', 'Net sales'], ...(data?.cost ? [['profit', 'Gross profit'], ['profit_percent', 'Profit %']] as SortKey[] : [])];
  const to = (r: SalesRow) => (r.id === 'none' ? null : by[0] === 'customer' ? `/customers/${r.id}` : by[0] === 'item' && can('items:view') ? `/items/${r.id}` : by[0] === 'salesman' && can('sales_performance:view') ? `/sales-performance/${r.id}` : null);
  return <>
    <PageHeader title={t('Sales Reports')}><Period list={list} year={false} /><FilterButton list={list} filters={DATES} sorts={heads} /><ReportTools module="sales_reports" path={path} /></PageHeader>
    <div className="overflow-x-auto whitespace-nowrap print:hidden"><Tabs value={by[0]} onChange={(k) => list.go({ by: k === 'customer' ? '' : k, sort: '', q: '' })} tabs={BY.map(([k, l]) => [k, `By ${l.toLowerCase()}`])} /></div>
    <FilterChips list={list} filters={DATES} className="px-5 py-3 print:hidden" />
    {!data ? <Loading error={error} /> : <Sheet page={list.page} total={data.total} title={`Sales by ${by[1].toLowerCase()}`} period={`${between(data)}, without tax`}>{!data.rows.length ? <Empty title="No sales in this period" /> : <Table sort={sorting(list)} head={heads.map(([k, l]): SortKey => [l, k])}><tr className="bg-side font-semibold"><Td>Total</Td><Td>{''}</Td>{quantity && <Td>{''}</Td>}<Td className="tabular-nums">{money(data.totals.sold)}</Td><Td className="tabular-nums">{money(data.totals.returned)}</Td><Td className="tabular-nums">{money(data.totals.net)}</Td>{data.cost && [<Td key="p" className="tabular-nums">{money(data.totals.profit)}</Td>, <Td key="q">{''}</Td>]}</tr>{data.rows.map((r) => { const href = to(r); return <tr key={r.id}><Td className="font-medium">{href ? <Link className={link} href={href}>{r.name}</Link> : by[0] === 'month' ? monthName(r.name, true) : r.name}</Td><Td className="tabular-nums">{r.documents}</Td>{quantity && <Td className="tabular-nums">{Number(r.quantity).toLocaleString('en')}</Td>}<Td className="tabular-nums">{money(r.sold)}</Td><Td className="tabular-nums">{Number(r.returned) ? money(r.returned) : '–'}</Td><Td className="font-medium tabular-nums">{money(r.net)}</Td>{data.cost && [<Td key="p" className="tabular-nums">{money(r.profit)}</Td>, <Td key="q" className="tabular-nums">{r.profit_percent == null ? '–' : `${r.profit_percent}%`}</Td>]}</tr>; })}</Table>}</Sheet>}
    {data && <Pages list={list} total={data.total} />}
  </>;
}

// Stock
interface StockRow { id: string; sku: string; name: string; category: string; unit: string; on_hand?: string; average_cost?: string; stock_value?: string; selling_value?: string; opening?: string; came_in?: string; went_out?: string; closing?: string; last_sold?: string | null; days?: number | null }
const REPORTS: [string, string][] = [['valuation', 'Stock value'], ['movement', 'Movement'], ['slow', 'Slow items']];
const COLUMNS: Record<string, SortKey[]> = { valuation: [['on_hand', 'On hand'], ['average_cost', 'Average cost'], ['stock_value', 'Stock value'], ['selling_value', 'At selling price']], movement: [['opening', 'At the start'], ['came_in', 'Came in'], ['went_out', 'Went out'], ['closing', 'At the end']], slow: [['on_hand', 'On hand'], ['stock_value', 'Stock value'], ['last_sold', 'Last sold'], ['days', 'Days since']] };
export function InventoryReportsPage() {
  const { t, money, date, can_see_cost } = useMe();
  const between = useBetween();
  const list = useList(['from', 'to', 'report', 'days']);
  const report = COLUMNS[list.value('report')] ? list.value('report') : 'valuation';
  const days = list.value('days') || '60';
  const path = `/inventory-reports${query({ report, ...(report === 'movement' && { from: list.value('from'), to: list.value('to') }), ...(report === 'slow' && { days }), q: list.q, sort: list.sort })}`;
  const { data, error } = useLoad<{ from: string; to: string; total: number; rows: StockRow[]; value: string | null }>(`${path}&page=${list.page}`);
  const cols = COLUMNS[report]!.filter(([k]) => can_see_cost || !['average_cost', 'stock_value'].includes(k));
  const filters: Filter[] = report === 'movement' ? DATES : report === 'slow' ? [{ name: 'days', label: 'Not sold for', options: [['30', '30 days'], ['60', '60 days'], ['90', '90 days'], ['180', '180 days'], ['365', 'A year']] }] : [];
  const cell = (r: StockRow, k: string) => { const v = r[k as keyof StockRow]; return ['average_cost', 'stock_value', 'selling_value'].includes(k) ? money(v as string) : k === 'last_sold' ? (v ? date(v as string) : 'Never') : k === 'days' ? (v ?? '–') : `${Number(v).toLocaleString('en', { maximumFractionDigits: 4 })} ${r.unit}`; };
  return <>
    <PageHeader title={t('Inventory Reports')}>{report === 'movement' && <Period list={list} year={false} />}<FilterButton list={list} filters={filters} sorts={[['name', 'Item'], ['sku', 'SKU'], ['category', 'Category'], ...cols]} /><ReportTools module="inventory_reports" path={path} /></PageHeader>
    <div className="print:hidden"><Tabs value={report} onChange={(k) => list.go({ report: k === 'valuation' ? '' : k, sort: '' })} tabs={REPORTS} /></div>
    <FilterChips list={list} filters={filters} className="px-5 py-3 print:hidden" />
    {!data ? <Loading error={error} /> : <Sheet page={list.page} total={data.total} title={REPORTS.find(([k]) => k === report)![1]} period={report === 'movement' ? between(data) : report === 'slow' ? `In stock and not sold for ${days} days` : 'Now'}>
      {data.value !== null && <p className="px-5 pb-4 text-center">Stock value: <b className="tabular-nums">{money(data.value, true)}</b></p>}
      {!data.rows.length ? <Empty title="Nothing to show" /> : <Table sort={sorting(list)} head={[['Item', 'name'], ['SKU', 'sku'], ['Category', 'category'], ...cols.map(([k, l]): SortKey => [l, k])]}>{data.rows.map((r) => <tr key={r.id}><Td className="font-medium"><Link className={link} href={`/stock/${r.id}`}>{r.name}</Link></Td><Td>{r.sku}</Td><Td>{r.category}</Td>{cols.map(([k]) => <Td key={k} className="tabular-nums">{cell(r, k)}</Td>)}</tr>)}</Table>}</Sheet>}
    {data && <Pages list={list} total={data.total} />}
  </>;
}

// Vans and vehicles
type VanRow = Record<string, string | number | null> & { id: string | null };
const VAN: Record<string, { label: string; columns: SortKey[]; note?: string }> = {
  van: { label: 'By van', columns: [['name', 'Van'], ['sales', 'Sales'], ['sold', 'Sold'], ['returned', 'Returned'], ['net', 'Net sales'], ['collected', 'Money collected']], note: ', sales without tax' },
  salesman: { label: 'By salesperson', columns: [['name', 'Salesperson'], ['sales', 'Sales'], ['sold', 'Sold'], ['returned', 'Returned'], ['net', 'Net sales'], ['collected', 'Money collected']], note: ', sales without tax' },
  route: { label: 'By route', columns: [['name', 'Route'], ['sales', 'Sales'], ['sold', 'Sold'], ['returned', 'Returned'], ['net', 'Net sales'], ['collected', 'Money collected']], note: ', sales without tax' },
  settlements: { label: 'Settlement differences', columns: [['number', 'Settlement'], ['date', 'Date'], ['van', 'Van'], ['salesman', 'Salesperson'], ['expected_cash', 'Cash in the books'], ['counted_cash', 'Cash counted'], ['cash_difference', 'Cash difference'], ['stock_difference', 'Stock difference']] },
  costs: { label: 'Vehicle costs', columns: [['van', 'Vehicle'], ['fuel', 'Fuel'], ['service', 'Service'], ['fines', 'Fines'], ['other', 'Other'], ['total', 'Total'], ['litres', 'Litres'], ['km', 'Kilometres'], ['cost_per_km', 'Cost per km']] },
};
const PLAIN = ['sales', 'litres', 'km'];
export function VanReportsPage() {
  const { t, money, date, can, can_see_cost } = useMe();
  const between = useBetween();
  const list = useList(['from', 'to', 'report']);
  const report = VAN[list.value('report')] ? list.value('report') : 'van';
  const { columns, label, note = '' } = VAN[report]!;
  const cols = columns.filter(([k]) => k !== 'stock_difference' || can_see_cost);
  const path = `/van-reports${query({ report, from: list.value('from'), to: list.value('to'), q: list.q, sort: list.sort })}`;
  const { data, error } = useLoad<{ report: string; from: string; to: string; total: number; rows: VanRow[]; totals: Record<string, string> }>(`${path}&page=${list.page}`);
  const show = (k: string, v: string | number | null | undefined) => (v == null ? '–' : k === 'date' ? date(String(v)) : PLAIN.includes(k) ? Number(v).toLocaleString('en', { maximumFractionDigits: 3 }) : ['name', 'number', 'van', 'salesman'].includes(k) ? v : k === 'cost_per_km' ? Number(v).toFixed(3) : money(v));
  const to = (r: VanRow) => (!r.id ? null : report === 'settlements' && can('van_settlement:view') ? `/van-settlement/${r.id}` : (report === 'van' || report === 'costs') && can('vehicles:view') ? `/vehicles/${r.id}` : report === 'route' && can('routes:view') ? `/routes/${r.id}` : report === 'salesman' && can('sales_performance:view') ? `/sales-performance/${r.id}` : null);
  return <>
    <PageHeader title={t('Van & Fleet Reports')}><Period list={list} year={false} /><FilterButton list={list} filters={DATES} sorts={cols} /><ReportTools module="van_reports" path={path} /></PageHeader>
    <div className="overflow-x-auto whitespace-nowrap print:hidden"><Tabs value={report} onChange={(k) => list.go({ report: k === 'van' ? '' : k, sort: '', q: '' })} tabs={Object.entries(VAN).map(([k, v]) => [k, v.label])} /></div>
    <FilterChips list={list} filters={DATES} className="px-5 py-3 print:hidden" />
    {!data || data.report !== report ? <Loading error={error} /> : <Sheet page={list.page} total={data.total} title={`Vans: ${label.toLowerCase()}`} period={`${between(data)}${note}`}>{!data.rows.length ? <Empty title="Nothing in this period" /> : <Table sort={sorting(list)} head={cols.map(([k, l]): SortKey => [l, k])}>
      <tr className="bg-side font-semibold">{cols.map(([k], i) => <Td key={k} className="tabular-nums">{i === 0 ? 'Total' : data.totals[k] !== undefined ? show(k, data.totals[k]) : ''}</Td>)}</tr>
      {data.rows.map((r, n) => <tr key={r.id ?? n}>{cols.map(([k], i) => { const href = to(r); return <Td key={k} className={cx(i ? 'tabular-nums' : 'font-medium', k.endsWith('difference') && Number(r[k]) < 0 && 'text-red-700')}>{!i && href ? <Link className={link} href={href}>{show(k, r[k])}</Link> : show(k, r[k])}</Td>; })}</tr>)}</Table>}</Sheet>}
    {data && <Pages list={list} total={data.total} />}
  </>;
}
