'use client';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { useState } from 'react';
import { useMe } from '@/components/me';
import { Badge, Button, Confirm, ErrorNote, Loading, PageHeader, Select, useAction, useLoad } from '@/components/ui';
import { api, ApiError } from '@/lib/api';

interface Module { key: string; name: string; core: boolean; state: 'enabled' | 'hidden' | 'disabled'; in_plan: boolean; working: boolean; depends_on: string[] }
interface Group { key: string; name: string; modules: Module[] }
export default function Modules() {
  const me = useMe();
  const { t } = me;
  const { data, error, reload } = useLoad<Group[]>('/modules');
  const action = useAction();
  const [ask, setAsk] = useState<{ module: Module; open: { name: string; count: number }[]; also: string[] } | null>(null);
  const write = me.can('modules:edit');
  const refresh = async () => { await Promise.all([reload(), me.reload()]); };
  const change = (m: Module, state: string) => action.run(async () => {
    try { await api('PUT', `/modules/${m.key}`, { state }); await refresh(); } catch (e) {
      if (e instanceof ApiError && e.body.code === 'CONFIRM_DISABLE') return setAsk({ module: m, open: e.body.open as [], also: e.body.also as [] });
      throw e;
    }
  });
  const move = (g: Group, i: number, by: number) => action.run(async () => {
    const list = data!.map((x) => { if (x.key !== g.key) return x; const modules = [...x.modules]; [modules[i], modules[i + by]] = [modules[i + by]!, modules[i]!]; return { ...x, modules }; });
    await api('PUT', '/modules/order', { keys: list.flatMap((x) => x.modules.map((m) => m.key)) });
    await refresh();
  });
  return (
    <>
      <PageHeader title={t('Modules & Sidebar')} />
      <p className="max-w-3xl px-5 pt-5 text-muted">Hidden pages leave the sidebar but keep working. Disabled ones also lose their buttons, tabs, reports and API everywhere. Nothing is deleted: enable a module again and its data is back.</p>
      <div className="px-5 pt-3"><ErrorNote error={action.error} /></div>
      {!data ? <Loading error={error} /> : data.map((g) => (
        <section key={g.key} className="px-5 pt-6 last:pb-10"><h2 className="mb-2 text-base font-semibold">{t(g.name)}</h2><ul className="divide-y divide-line border-y border-line">{g.modules.map((m, i) => (
          <li key={m.key} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5"><div className="me-auto"><span className="font-medium">{t(m.name)}</span>{!m.in_plan ? <span className="ms-2"><Badge>Not in your plan</Badge></span> : m.state !== 'disabled' && !m.working && <span className="ms-2"><Badge tone="amber">Off, because it needs {m.depends_on.join(', ')}</Badge></span>}</div>
            {write && <><Button variant="quiet" aria-label={`Move ${m.name} up`} disabled={i === 0 || action.busy} onClick={() => move(g, i, -1)}><ArrowUp size={16} /></Button><Button variant="quiet" aria-label={`Move ${m.name} down`} disabled={i === g.modules.length - 1 || action.busy} onClick={() => move(g, i, 1)}><ArrowDown size={16} /></Button></>}
            <Select aria-label={`${m.name} state`} className="w-32" disabled={!write || !m.in_plan || m.key === 'modules' || action.busy} value={m.state} onChange={(e) => change(m, e.target.value)}><option value="enabled">{t('Enabled')}</option><option value="hidden">{t('Hidden')}</option>{!m.core && <option value="disabled">{t('Disabled')}</option>}</Select></li>))}</ul></section>))}
      {ask && <Confirm t={t} title={`Disable ${ask.module.name}?`} action="Disable" onClose={() => setAsk(null)} onConfirm={async () => { await api('PUT', `/modules/${ask.module.key}`, { state: 'disabled', confirm: true }); await refresh(); }}><div className="space-y-2">{ask.also.length > 0 && <p>These need it and switch off too: {ask.also.join(', ')}.</p>}{ask.open.length > 0 && <p>Unfinished work that will be out of reach: {ask.open.map((o) => `${o.count} in ${o.name}`).join(', ')}.</p>}<p>All data is kept.</p></div></Confirm>}
    </>
  );
}
