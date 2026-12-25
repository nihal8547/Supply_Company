'use client';
import { ArrowRightLeft, Plus, Upload } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { FilterButton, FilterChips, sorting, useList, type Filter } from '../filters';
import { readFile } from '../import';
import { useMe } from '../me';
import { pathOf } from '../paper';
import { Reason } from '../sales/detail';
import { plain } from '../stock/parts';
import { Badge, Button, Checkbox, Confirm, cx, Dialog, Empty, ErrorNote, Fact, Field, Input, Loading, Menu, PageHeader, Pager, RecordHeader, Select, Table, Tabs, Td, useAction, useLoad } from '../ui';

interface Bank { id: string; name: string; kind: string; bank_name: string | null; iban: string | null; is_active: boolean; balance: string; unmatched: number }
const KINDS: Record<string, string> = { bank: 'Bank', cash: 'Cash', petty_cash: 'Petty cash', van_cash: 'Van cash' };

export function BankingPage() {
  const id = (useParams().slug as string[] | undefined)?.[0];
  return id ? <OneAccount key={id} id={id} /> : <Accounts />;
}
function Accounts() {
  const { t, can, money } = useMe();
  const { data, error, reload } = useLoad<Bank[]>('/banking');
  const [edit, setEdit] = useState<Partial<Bank> | null>(null);
  const [move, setMove] = useState(false);
  return <>
    <PageHeader title={t('Banking')}>{can('banking:create') && <><Button onClick={() => setMove(true)}><ArrowRightLeft size={16} />Move money</Button><Button variant="primary" onClick={() => setEdit({ kind: 'bank', is_active: true })}><Plus size={16} />{t('New')}</Button></>}</PageHeader>
    {!data ? <Loading error={error} /> : <Table head={[t('Name'), 'Kind', 'Bank', 'To match', 'Balance']}>{data.map((a) => <tr key={a.id}><Td className="font-medium"><Link className="text-brand hover:underline" href={`/banking/${a.id}`}>{a.name}</Link> {!a.is_active && <Badge>Inactive</Badge>}</Td><Td>{KINDS[a.kind]}</Td><Td>{a.bank_name}</Td><Td>{a.unmatched ? <Link className="text-orange-700 hover:underline" href={`/banking/${a.id}?tab=statement&state=open`}>{a.unmatched} lines</Link> : '–'}</Td><Td className={cx('font-medium tabular-nums', Number(a.balance) < 0 && 'text-red-700')}>{money(a.balance)}</Td></tr>)}</Table>}
    {edit && <AccountDialog a={edit} onClose={() => setEdit(null)} onDone={reload} />}
    {move && data && <TransferDialog accounts={data} onClose={() => setMove(false)} onDone={reload} />}
  </>;
}
function AccountDialog({ a, onClose, onDone }: { a: Partial<Bank>; onClose: () => void; onDone: () => Promise<void> }) {
  const { t } = useMe();
  const [v, setV] = useState({ name: a.name ?? '', kind: a.kind ?? 'bank', bank_name: a.bank_name ?? '', iban: a.iban ?? '', is_active: a.is_active ?? true });
  const set = (c: Partial<typeof v>) => setV((o) => ({ ...o, ...c }));
  const { run, busy, error, fields } = useAction();
  return <Dialog title={a.id ? `Edit ${a.name}` : 'New account'} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api(a.id ? 'PATCH' : 'POST', a.id ? `/banking/${a.id}` : '/banking', v); await onDone(); onClose(); }); }}>
    <Field label={t('Name')} required error={fields.name}>{(p) => <Input {...p} autoFocus required maxLength={100} value={v.name} onChange={(e) => set({ name: e.target.value })} />}</Field>
    <Field label="Kind" error={fields.kind}>{(p) => <Select {...p} disabled={!!a.id} value={v.kind} onChange={(e) => set({ kind: e.target.value })}>{['bank', 'cash', 'petty_cash'].map((k) => <option key={k} value={k}>{KINDS[k]}</option>)}</Select>}</Field>
    {v.kind === 'bank' && <><Field label="Bank">{(p) => <Input {...p} maxLength={100} value={v.bank_name} onChange={(e) => set({ bank_name: e.target.value })} />}</Field><Field label="IBAN" error={fields.iban}>{(p) => <Input {...p} dir="ltr" maxLength={40} value={v.iban} onChange={(e) => set({ iban: e.target.value })} />}</Field></>}
    {a.id && <Checkbox label="Active" hint="An inactive account cannot be chosen any more." checked={v.is_active} onChange={(e) => set({ is_active: e.target.checked })} />}
    <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>;
}
function TransferDialog({ accounts, from, onClose, onDone }: { accounts: Bank[]; from?: string; onClose: () => void; onDone: () => Promise<void> }) {
  const { t, money, today } = useMe();
  const [v, setV] = useState({ from_id: from ?? '', to_id: '', amount: '', date: today, reference: '' });
  const set = (c: Partial<typeof v>) => setV((o) => ({ ...o, ...c }));
  const { run, busy, error, fields } = useAction();
  const pick = (key: 'from_id' | 'to_id', label: string) => <Field label={label} required error={fields[key]}>{(p) => <Select {...p} required value={v[key]} onChange={(e) => set({ [key]: e.target.value })}><option value="">Choose</option>{accounts.filter((a) => a.is_active).map((a) => <option key={a.id} value={a.id}>{a.name} ({money(a.balance)})</option>)}</Select>}</Field>;
  return <Dialog title="Move money" onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('POST', '/banking/transfers', v); await onDone(); onClose(); }); }}>
    <p className="text-muted">Between your own accounts, such as cash you take to the bank.</p>{pick('from_id', 'From')}{pick('to_id', 'To')}
    <div className="grid gap-4 sm:grid-cols-2"><Field label="Amount" required error={fields.amount}>{(p) => <Input {...p} required inputMode="decimal" value={v.amount} onChange={(e) => set({ amount: e.target.value })} />}</Field><Field label="Date" error={fields.date}>{(p) => <Input {...p} type="date" value={v.date} onChange={(e) => set({ date: e.target.value })} />}</Field></div>
    <Field label="Reference">{(p) => <Input {...p} maxLength={200} value={v.reference} onChange={(e) => set({ reference: e.target.value })} />}</Field>
    <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>;
}

interface Entry { id: string; journal_id: string; number: string; date: string; memo: string; source_type: string; source_id: string; debit: string; credit: string; balance: string; party: string | null; matched: boolean; voided: boolean }
interface Line { id: string; transaction_date: string; description: string; reference: string | null; amount: string; entry: { number: string; memo: string; journal_date: string } | null }
interface Paged<T> { account: Bank & { statement_total?: string }; total: number; rows: T[] }
const DATES: Filter[] = [{ name: 'from', label: 'From date', date: true }, { name: 'to', label: 'To date', date: true }];
const STATE: Filter = { name: 'state', label: 'Show', options: [['open', 'Not matched'], ['matched', 'Matched']] };

function OneAccount({ id }: { id: string }) {
  const { t, can, money, date } = useMe();
  const router = useRouter();
  const list = useList(['from', 'to', 'state', 'tab']);
  const statement = list.value('tab') === 'statement';
  const args = new URLSearchParams(list.args);
  args.delete('tab');
  if (!statement) { args.delete('state'); args.delete('sort'); }
  const entries = useLoad<Paged<Entry>>(statement ? null : `/banking/${id}/entries?${args}`);
  const lines = useLoad<Paged<Line>>(statement ? `/banking/${id}/statement?${args}` : null);
  const all = useLoad<Bank[]>('/banking');
  const now = statement ? lines : entries;
  const a = now.data?.account ?? all.data?.find((x) => x.id === id);
  const [ask, setAsk] = useState<'edit' | 'move' | 'import' | 'delete' | null>(null);
  const [undo, setUndo] = useState<Entry | null>(null);
  const [match, setMatch] = useState<Line | null>(null);
  const [drop, setDrop] = useState<Line | null>(null);
  const { run, busy, error: failed } = useAction();
  const refresh = async () => { await Promise.all([now.reload(), all.reload()]); };
  if (!a) return <Loading error={now.error} />;
  const bank = a.kind === 'bank';
  const filters = statement ? [STATE, ...DATES] : DATES;
  return <>
    <RecordHeader title={a.name} sub={KINDS[a.kind]} onClose={() => router.push('/banking')}>
      <FilterButton list={list} filters={filters} sorts={statement ? [['transaction_date', 'Date'], ['amount', 'Amount'], ['description', 'Description']] : []} />
      {bank && can('banking:edit') && <Button onClick={() => setAsk('import')}><Upload size={15} />Import statement</Button>}
      <Menu label="More">{[can('banking:create') && <button key="m" onClick={() => setAsk('move')}>Move money</button>, can('banking:edit') && a.kind !== 'van_cash' && <button key="e" onClick={() => setAsk('edit')}>{t('Edit')}</button>, can('banking:delete') && <button key="d" className="text-red-700" onClick={() => setAsk('delete')}>{t('Delete')}</button>].filter(Boolean)}</Menu>
    </RecordHeader>
    <dl className="grid grid-cols-2 gap-5 border-b border-line px-5 py-5 sm:grid-cols-4 [&_dd]:text-base [&_dd]:font-semibold"><Fact label="Balance in the books">{money(a.balance, true)}</Fact>{bank && lines.data?.account.statement_total && <Fact label="Total of the statement lines">{money(lines.data.account.statement_total, true)}</Fact>}<Fact label="Bank">{a.bank_name}</Fact><Fact label="IBAN">{a.iban && <span dir="ltr">{a.iban}</span>}</Fact></dl>
    {bank && <Tabs value={statement ? 'statement' : 'entries'} onChange={(tab) => list.go({ tab: tab === 'statement' ? tab : '', state: '', sort: '', q: '' })} tabs={[['entries', 'In the books'], ['statement', 'Bank statement']]} />}
    <FilterChips list={list} filters={filters} className="px-5 py-3" />{failed && <div className="p-5"><ErrorNote error={failed} /></div>}
    {statement ? (!lines.data ? <Loading error={lines.error} /> : !lines.data.rows.length ? <Empty title="No statement lines">Import the statement from your bank as Excel or CSV. Lines that agree with one entry in the books are matched at once.</Empty> : <Table sort={sorting(list)} head={[['Date', 'transaction_date'], ['Description', 'description'], ['Amount', 'amount'], 'In the books', '']}>{lines.data.rows.map((l) => <tr key={l.id}><Td>{date(l.transaction_date)}</Td><Td className="max-w-96">{l.description}<p className="text-xs text-muted">{l.reference}</p></Td><Td className={cx('font-medium tabular-nums', Number(l.amount) < 0 && 'text-red-700')}>{money(l.amount)}</Td><Td>{l.entry ? <>{l.entry.memo}<p className="text-xs text-muted">{l.entry.number} · {date(l.entry.journal_date)}</p></> : <Badge tone="amber">Not matched</Badge>}</Td>
        <Td className="text-end">{can('banking:edit') && (l.entry ? <Button variant="quiet" disabled={busy} onClick={() => run(async () => { await api('POST', `/banking/statement/${l.id}/unmatch`); await refresh(); })}>Take off match</Button> : <Button onClick={() => setMatch(l)}>Match</Button>)}{!l.entry && can('banking:delete') && <Button variant="quiet" onClick={() => setDrop(l)}>{t('Delete')}</Button>}</Td></tr>)}</Table>)
      : !entries.data ? <Loading error={entries.error} /> : !entries.data.rows.length ? <Empty title="No entries" /> : <Table head={['Date', 'What', 'In', 'Out', 'Balance', '']}>{entries.data.rows.map((e) => { const to = pathOf(e.source_type, e.source_id) ?? (can('journals:view') ? `/journals/${e.journal_id}` : null); return <tr key={e.id}><Td>{date(e.date)}</Td><Td className="max-w-96">{to ? <Link className="text-brand hover:underline" href={to}>{e.memo}</Link> : e.memo}<p className="text-xs text-muted">{[e.party, e.number].filter(Boolean).join(' · ')}{e.matched && ' · Matched'}</p></Td><Td className="tabular-nums">{Number(e.debit) ? money(e.debit) : ''}</Td><Td className="tabular-nums">{Number(e.credit) ? money(e.credit) : ''}</Td><Td className="font-medium tabular-nums">{money(e.balance)}</Td><Td className="text-end">{e.source_type === 'transfer' && !e.voided && can('banking:delete') && <Button variant="quiet" onClick={() => setUndo(e)}>Void</Button>}</Td></tr>; })}</Table>}
    {now.data && <Pager t={t} page={list.page} size={25} total={now.data.total} onPage={(n) => list.go({ page: String(n) })} />}
    {ask === 'edit' && <AccountDialog a={a} onClose={() => setAsk(null)} onDone={refresh} />}
    {ask === 'move' && all.data && <TransferDialog accounts={all.data} from={id} onClose={() => setAsk(null)} onDone={refresh} />}
    {ask === 'import' && <StatementImport id={id} onClose={() => setAsk(null)} onDone={async () => { list.go({ tab: 'statement', state: '' }); await refresh(); }} />}
    {ask === 'delete' && <Confirm t={t} danger title={`Delete ${a.name}?`} action={t('Delete')} onClose={() => setAsk(null)} onConfirm={async () => { await api('DELETE', `/banking/${id}`); router.push('/banking'); }}>Only an account without entries can be deleted. Make it inactive otherwise.</Confirm>}
    {undo && <Reason title="Void this transfer?" text="The money goes back to where it came from, with a reversing entry." action="Void transfer" onClose={() => setUndo(null)} onSave={async (reason) => { await api('POST', `/banking/transfers/${undo.source_id}/void`, { reason }); await refresh(); }} />}
    {drop && <Confirm t={t} danger title="Delete this statement line?" action={t('Delete')} onClose={() => setDrop(null)} onConfirm={async () => { await api('DELETE', `/banking/statement/${drop.id}`); await refresh(); }}>{drop.description}. Nothing changes in the books.</Confirm>}
    {match && <MatchDialog line={match} onClose={() => setMatch(null)} onDone={refresh} />}
  </>;
}
/** Points a statement line at an entry in the books, or makes the entry that is missing, such as a bank charge. */
function MatchDialog({ line, onClose, onDone }: { line: Line; onClose: () => void; onDone: () => Promise<void> }) {
  const { t, money, date, can } = useMe();
  const { data, error } = useLoad<{ id: string; date: string; memo: string; number: string; amount: string }[]>(`/banking/statement/${line.id}/candidates`);
  const accounts = useLoad<{ id: string; code: string; name: string; by_hand: boolean }[]>(can('journals:view') ? '/journals/options' : null).data?.filter((a) => a.by_hand) ?? [];
  const [v, setV] = useState({ account_id: '', memo: line.description.slice(0, 300) });
  const { run, busy, error: failed } = useAction();
  const done = async () => { await onDone(); onClose(); };
  return <Dialog wide title={`Match ${money(line.amount, true)}`} onClose={onClose}><div className="space-y-5">
    <p>{date(line.transaction_date)} · {line.description}</p>
    {!data ? <Loading error={error} /> : data.length ? <Table head={['Date', 'In the books', 'Amount', '']}>{data.map((r) => <tr key={r.id}><Td>{date(r.date)}</Td><Td>{r.memo}<p className="text-xs text-muted">{r.number}</p></Td><Td className="tabular-nums">{money(r.amount)}</Td><Td className="text-end">{plain(r.amount) === plain(line.amount) ? <Button variant="primary" busy={busy} onClick={() => run(async () => { await api('POST', `/banking/statement/${line.id}/match`, { journal_line_id: r.id }); await done(); })}>Match</Button> : <span className="text-muted">Other amount</span>}</Td></tr>)}</Table> : <p className="text-muted">Nothing in the books looks like this line. Record the payment first, or enter it below.</p>}
    {!!accounts.length && <form className="space-y-4 border-t border-line pt-5" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('POST', `/banking/statement/${line.id}/record`, v); await done(); }); }}>
      <h3 className="font-semibold">Not in the books yet, such as a bank charge</h3><div className="grid gap-4 sm:grid-cols-2"><Field label="Account" required>{(p) => <Select {...p} required value={v.account_id} onChange={(e) => setV({ ...v, account_id: e.target.value })}><option value="">Choose</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.code} · {a.name}</option>)}</Select>}</Field><Field label="What is it?">{(p) => <Input {...p} maxLength={300} value={v.memo} onChange={(e) => setV({ ...v, memo: e.target.value })} />}</Field></div>
      <div className="flex justify-end"><Button type="submit" busy={busy}>Enter and match</Button></div></form>}
    <ErrorNote error={failed} /><div className="flex justify-end"><Button onClick={onClose}>{t('Close')}</Button></div></div></Dialog>;
}

type Cell = string | number | boolean | Date | null;
const COLUMNS: [key: string, label: string, names: RegExp][] = [['date', 'Date', /date|تاريخ/i], ['description', 'Description', /descr|detail|narr|particular|بيان/i], ['reference', 'Reference', /ref|cheque|رقم/i], ['amount', 'Amount (minus for money out)', /^amount|^مبلغ/i], ['money_in', 'Money in', /credit|deposit|in$|دائن/i], ['money_out', 'Money out', /debit|withdraw|out$|مدين/i]];
/** Banks write dates in many ways; day comes before month in the Gulf. */
const isoDate = (v: Cell | undefined): string => {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v ?? '').trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);
  if (m) return `${m[1]}-${m[2]!.padStart(2, '0')}-${m[3]!.padStart(2, '0')}`;
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/.exec(s);
  if (m) return `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  const month = /^(\d{1,2})[-\s]([A-Za-z]{3})[a-z]*[-\s](\d{4})/.exec(s);
  const at = month ? 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(month[2]!.toLowerCase()) : -1;
  return month && at >= 0 ? `${month[3]}-${String(at / 3 + 1).padStart(2, '0')}-${month[1]!.padStart(2, '0')}` : s;
};
/** Leaves only the number: no thousands separators or currency, and brackets as minus. */
const figure = (v: Cell | undefined) => { const s = String(v ?? '').trim(); const n = s.replace(/[^\d.-]/g, ''); return !n || Number(n) === 0 ? undefined : /^\(.*\)$/.test(s) ? `-${n.replace('-', '')}` : String(Math.abs(Number(n)) < 1e12 ? Number(Number(n).toFixed(4)) : n); };

function StatementImport({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => Promise<void> }) {
  const { t } = useMe();
  const [file, setFile] = useState<{ head: string[]; rows: Cell[][] } | null>(null);
  const [map, setMap] = useState<Record<string, number>>({});
  const [result, setResult] = useState<{ added: number; skipped: number; matched: number } | null>(null);
  const { run, busy, error } = useAction();
  const choose = (f: File) => run(async () => {
    const all = await readFile(f);
    // Banks put their own lines above the table. The heading is the first row that names a date.
    const at = all.findIndex((r) => r.some((c) => typeof c === 'string' && /date|تاريخ/i.test(c)) && r.filter((c) => c !== null && c !== '').length >= 3);
    if (at < 0) throw new Error('No row with column names was found. The file needs headings such as Date, Description and Amount.');
    const head = all[at]!.map((h) => String(h ?? '').trim());
    const taken = new Set<number>();
    setMap(Object.fromEntries(COLUMNS.map(([k, , re]) => { const i = head.findIndex((h, n) => !taken.has(n) && re.test(h)); if (i >= 0) taken.add(i); return [k, i]; })));
    setFile({ head, rows: all.slice(at + 1) });
  });
  const cell = (r: Cell[], k: string) => ((map[k] ?? -1) < 0 ? undefined : r[map[k]!]);
  const rows = (file?.rows ?? []).map((r) => { const amount = figure(cell(r, 'amount')); return { date: isoDate(cell(r, 'date')), description: String(cell(r, 'description') ?? '').trim().slice(0, 500) || 'No description', reference: String(cell(r, 'reference') ?? '').trim().slice(0, 100), ...(amount ? { amount } : { money_in: figure(cell(r, 'money_in'))?.replace('-', ''), money_out: figure(cell(r, 'money_out'))?.replace('-', '') }) }; })
    .filter((r) => /^\d{4}-\d\d-\d\d$/.test(r.date) && ('amount' in r || r.money_in || r.money_out)); // totals and empty lines between the rows are left out
  return <Dialog wide title="Import a bank statement" onClose={onClose}><div className="space-y-5">
    {result ? <><p>{result.added} lines added, {result.matched} matched with the books.{result.skipped > 0 && ` ${result.skipped} were already here.`}</p><div className="flex justify-end"><Button variant="primary" onClick={() => { onClose(); }}>{t('Close')}</Button></div></> : <>
      <Field label="File from your bank" hint="Excel (.xlsx) or CSV.">{(p) => <input {...p} type="file" accept=".xlsx,.csv" onChange={(e) => { const f = e.target.files?.[0]; if (f) void choose(f); }} />}</Field>
      {file && <><div className="grid gap-4 sm:grid-cols-3">{COLUMNS.map(([k, label]) => <Field key={k} label={label}>{(p) => <Select {...p} value={map[k] ?? -1} onChange={(e) => setMap({ ...map, [k]: Number(e.target.value) })}><option value={-1}>Not in the file</option>{file.head.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}</Select>}</Field>)}</div>
        <p className="text-muted">{rows.length} of {file.rows.length} rows can be read. The first ones:</p><Table head={['Date', 'Description', 'In', 'Out']}>{rows.slice(0, 4).map((r, i) => { const a = 'amount' in r ? r.amount! : ''; return <tr key={i}><Td>{r.date}</Td><Td className="max-w-80 truncate">{r.description}</Td><Td className="tabular-nums">{a ? (a.startsWith('-') ? '' : a) : 'money_in' in r && r.money_in}</Td><Td className="tabular-nums">{a ? (a.startsWith('-') ? a.slice(1) : '') : 'money_out' in r && r.money_out}</Td></tr>; })}</Table></>}
      <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button variant="primary" disabled={!rows.length} busy={busy} onClick={() => run(async () => { setResult(await api('POST', `/banking/${id}/statement`, { rows })); await onDone(); })}>Import {rows.length || ''}</Button></div></>}
  </div></Dialog>;
}
