'use client';
import { useState } from 'react';
import { useMe } from '@/components/me';
import { Button, Checkbox, ErrorNote, Field, Input, Loading, PageHeader, Select, Textarea, useAction, useLoad } from '@/components/ui';
import { Unsaved } from '@/components/unsaved';
import { api } from '@/lib/api';

interface Texts { document_language: 'en' | 'ar'; paper_size: string; quotation_terms: string | null; invoice_terms: string | null; document_footer: string | null; quotation_valid_days: number; quotation_photos: boolean }
const PAPERS = [['A4', '210 × 297'], ['A3', '297 × 420'], ['A5', '148 × 210'], ['B2', '500 × 707'], ['B4', '250 × 353'], ['B5', '176 × 250']] as const;
export default function Templates() {
  const { t } = useMe();
  const { data, error } = useLoad<Texts>('/company/templates');
  return <><PageHeader title={t('Templates')} />{data ? <Unsaved><Form start={data} /></Unsaved> : <Loading error={error} />}</>;
}
function Form({ start }: { start: Texts }) {
  const { t, can, reload } = useMe();
  const [v, setV] = useState(start);
  const [saved, setSaved] = useState(false);
  const { run, busy, error, fields } = useAction();
  const set = (c: Partial<Texts>) => { setV({ ...v, ...c }); setSaved(false); };
  const area = (k: 'quotation_terms' | 'invoice_terms', label: string) => <Field label={label} error={fields[k]}>{(p) => <Textarea {...p} rows={5} maxLength={5000} value={v[k] ?? ''} onChange={(e) => set({ [k]: e.target.value })} />}</Field>;
  return (
    <form className="p-5" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('PATCH', '/company/templates', v); await reload(); setSaved(true); }); }}>
      <fieldset disabled={!can('templates:edit')} className="max-w-3xl space-y-5">
        <p className="text-muted">Printed on your PDFs. Your name, address, CR number and contact details come from Company. Documents you already made keep their own terms.</p>
        <div className="grid gap-4 sm:grid-cols-2"><Field label="Paper size" hint="For every document you download or print. The standard is A4." error={fields.paper_size}>{(p) => <Select {...p} value={v.paper_size} onChange={(e) => set({ paper_size: e.target.value })}>{PAPERS.map(([k, mm]) => <option key={k} value={k}>{k} ({mm} mm)</option>)}</Select>}</Field><Field label="PDF language" hint="A customer can have their own language.">{(p) => <Select {...p} value={v.document_language} onChange={(e) => set({ document_language: e.target.value as 'en' })}><option value="en">English</option><option value="ar">Arabic</option></Select>}</Field><Field label="Quotations are valid for (days)" error={fields.quotation_valid_days}>{(p) => <Input {...p} type="number" min={1} max={365} required value={v.quotation_valid_days} onChange={(e) => set({ quotation_valid_days: e.target.valueAsNumber })} />}</Field></div>
        <Checkbox label="Print photos of the items on quotations" checked={v.quotation_photos} onChange={(e) => set({ quotation_photos: e.target.checked })} />
        {area('quotation_terms', 'Terms on quotations')}{area('invoice_terms', 'Terms on invoices')}
        <Field label="Footer on every page" error={fields.document_footer}>{(p) => <Input {...p} maxLength={160} value={v.document_footer ?? ''} onChange={(e) => set({ document_footer: e.target.value })} />}</Field>
        <ErrorNote error={error} />{can('templates:edit') && <div className="flex items-center gap-3"><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button>{saved && <span role="status" className="text-muted">Saved</span>}</div>}
      </fieldset>
    </form>
  );
}
