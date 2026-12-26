'use client';
import { Plus, Trash2 } from 'lucide-react';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Button, ErrorNote, Field, Input, Loading, Textarea, useAction } from '@/components/ui';
import { api } from '@/lib/api';
import { translate } from '@/lib/i18n';

interface Company { name: string; name_ar: string | null; logo: boolean }
const EMPTY = { name: '', company: '', phone: '', email: '', message: '', website: '' };

/** A page for the company's website, on its own or inside a frame. Whoever fills it in needs no account. */
export default function WebsiteEnquiry() {
  const { key } = useParams<{ key: string }>();
  const [co, setCo] = useState<Company | null>(null);
  const [gone, setGone] = useState(false);
  const [lang, setLang] = useState<'en' | 'ar'>('en');
  const [v, set] = useState(EMPTY);
  const [lines, setLines] = useState([{ description: '', quantity: '' }]);
  const [sent, setSent] = useState(false);
  const { run, busy, error, fields } = useAction();
  useEffect(() => { api<Company>('GET', `/public/enquiry/${key}`).then(setCo, () => setGone(true)); setLang(navigator.language.startsWith('ar') ? 'ar' : 'en'); }, [key]);
  const t = (s: string) => translate(lang, s);
  const name = (lang === 'ar' && co?.name_ar) || co?.name;
  useEffect(() => { const html = document.documentElement; html.lang = lang; html.dir = lang === 'ar' ? 'rtl' : 'ltr'; if (name) document.title = name; }, [lang, name]);
  if (gone) return <main className="grid min-h-dvh place-items-center p-6 text-muted">{t('This page is not in use.')}</main>;
  if (!co) return <Loading />;
  const f = (k: keyof typeof EMPTY, label: string, o: { required?: boolean; type?: string; hint?: string } = {}) => <Field label={t(label)} required={o.required} error={fields[k] && t(fields[k])}>{(p) => <Input {...p} type={o.type} required={o.required} dir={o.type ? 'ltr' : 'auto'} autoComplete={({ name: 'name', company: 'organization', phone: 'tel', email: 'email' } as Record<string, string>)[k]} value={v[k]} onChange={(e) => set({ ...v, [k]: e.target.value })} />}</Field>;
  const change = (i: number, c: Partial<(typeof lines)[0]>) => setLines(lines.map((l, k) => (k === i ? { ...l, ...c } : l)));
  return <main className="min-h-dvh bg-side px-4 py-6"><div className="mx-auto max-w-2xl rounded-lg border border-line bg-white p-5 sm:p-8">
    <header className="mb-6 flex items-center gap-4 border-b border-line pb-5">{co.logo && <img src={`/api/v1/public/enquiry/${key}/logo`} alt="" className="max-h-12 max-w-40 object-contain" />}<h1 className="me-auto text-xl font-semibold">{name}</h1><button type="button" lang={lang === 'ar' ? 'en' : 'ar'} className="text-muted hover:text-ink" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}>{lang === 'ar' ? 'English' : 'العربية'}</button></header>
    {sent ? <div role="status" className="space-y-4 py-6 text-center"><p className="text-lg font-medium">{t('Thank you. We received your request and will contact you soon.')}</p><Button onClick={() => { setSent(false); setLines([{ description: '', quantity: '' }]); set({ ...v, message: '' }); }}>{t('Ask for something else')}</Button></div>
      : <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('POST', `/public/enquiry/${key}`, { ...v, items: lines.filter((l) => l.description.trim()).map((l) => ({ description: l.description, quantity: l.quantity || '1' })) }); setSent(true); }); }}>
        <p className="text-muted">{t('Tell us what you need and we send you a quotation.')}</p>
        <div className="grid gap-4 sm:grid-cols-2">{f('name', 'Your name', { required: true })}{f('company', 'Company')}{f('phone', 'Phone or WhatsApp', { type: 'tel' })}{f('email', 'Email', { type: 'email' })}</div>
        <fieldset className="space-y-2"><legend className="mb-2 font-medium">{t('What do you need?')}</legend>
          {lines.map((l, i) => <div key={i} className="grid grid-cols-[1fr_6rem_auto] gap-2"><Input aria-label={`${t('Item')} ${i + 1}`} placeholder={t('Item, size or brand')} dir="auto" maxLength={300} value={l.description} onChange={(e) => change(i, { description: e.target.value })} /><Input aria-label={`${t('Quantity')} ${i + 1}`} placeholder={t('Quantity')} inputMode="decimal" value={l.quantity} onChange={(e) => change(i, { quantity: e.target.value })} /><Button variant="quiet" aria-label={`${t('Delete')} ${i + 1}`} disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, k) => k !== i))}><Trash2 size={16} /></Button></div>)}
          {lines.length < 50 && <Button onClick={() => setLines([...lines, { description: '', quantity: '' }])}><Plus size={16} />{t('Add line')}</Button>}</fieldset>
        <Field label={t('Message')} error={fields.message && t(fields.message)}>{(p) => <Textarea {...p} rows={4} dir="auto" maxLength={4000} value={v.message} onChange={(e) => set({ ...v, message: e.target.value })} />}</Field>
        <input tabIndex={-1} autoComplete="off" aria-hidden className="absolute -left-[9999px] size-px" value={v.website} onChange={(e) => set({ ...v, website: e.target.value })} />
        <ErrorNote error={error && t(error.message)} /><Button type="submit" variant="primary" busy={busy} className="w-full sm:w-auto">{t('Send the request')}</Button>
      </form>}
  </div></main>;
}
