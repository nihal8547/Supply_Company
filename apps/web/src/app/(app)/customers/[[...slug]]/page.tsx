'use client';
import { Upload } from 'lucide-react';
import Link from 'next/link';
import { CustomerDetail, CustomerForm } from '@/components/customers';
import { ImportPage } from '@/components/import';
import { useMe } from '@/components/me';
import { Records } from '@/components/records';
import { api } from '@/lib/api';
import type { Customer, Named } from '@/lib/types';

interface Choices { groups: Named[]; salesmen: Named[] }

export default function Customers() {
  const { money, can } = useMe();
  return <Records<Customer> module="customers" path="/customers" title="Customers" one="customer"
    columns={[{ head: 'Name', sort: 'name', cell: (r) => r.name }, { head: 'Code', sort: 'code', cell: (r) => r.code }, { head: 'Phone', cell: (r) => r.phone && <span dir="ltr">{r.phone}</span> }, { head: 'Salesperson', sort: 'salesman', cell: (r) => r.salesman }, { head: 'Owes', end: true, cell: (r) => money(r.balance) }, { head: 'Credit limit', sort: 'credit_limit', end: true, cell: (r) => money(r.credit_limit) }]}
    line={(r) => ({ title: r.name, end: Number(r.balance) ? money(r.balance) : '', sub: r.phone ?? r.code, subEnd: !r.is_active && 'Inactive' })}
    filter={{ name: 'active', options: [['true', 'Active'], ['false', 'Inactive']] }}
    filters={[{ name: 'group_id', label: 'Group', from: { path: '/customers/options', rows: (d: never) => (d as Choices).groups } }, { name: 'salesman_id', label: 'Salesperson', from: { path: '/customers/options', rows: (d: never) => (d as Choices).salesmen } }, { name: 'owing', label: 'Unpaid invoices', options: [['true', 'Only with unpaid invoices']] }]}
    detail={(id, changed) => <CustomerDetail id={id} changed={changed} />} form={(id) => <CustomerForm key={id} id={id} />} extra={{ import: <ImportPage entity="customers" /> }}
    menu={can('customers:create') && <Link href="/customers/import"><Upload size={15} className="me-2 inline" />Import customers</Link>} name={(r) => r.name}
    bulk={[{ label: 'Delete', need: 'customers:delete', danger: true, fits: () => true, run: (r) => api('DELETE', `/customers/${r.id}`) }]}
    empty="Add one, or import your list from Excel." />;
}
