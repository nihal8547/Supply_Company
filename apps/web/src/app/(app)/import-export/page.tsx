'use client';
import { Download, Upload } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { IMPORTS, importPath, mayImport, type Entity, type ImportColumn } from '@/components/import';
import { useMe } from '@/components/me';
import { Badge, buttonLink, Empty, PageHeader, primaryLink, Section, Table, Tabs, Td, useLoad, words } from '@/components/ui';

/** Lists that can be downloaded, in the order of the menu. */
const EXPORTS = ['items', 'customers', 'suppliers', 'stock', 'batches', 'enquiries', 'quotations', 'sales_orders', 'delivery_notes', 'invoices', 'purchase_orders', 'goods_receipts', 'bills'];

export default function ImportExport() {
  const { t, can, pages } = useMe();
  const importable = (Object.keys(IMPORTS) as Entity[]).filter((e) => mayImport(can, e));
  const [entity, setEntity] = useState<Entity>(importable[0] ?? 'items');
  const { data: columns } = useLoad<ImportColumn[]>(importable.length ? `/imports/${entity}/columns` : null);
  const lists = EXPORTS.flatMap((k) => pages.filter((p) => p.key === k && can(`${k}:export`)));
  if (!importable.length && !lists.length) return <><PageHeader title={t('Import & Export')} /><Empty title="Nothing to import or export">Your role does not include importing or exporting.</Empty></>;
  return (
    <>
      <PageHeader title={t('Import & Export')} />
      {importable.includes('unpaid_invoices') && <Section title="Moving here from another program" description="In this order, once, before the daily work starts here. Every step can be checked and taken back.">
        <ol className="list-decimal space-y-1.5 ps-5"><li>Import your items with the stock you have now, then customers and suppliers.</li><li>Import the invoices that customers have not paid yet, and the bills that you still have to pay. They count as money to collect or to pay, never as sales.</li>
          {importable.includes('customer_advances') && <li>Import what customers have paid in advance and did not use yet, and the advances you gave to suppliers. You can use them on the next invoices and bills.</li>}
          <li>Enter what is in the bank and in the cash box, and other balances such as loans or vehicles, in <Link className="text-brand hover:underline" href="/journals/new">a journal</Link>. Put the difference in Opening Balance Equity with the button there.</li><li>Compare the {can('financial_reports:view') ? <Link className="text-brand hover:underline" href="/financial-reports">Balance Sheet</Link> : 'Balance Sheet'} with the last one of your old program.</li></ol>
      </Section>}
      {!!importable.length && <>
        <Tabs value={entity} onChange={setEntity} tabs={importable.map((e) => [e, t(words(e))])} />
        <Section title={`Import ${words(entity).toLowerCase()}`} description="Download the template, fill it in Excel and import it. Every row is checked before anything is added, and an import can be undone.">
          <div className="flex flex-wrap gap-2">
            <Link href={importPath(entity)} className={primaryLink}><Upload size={15} />Import a file</Link>
            <a href={`/api/v1/imports/${entity}/template`} download className={buttonLink}><Download size={15} />Download Excel template</a>
          </div>
        </Section>
        <Section title="What the file holds" description="The first row holds these column names. Columns you do not need can be left out.">
          {columns && <Table head={['Column', 'Needed', 'What to write', 'Example']}>{columns.map((c) => <tr key={c.key}><Td><code>{c.key}</code></Td><Td>{c.required ? <Badge tone="amber">Required</Badge> : 'Optional'}</Td><Td className="max-w-md">{c.help}</Td><Td>{c.example}</Td></tr>)}</Table>}
        </Section>
      </>}
      {!!lists.length && <Section title="Export" description="Everything you may see in the list, as an Excel or CSV file. Items and customers use the same columns as the import, so you can change the file and import it again.">
        <ul className="divide-y divide-line border-y border-line">{lists.map((p) => <li key={p.key} className="flex flex-wrap items-center gap-2 py-2.5"><span className="flex-1 font-medium">{t(p.name)}</span>
          <a href={`/api/v1/exports/${p.key}?format=xlsx`} download className={buttonLink} aria-label={`Export ${p.name} to Excel`}>Excel</a><a href={`/api/v1/exports/${p.key}`} download className={buttonLink} aria-label={`Export ${p.name} to CSV`}>CSV</a></li>)}</ul>
      </Section>}
    </>
  );
}
