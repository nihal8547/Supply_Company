'use client';
import { useState } from 'react';
import { useMe } from '@/components/me';
import { Badge, Button, Checkbox, Confirm, Dialog, Empty, ErrorNote, Field, Input, Loading, PageHeader, Pager, Secret, Table, Tabs, Td, useAction, useDebounced, useLoad } from '@/components/ui';
import { api } from '@/lib/api';

interface User { id: string; name: string; email: string; phone: string | null; status: 'active' | 'blocked'; is_owner: boolean; last_login_at: string | null; roles: { id: string; name: string }[] }
interface Role { id: string; name: string; description: string | null; system_key: string | null; own_records_only: boolean; can_see_cost: boolean; approve_limit: string | null; branch_ids: string[]; permissions: string[]; user_count: number }
interface RoleData { roles: Role[]; modules: { key: string; name: string; modules: { key: string; name: string; actions: string[] }[] }[]; branches: { id: string; name: string }[] }

export default function UsersPage() {
  const { t, can } = useMe();
  const [tab, setTab] = useState<'users' | 'roles'>('users');
  const [creating, setCreating] = useState(false);
  const roles = useLoad<RoleData>('/roles');
  return (
    <>
      <PageHeader title={t('Users & Roles')}>{can('users:create') && <Button variant="primary" onClick={() => setCreating(true)}>{t(tab === 'users' ? 'New user' : 'New role')}</Button>}</PageHeader>
      <Tabs value={tab} onChange={(v) => { setTab(v); setCreating(false); }} tabs={[['users', t('Users')], ['roles', t('Roles')]]} />
      {!roles.data ? <Loading error={roles.error} /> : tab === 'users' ? <Users roles={roles.data.roles} creating={creating} close={() => setCreating(false)} /> : <Roles data={roles.data} reload={roles.reload} creating={creating} close={() => setCreating(false)} />}
    </>
  );
}

function Users({ roles, creating, close }: { roles: Role[]; creating: boolean; close: () => void }) {
  const me = useMe();
  const { t, can, date } = me;
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const search = useDebounced(q);
  const { data, error, reload } = useLoad<{ total: number; max_users: number | null; rows: User[] }>(`/users?page=${page}&q=${encodeURIComponent(search)}`);
  const [edit, setEdit] = useState<User | null>(null);
  const [ask, setAsk] = useState<{ kind: 'reset' | 'delete'; user: User } | null>(null);
  const [secret, setSecret] = useState<{ name: string; password: string } | null>(null);
  return (
    <>
      <div className="flex flex-wrap items-center gap-3 px-5 py-3"><Input aria-label={t('Search')} placeholder={t('Search')} className="max-w-xs" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />{data?.max_users && <span className="text-muted">{data.total} of {data.max_users} users in your plan</span>}</div>
      {!data ? <Loading error={error} /> : !data.rows.length ? <Empty title="No user matches" /> :
        <Table head={[t('Name'), t('Roles'), t('Status'), 'Last sign-in', '']}>{data.rows.map((u) => <tr key={u.id}><Td><p className="font-medium">{u.name}</p><p className="text-muted">{u.email}</p></Td><Td>{u.is_owner ? t('Owner') : u.roles.map((r) => r.name).join(', ')}</Td><Td>{u.status === 'active' ? <Badge tone="green">{t('Active')}</Badge> : <Badge tone="red">{t('Blocked')}</Badge>}</Td><Td>{date(u.last_login_at, true)}</Td>
          <Td className="text-end whitespace-nowrap">{!(u.is_owner && !me.user.is_owner) && <>{can('users:edit') && <Button variant="quiet" onClick={() => setEdit(u)}>{t('Edit')}</Button>}{can('users:edit') && u.id !== me.user.id && <Button variant="quiet" onClick={() => setAsk({ kind: 'reset', user: u })}>Reset password</Button>}{can('users:delete') && !u.is_owner && u.id !== me.user.id && <Button variant="quiet" onClick={() => setAsk({ kind: 'delete', user: u })}>{t('Delete')}</Button>}</>}</Td></tr>)}</Table>}
      {data && <Pager t={t} page={page} size={25} total={data.total} onPage={setPage} />}
      {(creating || edit) && <UserForm user={edit} roles={roles} onClose={() => { setEdit(null); close(); }} onSaved={async (password, name) => { setEdit(null); close(); if (password) setSecret({ name, password }); await reload(); }} />}
      {ask && <Confirm t={t} danger={ask.kind === 'delete'} title={ask.kind === 'delete' ? `Delete ${ask.user.name}?` : `Reset ${ask.user.name}’s password?`} action={ask.kind === 'delete' ? t('Delete') : 'Reset password'} onClose={() => setAsk(null)} onConfirm={async () => {
        if (ask.kind === 'delete') await api('DELETE', `/users/${ask.user.id}`); else setSecret({ name: ask.user.name, password: (await api<{ temporary_password: string }>('POST', `/users/${ask.user.id}/reset-password`)).temporary_password });
        await reload();
      }}>{ask.kind === 'delete' ? 'They are signed out and can no longer sign in. Their documents and history stay.' : 'They are signed out everywhere and get a temporary password.'}</Confirm>}
      {secret && <Dialog title={`Temporary password for ${secret.name}`} onClose={() => setSecret(null)}><div className="space-y-4"><Secret value={secret.password} /><p className="text-muted">Give it to them now; it is not shown again. They choose their own password when they sign in.</p><div className="flex justify-end"><Button variant="primary" onClick={() => setSecret(null)}>Done</Button></div></div></Dialog>}
    </>
  );
}

function UserForm({ user, roles, onClose, onSaved }: { user: User | null; roles: Role[]; onClose: () => void; onSaved: (password: string | null, name: string) => Promise<void> }) {
  const me = useMe();
  const { t } = me;
  const [v, set] = useState({ name: user?.name ?? '', email: user?.email ?? '', phone: user?.phone ?? '', role_ids: user?.roles.map((r) => r.id) ?? [], blocked: user?.status === 'blocked' });
  const { run, busy, error, fields } = useAction();
  const fixed = !!user && (user.is_owner || user.id === me.user.id);
  return (
    <Dialog title={user ? `Edit ${user.name}` : t('New user')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => {
        const base = { name: v.name, phone: v.phone };
        if (user) { await api('PATCH', `/users/${user.id}`, fixed ? base : { ...base, role_ids: v.role_ids, status: v.blocked ? 'blocked' : 'active' }); await onSaved(null, v.name); }
        else await onSaved((await api<{ temporary_password: string }>('POST', '/users', { ...base, email: v.email, role_ids: v.role_ids })).temporary_password, v.name);
      }); }}>
        <Field label={t('Name')} required error={fields.name}>{(p) => <Input {...p} required value={v.name} onChange={(e) => set({ ...v, name: e.target.value })} />}</Field>
        {!user && <Field label={t('Email')} required error={fields.email}>{(p) => <Input {...p} type="email" required value={v.email} onChange={(e) => set({ ...v, email: e.target.value })} />}</Field>}
        <Field label={t('Phone')} error={fields.phone}>{(p) => <Input {...p} value={v.phone} onChange={(e) => set({ ...v, phone: e.target.value })} />}</Field>
        {!fixed && <fieldset><legend className="mb-2 font-medium text-red-700">{t('Roles')} *</legend><div className="space-y-2.5">{roles.map((r) => <Checkbox key={r.id} label={r.name} hint={r.description ?? undefined} checked={v.role_ids.includes(r.id)} onChange={(e) => set({ ...v, role_ids: e.target.checked ? [...v.role_ids, r.id] : v.role_ids.filter((x) => x !== r.id) })} />)}</div>{fields.role_ids && <p className="mt-1.5 text-xs text-red-700">{fields.role_ids}</p>}</fieldset>}
        {user && !fixed && <Checkbox label="Block this user" hint="They are signed out at once and cannot sign in." checked={v.blocked} onChange={(e) => set({ ...v, blocked: e.target.checked })} />}
        <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div>
      </form>
    </Dialog>
  );
}

function Roles({ data, reload, creating, close }: { data: RoleData; reload: () => Promise<void>; creating: boolean; close: () => void }) {
  const { t, can, user, company } = useMe();
  const [edit, setEdit] = useState<Role | null>(null);
  const [remove, setRemove] = useState<Role | null>(null);
  return (
    <>
      <Table head={[t('Name'), t('Users'), 'Records', 'Cost prices', 'Can approve up to', '']}>{data.roles.map((r) => <tr key={r.id}><Td><p className="font-medium">{r.name}</p><p className="max-w-md truncate text-muted">{r.description}</p></Td><Td className="tabular-nums">{r.user_count}</Td><Td>{r.own_records_only ? 'Own only' : 'All'}</Td><Td>{r.can_see_cost ? 'Visible' : 'Hidden'}</Td><Td>{r.permissions.some((p) => p.endsWith(':approve')) ? (r.approve_limit === null ? 'No limit' : `${r.approve_limit} ${company?.currency.code}`) : 'Cannot approve'}</Td>
        <Td className="text-end whitespace-nowrap">{(r.system_key !== 'admin' || user.is_owner) && can('users:edit') && <Button variant="quiet" onClick={() => setEdit(r)}>{t('Edit')}</Button>}{r.system_key !== 'admin' && can('users:delete') && <Button variant="quiet" onClick={() => setRemove(r)}>{t('Delete')}</Button>}</Td></tr>)}</Table>
      {(creating || edit) && <RoleForm key={edit?.id} role={edit} data={data} onClose={() => { setEdit(null); close(); }} onSaved={async () => { await reload(); setEdit(null); close(); }} />}
      {remove && <Confirm t={t} danger title={`Delete ${remove.name}?`} action={t('Delete')} onClose={() => setRemove(null)} onConfirm={async () => { await api('DELETE', `/roles/${remove.id}`); await reload(); }}>A role can be deleted only when no user has it.</Confirm>}
    </>
  );
}

const ACTIONS = ['view', 'create', 'edit', 'delete', 'approve', 'send', 'export'];
function RoleForm({ role, data, onClose, onSaved }: { role: Role | null; data: RoleData; onClose: () => void; onSaved: () => Promise<void> }) {
  const { t, company } = useMe();
  const [v, set] = useState({ name: role?.name ?? '', description: role?.description ?? '', own_records_only: role?.own_records_only ?? true, can_see_cost: role?.can_see_cost ?? false, approve_limit: role ? role.approve_limit ?? '' : '0', branch_ids: role?.branch_ids ?? [] });
  const [perms, setPerms] = useState(() => new Set(role?.permissions));
  const { run, busy, error, fields } = useAction();
  const toggle = (module: string, action: string, on: boolean) => {
    const next = new Set(perms);
    if (on) { next.add(`${module}:${action}`); next.add(`${module}:view`); }
    else if (action === 'view') ACTIONS.forEach((a) => next.delete(`${module}:${a}`));
    else next.delete(`${module}:${action}`);
    setPerms(next);
  };
  return (
    <Dialog wide title={role ? `Edit ${role.name}` : t('New role')} onClose={onClose}>
      <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); void run(async () => { const body = { ...v, approve_limit: v.approve_limit === '' ? null : v.approve_limit, permissions: [...perms] }; await (role ? api('PATCH', `/roles/${role.id}`, body) : api('POST', '/roles', body)); await onSaved(); }); }}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Name')} required error={fields.name}>{(p) => <Input {...p} required value={v.name} onChange={(e) => set({ ...v, name: e.target.value })} />}</Field>
          <Field label="Description" error={fields.description}>{(p) => <Input {...p} value={v.description} onChange={(e) => set({ ...v, description: e.target.value })} />}</Field>
          <Field label={`Can approve up to (${company?.currency.code})`} hint="Empty means no limit. Used only with an Approve permission." error={fields.approve_limit}>{(p) => <Input {...p} inputMode="decimal" value={v.approve_limit} onChange={(e) => set({ ...v, approve_limit: e.target.value })} />}</Field>
          <div className="space-y-2.5 sm:pt-6"><Checkbox label="Own records only" checked={v.own_records_only} onChange={(e) => set({ ...v, own_records_only: e.target.checked })} /><Checkbox label="Can see cost prices and margin" checked={v.can_see_cost} onChange={(e) => set({ ...v, can_see_cost: e.target.checked })} /></div>
        </div>
        {data.branches.length > 1 && <fieldset><legend className="mb-2 font-medium">Branches (none ticked means all)</legend><div className="flex flex-wrap gap-x-5 gap-y-2">{data.branches.map((b) => <Checkbox key={b.id} label={b.name} checked={v.branch_ids.includes(b.id)} onChange={(e) => set({ ...v, branch_ids: e.target.checked ? [...v.branch_ids, b.id] : v.branch_ids.filter((x) => x !== b.id) })} />)}</div></fieldset>}
        <div className="max-h-[45dvh] overflow-auto rounded-md border border-line"><table className="w-full"><thead className="sticky top-0 bg-side text-xs text-muted"><tr><th scope="col" className="px-3 py-2 text-start font-medium">Page</th>{ACTIONS.map((a) => <th key={a} scope="col" className="px-2 py-2 font-medium capitalize">{a}</th>)}</tr></thead>
          {data.modules.map((g) => <tbody key={g.key} className="divide-y divide-line border-t border-line"><tr><th colSpan={8} scope="colgroup" className="px-3 pt-3 pb-1.5 text-start font-semibold">{t(g.name)}</th></tr>{g.modules.map((m) => <tr key={m.key}><td className="px-3 py-1.5">{t(m.name)}</td>{ACTIONS.map((a) => <td key={a} className="text-center">{m.actions.includes(a) && <input type="checkbox" aria-label={`${m.name}: ${a}`} className="size-4 accent-brand" checked={perms.has(`${m.key}:${a}`)} onChange={(e) => toggle(m.key, a, e.target.checked)} />}</td>)}</tr>)}</tbody>)}</table></div>
        <ErrorNote error={error} /><div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>{t('Save')}</Button></div>
      </form>
    </Dialog>
  );
}
