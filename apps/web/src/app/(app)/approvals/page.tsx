'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useMe } from '@/components/me';
import { Reason } from '@/components/sales/detail';
import { KINDS, type Kind } from '@/components/sales/kinds';
import { Badge, Button, Empty, ErrorNote, Loading, PageHeader, Table, Td, useAction, useLoad, words } from '@/components/ui';
import { api } from '@/lib/api';

interface Waiting { id: string; type: Kind; document_id: string; number: string; party: string; amount: string; margin_percent?: string | null; reason: string | null; requested_at: string; requested_by: string | null; by_ai: boolean; approver: string | null; can_decide: boolean }
export default function Approvals() {
  const { t, money, date, can_see_cost } = useMe();
  const { data, error, reload } = useLoad<Waiting[]>('/approvals');
  const [back, setBack] = useState<Waiting | null>(null);
  const { run, busy, error: failed } = useAction();
  return (
    <>
      <PageHeader title={t('Approvals')} />
      {failed && <div className="p-5 pb-0"><ErrorNote error={failed} /></div>}
      {!data ? <Loading error={error} /> : !data.length ? <Empty title="Nothing is waiting">Documents that need a decision appear here. Approval Rules decide which ones are approved automatically.</Empty> : (
        <Table head={['Document', 'Customer', 'Amount', ...(can_see_cost ? ['Margin'] : []), 'Why it needs approval', 'Asked by', '']}>{data.map((a) => (
          <tr key={a.id}>
            <Td><Link className="font-medium text-brand hover:underline" href={`${KINDS[a.type].path}/${a.document_id}`}>{a.number}</Link><p className="text-xs text-muted">{words(a.type)}</p></Td><Td>{a.party}</Td><Td className="tabular-nums">{money(a.amount)}</Td>
            {can_see_cost && <Td>{a.margin_percent != null ? `${Number(a.margin_percent).toFixed(1)}%` : ''}</Td>}
            <Td>{a.reason}{a.approver && <p className="text-xs text-muted">For {a.approver}</p>}</Td><Td>{a.requested_by} {a.by_ai && <Badge>AI</Badge>}<p className="text-xs text-muted">{date(a.requested_at, true)}</p></Td>
            <Td>{a.can_decide ? <div className="flex justify-end gap-2"><Button disabled={busy} onClick={() => setBack(a)}>Send back</Button><Button variant="primary" disabled={busy} onClick={() => run(async () => { try { await api('POST', `/approvals/${a.id}`, { approve: true }); } finally { await reload(); } })}>Approve</Button></div> : <span className="text-muted">Above your limit or for someone else</span>}</Td>
          </tr>))}</Table>)}
      {back && <Reason title={`Send ${back.number} back?`} text="It becomes a draft again, with your reason shown to the person who made it." action="Send back" onClose={() => setBack(null)} onSave={async (note) => { await api('POST', `/approvals/${back.id}`, { approve: false, note }); await reload(); }} />}
    </>
  );
}
