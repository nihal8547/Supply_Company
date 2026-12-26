import type { Tx } from '../db.js';

interface Args { lines?: { item_id?: string; unit_id?: string; description?: string; quantity?: unknown; unit_price?: unknown }[]; items?: unknown[]; unsure?: string; text?: string; notes?: string; amount?: unknown; date?: string; paid_on?: string; reference?: string }
const names = async (tx: Tx, table: 'items' | 'units', ids: (string | undefined)[]) => {
  const where = { where: { id: { in: [...new Set(ids.filter((x): x is string => !!x))] } }, select: { id: true, name: true } };
  return new Map((table === 'items' ? await tx.items.findMany(where) : await tx.units.findMany(where)).map((r) => [r.id, r.name]));
};
/** What a suggestion would do, in words for the person who decides. */
export async function describe(tx: Tx, args: unknown): Promise<string[]> {
  const a = (args ?? {}) as Args;
  const goods = (a.lines ?? a.items ?? []).slice(0, 50).map((l) => (typeof l === 'string' ? { item_id: l } : (l as NonNullable<Args['lines']>[number])));
  const [items, units] = [await names(tx, 'items', goods.map((l) => l.item_id)), await names(tx, 'units', goods.map((l) => l.unit_id))];
  return [
    ...goods.map((l) => [l.quantity === undefined ? '' : `${Number(l.quantity)} ${units.get(l.unit_id ?? '') ?? ''} ×`.replace('  ', ' '), items.get(l.item_id ?? '') ?? l.description ?? 'Item', l.unit_price === undefined ? '' : `at ${Number(l.unit_price)}`].filter(Boolean).join(' ')),
    ...(a.amount === undefined ? [] : [`Amount: ${Number(a.amount)}`]), ...(a.date ?? a.paid_on ? [`Date: ${a.date ?? a.paid_on}`] : []), ...(a.reference ? [`Reference: ${a.reference}`] : []),
    ...(a.text ?? a.notes ? [(a.text ?? a.notes)!] : []), ...(a.unsure ? [`Not sure: ${a.unsure}`] : []),
  ];
}
