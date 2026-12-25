'use client';
import { Upload } from 'lucide-react';
import Link from 'next/link';
import { ImportPage } from '@/components/import';
import { ItemDetail, ItemForm } from '@/components/items';
import { useMe } from '@/components/me';
import { Records } from '@/components/records';
import { Status } from '@/components/ui';
import { api } from '@/lib/api';
import type { Item, Named } from '@/lib/types';

interface Choices { categories: Named[]; brands: Named[] }

export default function Items() {
  const { money, can, can_see_cost, t } = useMe();
  return <Records<Item> module="items" path="/items" title="Items" one="item"
    columns={[
      { head: 'Name', sort: 'name', cell: (r) => r.name }, { head: 'SKU', sort: 'sku', cell: (r) => r.sku }, { head: 'Category', sort: 'category', cell: (r) => r.category.name }, { head: 'Unit', cell: (r) => r.unit.symbol },
      { head: 'Selling price', sort: 'selling_price', end: true, cell: (r) => money(r.selling_price) }, ...(can_see_cost ? [{ head: 'Purchase price', sort: 'purchase_price', end: true, cell: (r: Item) => money(r.purchase_price) }] : []), { head: 'Status', cell: (r) => <Status value={r.is_active ? 'approved' : 'inactive'}>{t(r.is_active ? 'Active' : 'Inactive')}</Status> },
    ]}
    line={(r) => ({ title: r.name, end: money(r.selling_price), sub: r.sku, subEnd: !r.is_active && 'Inactive' })}
    filter={{ name: 'active', options: [['true', 'Active'], ['false', 'Inactive']] }}
    filters={[{ name: 'category_id', label: 'Category', from: { path: '/items/options', rows: (d: never) => (d as Choices).categories } }, { name: 'brand_id', label: 'Brand', from: { path: '/items/options', rows: (d: never) => (d as Choices).brands } }, { name: 'expiry', label: 'Expiry dates', options: [['true', 'Tracked'], ['false', 'Not tracked']] }]}
    detail={(id, changed) => <ItemDetail id={id} changed={changed} />} form={(id) => <ItemForm key={id} id={id} />} extra={{ import: <ImportPage entity="items" /> }}
    menu={can('items:create') && <Link href="/items/import"><Upload size={15} className="me-2 inline" />Import items</Link>} name={(r) => r.name}
    bulk={[{ label: 'Delete', need: 'items:delete', danger: true, fits: () => true, run: (r) => api('DELETE', `/items/${r.id}`) }]}
    empty={<>Add one, or import your whole list from Excel.</>} />;
}
