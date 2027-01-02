'use client';
import { useState } from 'react';
import { useMe } from '@/components/me';
import { Badge, Button, Checkbox, Confirm, Dialog, ErrorNote, Field, Input, Loading, PageHeader, Section, Select, Table, Td, Textarea, useAction, useLoad } from '@/components/ui';
import { CompanyWhatsApp } from '@/components/messaging/own-number';
import { smallLogo } from '@/components/sales/deliveries';
import { Unsaved } from '@/components/unsaved';
import { api } from '@/lib/api';

type Details = Record<'name' | 'name_ar' | 'cr_number' | 'tax_number' | 'email' | 'phone' | 'address' | 'logo_url', string | null>;
interface Prefs { currency: string; timezone: string; fiscal_year_start_month: number; document_language: 'en' | 'ar'; van_offline_credit_limit: string; location_interval_seconds: number; location_retention_days: number }
interface Branch { id: string; name: string; code: string; address: string | null; phone: string | null; is_default: boolean }
interface Sequence { id: string; document_type: string; prefix: string; next_number: number; padding: number }
interface Data { company: Details; settings: Prefs; branches: Branch[]; sequences: Sequence[]; currencies: { code: string; name: string }[]; currency_locked: boolean; support: { reason: string; expires_at: string } | null }
const label = (s: string) => s.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase());
const MONTHS = Array.from({ length: 12 }, (_, i) => new Date(2000, i).toLocaleString('en', { month: 'long' }));
const ZONES = ['Asia/Qatar', 'Asia/Riyadh', 'Asia/Dubai', 'Asia/Kuwait', 'Asia/Bahrain', 'Asia/Muscat', 'Asia/Kolkata'];

export default function Company() {
  const { t } = useMe();
  const { data, error, reload } = useLoad<Data>('/company');
  if (!data) return <><PageHeader title={t('Company')} /><Loading error={error} /></>;
  return <Unsaved><PageHeader title={t('Company')} /><DetailsForm data={data} /><CompanyWhatsApp /><Currency data={data} reload={reload} /><Preferences data={data} /><VanSettings data={data} /><Branches data={data} reload={reload} /><Taxes /><Numbering data={data} reload={reload} /><WaysIn /><Support data={data} reload={reload} /></Unsaved>;
}

function DetailsForm({ data }: { data: Data }) {
  const { t, can, reload } = useMe();
  const [v, set] = useState(data.company);
  const { run, busy, error, fields } = useAction();
  const f = (k: keyof Details, name: string, required = false) => <Field label={name} required={required} error={fields[k]}>{(p) => <Input {...p} required={required} dir={k === 'name_ar' ? 'rtl' : undefined} value={v[k] ?? ''} onChange={(e) => set({ ...v, [k]: e.target.value })} />}</Field>;
  return (
    <Section title={t('Company details')} description="Printed on quotations, invoices and other documents.">
      <form className="max-w-3xl" onSubmit={(e) => { e.preventDefault(); void run(async () => {
        const { name, name_ar, cr_number, tax_number, email, phone, address } = v;
        await api('PATCH', '/company', { name, name_ar, cr_number, tax_number, email, phone, address }); await reload();
      }); }}>
        <fieldset disabled={!can('company:edit')} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">{f('name', t('Name'), true)}{f('name_ar', 'Name in Arabic')}{f('cr_number', 'CR number')}{f('tax_number', 'Tax number')}{f('email', t('Email'))}{f('phone', t('Phone'))}</div>
          <Field label="Address" error={fields.address}>{(p) => <Textarea {...p} value={v.address ?? ''} onChange={(e) => set({ ...v, address: e.target.value })} />}</Field>
          <ErrorNote error={error} />{can('company:edit') && <Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button>}
        </fieldset>
      </form>
      <Logo now={data.company.logo_url} />
    </Section>
  );
}

function Logo({ now }: { now: string | null }) {
  const { t, can, reload } = useMe();
  const [url, setUrl] = useState(now);
  const { run, busy, error } = useAction();
  const save = (file?: File) => run(async () => { setUrl((await api<{ logo_url: string | null }>(file ? 'PUT' : 'DELETE', '/company/logo', file && { logo: await smallLogo(file) })).logo_url); await reload(); });
  return (
    <div className="mt-6 max-w-3xl border-t border-line pt-5">
      <p className="font-medium">Logo</p>
      <div className="mt-2 flex flex-wrap items-center gap-4">
        {url ? <img src={url} alt="Company logo" className="max-h-14 max-w-56 object-contain" /> : <p className="text-muted">No logo yet. It is printed at the top of every document.</p>}
        {can('company:edit') && <label className="inline-flex cursor-pointer items-center rounded border border-line px-3 py-1.5 font-medium hover:bg-side has-focus-visible:outline-2">{url ? 'Change logo' : 'Choose a logo'}<input type="file" accept="image/png,image/jpeg" className="sr-only" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void save(f); }} /></label>}
        {url && can('company:edit') && <Button variant="quiet" busy={busy} onClick={() => void save()}>{t('Delete')}</Button>}
      </div>
      <div className="mt-3"><ErrorNote error={error} /></div>
    </div>
  );
}

function Currency({ data, reload }: { data: Data; reload: () => Promise<void> }) {
  const me = useMe();
  const [open, setOpen] = useState(false);
  const [v, set] = useState({ currency: data.settings.currency, rate: '' });
  const { run, busy, error, fields } = useAction();
  return (
    <Section title={me.t('Currency')} description="Used on every page and document, for everyone in this company." action={me.user.is_owner && <Button onClick={() => setOpen(true)}>Change currency</Button>}>
      <p className="text-base font-medium">{data.settings.currency} · {data.currencies.find((c) => c.code === data.settings.currency)?.name}</p>
      {!me.user.is_owner && <p className="mt-1 text-muted">Only the owner can change it.</p>}
      {open && <Dialog title="Change currency" onClose={() => setOpen(false)}>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('POST', '/company/currency', { currency: v.currency, ...(v.rate && { rate: v.rate }) }); await reload(); await me.reload(); setOpen(false); }); }}>
          <Field label="New currency">{(p) => <Select {...p} value={v.currency} onChange={(e) => set({ ...v, currency: e.target.value })}>{data.currencies.map((c) => <option key={c.code} value={c.code}>{c.code} · {c.name}</option>)}</Select>}</Field>
          <Field label={`1 ${data.settings.currency} = how many ${v.currency}?`} required={data.currency_locked} error={fields.rate} hint={data.currency_locked ? `From today the accounts, prices, limits and open balances are all in ${v.currency}, converted at this rate. PDFs of documents you already gave out keep their old amounts.` : 'Prices, price lists and credit limits are converted at this rate. Leave empty to keep the numbers as they are.'}>{(p) => <Input {...p} inputMode="decimal" required={data.currency_locked} value={v.rate} onChange={(e) => set({ ...v, rate: e.target.value })} />}</Field>
          {data.currency_locked && <p className="rounded bg-amber-50 px-3 py-2 text-amber-900">Do this when nobody else is working. It cannot be undone, only changed again.</p>}
          <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={() => setOpen(false)}>{me.t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy} disabled={v.currency === data.settings.currency}>Change currency</Button></div>
        </form>
      </Dialog>}
    </Section>
  );
}

/** Where customers can write to, besides WhatsApp. */
function WaysIn() {
  const { t, can } = useMe();
  const { data, reload } = useLoad<{ mail: string | null; form: string | null }>('/company/ways-in');
  const { run, busy, error } = useAction();
  const [ask, setAsk] = useState<'new' | 'off' | null>(null);
  if (!data) return null;
  const save = async (on: boolean) => { await api('POST', '/company/ways-in/form', { on }); await reload(); };
  const frame = `<iframe src="${data.form}" style="width:100%;height:900px;border:0" title="Enquiry"></iframe>`;
  return (
    <Section title={t('Emails and website')} description={t('Emails and requests from your website come straight into the Inbox and Enquiries.')}>
      <div className="max-w-3xl space-y-6">
        <div><p className="font-medium">{t('Emails')}</p>{data.mail ? <><p className="mt-1 text-muted">{t('Answers to emails you send from here come into the Inbox. To get all emails there, let your own mailbox forward them to this address.')}</p><Copy text={data.mail} /></> : <p className="mt-1 text-muted">{t('Not set up on this server yet. Answers to your emails go to the email address of the company.')}</p>}</div>
        <div><p className="font-medium">{t('Enquiry page')}</p><p className="mt-1 text-muted">{t('Put this link behind a button on your website, or place the page inside it. What people ask becomes an enquiry.')}</p>
          {data.form && <><Copy text={data.form} link /><p className="mt-3 text-muted">{t('To show it inside your website:')}</p><Copy text={frame} /></>}
          {can('company:edit') && <div className="mt-3 flex gap-2">{data.form ? <><Button onClick={() => setAsk('new')}>{t('Make a new link')}</Button><Button onClick={() => setAsk('off')}>{t('Switch off')}</Button></> : <Button variant="primary" busy={busy} onClick={() => void run(() => save(true))}>{t('Make the enquiry page')}</Button>}</div>}</div>
        <ErrorNote error={error} />
      </div>
      {ask && <Confirm t={t} danger title={t(ask === 'new' ? 'Make a new link?' : 'Switch off the enquiry page?')} action={t(ask === 'new' ? 'Make a new link' : 'Switch off')} onClose={() => setAsk(null)} onConfirm={async () => { await save(ask === 'new'); setAsk(null); }}>{t('The link on your website stops working.')}</Confirm>}
    </Section>
  );
}
function Copy({ text, link }: { text: string; link?: boolean }) {
  const { t } = useMe();
  const [done, setDone] = useState(false);
  return <div className="mt-2 flex items-start gap-2"><code dir="ltr" className="min-w-0 flex-1 rounded border border-line bg-side px-3 py-2 text-[13px] break-all">{link ? <a href={text} target="_blank" rel="noopener" className="text-brand hover:underline">{text}</a> : text}</code><Button onClick={() => { void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 2000); }); }}>{t(done ? 'Copied' : 'Copy')}</Button></div>;
}

function Preferences({ data }: { data: Data }) {
  const { t, can, reload } = useMe();
  const [v, set] = useState(data.settings);
  const { run, busy, error } = useAction();
  return (
    <Section title={t('Preferences')}>
      <form className="max-w-3xl" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('PATCH', '/company/settings', { timezone: v.timezone, fiscal_year_start_month: v.fiscal_year_start_month, document_language: v.document_language }); await reload(); }); }}>
        <fieldset disabled={!can('company:edit')} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Document language">{(p) => <Select {...p} value={v.document_language} onChange={(e) => set({ ...v, document_language: e.target.value as 'en' })}><option value="en">English</option><option value="ar">Arabic</option></Select>}</Field>
            <Field label="Time zone">{(p) => <Select {...p} value={v.timezone} onChange={(e) => set({ ...v, timezone: e.target.value })}>{[...new Set([v.timezone, ...ZONES])].map((z) => <option key={z}>{z}</option>)}</Select>}</Field>
            <Field label="Financial year starts">{(p) => <Select {...p} value={v.fiscal_year_start_month} onChange={(e) => set({ ...v, fiscal_year_start_month: Number(e.target.value) })}>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</Select>}</Field>
          </div>
          <ErrorNote error={error} />{can('company:edit') && <Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button>}
        </fieldset>
      </form>
    </Section>
  );
}

function VanSettings({ data }: { data: Data }) {
  const { t, can, pages } = useMe();
  const has = (k: string) => pages.some((p) => p.key === k);
  const [v, set] = useState({ credit: String(Number(data.settings.van_offline_credit_limit)), seconds: String(data.settings.location_interval_seconds), days: String(data.settings.location_retention_days) });
  const { run, busy, error, fields } = useAction();
  const [saved, setSaved] = useState(false);
  if (!has('van_sales') && !has('trips')) return null;
  const f = (k: keyof typeof v, name: string, label: string, hint: string) => <Field label={label} hint={hint} error={fields[name]}>{(p) => <Input {...p} required inputMode="decimal" value={v[k]} onChange={(e) => { setSaved(false); set({ ...v, [k]: e.target.value }); }} />}</Field>;
  return (
    <Section title="Vans and drivers">
      <form className="max-w-3xl" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('PATCH', '/company/settings', { ...(has('van_sales') && { van_offline_credit_limit: v.credit }), ...(has('trips') && { location_interval_seconds: Number(v.seconds), location_retention_days: Number(v.days) }) }); setSaved(true); }); }}>
        <fieldset disabled={!can('company:edit')} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">{has('van_sales') && f('credit', 'van_offline_credit_limit', `Credit without a connection (${data.settings.currency})`, 'The most a customer can leave unpaid while the salesperson’s phone is offline. 0 means cash only.')}{has('trips') && f('seconds', 'location_interval_seconds', 'Location every (seconds)', 'More often is more exact, and uses more battery.')}{has('trips') && f('days', 'location_retention_days', 'Keep locations for (days)', 'Older ones are deleted. Drivers see this before they agree.')}</div>
          <ErrorNote error={error} />{saved && <p role="status" className="text-emerald-800">Saved</p>}{can('company:edit') && <Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button>}
        </fieldset>
      </form>
    </Section>
  );
}

function Branches({ data, reload }: { data: Data; reload: () => Promise<void> }) {
  const { t, can } = useMe();
  const [edit, setEdit] = useState<Partial<Branch> | null>(null);
  const [remove, setRemove] = useState<Branch | null>(null);
  const { run, busy, error, fields } = useAction();
  const write = can('company:edit');
  const f = (k: 'name' | 'code' | 'address' | 'phone', name: string, required = false) => <Field label={name} required={required} error={fields[k]}>{(p) => <Input {...p} required={required} value={edit?.[k] ?? ''} onChange={(e) => setEdit({ ...edit, [k]: e.target.value })} />}</Field>;
  return (
    <Section title={t('Branches')} action={write && <Button onClick={() => setEdit({})}>New branch</Button>}>
      <div className="-mx-5"><Table head={[t('Name'), 'Code', t('Phone'), '']}>{data.branches.map((b) => <tr key={b.id}><Td>{b.name} {b.is_default && <Badge tone="green">Default</Badge>}</Td><Td>{b.code}</Td><Td>{b.phone ?? '–'}</Td><Td className="text-end">{write && <><Button variant="quiet" onClick={() => setEdit(b)}>{t('Edit')}</Button>{!b.is_default && <Button variant="quiet" onClick={() => setRemove(b)}>{t('Delete')}</Button>}</>}</Td></tr>)}</Table></div>
      {edit && <Dialog title={edit.id ? 'Edit branch' : 'New branch'} onClose={() => setEdit(null)}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { const body = { name: edit.name, code: edit.code, address: edit.address, phone: edit.phone, is_default: !!edit.is_default }; await (edit.id ? api('PATCH', `/company/branches/${edit.id}`, body) : api('POST', '/company/branches', body)); await reload(); setEdit(null); }); }}>
        {f('name', t('Name'), true)}{f('code', 'Code', true)}{f('phone', t('Phone'))}{f('address', 'Address')}<Checkbox label="Default branch" checked={!!edit.is_default} onChange={(e) => setEdit({ ...edit, is_default: e.target.checked })} />
        <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={() => setEdit(null)}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>}
      {remove && <Confirm t={t} danger title={`Delete ${remove.name}?`} action={t('Delete')} onClose={() => setRemove(null)} onConfirm={async () => { await api('DELETE', `/company/branches/${remove.id}`); await reload(); }}>Old documents keep this branch’s name.</Confirm>}
    </Section>
  );
}

interface Tax { id: string; name: string; percent: string; is_default: boolean; is_active: boolean }
function Taxes() {
  const { t, can } = useMe();
  const { data, error: failed, reload } = useLoad<Tax[]>('/company/tax-rates');
  const [edit, setEdit] = useState<Partial<Tax> | null>(null);
  const { run, busy, error, fields } = useAction();
  const write = can('company:edit');
  return (
    <Section title="Taxes" description="Chosen on each line of a quotation or invoice. Documents that were made keep the percentage they had." action={write && <Button onClick={() => setEdit({ is_active: true })}>New tax</Button>}>
      {!data ? <Loading error={failed} /> : <div className="-mx-5"><Table head={[t('Name'), 'Percent', '']}>{data.map((x) => <tr key={x.id}><Td>{x.name} {x.is_default && <Badge tone="green">Default</Badge>}{!x.is_active && <Badge>Inactive</Badge>}</Td><Td className="tabular-nums">{Number(x.percent)}%</Td><Td className="text-end">{write && <Button variant="quiet" onClick={() => setEdit({ ...x, percent: String(Number(x.percent)) })}>{t('Edit')}</Button>}</Td></tr>)}</Table></div>}
      {edit && <Dialog title={edit.id ? `Edit ${edit.name}` : 'New tax'} onClose={() => setEdit(null)}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api(edit.id ? 'PATCH' : 'POST', edit.id ? `/company/tax-rates/${edit.id}` : '/company/tax-rates', { name: edit.name ?? '', percent: edit.percent ?? '', is_default: !!edit.is_default, is_active: edit.is_active !== false }); await reload(); setEdit(null); }); }}>
        <Field label={t('Name')} required error={fields.name}>{(p) => <Input {...p} autoFocus required maxLength={60} value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />}</Field>
        <Field label="Percent" required error={fields.percent}>{(p) => <Input {...p} required inputMode="decimal" value={edit.percent ?? ''} onChange={(e) => setEdit({ ...edit, percent: e.target.value })} />}</Field>
        <Checkbox label="Default for new items and lines" checked={!!edit.is_default} onChange={(e) => setEdit({ ...edit, is_default: e.target.checked })} />{edit.id && <Checkbox label="Active" checked={edit.is_active !== false} onChange={(e) => setEdit({ ...edit, is_active: e.target.checked })} />}
        <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={() => setEdit(null)}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>}
    </Section>
  );
}

function Numbering({ data, reload }: { data: Data; reload: () => Promise<void> }) {
  const { t, can } = useMe();
  const [edit, setEdit] = useState<Sequence | null>(null);
  const { run, busy, error, fields } = useAction();
  const show = (s: Sequence) => `${s.prefix}${String(s.next_number).padStart(s.padding, '0')}`;
  return (
    <Section title={t('Numbering')} description="The next number each new document gets.">
      <div className="-mx-5"><Table head={['Document', 'Next number', '']}>{data.sequences.map((s) => <tr key={s.id}><Td>{label(s.document_type)}</Td><Td className="tabular-nums"><bdi>{show(s)}</bdi></Td><Td className="text-end">{can('company:edit') && <Button variant="quiet" onClick={() => setEdit(s)}>{t('Edit')}</Button>}</Td></tr>)}</Table></div>
      {edit && <Dialog title={`${label(edit.document_type)} numbers`} onClose={() => setEdit(null)}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('PATCH', `/company/sequences/${edit.id}`, { prefix: edit.prefix, next_number: edit.next_number, padding: edit.padding }); await reload(); setEdit(null); }); }}>
        <Field label="Prefix" error={fields.prefix}>{(p) => <Input {...p} value={edit.prefix} onChange={(e) => setEdit({ ...edit, prefix: e.target.value })} />}</Field>
        <Field label="Next number" error={fields.next_number}>{(p) => <Input {...p} type="number" min={1} value={edit.next_number} onChange={(e) => setEdit({ ...edit, next_number: Number(e.target.value) })} />}</Field>
        <Field label="Digits" error={fields.padding} hint={`Preview: ${show(edit)}`}>{(p) => <Input {...p} type="number" min={1} max={10} value={edit.padding} onChange={(e) => setEdit({ ...edit, padding: Number(e.target.value) })} />}</Field>
        <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={() => setEdit(null)}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>}
    </Section>
  );
}

function Support({ data, reload }: { data: Data; reload: () => Promise<void> }) {
  const { t, user, date } = useMe();
  const [v, set] = useState({ reason: '', hours: 4 });
  const { run, busy, error, fields } = useAction();
  if (!user.is_owner) return null;
  return (
    <Section title={t('Support access')} description="Platform support cannot open your data unless you allow it here. They can only look, and every visit is in your audit log.">
      {data.support ? <div className="flex flex-wrap items-center gap-3"><p>Allowed until {date(data.support.expires_at, true)}: {data.support.reason}</p><Button busy={busy} onClick={() => run(async () => { await api('DELETE', '/company/support-access'); await reload(); })}>End now</Button></div>
        : <form className="flex max-w-2xl flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api('POST', '/company/support-access', v); set({ reason: '', hours: 4 }); await reload(); }); }}>
          <div className="min-w-60 flex-1"><Field label="Reason" error={fields.reason}>{(p) => <Input {...p} required value={v.reason} onChange={(e) => set({ ...v, reason: e.target.value })} />}</Field></div>
          <Field label="For">{(p) => <Select {...p} value={v.hours} onChange={(e) => set({ ...v, hours: Number(e.target.value) })}>{[1, 4, 24, 72].map((h) => <option key={h} value={h}>{h} hours</option>)}</Select>}</Field><Button type="submit" busy={busy}>Allow access</Button></form>}
      <div className="mt-3"><ErrorNote error={error} /></div>
    </Section>
  );
}
