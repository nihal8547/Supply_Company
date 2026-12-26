'use client';
import { Download } from 'lucide-react';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { api } from '@/lib/api';
import { useMe } from './me';
import { FormPage } from './records';
import { Badge, Button, Checkbox, ErrorNote, Field, Loading, Section, Select, Table, Td, useAction, useLoad, words, primaryLink, buttonLink } from './ui';

/** What can come from an Excel file: how it is called, which pages it needs, where the list is, and how rows that exist are found. */
export const IMPORTS = {
  items: { needs: ['items'], list: '/items', by: 'SKU' }, customers: { needs: ['customers'], list: '/customers', by: 'code' }, suppliers: { needs: ['suppliers'], list: '/suppliers', by: 'code' }, price_lists: { needs: ['price_lists'], list: '/price-lists', by: 'list, item and unit' },
  unpaid_invoices: { needs: ['invoices', 'journals'], list: '/invoices', by: '' }, unpaid_bills: { needs: ['bills', 'journals'], list: '/bills', by: '' },
  customer_advances: { needs: ['payments_received', 'journals'], list: '/payments-received', by: '' }, supplier_advances: { needs: ['payments_made', 'journals'], list: '/payments-made', by: '' },
} as const;
export type Entity = keyof typeof IMPORTS;
export const isEntity = (s: string): s is Entity => s in IMPORTS;
export const mayImport = (can: (p: string) => boolean, e: Entity) => IMPORTS[e].needs.every((m) => can(`${m}:create`));
export const importPath = (e: Entity) => (e === 'items' || e === 'customers' ? `/${e}/import` : `/import-export/${e}`);
export interface ImportColumn { key: string; required: boolean; aliases: string[]; help: string; example: string }
interface Job { id: string; counts: Record<string, number>; total_rows: number; problems: { row_no: number; errors: string[]; source: Record<string, string> }[] }
interface Past { id: string; entity: Entity; file_name: string; total_rows: number; ok_rows: number; status: string; created_at: string }
type Cell = string | number | boolean | Date | null;

const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/[_*\s]+/g, ' ').trim();
/** CSV with quotes, and with commas or semicolons, as Excel saves it. */
export function parseCsv(input: string): string[][] {
  const s = input.replace(/^\ufeff/, '');
  const first = s.slice(0, s.search(/\r?\n|$/));
  const sep = first.split(';').length > first.split(',').length ? ';' : ',';
  const rows: string[][] = [[]];
  let cell = '';
  let quoted = false;
  const push = () => { rows[rows.length - 1]!.push(cell); cell = ''; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) { if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c; }
    else if (c === '"' && !cell) quoted = true;
    else if (c === sep) push();
    else if (c === '\n') { push(); rows.push([]); }
    else if (c !== '\r') cell += c;
  }
  push();
  return rows.filter((r) => r.some((x) => x.trim()));
}
export async function readFile(file: File): Promise<Cell[][]> {
  if (file.size > 5_000_000) throw new Error('This file is larger than 5 MB. Split it into smaller files.');
  if (/\.csv$/i.test(file.name)) return parseCsv(await file.text());
  if (!/\.xlsx$/i.test(file.name)) throw new Error('Choose an Excel file (.xlsx) or a CSV file. Older .xls files must be saved as .xlsx first.');
  const { default: read } = await import('read-excel-file/universal-single-thread');
  const result = (await read(file)) as unknown as Cell[][] | { data: Cell[][] }[];
  const rows = Array.isArray(result[0]) ? (result as Cell[][]) : ((result as { data: Cell[][] }[])[0]?.data ?? []);
  return rows.filter((r) => r.some((x) => x !== null && String(x).trim()));
}

export function ImportPage({ entity }: { entity: Entity }) {
  const { can, date, can_see_cost } = useMe();
  const { list, by } = IMPORTS[entity];
  const many = entity.replaceAll('_', ' ');
  const { data: columns, error: failed } = useLoad<ImportColumn[]>(`/imports/${entity}/columns`);
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ name: string; head: string[]; rows: Cell[][] } | null>(null);
  const [map, setMap] = useState<Record<string, number>>({});
  const [update, setUpdate] = useState(false);
  const [job, setJob] = useState<Job | null>(null);
  const [done, setDone] = useState<{ added: number; updated: number; skipped: number } | null>(null);
  const { run, busy, error } = useAction();
  const past = useLoad<Past[]>('/imports');
  const reset = () => { setFile(null); setJob(null); setDone(null); if (input.current) input.current.value = ''; };

  const choose = (f: File) => run(async () => {
    reset();
    const [head, ...rows] = await readFile(f);
    if (!head || !rows.length) throw new Error('The first row must hold the column names, with your data below it.');
    if (rows.length > 2000) throw new Error(`This file has ${rows.length} rows. Import at most 2,000 at a time.`);
    const names = head.map(norm);
    setMap(Object.fromEntries(columns!.map(({ key: k, aliases }) => [k, [norm(k), ...aliases].map((x) => names.indexOf(x)).find((x) => x >= 0) ?? -1])));
    setFile({ name: f.name.slice(0, 200), head: head.map((h) => String(h ?? '')), rows });
  });
  const check = () => run(async () => {
    const rows = file!.rows.map((r) => Object.fromEntries(columns!.flatMap(({ key: k }) => { const v = r[map[k] ?? -1]; return v === undefined || v === null ? [] : [[k, v instanceof Date ? v.toISOString().slice(0, 10) : v]]; })));
    setJob(await api<Job>('POST', `/imports/${entity}`, { file_name: file!.name, on_existing: update ? 'update' : 'skip', rows }));
  });
  if (!columns) return failed ? <ErrorNote error={failed} /> : <Loading />;
  const good = (job?.counts.ok ?? 0) + (update ? (job?.counts.existing ?? 0) : 0);
  const missing = columns.filter(({ key: k, required }) => required && (map[k] ?? -1) < 0);
  return (
    <FormPage title={`Import ${many}`} back={entity === 'items' || entity === 'customers' ? list : '/import-export'}>
      <div className="-m-5">
        <Section title="1. Choose your file" description="Excel (.xlsx) or CSV, with the column names in the first row. The template has every column, with an example and a guide on the other sheets. Nothing is added until you confirm in step 3." action={<a href={`/api/v1/imports/${entity}/template`} download className={buttonLink}><Download size={15} />Download Excel template</a>}>
          <input ref={input} type="file" accept=".xlsx,.csv" aria-label="File to import" onChange={(e) => { const f = e.target.files?.[0]; if (f) void choose(f); }} className="block w-full max-w-lg rounded-md border border-dashed border-line p-5 file:me-4 file:h-9 file:rounded-md file:border-0 file:bg-brand file:px-3.5 file:font-medium file:text-white" />
          <div className="mt-3"><ErrorNote error={error} /></div>
        </Section>
        {file && !job && <Section title="2. Match the columns" description={`${file.rows.length} rows in ${file.name}. Columns with a familiar name are already matched.`}>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{columns.map(({ key: k, required, help }) => <Field key={k} label={words(k)} hint={help} required={required}>{(p) => <Select {...p} value={map[k] ?? -1} onChange={(e) => setMap({ ...map, [k]: Number(e.target.value) })}><option value={-1}>Not in my file</option>{file.head.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}</Select>}</Field>)}</div>
          <div className="mt-5 space-y-4">{by && can(`${entity}:edit`) && (entity !== 'items' || can_see_cost) && <Checkbox label={`Update ${many} that already exist`} hint={`Matched by ${by}. Their details are replaced by the file. Otherwise they are skipped.`} checked={update} onChange={(e) => setUpdate(e.target.checked)} />}
            {!!missing.length && <p className="text-amber-900">Still to match: {missing.map((c) => words(c.key)).join(', ')}</p>}<Button variant="primary" busy={busy} disabled={!!missing.length} onClick={check}>Check the rows</Button></div>
        </Section>}
        {job && !done && <Section title="3. Check and confirm">
          <p className="text-base"><b>{job.counts.ok ?? 0}</b> new, <b>{job.counts.existing ?? 0}</b> already exist ({update ? 'will be updated' : 'will be skipped'}), <b>{job.counts.error ?? 0}</b> with problems (will be left out).</p>
          {!!job.problems.length && <div className="mt-4 max-h-96 overflow-y-auto border-y border-line"><Table head={['Row', words(columns[0]!.key), 'Problem']}>{job.problems.map((r) => <tr key={r.row_no}><Td>{r.row_no}</Td><Td>{r.source[columns[0]!.key]}</Td><Td className="text-red-700">{r.errors.join(' · ')}</Td></tr>)}</Table></div>}
          <div className="mt-5 flex gap-2"><Button variant="primary" busy={busy} disabled={!good} onClick={() => run(async () => { setDone(await api('POST', `/imports/${job.id}/confirm`, {})); await past.reload(); })}>Import {good} {many}</Button><Button onClick={reset}>Choose another file</Button></div>
        </Section>}
        {done && <Section title="Import finished"><p className="text-base">{done.added} added, {done.updated} updated, {done.skipped} skipped.</p><div className="mt-4 flex gap-2"><Link href={list} className={primaryLink}>Open the list</Link><Button onClick={reset}>Import another file</Button></div></Section>}
        {!!past.data?.filter((p) => p.entity === entity).length && <Section title="Earlier imports" description={entity.startsWith('unpaid') ? 'An import can be undone until something is paid on one of them.' : entity.endsWith('advances') ? 'An import can be undone until one of the advances is used.' : 'An import can be undone until one of its records is used in a document.'}><Table head={['Date', 'File', 'Rows', 'Status', '']}>{past.data.filter((p) => p.entity === entity).map((p) => <tr key={p.id}><Td>{date(p.created_at, true)}</Td><Td>{p.file_name}</Td><Td>{p.ok_rows} / {p.total_rows}</Td><Td><Badge>{words(p.status)}</Badge></Td><Td className="text-end">{p.status === 'imported' && can(`${IMPORTS[entity].needs[0]}:delete`) && <Button disabled={busy} onClick={() => run(async () => { await api('POST', `/imports/${p.id}/undo`, {}); await past.reload(); })}>Undo</Button>}</Td></tr>)}</Table></Section>}
      </div>
    </FormPage>
  );
}
