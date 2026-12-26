'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useMe } from '../me';
import { Records } from '../records';
import { Button, Confirm, ErrorNote, Fact, Loading, PageHeader, RecordHeader, Select, Status, Switch, useAction, useLoad } from '../ui';

interface Action { key: string; name: string; about: string; modes: string[]; mode: string; missing: string[] }
interface Agents { on: boolean; ready: boolean; reason: string | null; used: string; limit: string; agents: { key: string; name: string; about: string; actions: Action[]; rules: { key: string; name: string; mode: string }[] }[] }
const MODES: Record<string, string> = { off: 'Off', suggest: 'Only suggest', approve: 'Prepare, then ask', auto: 'By itself' };
const RULE: Record<string, string> = { off: 'Off', ask: 'Asks first', auto: 'By itself' };

export function AgentsPage() {
  const { t, can } = useMe();
  const { data, error, reload } = useLoad<Agents>('/agents');
  const [ask, setAsk] = useState(false);
  const edit = can('agents:edit');
  return <><PageHeader title={t('Agents')}>{data && <label className="flex items-center gap-2.5 font-medium">{data.on ? 'Agents are on' : 'Agents are off'}<Switch label="All agents" checked={data.on} disabled={!edit} onChange={() => setAsk(true)} /></label>}</PageHeader>
    {!data ? <Loading error={error} /> : <>
      {!data.ready && <p className="mx-5 mt-5 rounded-md bg-amber-50 px-4 py-3 text-amber-900">{data.reason}. Until then the agents and Ask do not work.</p>}
      <div className="flex flex-wrap items-end gap-x-10 gap-y-3 px-5 pt-5"><p className="max-w-2xl text-muted">Agents read what customers write and look over your stock and books, and prepare the work that follows. Nothing goes to a customer without approval. “By itself” means that your approval rules decide.</p>
        <div className="w-68 lg:ms-auto"><p className="flex justify-between gap-3 text-[13px] whitespace-nowrap"><span className="text-muted">Used this month</span><span className="tabular-nums">{money(data.used)} of {money(data.limit)}</span></p><div className="mt-1 h-1.5 overflow-hidden rounded-full bg-line"><div className="h-full rounded-full bg-brand" style={{ width: `${Math.min(100, (Number(data.used) / (Number(data.limit) || 1)) * 100)}%` }} /></div></div></div>
      <ul className="mt-5 divide-y divide-line border-y border-line">{data.agents.map((g) => <li key={g.key} className="grid gap-x-8 gap-y-3 px-5 py-4 lg:grid-cols-[17rem_1fr]"><div><h2 className="font-semibold">{g.name}</h2><p className="text-[13px] text-muted">{g.about}</p></div>
        <div className="space-y-3">{g.actions.map((a) => <Line key={a.key} agent={g.key} a={a} edit={edit} reload={reload} />)}{g.rules.map((r) => <div key={r.key} className="flex flex-wrap items-center gap-x-4 gap-y-1"><p className="me-auto min-w-52 flex-1">{r.name}</p><span className="text-muted">{RULE[r.mode] ?? r.mode}</span>{can('automation_rules:view') && <Link className="text-brand hover:underline" href={r.key === 'owner_report' ? '/daily-report' : '/automation-rules'}>Change</Link>}</div>)}</div></li>)}</ul></>}
    {ask && data && <Confirm t={t} danger={data.on} title={data.on ? 'Stop all agents?' : 'Start the agents?'} action={data.on ? 'Stop' : 'Start'} onClose={() => setAsk(false)} onConfirm={async () => { await api('PUT', '/agents/switch', { on: !data.on }); await reload(); }}>{data.on ? 'They stop reading chats and preparing work at once. What was prepared stays. Ask keeps working.' : 'They read new WhatsApp messages from now on, and prepare work as set below. The messages, photos and voice messages are sent to the AI service (Claude) for that.'}</Confirm>}
  </>;
}
function Line({ agent, a, edit, reload }: { agent: string; a: Action; edit: boolean; reload: () => Promise<void> }) {
  const { run, busy, error } = useAction();
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-1"><div className="me-auto min-w-52 flex-1"><p>{a.name}</p><p className="text-[13px] text-muted">{a.missing.length ? 'A page that this needs is switched off' : a.about}</p></div>
    <Select aria-label={a.name} className="w-50" disabled={!edit || busy || a.missing.length > 0} value={a.mode} onChange={(e) => run(async () => { await api('PUT', `/agents/${agent}/${a.key}`, { mode: e.target.value }); await reload(); })}>{a.modes.map((m) => <option key={m} value={m}>{MODES[m]}</option>)}</Select>
    {error && <div className="w-full"><ErrorNote error={error} /></div>}</div>;
}
/** The AI service counts in US dollars, whatever currency the company uses. */
const money = (v: string | number) => `$${Number(v).toFixed(2)}`;
const cents = (v: string | number) => (Number(v) ? `$${Number(v).toFixed(Number(v) < 0.1 ? 3 : 2)}` : '–');

interface Run { id: string; agent: string; agent_key: string; trigger_type: string; status: string; cost: string; error: string | null; created_at: string; person: string | null; did: string | null; proposed: number; summary: string | null }
interface Did { id: string; agent: string | null; tool: string; status: string; title: string | null; link: string | null; why: string | null; at: string; decided_by: string | null; problem: string | null; details: string[] }
const STATUS: Record<string, [string, string]> = { succeeded: ['posted', 'Done'], failed: ['failed', 'Failed'], running: ['queued', 'Working'], stopped: ['cancelled', 'Stopped'], done: ['posted', 'Done'], proposed: ['pending_approval', 'Waiting for you'], dismissed: ['cancelled', 'Not wanted'], working: ['queued', 'Working'] };
const State = ({ value }: { value: string }) => <Status value={STATUS[value]?.[0] ?? value}>{STATUS[value]?.[1]}</Status>;
const what = (r: Run) => r.did ?? (r.trigger_type === 'question' ? `Question of ${r.person ?? 'someone'}` : r.error ?? 'Nothing to do');

export function AgentActivityPage() {
  const { date } = useMe();
  const status = (r: Run) => <State value={r.proposed ? 'proposed' : r.status} />;
  return <Records<Run> module="agent_activity" path="/agent-activity" title="Agent Activity" one="run" name={what} exportable={false}
    columns={[{ head: 'When', sort: 'created_at', cell: (r) => date(r.created_at, true) }, { head: 'Agent', sort: 'agent_key', cell: (r) => r.agent }, { head: 'What it did', cell: (r) => <span dir="auto" className="block max-w-120 truncate">{what(r)}</span> }, { head: 'Asked by', cell: (r) => r.person }, { head: 'Status', sort: 'status', cell: status }, { head: 'Cost', sort: 'cost', end: true, cell: (r) => cents(r.cost) }]}
    line={(r) => ({ title: what(r), sub: `${r.agent} · ${date(r.created_at, true)}`, subEnd: status(r) })}
    filter={{ name: 'status', whole: true, options: [['proposed', 'Waiting for you'], ['succeeded', 'Done'], ['failed', 'Failed']] }}
    filters={[{ name: 'agent', label: 'Agent', options: [['chat', 'Customer chats'], ['ask', 'Ask'], ['inventory', 'Inventory'], ['purchase', 'Purchase'], ['accounts', 'Accounts']] }, { name: 'from', label: 'From date', date: true }, { name: 'to', label: 'To date', date: true }]}
    detail={(id, changed) => <Detail id={id} changed={changed} />} empty="Everything the AI does is written down here, with the reason and what it cost." />;
}
function Detail({ id, changed }: { id: string; changed: () => void }) {
  const { date } = useMe();
  const router = useRouter();
  const { data: r, error, reload } = useLoad<Run & { chat_id: string | null; actions: Did[]; model: string | null }>(`/agent-activity/${id}`);
  if (!r) return <Loading error={error} />;
  // Looking something up is not worth a line; doing something, or being refused, is.
  const did = r.actions.filter((a) => a.title || a.status === 'failed');
  return <><RecordHeader title={r.agent} sub={date(r.created_at, true)} onClose={() => router.push('/agent-activity')}>{r.chat_id && <Link className="self-center px-3 font-medium text-brand hover:underline" href={`/inbox/${r.chat_id}`}>Open the chat</Link>}</RecordHeader>
    <div className="min-h-dvh bg-side/60 pb-24"><div className="mx-auto max-w-3xl space-y-6 px-5 py-6">
      <dl className="flex flex-wrap gap-x-10 gap-y-3"><Fact label="Status"><State value={r.status} /></Fact><Fact label="Asked by">{r.person}</Fact><Fact label="Cost">{cents(r.cost)}</Fact><Fact label="Model">{r.model}</Fact></dl>
      {r.summary && <p dir="auto" className="rounded-lg border border-line bg-white px-4 py-3">{r.summary}</p>}{r.error && <ErrorNote error={r.error} />}
      {!did.length ? !r.summary && <p className="text-muted">It looked, and there was nothing to do.</p> : <ol className="space-y-3">{did.map((a) => <li key={a.id} className="rounded-lg border border-line bg-white px-4 py-3"><div className="flex items-start gap-3"><div className="min-w-0 flex-1">{a.link ? <Link dir="auto" href={a.link} className="font-medium text-brand hover:underline">{a.title}</Link> : <p dir="auto" className="font-medium">{a.title ?? 'Tried something that was refused'}</p>}{a.why && a.why !== a.title && <p dir="auto" className="mt-0.5 text-muted">{a.why}</p>}</div><State value={a.status} /></div>
        {!!a.details.length && a.status !== 'done' && <ul className="mt-2 space-y-0.5">{a.details.map((d, i) => <li key={i} dir="auto">{d}</li>)}</ul>}{a.problem && <p className="mt-1.5 text-red-700">{a.problem}</p>}{a.decided_by && <p className="mt-1.5 text-xs text-muted">Decided by {a.decided_by}</p>}
        {a.status === 'proposed' && r.trigger_type !== 'question' && <Decide id={a.id} onDone={async () => { await reload(); changed(); }} />}</li>)}</ol>}
    </div></div></>;
}

/** Yes or No to what an agent only suggested. Yes is done with the rights of who says it. */
export function Decide({ id, onDone }: { id: string; onDone: () => Promise<unknown> }) {
  const { run, busy, error } = useAction();
  const [made, setMade] = useState<{ title: string; link: string | null } | null>(null);
  const act = (accept: boolean) => run(async () => { const r = await api<{ title?: string; link?: string | null }>('POST', `/ai/actions/${id}`, { accept }); if (r.title) setMade({ title: r.title, link: r.link ?? null }); await onDone(); });
  if (made) return <p className="mt-2">Done: {made.link ? <Link className="text-brand hover:underline" href={made.link}>{made.title}</Link> : made.title}</p>;
  return <div className="mt-3 space-y-2"><ErrorNote error={error} /><div className="flex gap-2"><Button variant="primary" busy={busy} onClick={() => act(true)}>Do it</Button><Button busy={busy} onClick={() => act(false)}>No</Button></div></div>;
}
