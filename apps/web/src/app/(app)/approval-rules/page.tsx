'use client';
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useMe } from '@/components/me';
import { Badge, Button, Checkbox, Confirm, Dialog, Empty, ErrorNote, Field, Input, Loading, PageHeader, Section, Select, Switch, Table, Td, useAction, useLoad } from '@/components/ui';
import { api } from '@/lib/api';

type Doc = 'quotation' | 'sales_order' | 'purchase_order';
const DOCS: [Doc, string][] = [['quotation', 'Quotations'], ['sales_order', 'Sales Orders'], ['purchase_order', 'Purchase Orders']];
interface Condition { field: string; operator: string; value: unknown }
interface Rule { id: string; name: string; document_type: Doc; outcome: 'auto_approve' | 'require_user'; approver_id: string | null; is_active: boolean; approval_rule_conditions: Condition[]; users: { name: string } | null }
interface Named { id: string; name: string }
interface Data { switches: Record<Doc | 'field_order', boolean>; rules: Rule[]; users: Named[]; roles: Named[]; customer_groups: Named[] }

export default function ApprovalRules() {
  const { t, can, company, modules } = useMe();
  const { data, error, reload } = useLoad<Data>('/approval-rules');
  const action = useAction();
  const [form, setForm] = useState<Partial<Rule> | null>(null);
  const [remove, setRemove] = useState<Rule | null>(null);
  const describe = (c: Condition) => {
    const names = (list: Named[]) => (c.value as string[]).map((id) => list.find((x) => x.id === id)?.name ?? id).join(', ');
    const code = company?.currency.code;
    switch (c.field) {
      case 'amount': return `amount ${c.operator} ${c.value} ${code}`;
      case 'amount_between': return `amount between ${(c.value as string[]).join(' and ')} ${code}`;
      case 'margin_percent': return `margin at least ${c.value}%`;
      case 'discount_percent': return `discount at most ${c.value}%`;
      case 'created_by_kind': return c.value === 'agent' ? 'made by AI' : 'made by a user';
      case 'created_by': return `made by ${names(data!.users)}`;
      case 'creator_role': return `made by role ${names(data!.roles)}`;
      case 'party_group': return `group ${names(data!.customer_groups)}`;
      default: return c.field;
    }
  };
  return (
    <>
      <PageHeader title={t('Approval Rules')}>{can('approval_rules:create') && <Button variant="primary" onClick={() => setForm({ document_type: 'quotation' })}>{t('New rule')}</Button>}</PageHeader>
      <p className="max-w-3xl px-5 pt-5 text-muted">Without a matching rule, a person approves. Rules are read from top to bottom and the first match decides. Over the credit limit, below cost, or when the AI is unsure, a person always decides.</p>
      <div className="px-5 pt-3"><ErrorNote error={action.error} /></div>
      {!data ? <Loading error={error} /> : DOCS.map(([doc, name]) => {
        const rules = data.rules.filter((r) => r.document_type === doc);
        const move = (i: number, by: number) => action.run(async () => { const ids = rules.map((r) => r.id); [ids[i], ids[i + by]] = [ids[i + by]!, ids[i]!]; await api('PUT', '/approval-rules/order', { document_type: doc, ids }); await reload(); });
        return (
          <Section key={doc} title={t(name)} action={<label className="flex items-center gap-2.5">Auto approval<Switch label={`Auto approval for ${name}`} disabled={!can('approval_rules:edit') || action.busy} checked={data.switches[doc]} onChange={(v) => void action.run(async () => { await api('PUT', '/approval-rules/switches', { [doc]: v }); await reload(); })} /></label>}>
            {!rules.length ? <p className="text-muted">No rules. Every document waits for a person.</p> : <ol className="divide-y divide-line border-y border-line">{rules.map((r, i) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 py-3"><div className="me-auto"><p className="font-medium">{r.name} {!r.is_active && <Badge>Off</Badge>}</p><p className="text-muted">If {r.approval_rule_conditions.map(describe).join(' and ')}: {r.outcome === 'auto_approve' ? 'approve automatically' : `ask ${r.users?.name}`}</p></div>
                {can('approval_rules:edit') && <><Button variant="quiet" aria-label="Move up" disabled={i === 0 || action.busy} onClick={() => move(i, -1)}><ArrowUp size={16} /></Button><Button variant="quiet" aria-label="Move down" disabled={i === rules.length - 1 || action.busy} onClick={() => move(i, 1)}><ArrowDown size={16} /></Button><Button variant="quiet" onClick={() => setForm(r)}>{t('Edit')}</Button></>}{can('approval_rules:delete') && <Button variant="quiet" onClick={() => setRemove(r)}>{t('Delete')}</Button>}</li>))}</ol>}
          </Section>
        );
      })}
      {data && modules.includes('take_orders') && <Section title={t('Take Orders')} action={<label className="flex items-center gap-2.5">Straight to the store<Switch label="Orders from salespeople go straight to the store" disabled={!can('approval_rules:edit') || action.busy} checked={data.switches.field_order} onChange={(v) => void action.run(async () => { await api('PUT', '/approval-rules/switches', { field_order: v }); await reload(); })} /></label>}><p className="text-muted">An order taken at the customer goes to the store without waiting. A lower price than the price list, or an order over the credit limit, still waits for a person.</p></Section>}
      {form && data && <RuleForm rule={form} data={data} onClose={() => setForm(null)} onSaved={async () => { await reload(); setForm(null); }} />}
      {remove && <Confirm t={t} danger title={`Delete ${remove.name}?`} action={t('Delete')} onClose={() => setRemove(null)} onConfirm={async () => { await api('DELETE', `/approval-rules/${remove.id}`); await reload(); }}>Documents it already approved stay approved.</Confirm>}
    </>
  );
}

const FIELDS: Record<string, { label: string; start: Condition }> = {
  above: { label: 'Amount above', start: { field: 'amount', operator: 'above', value: '' } },
  below: { label: 'Amount below', start: { field: 'amount', operator: 'below', value: '' } },
  amount_between: { label: 'Amount between', start: { field: 'amount_between', operator: 'between', value: ['', ''] } },
  margin_percent: { label: 'Margin at least (%)', start: { field: 'margin_percent', operator: 'at_least', value: '' } },
  discount_percent: { label: 'Discount at most (%)', start: { field: 'discount_percent', operator: 'at_most', value: '' } },
  party_group: { label: 'Customer group', start: { field: 'party_group', operator: 'in', value: [] } },
  created_by_kind: { label: 'Made by', start: { field: 'created_by_kind', operator: 'is', value: 'user' } },
  creator_role: { label: 'Made by role', start: { field: 'creator_role', operator: 'in', value: [] } },
  created_by: { label: 'Made by person', start: { field: 'created_by', operator: 'in', value: [] } },
};
const kindOf = (c: Condition) => (c.field === 'amount' ? c.operator : c.field);

function RuleForm({ rule, data, onClose, onSaved }: { rule: Partial<Rule>; data: Data; onClose: () => void; onSaved: () => Promise<void> }) {
  const { t, date } = useMe();
  const [v, set] = useState({ name: rule.name ?? '', document_type: rule.document_type ?? 'quotation', outcome: rule.outcome ?? 'auto_approve', approver_id: rule.approver_id ?? null, is_active: rule.is_active ?? true, conditions: rule.approval_rule_conditions ?? [FIELDS.below!.start] });
  const save = useAction();
  const test = useAction();
  const [preview, setPreview] = useState<{ checked: number; matched: number; documents: { number: string; date: string; party: string; amount: string }[] } | null>(null);
  const update = (next: Partial<typeof v>) => { set({ ...v, ...next }); setPreview(null); };
  const setCondition = (i: number, c: Condition) => update({ conditions: v.conditions.map((x, j) => (j === i ? c : x)) });
  const lists: Record<string, Named[]> = { party_group: data.customer_groups, creator_role: data.roles, created_by: data.users };
  const risky = v.outcome === 'auto_approve' && v.conditions.some((c) => kindOf(c) === 'above') && !v.conditions.some((c) => kindOf(c) === 'below');
  const body = { ...v, approver_id: v.outcome === 'require_user' ? v.approver_id : null };
  const failed = save.error ?? test.error;
  return (
    <Dialog wide title={rule.id ? `Edit ${rule.name}` : t('New rule')} onClose={onClose}>
      <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); void save.run(async () => { await (rule.id ? api('PATCH', `/approval-rules/${rule.id}`, body) : api('POST', '/approval-rules', body)); await onSaved(); }); }}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('Name')} required error={save.fields.name}>{(p) => <Input {...p} required value={v.name} onChange={(e) => update({ name: e.target.value })} />}</Field>
          <Field label="Applies to">{(p) => <Select {...p} disabled={!!rule.id} value={v.document_type} onChange={(e) => update({ document_type: e.target.value as Doc })}>{DOCS.map(([k, n]) => <option key={k} value={k}>{t(n)}</option>)}</Select>}</Field>
        </div>
        <fieldset className="space-y-2.5"><legend className="mb-2 font-medium">If all of these are true</legend>
          {v.conditions.map((c, i) => {
            const kind = kindOf(c);
            const list = lists[c.field];
            const pair = c.value as [string, string];
            return (
              <div key={i} className="flex flex-wrap items-start gap-2"><Select aria-label="Condition" className="w-52" value={kind} onChange={(e) => setCondition(i, FIELDS[e.target.value]!.start)}>{Object.entries(FIELDS).filter(([k]) => v.document_type !== 'purchase_order' || !['margin_percent', 'party_group'].includes(k)).map(([k, f]) => <option key={k} value={k}>{f.label}</option>)}</Select>
                {kind === 'amount_between' ? <><Input aria-label="From" className="w-32" inputMode="decimal" required value={pair[0]} onChange={(e) => setCondition(i, { ...c, value: [e.target.value, pair[1]] })} /><Input aria-label="To" className="w-32" inputMode="decimal" required value={pair[1]} onChange={(e) => setCondition(i, { ...c, value: [pair[0], e.target.value] })} /></>
                  : kind === 'created_by_kind' ? <Select aria-label="Value" className="w-52" value={c.value as string} onChange={(e) => setCondition(i, { ...c, value: e.target.value })}><option value="user">A user</option><option value="agent">AI agent</option></Select>
                  : list ? <div className="max-h-32 min-w-52 flex-1 space-y-1.5 overflow-y-auto rounded-md border border-line p-2.5">{list.map((x) => <Checkbox key={x.id} label={x.name} checked={(c.value as string[]).includes(x.id)} onChange={(e) => setCondition(i, { ...c, value: e.target.checked ? [...(c.value as string[]), x.id] : (c.value as string[]).filter((y) => y !== x.id) })} />)}{!list.length && <p className="text-muted">None yet</p>}</div>
                  : <Input aria-label="Value" className="w-32" inputMode="decimal" required value={c.value as string} onChange={(e) => setCondition(i, { ...c, value: e.target.value })} />}
                <Button variant="quiet" aria-label="Remove condition" disabled={v.conditions.length === 1} onClick={() => update({ conditions: v.conditions.filter((_, j) => j !== i) })}><Trash2 size={16} /></Button></div>
            );
          })}
          {v.conditions.length < 10 && <Button onClick={() => update({ conditions: [...v.conditions, FIELDS.discount_percent!.start] })}>Add condition</Button>}
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Then">{(p) => <Select {...p} value={v.outcome} onChange={(e) => update({ outcome: e.target.value as Rule['outcome'] })}><option value="auto_approve">Approve automatically</option><option value="require_user">Ask a certain person</option></Select>}</Field>
          {v.outcome === 'require_user' && <Field label="Who approves" required error={save.fields.approver_id}>{(p) => <Select {...p} required value={v.approver_id ?? ''} onChange={(e) => update({ approver_id: e.target.value || null })}><option value="">Choose…</option>{data.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select>}</Field>}
        </div>
        {risky && <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">This approves every large amount without anyone looking. Use “Amount below” if you meant small amounts.</p>}
        <Checkbox label="Rule is active" checked={v.is_active} onChange={(e) => update({ is_active: e.target.checked })} />
        {preview && <div className="rounded-md border border-line"><p className="px-4 py-3">{preview.checked ? `${preview.matched} of ${preview.checked} documents from the last 30 days match this rule.` : 'There are no documents from the last 30 days to test with.'}</p>{preview.documents.length > 0 && <Table head={['Number', 'Date', 'Name', 'Amount']}>{preview.documents.map((d) => <tr key={d.number}><Td>{d.number}</Td><Td>{date(d.date)}</Td><Td>{d.party}</Td><Td className="tabular-nums">{d.amount}</Td></tr>)}</Table>}</div>}
        {failed && <ErrorNote error={Object.values(failed.fields)[0] ?? failed} />}
        <div className="flex flex-wrap justify-end gap-2"><Button className="me-auto" busy={test.busy} onClick={() => test.run(async () => setPreview(await api('POST', '/approval-rules/preview', { ...body, name: body.name || 'Preview' })))}>Test on the last 30 days</Button><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={save.busy}>{t('Save')}</Button></div>
      </form>
    </Dialog>
  );
}
