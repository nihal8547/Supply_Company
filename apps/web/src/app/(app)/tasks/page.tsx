'use client';
import { Plus } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { FilterButton, FilterChips, sorting, useList, type Filter } from '@/components/filters';
import { useMe } from '@/components/me';
import { Button, Confirm, cx, Dialog, Empty, ErrorNote, Field, Input, Loading, PageHeader, Pager, Select, Table, Tabs, Td, Textarea, useAction, useLoad } from '@/components/ui';
import { api } from '@/lib/api';
import { localInput } from '@/lib/time';
import type { Named } from '@/lib/types';

interface Task { id: string; title: string; notes: string | null; due_at: string | null; assigned_to: string | null; assignee: string | null; status: 'open' | 'done' | 'cancelled' }
export default function Tasks() {
  const { t, can, date } = useMe();
  const filters: Filter[] = [{ name: 'mine', label: 'For', options: [['true', 'Only me']] }];
  const list = useList(['mine', 'status']);
  const tab = list.value('status') === 'done' ? 'done' : 'open';
  const { data, error, reload } = useLoad<{ total: number; rows: Task[]; assignees: Named[] }>(`/tasks?${list.args}`);
  const [edit, setEdit] = useState<Partial<Task> | null>(null);
  const [remove, setRemove] = useState<Task | null>(null);
  const { run, busy, error: failed } = useAction();
  const router = useRouter();
  const asked = useSearchParams().has('new');
  useEffect(() => { if (asked) { setEdit({}); router.replace(location.pathname); } }, [asked, router]);
  return <>
    <PageHeader title={t('Tasks & Reminders')}><FilterButton list={list} filters={filters} sorts={[['due_at', 'Due'], ['title', 'Task'], ['assignee', 'For'], ['created_at', 'Added']]} />{can('tasks:create') && <Button variant="primary" onClick={() => setEdit({})}><Plus size={16} />{t('New')}</Button>}</PageHeader>
    <Tabs value={tab} onChange={(x) => list.go({ status: x === 'done' ? x : '' })} tabs={[['open', 'Open'], ['done', 'Done']]} />
    <FilterChips list={list} filters={filters} className="px-5 pt-3" />
    {failed && <div className="p-5 pb-0"><ErrorNote error={failed} /></div>}
    {!data ? <Loading error={error} /> : !data.rows.length ? <Empty title={tab === 'open' ? 'No open tasks' : 'Nothing done yet'} /> : <Table sort={sorting(list)} head={[['Task', 'title'], ['Due', 'due_at'], ['For', 'assignee'], '']}>{data.rows.map((x) => <tr key={x.id}>
      <Td className="max-w-md"><p className="font-medium">{x.title}</p>{x.notes && <p className="text-muted">{x.notes}</p>}</Td><Td className={cx(tab === 'open' && x.due_at && new Date(x.due_at) < new Date() && 'text-red-700')}>{x.due_at ? date(x.due_at, true) : ''}</Td><Td>{x.assignee}</Td>
      <Td><div className="flex justify-end gap-2">{can('tasks:edit') && <><Button disabled={busy} onClick={() => run(async () => { await api('PATCH', `/tasks/${x.id}`, { status: tab === 'open' ? 'done' : 'open' }); await reload(); })}>{tab === 'open' ? 'Done' : 'Open again'}</Button><Button onClick={() => setEdit(x)}>{t('Edit')}</Button></>}{can('tasks:delete') && <Button variant="danger" onClick={() => setRemove(x)}>{t('Delete')}</Button>}</div></Td></tr>)}</Table>}
    {data && <Pager t={t} page={list.page} size={25} total={data.total} onPage={(n) => list.go({ page: String(n) })} />}
    {edit && <Form task={edit} people={data?.assignees ?? []} onClose={() => setEdit(null)} onDone={reload} />}
    {remove && <Confirm t={t} danger title="Delete this task?" action={t('Delete')} onClose={() => setRemove(null)} onConfirm={async () => { await api('DELETE', `/tasks/${remove.id}`); await reload(); }}>{remove.title}</Confirm>}
  </>;
}
function Form({ task, people, onClose, onDone }: { task: Partial<Task>; people: Named[]; onClose: () => void; onDone: () => Promise<void> }) {
  const { t, user } = useMe();
  const [v, set] = useState({ title: task.title ?? '', notes: task.notes ?? '', due_at: localInput(task.due_at), assigned_to: task.assigned_to ?? user.id });
  const { run, busy, error, fields } = useAction();
  return <Dialog title={task.id ? 'Edit task' : 'New task'} onClose={onClose}><form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api(task.id ? 'PATCH' : 'POST', task.id ? `/tasks/${task.id}` : '/tasks', { ...v, due_at: v.due_at ? new Date(v.due_at).toISOString() : null }); await onDone(); onClose(); }); }}>
    <Field label="Task" required error={fields.title}>{(p) => <Input {...p} autoFocus required maxLength={200} value={v.title} onChange={(e) => set({ ...v, title: e.target.value })} />}</Field><div className="grid gap-4 sm:grid-cols-2"><Field label="Due">{(p) => <Input {...p} type="datetime-local" value={v.due_at} onChange={(e) => set({ ...v, due_at: e.target.value })} />}</Field><Field label="For">{(p) => <Select {...p} value={v.assigned_to} onChange={(e) => set({ ...v, assigned_to: e.target.value })}>{people.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select>}</Field></div><Field label="Notes">{(p) => <Textarea {...p} value={v.notes} onChange={(e) => set({ ...v, notes: e.target.value })} />}</Field>
    <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div></form></Dialog>;
}
