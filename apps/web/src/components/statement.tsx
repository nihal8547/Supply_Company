'use client';
import { useState } from 'react';
import { SendButton, SentLine, useSending } from './messaging/send';
import { useMe } from './me';
import { PdfMenu } from './paper';
import { Empty, Field, Input, Loading, Table, Td, useLoad, words } from './ui';

interface Statement { /** The supplier's, when it is not the company's. */ currency: string | null; opening: string; closing: string; lines: { date: string; kind: string; number: string; debit: string; credit: string; balance: string }[] }

/** Everything between the company and one customer or supplier, with the balance after each line. */
export function StatementTab({ side, id }: { side: 'customers' | 'suppliers'; id: string }) {
  const { money: plainMoney, date } = useMe();
  const [r, setR] = useState({ from: '', to: '' });
  const query = String(new URLSearchParams(Object.entries(r).filter(([, v]) => v)));
  const { data, error } = useLoad<Statement>(`/${side}/${id}/statement?${query}`);
  const money = (v: string, code?: boolean) => plainMoney(v, code, data?.currency);
  const mine = side === 'customers';
  const [debit, credit] = mine ? ['Invoiced', 'Received'] : ['Billed', 'Paid'];
  return (
    <div className="space-y-4 py-5">
      <div className="flex flex-wrap items-end gap-3 px-5"><Field label="From">{(p) => <Input {...p} type="date" className="w-40" max={r.to || undefined} value={r.from} onChange={(e) => setR({ ...r, from: e.target.value })} />}</Field><Field label="To">{(p) => <Input {...p} type="date" className="w-40" min={r.from || undefined} value={r.to} onChange={(e) => setR({ ...r, to: e.target.value })} />}</Field>
        <div className="flex gap-2">{mine && <Send id={id} period={r} query={query} />}<PdfMenu url={`/${side}/${id}/statement`} query={query} /></div></div>
      {!data ? <Loading error={error} /> : !data.lines.length && !Number(data.opening) ? <Empty title="Nothing in this period" /> : <Table scroll head={['Date', 'Document', debit!, credit!, 'Balance']}>
        {Number(data.opening) !== 0 && <tr><Td colSpan={4}>Opening balance</Td><Td className="tabular-nums">{money(data.opening)}</Td></tr>}
        {data.lines.map((l) => <tr key={l.kind + l.number}><Td>{date(l.date)}</Td><Td>{words(l.kind)} {l.number}</Td><Td className="tabular-nums">{Number(l.debit) ? money(l.debit) : ''}</Td><Td className="tabular-nums">{Number(l.credit) ? money(l.credit) : ''}</Td><Td className="tabular-nums">{money(l.balance)}</Td></tr>)}
        <tr className="font-semibold"><Td colSpan={4}>Closing balance</Td><Td className="tabular-nums">{money(data.closing, true)}</Td></tr>
      </Table>}
    </div>
  );
}
function Send({ id, period, query }: { id: string; period: { from: string; to: string }; query: string }) {
  const sending = useSending('statement', id, 'ready', query);
  return <SendButton key={query} type="statement" id={id} data={sending.data} extra={{ ...(period.from && { from: period.from }), ...(period.to && { to: period.to }) }} onDone={sending.reload} />;
}
