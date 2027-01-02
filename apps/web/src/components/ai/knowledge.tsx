'use client';
import { FileText, Pencil, Upload as UploadIcon, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { api } from '@/lib/api';
import { shrink, type Upload } from '@/lib/files';
import type { Named } from '@/lib/types';
import { useMe } from '../me';
import { FormPage, Records } from '../records';
import { Button, Checkbox, Confirm, ErrorNote, Fact, Field, FormFoot, Input, linkButton, Loading, Menu, RecordHeader, Select, Status, Tabs, Textarea, useAction, useEvery, useLoad } from '../ui';

interface Row { id: string; title: string; kind: 'note' | 'file'; audience: 'staff' | 'roles' | 'customers'; role_ids: string[]; is_active: boolean; status: 'reading' | 'ready' | 'failed'; problem: string | null; file_name: string | null; size_bytes: number; characters: number; added_by: string | null; updated_at: string }
interface Full extends Row { parts: { page: number | null; body: string }[]; cut: boolean; roles: string[] }
const AUDIENCE: [Row['audience'], string][] = [['staff', 'All staff'], ['roles', 'Chosen roles'], ['customers', 'Staff and customers']];
const forWhom = (r: Row) => AUDIENCE.find(([k]) => k === r.audience)![1];
const State = ({ r }: { r: Row }) => (r.status === 'reading' ? <Status value="queued">Being read</Status> : r.status === 'failed' ? <Status value="failed">Not read</Status> : <Status value={r.is_active ? 'active' : 'inactive'}>{r.is_active ? 'In use' : 'Not in use'}</Status>);
const WORD = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
/** Browsers name text files differently, so the ending decides. */
const TYPES: Record<string, string> = { pdf: 'application/pdf', docx: WORD, txt: 'text/plain', md: 'text/plain', csv: 'text/csv', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

export function KnowledgePage() {
  const { date } = useMe();
  return <Records<Row> module="knowledge" path="/knowledge" title="Documents" one="document" name={(r) => r.title} exportable={false}
    bulk={[{ label: 'Delete', need: 'knowledge:delete', danger: true, fits: () => true, run: (r) => api('DELETE', `/knowledge/${r.id}`) }]}
    columns={[{ head: 'Title', sort: 'title', cell: (r) => <span dir="auto">{r.title}</span> }, { head: 'Type', sort: 'kind', cell: (r) => (r.kind === 'note' ? 'Note' : <span className="block max-w-60 truncate" translate="no">{r.file_name}</span>) }, { head: 'Who may know it', sort: 'audience', cell: forWhom }, { head: 'Added by', cell: (r) => r.added_by }, { head: 'Changed', sort: 'updated_at', cell: (r) => date(r.updated_at) }, { head: 'Status', cell: (r) => <State r={r} /> }]}
    line={(r) => ({ title: <span dir="auto">{r.title}</span>, sub: forWhom(r), subEnd: <State r={r} /> })}
    filter={{ name: 'audience', whole: true, options: [['staff', 'For all staff'], ['roles', 'For chosen roles'], ['customers', 'For staff and customers']] }}
    filters={[{ name: 'kind', label: 'Type', options: [['file', 'File'], ['note', 'Note']] }, { name: 'active', label: 'In use', options: [['true', 'Yes'], ['false', 'No']] }, { name: 'status', label: 'Status', options: [['ready', 'Ready'], ['reading', 'Being read'], ['failed', 'Not read']] }]}
    top={<p className="border-b border-line px-5 pb-4 text-muted">What you add here, the AI of your company knows: Ask answers from it, and the agents use what is meant for customers. No other company can see it or get answers from it.</p>}
    detail={(id, changed) => <Detail id={id} changed={changed} />} form={(id) => <Edit key={id} id={id} />}
    empty="Add your price terms, delivery and return rules, product sheets, warranty papers or how things are done. Then ask about them in Ask." />;
}

function Detail({ id, changed }: { id: string; changed: () => void }) {
  const { t, can, date } = useMe();
  const router = useRouter();
  const url = `/knowledge/${id}`;
  const { data: d, error, reload } = useLoad<Full>(url);
  const { run, busy, error: failed } = useAction();
  const [ask, setAsk] = useState(false);
  useEvery(4000, async () => { if (d?.status === 'reading') { await reload(); changed(); } });
  if (!d) return <Loading error={error} />;
  const edit = can('knowledge:edit');
  const act = (fn: () => Promise<unknown>) => run(async () => { await fn(); await reload(); changed(); });
  return <>
    <RecordHeader title={<span dir="auto">{d.title}</span>} sub={d.file_name ?? 'Note'} onClose={() => router.push('/knowledge')}>
      {edit && <Link href={`${url}/edit`} className={linkButton}><Pencil size={14} />{t('Edit')}</Link>}
      {d.file_name && <a href={`/api/v1${url}/file`} target="_blank" rel="noreferrer" className={linkButton}><FileText size={14} />Open the file</a>}
      {(edit || can('knowledge:delete')) && <Menu label="More">{edit && <button disabled={busy} onClick={() => act(() => api('PATCH', url, { is_active: !d.is_active }))}>{d.is_active ? 'Stop using it' : 'Use it again'}</button>}{can('knowledge:delete') && <button className="text-red-700" onClick={() => setAsk(true)}>{t('Delete')}</button>}</Menu>}
    </RecordHeader>
    {failed && <div className="px-5 pt-5"><ErrorNote error={failed} /></div>}
    {d.status === 'reading' && <p role="status" className="mx-5 mt-5 rounded-md bg-brand-soft px-4 py-3">The AI is reading this picture. It takes a minute or two, and you can go on with other work.</p>}
    {d.status === 'failed' && <div className="mx-5 mt-5 flex flex-wrap items-center gap-3 rounded-md bg-amber-50 px-4 py-3 text-amber-900"><p className="me-auto">{d.problem}</p>{can('knowledge:create') && <Button busy={busy} onClick={() => act(() => api('POST', `${url}/read`, {}))}>Read it again</Button>}</div>}
    <dl className="grid grid-cols-2 gap-x-8 gap-y-5 px-5 py-6 lg:grid-cols-3"><Fact label={t('Status')}><State r={d} /></Fact><Fact label="Who may know it">{d.audience === 'roles' ? <span dir="auto">{d.roles.join(', ')}</span> : forWhom(d)}</Fact><Fact label="Added by">{d.added_by}</Fact><Fact label="Changed">{date(d.updated_at, true)}</Fact></dl>
    {!!d.parts.length && <section className="border-t border-line px-5 py-5 pb-24"><h2 className="font-semibold">What the AI reads</h2><div className="mt-3 max-w-3xl space-y-4">{d.parts.map((p, i) => <div key={i}>{p.page && p.page !== d.parts[i - 1]?.page && <p className="mb-1 text-xs text-muted">Page {p.page}</p>}<p dir="auto" className="break-words whitespace-pre-line">{p.body}</p></div>)}{d.cut && <p className="text-muted">There is more. Open the file to see all of it.</p>}</div></section>}
    {ask && <Confirm t={t} danger title={`${t('Delete')} ${d.title}?`} action={t('Delete')} onClose={() => setAsk(false)} onConfirm={async () => { await api('DELETE', url); changed(); router.push('/knowledge'); }}>The AI forgets it at once. This cannot be undone.</Confirm>}
  </>;
}

function Edit({ id }: { id: string | null }) {
  const { data, error } = useLoad<Full>(id ? `/knowledge/${id}` : null);
  const { data: options, error: failed } = useLoad<{ roles: Named[] }>('/knowledge/options');
  return (id && !data) || !options ? <Loading error={error ?? failed} /> : <Form d={data} roles={options.roles} />;
}
function Form({ d, roles }: { d: Full | null; roles: Named[] }) {
  const { t } = useMe();
  const router = useRouter();
  const [v, setV] = useState({ title: d?.title ?? '', text: d?.kind === 'note' ? d.parts.map((p) => p.body).join('\n\n') : '', audience: d?.audience ?? 'staff', role_ids: d?.role_ids ?? [] });
  const [how, setHow] = useState<'file' | 'note'>(d?.kind ?? 'file');
  const [file, setFile] = useState<Upload | null>(null);
  const [problem, setProblem] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const { run, busy, error, fields } = useAction();
  const choose = async (f: File | undefined) => {
    setProblem('');
    const mime = f && TYPES[f.name.split('.').pop()!.toLowerCase()];
    if (!f) return;
    if (!mime) return setProblem('Use a PDF, Word (.docx), text or CSV file, or a photo. Save an Excel sheet as CSV or PDF first.');
    try {
      const u = { ...(await shrink(f)) };
      if (!mime.startsWith('image/')) u.mime = mime;
      if (u.data.length > 6_600_000) return setProblem(`${f.name} is larger than 5 MB.`);
      setFile(u); setV((x) => ({ ...x, title: x.title || f.name.replace(/\.[^.]+$/, '').replaceAll('_', ' ') }));
    } catch { setProblem(`${f.name} could not be read.`); }
  };
  const long = !!d && d.cut;
  return <FormPage title={d ? `Edit ${d.title}` : 'New document'} back={d ? `/knowledge/${d.id}` : '/knowledge'}>
    <form className="space-y-7" onSubmit={(e) => { e.preventDefault(); void run(async () => {
      const own = { title: v.title, audience: v.audience, role_ids: v.audience === 'roles' ? v.role_ids : [] };
      const r = d ? (await api('PATCH', `/knowledge/${d.id}`, { ...own, ...(d.kind === 'note' && !long && { text: v.text }) }), d) : await api<{ id: string }>('POST', '/knowledge', { ...own, ...(how === 'file' ? { file: file ?? undefined } : { text: v.text }) });
      router.push(`/knowledge/${r.id}`);
    }); }}>
      <div className="max-w-3xl space-y-5">
        {!d && <Tabs value={how} onChange={setHow} tabs={[['file', 'Upload a file'], ['note', 'Write a note']]} />}
        {!d && how === 'file' && <Field label="File" required error={problem || fields.file || fields['file.data'] || fields.text} hint="PDF, Word, text, CSV or a photo, up to 5 MB. The AI reads scans and photos too.">{(p) => <div className="flex flex-wrap items-center gap-2"><input ref={picker} type="file" className="sr-only" tabIndex={-1} aria-label="File" accept=".pdf,.docx,.txt,.md,.csv,.png,.jpg,.jpeg,.webp" onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ''; }} /><Button {...p} onClick={() => picker.current?.click()}><UploadIcon size={15} />{file ? 'Choose another file' : 'Choose a file'}</Button>{file && <span className="flex min-w-0 items-center gap-1.5"><FileText size={15} className="shrink-0 text-muted" /><span translate="no" className="truncate">{file.name}</span><Button variant="quiet" aria-label="Remove" onClick={() => setFile(null)}><X size={15} /></Button></span>}</div>}</Field>}
        <Field label="Title" required error={fields.title}>{(p) => <Input {...p} required maxLength={200} dir="auto" placeholder="Return policy" value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} />}</Field>
        {(d ? d.kind === 'note' && !long : how === 'note') && <Field label="Text" required error={fields.text} hint="Write it as you would explain it to a new colleague. Any language.">{(p) => <Textarea {...p} required rows={12} dir="auto" maxLength={200000} value={v.text} onChange={(e) => setV({ ...v, text: e.target.value })} />}</Field>}
        <Field label="Who may know it" error={fields.audience} hint={v.audience === 'customers' ? 'The AI may use it in answers to customers on WhatsApp and email. Do not put costs or internal matters in it.' : v.audience === 'roles' ? 'Ask uses it only for people with these roles, and for those who manage the documents.' : 'Ask uses it for everyone who works here. Customers never hear of it.'}>{(p) => <Select {...p} value={v.audience} onChange={(e) => setV({ ...v, audience: e.target.value as Row['audience'] })}>{AUDIENCE.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>}</Field>
        {v.audience === 'roles' && <Field label="Roles" required error={fields.role_ids}>{() => <div className="grid gap-2 sm:grid-cols-2">{roles.map((r) => <Checkbox key={r.id} label={r.name} checked={v.role_ids.includes(r.id)} onChange={(e) => setV({ ...v, role_ids: e.target.checked ? [...v.role_ids, r.id] : v.role_ids.filter((x) => x !== r.id) })} />)}</div>}</Field>}
      </div>
      <ErrorNote error={error} /><FormFoot><Button type="submit" variant="primary" busy={busy} disabled={!d && how === 'file' && !file}>{busy && !d ? 'Reading…' : t('Save')}</Button><Button onClick={() => router.back()}>{t('Cancel')}</Button></FormFoot>
    </form>
  </FormPage>;
}
