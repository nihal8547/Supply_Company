'use client';
import { CheckCircle2, KeyRound, TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { useMe } from '@/components/me';
import { Button, Confirm, ErrorNote, Fact, Field, Input, Loading, PageHeader, Select, Switch, useAction, useLoad } from '@/components/ui';
import { Unsaved } from '@/components/unsaved';
import { api } from '@/lib/api';

interface Setup {
  is_on: boolean; key_from: 'page' | 'server' | null; key_end: string | null; key_unreadable: boolean; ask_model: string | null; agent_model: string | null; models: string[]; standard_model: string;
  speech_url: string | null; speech_key_end: string | null; speech_model: string | null; speech_on_server: boolean; checked_at: string | null; problem: string | null; used: { cost: string; companies: number };
}
const MODEL: Record<string, string> = { 'claude-opus-5-6': 'Claude Opus 5.6 (best answers)', 'claude-sonnet-5-6': 'Claude Sonnet 5.6 (half the cost)' };

/** The one place where the AI of the whole platform is set up. */
export default function Page() {
  const { data, error, reload } = useLoad<Setup>('/platform/ai');
  return <><PageHeader title="AI" />{!data ? <Loading error={error} /> : <><State s={data} reload={reload} /><Unsaved><Form key={`${data.key_end}${data.key_from}${data.speech_url}${data.is_on}`} s={data} reload={reload} /></Unsaved></>}</>;
}
function State({ s, reload }: { s: Setup; reload: () => Promise<void> }) {
  const { date } = useMe();
  const { run, busy, error } = useAction();
  const works = s.is_on && !!s.key_from && !s.problem;
  const text = s.key_unreadable ? 'The stored key cannot be read on this server any more. Enter it again.' : !s.key_from ? 'No key is set yet, so Ask and the agents do not work for any company.' : !s.is_on ? 'The AI is switched off for every company.' : s.problem ? `${s.problem}.` : s.checked_at ? 'The AI is connected. Every company works with it.' : 'A key is set. Test it to be sure that it works.';
  const Icon = works ? CheckCircle2 : TriangleAlert;
  return <div className="space-y-5 border-b border-line p-5">
    <div role="status" className={`flex max-w-3xl flex-wrap items-center gap-3 rounded-md px-4 py-3 ${works ? 'bg-emerald-50 text-emerald-900' : 'bg-amber-50 text-amber-900'}`}><Icon size={18} className="shrink-0" /><p className="min-w-0 flex-1">{text}</p>{s.key_from && <Button busy={busy} onClick={() => run(async () => { await api('POST', '/platform/ai/test', {}); await reload(); })}>{busy ? 'Testing…' : 'Test the connection'}</Button>}</div>
    <ErrorNote error={error} />
    <dl className="flex flex-wrap gap-x-10 gap-y-3"><Fact label="Cost this month">${Number(s.used.cost).toFixed(2)}</Fact><Fact label="Companies that used it">{String(s.used.companies)}</Fact>{s.checked_at && <Fact label="Last test">{date(s.checked_at, true)}</Fact>}<div className="flex items-end gap-4"><Link className="text-brand hover:underline" href="/platform/usage">Use of each company</Link><Link className="text-brand hover:underline" href="/platform/plans">Limits by plan</Link></div></dl>
  </div>;
}
function Form({ s, reload }: { s: Setup; reload: () => Promise<void> }) {
  const { t } = useMe();
  const [v, setV] = useState({ is_on: s.is_on, api_key: '', ask_model: s.ask_model ?? '', agent_model: s.agent_model ?? '', speech_url: s.speech_url ?? '', speech_key: '', speech_model: s.speech_model ?? '' });
  const [saved, setSaved] = useState(false);
  const [drop, setDrop] = useState(false);
  const { run, busy, error, fields } = useAction();
  const set = (c: Partial<typeof v>) => { setV({ ...v, ...c }); setSaved(false); };
  const model = (k: 'ask_model' | 'agent_model', label: string, hint: string) => <Field label={label} hint={hint} error={fields[k]}>{(p) => <Select {...p} value={v[k]} onChange={(e) => set({ [k]: e.target.value })}><option value="">{`Standard (${(MODEL[s.standard_model] ?? s.standard_model).split(' (')[0]})`}</option>{s.models.map((m) => <option key={m} value={m}>{MODEL[m] ?? m}</option>)}</Select>}</Field>;
  return <form className="max-w-3xl space-y-7 p-5" autoComplete="off" onSubmit={(e) => { e.preventDefault(); void run(async () => {
    await api('PUT', '/platform/ai', { is_on: v.is_on, api_key: v.api_key.trim() || null, ask_model: v.ask_model || null, agent_model: v.agent_model || null, speech_url: v.speech_url.trim() || null, speech_key: v.speech_key.trim() || null, speech_model: v.speech_model || null });
    setV({ ...v, api_key: '', speech_key: '' }); setSaved(true); await reload();
  }); }}>
    <label className="flex items-center gap-3 font-medium"><Switch label="AI for every company" checked={v.is_on} onChange={(on) => set({ is_on: on })} />AI for every company</label>
    <section className="space-y-4"><div><h2 className="flex items-center gap-2 font-semibold"><KeyRound size={16} />AI key</h2><p className="mt-1 text-muted">One key for the whole platform: Ask, the agents and the documents of every company work with it. Companies never see it and do not need their own. Make it at platform.claude.com, under API keys.</p></div>
      <Field label="Key" error={fields.api_key} hint={s.key_end ? 'Leave this empty to keep the key that is stored.' : s.key_from === 'server' ? 'The key in the settings file of the server is used now. A key you enter here takes its place.' : undefined}>{(p) => <Input {...p} type="password" autoComplete="new-password" spellCheck={false} dir="ltr" maxLength={500} placeholder={s.key_end ? `••••••••${s.key_end}` : 'sk-ant-…'} value={v.api_key} onChange={(e) => set({ api_key: e.target.value })} />}</Field>
      {s.key_end && <Button variant="danger" onClick={() => setDrop(true)}>Remove the key</Button>}
      <p className="text-xs text-muted">A new key is tested before it is saved. It is stored encrypted, and nobody can read it again, also not here.</p></section>
    <section className="space-y-4"><h2 className="font-semibold">Models</h2><div className="grid gap-4 sm:grid-cols-2">{model('ask_model', 'Ask', 'Answers the questions of people.')}{model('agent_model', 'Agents', 'Read the chats of customers and prepare work.')}</div></section>
    <section className="space-y-4"><div><h2 className="font-semibold">Voice messages (optional)</h2><p className="mt-1 text-muted">A speech server of your own, such as Whisper, writes down the voice messages of customers. Without one, people listen to them, and Ask uses the speech recognition of the browser.</p></div>
      <Field label="Address" error={fields.speech_url} hint={!s.speech_url && s.speech_on_server ? 'The speech server in the settings file of the server is used now.' : undefined}>{(p) => <Input {...p} type="url" dir="ltr" placeholder="https://speech.example.com" value={v.speech_url} onChange={(e) => set({ speech_url: e.target.value })} />}</Field>
      {v.speech_url && <div className="grid gap-4 sm:grid-cols-2"><Field label="Key" error={fields.speech_key} hint="Only if the server asks for one.">{(p) => <Input {...p} type="password" autoComplete="new-password" dir="ltr" placeholder={s.speech_key_end ? `••••••••${s.speech_key_end}` : ''} value={v.speech_key} onChange={(e) => set({ speech_key: e.target.value })} />}</Field><Field label="Model" error={fields.speech_model}>{(p) => <Input {...p} dir="ltr" placeholder="whisper-1" maxLength={100} value={v.speech_model} onChange={(e) => set({ speech_model: e.target.value })} />}</Field></div>}</section>
    <ErrorNote error={error} /><div className="flex items-center gap-3"><Button type="submit" variant="primary" busy={busy}>{busy && v.api_key ? 'Testing the key…' : t('Save')}</Button>{saved && <span role="status" className="text-muted">{t('Saved')}</span>}</div>
    {drop && <Confirm t={t} danger title="Remove the key?" action="Remove" onClose={() => setDrop(false)} onConfirm={async () => { await api('DELETE', '/platform/ai/key'); await reload(); }}>Ask and the agents stop for every company, unless the settings file of the server has a key too.</Confirm>}
  </form>;
}
