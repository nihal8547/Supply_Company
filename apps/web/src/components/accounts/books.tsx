'use client';
import { Pencil, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import type { Named } from '@/lib/types';
import { FilterButton, FilterChips, sorting, useList, type Filter } from '../filters';
import { useMe } from '../me';
import { History, pathOf, Stopped, type Event } from '../paper';
import { FormPage, Records } from '../records';
import { shrink } from '../sales/deliveries';
import { Reason } from '../sales/detail';
import { dateOnly, isNumber, LineTable, plain } from '../stock/parts';
import { Badge, Button, Checkbox, Confirm, cx, Dialog, Empty, ErrorNote, Fact, Field, FormFoot, Input, linkButton, Loading, Menu, NextStep, PageHeader, RecordHeader, Select, Status, Table, Td, Textarea, useAction, useDebounced, useLoad, words } from '../ui';

const DATES: Filter[] = [{ name: 'from', label: 'From date', date: true }, { name: 'to', label: 'To date', date: true }];
interface Acc { id: string; code: string; name: string; type?: string; by_hand?: boolean; opening?: boolean }

// Expenses
interface Expense { id: string; number: string; expense_date: string; account_id: string; account: string; bank_account_id: string | null; paid_from: string | null; supplier_id: string | null; supplier: string | null; amount: string; tax_amount: string; description: string; status: string; void_reason?: string | null; has_receipt?: boolean; history: Event[] }
interface ExpenseOptions { accounts: Acc[]; paid_from: Named[]; suppliers: Named[] }
export function ExpensesPage() {
  const { money, date } = useMe();
  return <Records<Expense> module="expenses" path="/expenses" title="Expenses" one="expense" name={(r) => r.number}
    columns={[{ head: 'Number', sort: 'number', cell: (r) => r.number }, { head: 'Date', sort: 'expense_date', cell: (r) => date(r.expense_date) }, { head: 'What for', sort: 'description', cell: (r) => <span className="block max-w-80 truncate">{r.description}</span> }, { head: 'Account', sort: 'account', cell: (r) => r.account }, { head: 'Paid from', cell: (r) => r.paid_from }, { head: 'Supplier', cell: (r) => r.supplier }, { head: 'Status', sort: 'status', cell: (r) => <Status value={r.status === 'posted' ? 'paid' : r.status} /> }, { head: 'Amount', sort: 'amount', end: true, cell: (r) => money(r.amount) }]}
    line={(r) => ({ title: r.description, end: money(r.amount), sub: `${r.number} · ${date(r.expense_date)}`, subEnd: r.status === 'void' ? <Status value="void" /> : r.account })}
    filter={{ name: 'status', options: [['posted', 'Paid'], ['void', 'Void']] }}
    filters={[{ name: 'account_id', label: 'Account', from: { path: '/expenses/options', rows: (d: never) => (d as ExpenseOptions).accounts } }, { name: 'bank_account_id', label: 'Paid from', from: { path: '/expenses/options', rows: (d: never) => (d as ExpenseOptions).paid_from } }, ...DATES]}
    detail={(id, changed) => <ExpenseDetail id={id} changed={changed} />} form={(id) => <ExpenseForm key={id} id={id} />} empty="Rent, fuel, salaries and everything else the company pays at once. Take a photo of the receipt to keep it here." />;
}
function ExpenseDetail({ id, changed }: { id: string; changed: () => void }) {
  const { t, can, money, date } = useMe();
  const router = useRouter();
  const { data: d, error, reload } = useLoad<Expense>(`/expenses/${id}`);
  const [ask, setAsk] = useState(false);
  if (!d) return <Loading error={error} />;
  const live = d.status === 'posted';
  return <>
    <RecordHeader title={d.number} sub="Expense" onClose={() => router.push('/expenses')}>{live && can('expenses:edit') && <Link href={`/expenses/${id}/edit`} className={linkButton}><Pencil size={14} />{t('Edit')}</Link>}{live && can('expenses:delete') && <Button variant="danger" onClick={() => setAsk(true)}>Void</Button>}</RecordHeader>
    {d.void_reason && <Stopped>Void: {d.void_reason}</Stopped>}
    <dl className="grid gap-x-8 gap-y-5 px-5 py-6 sm:grid-cols-2 xl:grid-cols-3"><Fact label="Amount"><b className="text-base">{money(d.amount, true)}</b></Fact><Fact label="Tax in it">{Number(d.tax_amount) > 0 && money(d.tax_amount, true)}</Fact><Fact label="Date">{date(d.expense_date)}</Fact><Fact label="What for">{d.description}</Fact><Fact label="Account">{d.account}</Fact><Fact label="Paid from">{d.paid_from}</Fact><Fact label="Supplier">{d.supplier && <Link className="text-brand hover:underline" href={`/suppliers/${d.supplier_id}`}>{d.supplier}</Link>}</Fact><Fact label={t('Status')}><Status value={live ? 'paid' : d.status} /></Fact></dl>
    {d.has_receipt && <a href={`/api/v1/expenses/${id}/receipt`} target="_blank" rel="noreferrer" className="block px-5"><img src={`/api/v1/expenses/${id}/receipt`} alt={`Receipt of ${d.number}`} className="max-h-96 rounded-md border border-line" /></a>}
    <div className="pb-10"><History events={d.history} /></div>
    {ask && <Reason title={`Void ${d.number}?`} text="It stays in your records with a reversing entry, and the money counts as not spent." action="Void expense" onClose={() => setAsk(false)} onSave={async (reason) => { await api('POST', `/expenses/${id}/void`, { reason }); await reload(); changed(); }} />}
  </>;
}
function ExpenseForm({ id }: { id: string | null }) {
  const old = useLoad<Expense>(id ? `/expenses/${id}` : null);
  const options = useLoad<ExpenseOptions>('/expenses/options');
  return options.data && (!id || old.data) ? <ExpenseEditor d={old.data ?? null} options={options.data} /> : <Loading error={old.error ?? options.error} />;
}
function ExpenseEditor({ d, options }: { d: Expense | null; options: ExpenseOptions }) {
  const { t, today } = useMe();
  const router = useRouter();
  const [v, setV] = useState({ expense_date: dateOnly(d?.expense_date) || today, account_id: d?.account_id ?? '', bank_account_id: d?.bank_account_id ?? options.paid_from[0]?.id ?? '', supplier_id: d?.supplier_id ?? '', amount: d ? plain(d.amount) : '', tax_amount: Number(d?.tax_amount) ? plain(d!.tax_amount) : '', description: d?.description ?? '' });
  const [photo, setPhoto] = useState<string | null>(null);
  const set = (c: Partial<typeof v>) => setV((o) => ({ ...o, ...c }));
  const { run, busy, error, fields } = useAction();
  const pick = (key: 'account_id' | 'bank_account_id' | 'supplier_id', label: string, list: { id: string; name: string; code?: string }[], none?: string) => <Field label={label} required={!none} error={fields[key]}>{(p) => <Select {...p} required={!none} value={v[key]} onChange={(e) => set({ [key]: e.target.value })}><option value="">{none ?? 'Choose'}</option>{list.map((a) => <option key={a.id} value={a.id}>{a.code ? `${a.code} · ` : ''}{a.name}</option>)}</Select>}</Field>;
  return <FormPage title={d ? `Edit ${d.number}` : 'New expense'} back={d ? `/expenses/${d.id}` : '/expenses'}>
    <form className="space-y-7" onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await api<{ id: string }>(d ? 'PATCH' : 'POST', d ? `/expenses/${d.id}` : '/expenses', { ...v, supplier_id: v.supplier_id || null, tax_amount: v.tax_amount || '0', ...(photo && { receipt: photo }) }); router.push(`/expenses/${r.id}`); }); }}>
      <div className="grid max-w-5xl gap-x-10 gap-y-4 lg:grid-cols-2">
        <Field label="What for" required error={fields.description}>{(p) => <Input {...p} autoFocus required maxLength={500} value={v.description} onChange={(e) => set({ description: e.target.value })} />}</Field>{pick('account_id', 'Account', options.accounts)}
        <Field label="Amount" required hint="Everything you paid, with tax." error={fields.amount}>{(p) => <Input {...p} required inputMode="decimal" value={v.amount} onChange={(e) => set({ amount: e.target.value })} />}</Field><Field label="Tax in it" hint="Only tax that you can claim back." error={fields.tax_amount}>{(p) => <Input {...p} inputMode="decimal" placeholder="0" value={v.tax_amount} onChange={(e) => set({ tax_amount: e.target.value })} />}</Field>
        <Field label="Date" error={fields.expense_date}>{(p) => <Input {...p} type="date" value={v.expense_date} onChange={(e) => set({ expense_date: e.target.value })} />}</Field>{pick('bank_account_id', 'Paid from', options.paid_from)}
        {!!options.suppliers.length && pick('supplier_id', 'Supplier', options.suppliers, 'None')}
        <Field label="Photo of the receipt" hint={d?.has_receipt ? 'A new photo replaces the one that is there.' : undefined} error={fields.receipt}>{(p) => <><input {...p} type="file" accept="image/*" capture="environment" onChange={(e) => { const f = e.target.files?.[0]; if (f) void run(async () => setPhoto(await shrink(f))); }} />{photo && <img src={photo} alt="The receipt you chose" className="mt-2 max-h-48 rounded-md border border-line" />}</>}</Field>
      </div>
      <ErrorNote error={error} /><FormFoot><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button><Button onClick={() => router.back()}>{t('Cancel')}</Button></FormFoot>
    </form></FormPage>;
}

// Journals
interface JournalRow { id: string; number: string; journal_date: string; memo: string; status: string; source_type: string; source_id: string; amount: string; reversed: boolean }
interface Journal extends Omit<JournalRow, 'amount'> { reverses: { id: string; number: string } | null; reversed_by: { id: string; number: string } | null; lines: { id: string; account_id: string; code: string; account: string; party: string | null; description: string | null; debit: string; credit: string }[]; history: Event[] }
export function JournalsPage() {
  const { money, date, can } = useMe();
  const status = (r: JournalRow) => <Status value={r.reversed ? 'void' : r.status}>{r.reversed ? 'Reversed' : undefined}</Status>;
  return <Records<JournalRow> module="journals" path="/journals" title="Journals" one="journal" name={(r) => r.number}
    columns={[{ head: 'Number', sort: 'number', cell: (r) => r.number }, { head: 'Date', sort: 'journal_date', cell: (r) => date(r.journal_date) }, { head: 'What', sort: 'memo', cell: (r) => <span className="block max-w-96 truncate">{r.memo}</span> }, { head: 'Made from', cell: (r) => (r.source_type === 'manual' ? 'By hand' : words(r.source_type)) }, { head: 'Status', sort: 'status', cell: status }, { head: 'Amount', end: true, cell: (r) => money(r.amount) }]}
    line={(r) => ({ title: r.memo, end: money(r.amount), sub: `${r.number} · ${date(r.journal_date)}`, subEnd: status(r) })}
    filter={{ name: 'status', options: [['draft', 'Draft'], ['posted', 'Posted']] }}
    filters={[{ name: 'source', label: 'Made from', options: [['manual', 'By hand'], ['documents', 'Documents and payments']] }, ...(can('journals:view') ? [{ name: 'account_id', label: 'Account', from: { path: '/journals/options' } }] : []), ...DATES]}
    detail={(id, changed) => <JournalDetail id={id} changed={changed} />} form={(id) => <JournalForm key={id} id={id} />} empty="Every document and payment makes its own entries. Add one by hand only for what has no document, such as depreciation." />;
}
function JournalDetail({ id, changed }: { id: string; changed: () => void }) {
  const { t, can, money, date } = useMe();
  const router = useRouter();
  const { data: d, error, reload } = useLoad<Journal>(`/journals/${id}`);
  const { run, busy, error: failed } = useAction();
  const [ask, setAsk] = useState<'void' | 'delete' | null>(null);
  if (!d) return <Loading error={error} />;
  const manual = d.source_type === 'manual';
  const source = pathOf(d.source_type, d.source_id);
  const refresh = async () => { await reload(); changed(); };
  return <>
    <RecordHeader title={d.number} sub="Journal" onClose={() => router.push('/journals')}>{d.status === 'draft' && can('journals:edit') && <Link href={`/journals/${id}/edit`} className={linkButton}><Pencil size={14} />{t('Edit')}</Link>}{d.status === 'draft' && can('journals:delete') && <Button variant="danger" onClick={() => setAsk('delete')}>{t('Delete')}</Button>}{manual && d.status === 'posted' && !d.reversed_by && !d.reverses && can('journals:approve') && <Button variant="danger" onClick={() => setAsk('void')}>Void</Button>}{manual && d.status === 'posted' && !d.reversed_by && !d.reverses && can('recurring_journals:create') && <Link href={`/recurring-journals/new?journal=${id}`} className={linkButton}>Make recurring</Link>}</RecordHeader>
    {failed && <div className="p-5 pb-0"><ErrorNote error={failed} /></div>}
    {d.status === 'draft' && can('journals:edit') && <NextStep action={<Button variant="primary" busy={busy} onClick={() => run(async () => { await api('POST', `/journals/${id}/post`); await refresh(); })}>Post</Button>}>Post this journal to change the accounts.</NextStep>}
    <dl className="grid gap-x-8 gap-y-5 px-5 py-6 sm:grid-cols-2 xl:grid-cols-4"><Fact label="What">{d.memo}</Fact><Fact label="Date">{date(d.journal_date)}</Fact><Fact label={t('Status')}><Status value={d.reversed_by ? 'void' : d.status}>{d.reversed_by ? 'Reversed' : undefined}</Status></Fact><Fact label="Made from">{manual ? 'By hand' : source ? <Link className="text-brand hover:underline" href={source}>{words(d.source_type)}</Link> : words(d.source_type)}</Fact>{([['Reverses', d.reverses], ['Reversed by', d.reversed_by]] as const).map(([label, j]) => j && <Fact key={label} label={label}><Link className="text-brand hover:underline" href={`/journals/${j.id}`}>{j.number}</Link></Fact>)}</dl>
    <Table head={['Account', 'Description', 'Debit', 'Credit']}>{d.lines.map((l) => <tr key={l.id}><Td className="font-medium">{l.code} · {l.account}{l.party && <p className="text-xs font-normal text-muted">{l.party}</p>}</Td><Td>{l.description}</Td><Td className="tabular-nums">{Number(l.debit) ? money(l.debit) : ''}</Td><Td className="tabular-nums">{Number(l.credit) ? money(l.credit) : ''}</Td></tr>)}</Table>
    <div className="pb-10"><History events={d.history} /></div>
    {ask === 'void' && <Reason title={`Void ${d.number}?`} text="It stays in your records with a reversing entry." action="Void journal" onClose={() => setAsk(null)} onSave={async (reason) => { await api('POST', `/journals/${id}/void`, { reason }); await refresh(); }} />}
    {ask === 'delete' && <Confirm t={t} danger title={`Delete ${d.number}?`} action={t('Delete')} onClose={() => setAsk(null)} onConfirm={async () => { await api('DELETE', `/journals/${id}`); changed(); router.push('/journals'); }}>It was not posted, so nothing changes in the accounts.</Confirm>}
  </>;
}
interface JLine { key: number; account_id: string; description: string; debit: string; credit: string }
let keys = 0;
const blank = (): JLine => ({ key: ++keys, account_id: '', description: '', debit: '', credit: '' });
function JournalForm({ id }: { id: string | null }) {
  const old = useLoad<Journal>(id ? `/journals/${id}` : null);
  const accounts = useLoad<Acc[]>('/journals/options');
  return accounts.data && (!id || old.data) ? <JournalEditor d={old.data ?? null} accounts={accounts.data.filter((a) => a.by_hand)} /> : <Loading error={old.error ?? accounts.error} />;
}
function JournalEditor({ d, accounts }: { d: Journal | null; accounts: Acc[] }) {
  const { t, money, today } = useMe();
  const router = useRouter();
  const [v, setV] = useState({ journal_date: dateOnly(d?.journal_date) || today, memo: d?.memo ?? '' });
  const [lines, setLines] = useState<JLine[]>(() => d?.lines.map((l) => ({ key: ++keys, account_id: l.account_id, description: l.description ?? '', debit: Number(l.debit) ? plain(l.debit) : '', credit: Number(l.credit) ? plain(l.credit) : '' })) ?? [blank(), blank()]);
  const change = (key: number, c: Partial<JLine>) => setLines((x) => x.map((l) => (l.key === key ? { ...l, ...c } : l)));
  const { run, busy, error, fields } = useAction();
  const used = lines.filter((l) => l.account_id || l.debit || l.credit);
  const request = useDebounced(JSON.stringify({ lines: used.filter((l) => (!l.debit || isNumber(l.debit)) && (!l.credit || isNumber(l.credit))).map((l) => ({ debit: l.debit || '0', credit: l.credit || '0' })) }), 250);
  const [sum, setSum] = useState<{ debit: string; credit: string; difference: string; balanced: boolean } | null>(null);
  useEffect(() => { let gone = false; api<NonNullable<typeof sum>>('POST', '/journals/check', JSON.parse(request)).then((r) => { if (!gone) setSum(r); }, () => {}); return () => { gone = true; }; }, [request]);
  const opening = accounts.find((a) => a.opening);
  /** For balances from an old program: the other side goes to Opening Balance Equity, in place of what is there already. */
  const fill = () => run(async () => {
    const rest = used.filter((l) => l.account_id !== opening!.id);
    const s = await api<NonNullable<typeof sum>>('POST', '/journals/check', { lines: rest.map((l) => ({ debit: l.debit || '0', credit: l.credit || '0' })) });
    const more = Number(s.debit) > Number(s.credit);
    setLines([...rest, ...(s.balanced ? [] : [{ ...blank(), account_id: opening!.id, [more ? 'credit' : 'debit']: plain(s.difference) }])]);
  });
  const save = (draft: boolean) => run(async () => {
    const r = await api<{ id: string }>(d ? 'PATCH' : 'POST', d ? `/journals/${d.id}` : '/journals', { ...v, draft, lines: used.map((l) => ({ account_id: l.account_id, description: l.description, debit: l.debit || '0', credit: l.credit || '0' })) });
    router.push(`/journals/${r.id}`);
  });
  return <FormPage title={d ? `Edit ${d.number}` : 'New journal'} back={d ? `/journals/${d.id}` : '/journals'}><form className="space-y-7" onSubmit={(e) => { e.preventDefault(); void save(true); }}>
    <div className="grid max-w-5xl gap-x-10 gap-y-4 lg:grid-cols-2"><Field label="What" required error={fields.memo}>{(p) => <Input {...p} autoFocus required maxLength={300} value={v.memo} onChange={(e) => setV({ ...v, memo: e.target.value })} />}</Field><Field label="Date" error={fields.journal_date}>{(p) => <Input {...p} type="date" value={v.journal_date} onChange={(e) => setV({ ...v, journal_date: e.target.value })} />}</Field></div>
    <LineTable title="Entries" cols="minmax(14rem,1fr) minmax(10rem,1fr) 8rem 8rem" heads={['Account', 'Description', 'Debit', 'Credit']} lines={lines} onAdd={() => setLines((x) => [...x, blank()])} onRemove={(l) => setLines((x) => (x.length > 2 ? x.filter((y) => y.key !== l.key) : x.map((y) => (y.key === l.key ? blank() : y))))}
      cells={(l, n) => [<Select key="a" aria-label={`Account on line ${n + 1}`} value={l.account_id} onChange={(e) => change(l.key, { account_id: e.target.value })}><option value="">Choose an account</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}</Select>, <Input key="t" aria-label={`Description on line ${n + 1}`} maxLength={300} value={l.description} onChange={(e) => change(l.key, { description: e.target.value })} />, <Input key="d" aria-label={`Debit on line ${n + 1}`} inputMode="decimal" value={l.debit} onChange={(e) => change(l.key, { debit: e.target.value, credit: '' })} />, <Input key="c" aria-label={`Credit on line ${n + 1}`} inputMode="decimal" value={l.credit} onChange={(e) => change(l.key, { credit: e.target.value, debit: '' })} />]} />
    {sum && <dl className="ms-auto w-full max-w-sm space-y-2 rounded-lg bg-side p-5" aria-live="polite"><div className="flex justify-between"><dt>Debit</dt><dd className="tabular-nums">{money(sum.debit)}</dd></div><div className="flex justify-between"><dt>Credit</dt><dd className="tabular-nums">{money(sum.credit)}</dd></div><div className={cx('flex justify-between border-t border-line pt-2 font-semibold', !sum.balanced && 'text-red-700')}><dt>{sum.balanced ? 'Balanced' : 'Difference'}</dt><dd className="tabular-nums">{money(sum.difference)}</dd></div>{!sum.balanced && Number(sum.difference) > 0 && opening && <Button className="w-full" busy={busy} onClick={fill}>Put the difference in {opening.name}</Button>}</dl>}
    <ErrorNote error={error} /><FormFoot><Button type="submit" busy={busy}>Save as draft</Button><Button variant="primary" busy={busy} onClick={() => save(false)}>Save and post</Button><Button onClick={() => router.back()}>{t('Cancel')}</Button></FormFoot></form></FormPage>;
}

// Chart of accounts
interface Account extends Acc { name_ar: string | null; type: string; parent_id: string | null; is_active: boolean; system_key: string | null; bank_account_id: string | null; balance: string }
const TYPES: [string, string][] = [['asset', 'Assets'], ['liability', 'Liabilities'], ['equity', 'Equity'], ['income', 'Income'], ['expense', 'Expenses']];
export function AccountsPage() {
  const { t, can, money } = useMe();
  const filters: Filter[] = [{ name: 'type', label: 'Type', options: TYPES }];
  const list = useList(['type']);
  const { data, error, reload } = useLoad<Account[]>(`/chart-of-accounts?${new URLSearchParams(['q', 'type', 'sort'].flatMap((k) => (list.value(k) ? [[k, list.value(k)]] : [])))}`);
  const [edit, setEdit] = useState<Partial<Account> | null>(null);
  const [remove, setRemove] = useState<Account | null>(null);
  const ledger = can('financial_reports:view');
  return <>
    <PageHeader title={t('Chart of Accounts')}><FilterButton list={list} filters={filters} sorts={[['code', 'Code'], ['name', 'Name'], ['type', 'Type'], ['balance', 'Balance']]} />{can('chart_of_accounts:create') && <Button variant="primary" onClick={() => setEdit({ type: list.value('type') || 'expense', is_active: true })}><Plus size={16} />{t('New')}</Button>}</PageHeader>
    <FilterChips list={list} filters={filters} className="px-5 py-3" />
    {!data ? <Loading error={error} /> : !data.length ? <Empty title="Nothing found" /> : <Table sort={sorting(list)} head={[['Code', 'code'], [t('Name'), 'name'], ['Type', 'type'], ['Balance', 'balance'], '']}>{data.map((a) => <tr key={a.id}><Td className="tabular-nums">{a.code}</Td><Td className={cx('font-medium', a.parent_id && !list.sort && 'md:ps-10')}>{ledger ? <Link className="text-brand hover:underline" href={`/financial-reports/general-ledger?account_id=${a.id}~${encodeURIComponent(a.name)}`}>{a.name}</Link> : a.name} {!a.is_active && <Badge>Inactive</Badge>}</Td><Td>{TYPES.find(([k]) => k === a.type)?.[1]}</Td><Td className="font-medium tabular-nums">{money(a.balance)}</Td><Td className="text-end">{can('chart_of_accounts:edit') && <Button variant="quiet" onClick={() => setEdit(a)}>{t('Edit')}</Button>}{can('chart_of_accounts:delete') && !a.system_key && !a.bank_account_id && <Button variant="quiet" onClick={() => setRemove(a)}>{t('Delete')}</Button>}</Td></tr>)}</Table>}
    {edit && <AccountDialog a={edit} all={data ?? []} onClose={() => setEdit(null)} onDone={reload} />}
    {remove && <Confirm t={t} danger title={`Delete ${remove.name}?`} action={t('Delete')} onClose={() => setRemove(null)} onConfirm={async () => { await api('DELETE', `/chart-of-accounts/${remove.id}`); await reload(); }}>Only an account that was never used can be deleted. Make it inactive otherwise.</Confirm>}
  </>;
}
function AccountDialog({ a, all, onClose, onDone }: { a: Partial<Account>; all: Account[]; onClose: () => void; onDone: () => Promise<void> }) {
  const { t } = useMe();
  const [v, setV] = useState({ code: a.code ?? '', name: a.name ?? '', name_ar: a.name_ar ?? '', type: a.type ?? 'expense', parent_id: a.parent_id ?? '', is_active: a.is_active ?? true });
  const set = (c: Partial<typeof v>) => setV((o) => ({ ...o, ...c }));
  const { run, busy, error, fields } = useAction();
  return <Dialog title={a.id ? `Edit ${a.name}` : 'New account'} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api(a.id ? 'PATCH' : 'POST', a.id ? `/chart-of-accounts/${a.id}` : '/chart-of-accounts', { ...v, parent_id: v.parent_id || null }); await onDone(); onClose(); }); }}>
    <div className="grid gap-4 sm:grid-cols-2"><Field label="Code" required error={fields.code}>{(p) => <Input {...p} autoFocus required maxLength={20} value={v.code} onChange={(e) => set({ code: e.target.value })} />}</Field><Field label="Type" error={fields.type}>{(p) => <Select {...p} disabled={!!a.system_key} value={v.type} onChange={(e) => set({ type: e.target.value, parent_id: '' })}>{TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>}</Field></div>
    <Field label={t('Name')} required error={fields.name}>{(p) => <Input {...p} required maxLength={100} value={v.name} onChange={(e) => set({ name: e.target.value })} />}</Field><Field label="Name in Arabic">{(p) => <Input {...p} dir="rtl" maxLength={100} value={v.name_ar} onChange={(e) => set({ name_ar: e.target.value })} />}</Field>
    <Field label="Under" error={fields.parent_id}>{(p) => <Select {...p} value={v.parent_id} onChange={(e) => set({ parent_id: e.target.value })}><option value="">A main account</option>{all.filter((x) => x.type === v.type && !x.parent_id && x.id !== a.id).map((x) => <option key={x.id} value={x.id}>{x.code} · {x.name}</option>)}</Select>}</Field>
    {a.id && !a.system_key && <Checkbox label="Active" checked={v.is_active} onChange={(e) => set({ is_active: e.target.checked })} />}
    <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>;
}

// Daily collections
interface Person { id: string; name: string; cash: string; cheque: string; bank: string; card: string; total: string; payments: number; to_hand_over: string }
interface Handover { id: string; from_name: string; to_name: string; amount: string; notes: string | null; handed_at: string; accepted_at: string | null; can_accept: boolean; can_cancel: boolean }
export function CollectionsPage() {
  const { t, money, date, user } = useMe();
  const list = useList(['from', 'to']);
  const { data, error, reload } = useLoad<{ from: string; to: string; people: Person[]; handovers: Handover[]; users: Named[] }>(`/daily-collections?${new URLSearchParams(['from', 'to', 'sort'].flatMap((k) => (list.value(k) ? [[k, list.value(k)]] : [])))}`);
  const [hand, setHand] = useState(false);
  const [back, setBack] = useState<Handover | null>(null);
  const { run, busy, error: failed } = useAction();
  const mine = data?.people.find((p) => p.id === user.id);
  return <>
    <PageHeader title={t('Daily Collections')}><FilterButton list={list} filters={DATES} sorts={[['name', 'Name'], ['total', 'Collected'], ['to_hand_over', 'Cash to hand over']]} /><Button variant="primary" onClick={() => setHand(true)}>Hand over cash</Button></PageHeader>
    <FilterChips list={list} filters={DATES} className="px-5 py-3" />{failed && <div className="p-5"><ErrorNote error={failed} /></div>}
    {!data ? <Loading error={error} /> : <>
      <p className="px-5 py-3 text-muted">Payments received {data.from === data.to ? `on ${date(data.from)}` : `from ${date(data.from)} to ${date(data.to)}`}. Cash to hand over counts all days.</p>
      {data.people.length ? <Table sort={sorting(list)} head={[['Name', 'name'], ['Payments', 'payments'], ['Cash', 'cash'], ['Cheques', 'cheque'], ['Bank transfer', 'bank'], ['Card', 'card'], ['Total', 'total'], ['Cash to hand over', 'to_hand_over']]}>{data.people.map((p) => <tr key={p.id}><Td className="font-medium">{p.name}</Td><Td>{p.payments}</Td>{([p.cash, p.cheque, p.bank, p.card]).map((x, i) => <Td key={i} className="tabular-nums">{Number(x) ? money(x) : '–'}</Td>)}<Td className="font-medium tabular-nums">{money(p.total)}</Td><Td className={cx('font-medium tabular-nums', Number(p.to_hand_over) > 0 && 'text-orange-700')}>{money(p.to_hand_over)}</Td></tr>)}</Table> : <Empty title="No payments in this period" />}
      {!!data.handovers.length && <><h2 className="px-5 pt-8 pb-3 text-base font-semibold">Cash handed over</h2><Table head={['When', 'From', 'To', 'Amount', 'Notes', '']}>{data.handovers.map((h) => <tr key={h.id}><Td>{date(h.handed_at, true)}</Td><Td>{h.from_name}</Td><Td>{h.to_name}</Td><Td className="font-medium tabular-nums">{money(h.amount)}</Td><Td>{h.notes}</Td><Td className="text-end">{h.can_accept ? <Button variant="primary" busy={busy} onClick={() => run(async () => { await api('POST', `/daily-collections/handovers/${h.id}/accept`); await reload(); })}>I have the money</Button> : h.accepted_at ? <Badge tone="green">Received</Badge> : <Badge tone="amber">Waiting for {h.to_name}</Badge>}{h.can_cancel && <Button variant="quiet" onClick={() => setBack(h)}>Take back</Button>}</Td></tr>)}</Table></>}
    </>}
    {hand && data && <HandDialog users={data.users} have={mine?.to_hand_over} onClose={() => setHand(false)} onDone={reload} />}
    {back && <Confirm t={t} title="Take this handover back?" action="Take back" onClose={() => setBack(null)} onConfirm={async () => { await api('DELETE', `/daily-collections/handovers/${back.id}`); await reload(); }}>{back.to_name} has not confirmed it yet.</Confirm>}
  </>;
}
function HandDialog({ users, have, onClose, onDone }: { users: Named[]; have?: string; onClose: () => void; onDone: () => Promise<void> }) {
  const { t, money } = useMe();
  const [v, setV] = useState({ to_user_id: '', amount: Number(have) > 0 ? plain(have) : '', notes: '' });
  const { run, busy, error, fields } = useAction();
  return <Dialog title="Hand over cash" onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('POST', '/daily-collections/handovers', v); await onDone(); onClose(); }); }}>
    <p className="text-muted">{have ? `You hold ${money(have, true)} that you collected. ` : ''}The other person confirms it here once they have counted the money.</p>
    <Field label="To" required error={fields.to_user_id}>{(p) => <Select {...p} required value={v.to_user_id} onChange={(e) => setV({ ...v, to_user_id: e.target.value })}><option value="">Choose</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select>}</Field><Field label="Amount" required error={fields.amount}>{(p) => <Input {...p} required inputMode="decimal" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} />}</Field><Field label="Notes">{(p) => <Textarea {...p} maxLength={300} value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} />}</Field>
    <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>Hand over</Button></div></form></Dialog>;
}
