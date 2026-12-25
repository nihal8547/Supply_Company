'use client';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { api } from '@/lib/api';
import { useMe } from './me';
import { FormPage } from './records';
import { Badge, Button, Checkbox, ErrorNote, Field, Section, Select, Table, Td, useAction, useLoad, words, primaryLink } from './ui';

type Entity = 'items' | 'customers';
/** Our columns, whether they are needed, and other names people give them in their files. */
const COLUMNS: Record<Entity, [string, boolean, string[]][]> = {
  items: [['name', true, ['item', 'item name', 'product', 'product name', 'description']], ['sku', false, ['code', 'item code', 'product code']], ['unit', true, ['uom', 'base unit']], ['selling_price', true, ['price', 'sales price', 'rate', 'sale price']], ['purchase_price', true, ['cost', 'cost price', 'buying price']], ['category', false, ['group']], ['barcode', false, ['ean', 'upc']], ['name_ar', false, ['arabic name', 'name in arabic']], ['pack_unit', false, []], ['pack_quantity', false, ['pcs per carton', 'pack size']], ['pack_price', false, ['carton price']], ['track_expiry', false, ['expiry']], ['reorder_level', false, ['min stock']], ['reorder_quantity', false, []], ['hs_code', false, []], ['origin_country', false, ['origin']]],
  customers: [['name', true, ['customer', 'customer name', 'company']], ['code', false, ['customer code']], ['phone', false, ['mobile', 'telephone']], ['whatsapp', false, []], ['email', false, ['e-mail']], ['address', false, []], ['city', false, []], ['cr_number', false, ['cr', 'cr no']], ['tax_number', false, ['vat number', 'trn']], ['credit_limit', false, ['limit']], ['payment_terms_days', false, ['payment terms', 'credit days']], ['name_ar', false, ['arabic name']], ['notes', false, ['remarks']]],
};
const SAMPLE: Record<Entity, string[]> = { items: ['Paper Cup 500ml', 'CUP-500', 'Piece', '1.50', '1.00', 'Cups', '6291234567890', 'كوب ورقي', 'Carton', '24', '33', 'no', '100', '500', '', 'QA'], customers: ['Al Noor Trading', 'C-001', '+974 5555 1234', '+974 5555 1234', 'info@example.com', 'Street 15', 'Doha', '12345', '', '5000', '30', 'النور للتجارة', ''] };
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
async function readFile(file: File): Promise<Cell[][]> {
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
  const columns = COLUMNS[entity];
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
    setMap(Object.fromEntries(columns.map(([k, , others]) => [k, [norm(k), ...others].map((x) => names.indexOf(x)).find((x) => x >= 0) ?? -1])));
    setFile({ name: f.name.slice(0, 200), head: head.map((h) => String(h ?? '')), rows });
  });
  const check = () => run(async () => {
    const rows = file!.rows.map((r) => Object.fromEntries(columns.flatMap(([k]) => { const v = r[map[k] ?? -1]; return v === undefined || v === null ? [] : [[k, v instanceof Date ? v.toISOString().slice(0, 10) : v]]; })));
    setJob(await api<Job>('POST', `/imports/${entity}`, { file_name: file!.name, on_existing: update ? 'update' : 'skip', rows }));
  });
  const template = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([`\ufeff${columns.map(([k]) => k).join(',')}\r\n${SAMPLE[entity].join(',')}\r\n`], { type: 'text/csv' }));
    a.download = `${entity}-template.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const good = (job?.counts.ok ?? 0) + (update ? (job?.counts.existing ?? 0) : 0);
  const missing = columns.filter(([k, need]) => need && (map[k] ?? -1) < 0);
  return (
    <FormPage title={`Import ${entity}`} back={`/${entity}`}>
      <div className="-m-5">
        <Section title="1. Choose your file" description="Excel (.xlsx) or CSV, with the column names in the first row. Nothing is added until you confirm in step 3." action={<Button onClick={template}>Download template</Button>}>
          <input ref={input} type="file" accept=".xlsx,.csv" aria-label="File to import" onChange={(e) => { const f = e.target.files?.[0]; if (f) void choose(f); }} className="block w-full max-w-lg rounded-md border border-dashed border-line p-5 file:me-4 file:h-9 file:rounded-md file:border-0 file:bg-brand file:px-3.5 file:font-medium file:text-white" />
          <div className="mt-3"><ErrorNote error={error} /></div>
        </Section>
        {file && !job && <Section title="2. Match the columns" description={`${file.rows.length} rows in ${file.name}. Columns with a familiar name are already matched.`}>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{columns.map(([k, need]) => <Field key={k} label={words(k)} required={need}>{(p) => <Select {...p} value={map[k] ?? -1} onChange={(e) => setMap({ ...map, [k]: Number(e.target.value) })}><option value={-1}>Not in my file</option>{file.head.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}</Select>}</Field>)}</div>
          <div className="mt-5 space-y-4">{can(`${entity}:edit`) && (entity === 'customers' || can_see_cost) && <Checkbox label={`Update ${entity} that already exist`} hint={`Matched by ${entity === 'items' ? 'SKU' : 'code'}. Their details are replaced by the file. Otherwise they are skipped.`} checked={update} onChange={(e) => setUpdate(e.target.checked)} />}
            {!!missing.length && <p className="text-amber-900">Still to match: {missing.map(([k]) => words(k)).join(', ')}</p>}<Button variant="primary" busy={busy} disabled={!!missing.length} onClick={check}>Check the rows</Button></div>
        </Section>}
        {job && !done && <Section title="3. Check and confirm">
          <p className="text-base"><b>{job.counts.ok ?? 0}</b> new, <b>{job.counts.existing ?? 0}</b> already exist ({update ? 'will be updated' : 'will be skipped'}), <b>{job.counts.error ?? 0}</b> with problems (will be left out).</p>
          {!!job.problems.length && <div className="mt-4 max-h-96 overflow-y-auto border-y border-line"><Table head={['Row', 'Name', 'Problem']}>{job.problems.map((r) => <tr key={r.row_no}><Td>{r.row_no}</Td><Td>{r.source.name}</Td><Td className="text-red-700">{r.errors.join(' · ')}</Td></tr>)}</Table></div>}
          <div className="mt-5 flex gap-2"><Button variant="primary" busy={busy} disabled={!good} onClick={() => run(async () => { setDone(await api('POST', `/imports/${job.id}/confirm`, {})); await past.reload(); })}>Import {good} {entity}</Button><Button onClick={reset}>Choose another file</Button></div>
        </Section>}
        {done && <Section title="Import finished"><p className="text-base">{done.added} added, {done.updated} updated, {done.skipped} skipped.</p><div className="mt-4 flex gap-2"><Link href={`/${entity}`} className={primaryLink}>Open {entity}</Link><Button onClick={reset}>Import another file</Button></div></Section>}
        {!!past.data?.filter((p) => p.entity === entity).length && <Section title="Earlier imports" description="An import can be undone until one of its records is used in a document."><Table head={['Date', 'File', 'Rows', 'Status', '']}>{past.data.filter((p) => p.entity === entity).map((p) => <tr key={p.id}><Td>{date(p.created_at, true)}</Td><Td>{p.file_name}</Td><Td>{p.ok_rows} / {p.total_rows}</Td><Td><Badge>{words(p.status)}</Badge></Td><Td className="text-end">{p.status === 'imported' && can(`${entity}:delete`) && <Button disabled={busy} onClick={() => run(async () => { await api('POST', `/imports/${p.id}/undo`, {}); await past.reload(); })}>Undo</Button>}</Td></tr>)}</Table></Section>}
      </div>
    </FormPage>
  );
}
