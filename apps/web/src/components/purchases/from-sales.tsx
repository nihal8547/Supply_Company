'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '@/lib/api';
import type { Named } from '@/lib/types';
import { useMe } from '../me';
import { Picker } from '../picker';
import { Button, Checkbox, Dialog, ErrorNote, Field, useAction } from '../ui';

/** Purchase orders for the items of a sale, or for items that run low: one draft per supplier. */
export function OrderFromSales({ path, items, onClose }: { path: string; items?: string[]; onClose: () => void }) {
  const { t, can } = useMe();
  const router = useRouter();
  const [supplier, setSupplier] = useState<Named | null>(null);
  const [missing, setMissing] = useState(can('stock:view'));
  const { run, busy, error, fields } = useAction();
  return (
    <Dialog title="Create purchase order" onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void run(async () => {
        const made = await api<{ id: string }[]>('POST', path, { supplier_id: supplier?.id ?? null, ...(items ? { items } : { only_missing: missing }) });
        onClose();
        router.push(made.length === 1 ? `/purchase-orders/${made[0]!.id}` : '/purchase-orders?status=draft');
      }); }}>
        <p className="text-muted">You get one draft for each supplier. You can change them before you submit.</p>
        {!items && can('stock:view') && <Checkbox label="Only what stock does not cover" hint="Counts what is in the warehouse and already ordered." checked={missing} onChange={(e) => setMissing(e.target.checked)} />}
        <Field label="Supplier for items without one" error={fields.supplier_id} hint="Items that already have a supplier go to that supplier.">{(p) => <Picker {...p} clearable path="/suppliers?active=true" value={supplier} onChange={setSupplier} />}</Field>
        <ErrorNote error={error} />
        <div className="flex justify-end gap-2"><Button onClick={onClose}>{t('Cancel')}</Button><Button type="submit" variant="primary" busy={busy}>Create</Button></div>
      </form>
    </Dialog>
  );
}
