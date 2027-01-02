'use client';
import { CheckCircle2, KeyRound, ShieldCheck, TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { useMe } from '@/components/me';
import { Button, Confirm, ErrorNote, Fact, Field, Input, Loading, PageHeader, Select, Switch, Table, Td, useAction, useLoad } from '@/components/ui';
import { Unsaved } from '@/components/unsaved';
import { api } from '@/lib/api';

type Provider = 'anthropic' | 'gemini';
interface Key { from: 'page' | 'server' | null; end: string | null; unreadable: boolean }
interface Setup {
  is_on: boolean; provider: Provider; keys: Record<Provider, Key>; key_from: 'page' | 'server' | null; key_end: string | null; key_unreadable: boolean; ask_model: string | null; agent_model: string | null; models: Record<Provider, string[]>; standard_models: Record<Provider, string>;
  speech_url: string | null; speech_key_end: string | null; speech_model: string | null; speech_on_server: boolean; checked_at: string | null; problem: string | null; paused_until: string | null; over: 'day' | 'month' | null;
  limits: { day: number; month: number; company: number; person: number; chat: number }; used: { cost: number; today: number; calls: number; stopped: number; companies: number }; most: { id: string; name: string; calls: number; stopped: number; cost: string }[];
}
const MODEL: Record<string, string> = { 'claude-opus-5-6': 'Claude Opus 5.6 (best answers)', 'claude-sonnet-5-6': 'Claude Sonnet 5.6 (half the cost)', 'gemini-helium': 'Gemini Helium (good and cheap)', 'gemini-4-carbon': 'Gemini 4 Carbon (best answers)', 'gemini-4-neon': 'Gemini 4 Neon', 'gemini-3.5-flash-lite': 'Gemini 3.5 Flash-Lite (cheapest, simple work only)' };
const SERVICE: Record<Provider, { name: string; start: string; where: string }> = {
  anthropic: { name: 'Claude', start: 'sk-ant-…', where: 'Make it at platform.claude.com, under API keys.' },
  gemini: { name: 'Gemini', start: 'AIza…', where: 'Make it at aistudio.google.com, under API keys.' },
};
const usd = (v: number | string) => `$${Number(v).toFixed(2)}`;

/** The one place where the AI of the whole platform is set up. */
export default function Page() {
  const { data, error, reload } = useLoad<Setup>('/platform/ai');
  return <><PageHeader title="AI" />{!data ? <Loading error={error} /> : <><State s={data} reload={reload} /><Unsaved><Form key={`${data.keys.anthropic.end}${data.keys.gemini.end}${data.provider}${data.key_from}${data.speech_url}${data.is_on}`} s={data} reload={reload} /></Unsaved></>}</>;
}
function State({ s, reload }: { s: Setup; reload: () => Promise<void> }) {
  const { date } = useMe();
  const { run, busy, error } = useAction();
  const works = s.is_on && !!s.key_from && !s.problem && !s.over;
  const near = !s.over && (s.used.today >= 0.8 * s.limits.day || s.used.cost >= 0.8 * s.limits.month);
  const text = s.key_unreadable ? 'The stored key cannot be read on this server any more. Enter it again.' : !s.key_from ? 'No key is set yet, so Ask and the agents do not work for any company.' : !s.is_on ? 'The AI is switched off for every company.' : s.over ? (s.over === 'day' ? 'The limit for today is reached, so the AI stands still for every company until tomorrow. Raise it below if this use is right.' : 'The limit for this month is reached, so the AI stands still for every company. Raise it below if this use is right.') : s.problem ? `${s.problem}.` : s.checked_at ? 'The AI is connected. Every company works with it.' : 'A key is set. Test it to be sure that it works.';
  const Icon = works ? CheckCircle2 : TriangleAlert;
  return <div className="space-y-5 border-b border-line p-5">
    <div role="status" className={`flex max-w-3xl flex-wrap items-center gap-3 rounded-md px-4 py-3 ${works ? 'bg-emerald-50 text-emerald-900' : 'bg-amber-50 text-amber-900'}`}><Icon size={18} className="shrink-0" /><p className="min-w-0 flex-1">{text}</p>{s.key_from && <Button busy={busy} onClick={() => run(async () => { await api('POST', '/platform/ai/test', {}); await reload(); })}>{busy ? 'Testing…' : 'Test the connection'}</Button>}</div>
    {s.paused_until && s.is_on && <p className="max-w-3xl text-amber-800">Nobody uses the key until {date(s.paused_until, true)}, so that it is not asked again and again. A test that works ends the break.</p>}
    {near && <p className="max-w-3xl text-amber-800">More than 80% of a limit is used.</p>}
    <ErrorNote error={error} />
    <dl className="flex flex-wrap gap-x-10 gap-y-3"><Fact label="AI service">{SERVICE[s.provider].name}</Fact><Fact label="Cost today">{`${usd(s.used.today)} / ${usd(s.limits.day)}`}</Fact><Fact label="Cost this month">{`${usd(s.used.cost)} / ${usd(s.limits.month)}`}</Fact><Fact label="Calls today">{s.used.calls.toLocaleString('en-US')}</Fact><Fact label="Stopped today">{s.used.stopped.toLocaleString('en-US')}</Fact><Fact label="Companies that used it">{String(s.used.companies)}</Fact>{s.checked_at && <Fact label="Last test">{date(s.checked_at, true)}</Fact>}<div className="flex items-end gap-4"><Link className="text-brand hover:underline" href="/platform/usage">Use of each company</Link><Link className="text-brand hover:underline" href="/platform/plans">Limits by plan</Link></div></dl>
    {!!s.most.length && <div className="max-w-3xl"><h2 className="mb-2 font-semibold">Most calls today</h2><Table head={['Company', 'Calls', 'Stopped', 'Cost']}>{s.most.map((m) => <tr key={m.id}><Td><Link className="text-brand hover:underline" href={`/platform/companies/${m.id}`}>{m.name}</Link></Td><Td className="tabular-nums">{m.calls.toLocaleString('en-US')}</Td><Td className={`tabular-nums ${m.stopped ? 'text-amber-700' : ''}`}>{m.stopped.toLocaleString('en-US')}</Td><Td className="tabular-nums">{usd(m.cost)}</Td></tr>)}</Table></div>}
  </div>;
}
function Form({ s, reload }: { s: Setup; reload: () => Promise<void> }) {
  const { t } = useMe();
  const [v, setV] = useState({ is_on: s.is_on, provider: s.provider, key: '', day: String(s.limits.day), month: String(s.limits.month), company: String(s.limits.company), person: String(s.limits.person), chat: String(s.limits.chat), ask_model: s.ask_model ?? '', agent_model: s.agent_model ?? '', speech_url: s.speech_url ?? '', speech_key: '', speech_model: s.speech_model ?? '' });
  const [saved, setSaved] = useState(false);
  const [drop, setDrop] = useState(false);
  const { run, busy, error, fields } = useAction();
  const set = (c: Partial<typeof v>) => { setV({ ...v, ...c }); setSaved(false); };
  const own = s.keys[v.provider]; const service = SERVICE[v.provider]; const keyField = v.provider === 'gemini' ? 'gemini_key' : 'api_key';
  const limit = (k: 'day' | 'month' | 'company' | 'person' | 'chat', field: string, label: string, hint: string, money?: boolean) => <Field label={label} hint={hint} error={fields[field]}>{(p) => <Input {...p} type="number" inputMode="decimal" dir="ltr" required min={money ? 0.5 : 1} step={money ? 0.01 : 1} value={v[k]} onChange={(e) => set({ [k]: e.target.value })} />}</Field>;
  const model = (k: 'ask_model' | 'agent_model', label: string, hint: string) => <Field label={label} hint={hint} error={fields[k]}>{(p) => <Select {...p} value={v[k]} onChange={(e) => set({ [k]: e.target.value })}><option value="">{`Standard (${(MODEL[s.standard_models[v.provider]] ?? s.standard_models[v.provider]).split(' (')[0]})`}</option>{s.models[v.provider].map((m) => <option key={m} value={m}>{MODEL[m] ?? m}</option>)}</Select>}</Field>;
  return <form className="max-w-3xl space-y-7 p-5" autoComplete="off" onSubmit={(e) => { e.preventDefault(); void run(async () => {
    await api('PUT', '/platform/ai', { is_on: v.is_on, provider: v.provider, [keyField]: v.key.trim() || null, day_limit: Number(v.day), month_limit: Number(v.month), company_calls: Number(v.company), person_questions: Number(v.person), chat_reads: Number(v.chat), ask_model: v.ask_model || null, agent_model: v.agent_model || null, speech_url: v.speech_url.trim() || null, speech_key: v.speech_key.trim() || null, speech_model: v.speech_model || null });
    setV({ ...v, key: '', speech_key: '' }); setSaved(true); await reload();
  }); }}>
    <label className="flex items-center gap-3 font-medium"><Switch label="AI for every company" checked={v.is_on} onChange={(on) => set({ is_on: on })} />AI for every company</label>
    <section className="space-y-4"><div><h2 className="flex items-center gap-2 font-semibold"><KeyRound size={16} />AI key</h2><p className="mt-1 text-muted">One key for the whole platform: Ask, the agents and the documents of every company work with it. Companies never see it and do not need their own.</p></div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="AI service" hint="Every company works with the one you choose. The key of the other one stays stored." error={fields.provider}>{(p) => <Select {...p} value={v.provider} onChange={(e) => set({ provider: e.target.value as Provider, key: '', ask_model: '', agent_model: '' })}>{(['anthropic', 'gemini'] as const).map((x) => <option key={x} value={x}>{SERVICE[x].name}</option>)}</Select>}</Field>
        <Field key={v.provider} label={`${service.name} key`} error={fields[keyField]} hint={own.unreadable ? 'The stored key cannot be read on this server any more. Enter it again.' : own.end ? 'Leave this empty to keep the key that is stored.' : own.from === 'server' ? 'The key in the settings file of the server is used now. A key you enter here takes its place.' : service.where}>{(p) => <Input {...p} type="password" autoComplete="new-password" spellCheck={false} dir="ltr" maxLength={500} placeholder={own.end ? `••••••••${own.end}` : service.start} value={v.key} onChange={(e) => set({ key: e.target.value })} />}</Field></div>
      {v.provider === 'gemini' && <p className="rounded-md bg-amber-50 px-4 py-3 text-amber-900">Use a key of a Google project with billing switched on. What is sent with a free key may be used by Google to improve its products, and that would include the data of your companies. Free keys also stop after few questions.</p>}
      {own.end && <Button variant="danger" onClick={() => setDrop(true)}>Remove the key</Button>}
      <p className="text-xs text-muted">A new key is tested before it is saved. It is stored encrypted, and nobody can read it again, also not here.</p></section>
    <section className="space-y-4"><h2 className="font-semibold">Models</h2><div className="grid gap-4 sm:grid-cols-2">{model('ask_model', 'Ask', 'Answers the questions of people.')}{model('agent_model', 'Agents', 'Read the chats of customers and prepare work.')}</div></section>
    <section className="space-y-4"><div><h2 className="flex items-center gap-2 font-semibold"><ShieldCheck size={16} />Protection of the key</h2><p className="mt-1 text-muted">When a limit is reached, no more calls are made with the key. Work that goes round in circles is ended, and a key that is refused is left alone for 15 minutes. A day ends at midnight UTC. The budget of each company is in its plan.</p></div>
      <div className="grid gap-4 sm:grid-cols-2">{limit('day', 'day_limit', 'All companies together in a day ($)', 'The AI stands still for everyone until the next day.', true)}{limit('month', 'month_limit', 'All companies together in a month ($)', 'The AI stands still for everyone until the next month.', true)}{limit('company', 'company_calls', 'Calls of one company in a day', 'One question takes about 2 to 5 calls. The agents get at most 70% of them, so some are always left for people.')}{limit('person', 'person_questions', 'Questions of one person in a day', 'At most 12 in a minute.')}{limit('chat', 'chat_reads', 'Readings of one customer chat in a day', 'After that the staff is told to answer, so nobody outside can use up the key with many messages.')}</div></section>
    <section className="space-y-4"><div><h2 className="font-semibold">Voice messages (optional)</h2><p className="mt-1 text-muted">A speech server of your own, such as Whisper, writes down the voice messages of customers. Without one, people listen to them, and Ask uses the speech recognition of the browser.</p></div>
      <Field label="Address" error={fields.speech_url} hint={!s.speech_url && s.speech_on_server ? 'The speech server in the settings file of the server is used now.' : undefined}>{(p) => <Input {...p} type="url" dir="ltr" placeholder="https://speech.example.com" value={v.speech_url} onChange={(e) => set({ speech_url: e.target.value })} />}</Field>
      {v.speech_url && <div className="grid gap-4 sm:grid-cols-2"><Field label="Key" error={fields.speech_key} hint="Only if the server asks for one.">{(p) => <Input {...p} type="password" autoComplete="new-password" dir="ltr" placeholder={s.speech_key_end ? `••••••••${s.speech_key_end}` : ''} value={v.speech_key} onChange={(e) => set({ speech_key: e.target.value })} />}</Field><Field label="Model" error={fields.speech_model}>{(p) => <Input {...p} dir="ltr" placeholder="whisper-1" maxLength={100} value={v.speech_model} onChange={(e) => set({ speech_model: e.target.value })} />}</Field></div>}</section>
    <ErrorNote error={error} /><div className="flex items-center gap-3"><Button type="submit" variant="primary" busy={busy}>{busy && v.key ? 'Testing the key…' : t('Save')}</Button>{saved && <span role="status" className="text-muted">{t('Saved')}</span>}</div>
    {drop && <Confirm t={t} danger title="Remove the key?" action="Remove" onClose={() => setDrop(false)} onConfirm={async () => { await api('DELETE', `/platform/ai/key?provider=${v.provider}`); await reload(); }}>{v.provider === s.provider ? 'Ask and the agents stop for every company, unless the settings file of the server has a key too.' : 'This key is not in use now, so nothing stops.'}</Confirm>}
  </form>;
}
