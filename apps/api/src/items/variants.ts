import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Ctx } from '../auth/context.js';
import { Prisma, type Tx } from '../db.js';
import { isOwnPhoto } from './photo.js';

/** What makes one variant differ from the others, such as {"Size": "L", "Colour": "Red"}. */
export type Options = Record<string, string>;
export const optionsInput = z.record(z.string().trim().min(1).max(30), z.string().trim().min(1, 'Required').max(60)).refine((o) => Object.keys(o).length >= 1 && Object.keys(o).length <= 3, 'One to three, such as size and colour');
/** Always in the same order, because the database does not keep the order it was given: Size, Colour, Thickness. */
export const label = (o: Options) => Object.keys(o).sort((a, b) => a.length - b.length || (a < b ? -1 : 1)).map((k) => o[k]).join(' / ');
const key = (o: Options) => JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]!.toLowerCase()]));
const kinds = (o: Options) => Object.keys(o).sort().join(', ');

/** Every variant of the same product, or none when the item has no variants. */
export const siblings = (tx: Tx, group: string | null) =>
  group ? tx.items.findMany({ where: { variant_group: group, deleted_at: null }, orderBy: [{ created_at: 'asc' }, { name: 'asc' }] }) : Promise.resolve([]);

/** Refuses a combination that is there already, or one that is described in another way than the rest. */
export function mustFit(others: { name: string; variant_options: Prisma.JsonValue }[], added: Options[]) {
  const seen = new Map(others.map((x) => [key(x.variant_options as Options), x.name]));
  const like = (others[0]?.variant_options as Options | undefined) ?? added[0]!;
  for (const o of added) {
    if (kinds(o) !== kinds(like)) throw new BadRequestException(`Every variant needs these: ${kinds(like)}`);
    if (seen.has(key(o))) throw new ConflictException(`${label(o)} is already there`);
    seen.set(key(o), label(o));
  }
}

/** Puts an item in a group, for the first time or with other options. */
export async function setVariant(tx: Tx, id: string, base: string, options: Options, group: string = randomUUID()) {
  const members = await siblings(tx, group);
  mustFit(members.filter((x) => x.id !== id), [options]);
  return tx.items.update({ where: { id }, data: { variant_group: group, variant_base: base, variant_options: options } });
}
/** The group that carries this name, for imports. */
export const groupCalled = (tx: Tx, base: string) => tx.items.findFirst({ where: { variant_base: { equals: base, mode: 'insensitive' }, deleted_at: null }, select: { variant_group: true, variant_base: true } });

export const variantsInput = z.strictObject({
  /** What the item itself is. Needed the first time. */
  own: optionsInput.optional(),
  variants: z.array(z.strictObject({ options: optionsInput, sku: z.string().trim().max(60).optional(), selling_price: z.string().optional(), purchase_price: z.string().optional() })).max(100, 'At most 100 at a time'),
});
export type VariantsInput = z.infer<typeof variantsInput>;

/** Makes the named variants from an item. Each one is an item of its own; what they share is copied once. */
export async function addVariants(tx: Tx, me: Ctx, id: string, b: VariantsInput, save: (input: Record<string, unknown>) => Promise<{ id: string }>) {
  await tx.$queryRaw`SELECT 1 FROM items WHERE id = ${id}::uuid FOR UPDATE`;
  const i = await tx.items.findFirst({ where: { id, deleted_at: null }, include: { unit_conversions: true, item_unit_prices: true } });
  if (!i) throw new NotFoundException('Item not found');
  const before = i.variant_options as Options | null;
  const own = b.own ?? before;
  if (!own) throw new BadRequestException({ message: 'Some fields need attention', fields: [{ field: 'own', message: 'Say which one this item is' }] });
  const base = i.variant_base ?? i.name;
  const group = i.variant_group ?? randomUUID();
  const others = (await siblings(tx, i.variant_group)).filter((x) => x.id !== id);
  mustFit(others, [own, ...b.variants.map((v) => v.options)]);
  const named = (n: string, o: Options) => { const s = `${n} ${label(o)}`; if (s.length > 200) throw new BadRequestException(`The name gets too long: ${s.slice(0, 80)}…`); return s; };
  /** The name without its variant, such as "Cup" of "Cup Red / L". */
  const plain = (n: string) => (before && n.endsWith(` ${label(before)}`) ? n.slice(0, -label(before).length - 1) : n);
  const own_name = i.name === base || (before && i.name === `${base} ${label(before)}`) ? named(base, own) : i.name;
  const ar = i.name_ar && plain(i.name_ar);
  await tx.items.update({ where: { id }, data: { variant_group: group, variant_base: base, variant_options: own, name: own_name, name_ar: ar && named(ar, own) } });
  const made: { id: string; name: string }[] = [];
  for (const v of b.variants) {
    const name = named(base, v.options);
    const price = v.selling_price ?? String(i.selling_price);
    // A pack price belongs to the price it was made for.
    const same = new Prisma.Decimal(i.selling_price).eq(price);
    const { id: made_id } = await save({
      sku: v.sku || undefined, name, name_ar: ar && named(ar, v.options), description: i.description, category_id: i.category_id, brand_id: i.brand_id, base_unit_id: i.base_unit_id,
      selling_price: price, purchase_price: (me.canSeeCost && v.purchase_price) || String(i.purchase_price), track_expiry: i.track_expiry, track_stock: i.track_stock, shelf_life_days: i.shelf_life_days, storage: i.storage,
      origin_country: i.origin_country, weight_kg: i.weight_kg && String(i.weight_kg), hs_code: i.hs_code, photo_url: isOwnPhoto(i.photo_url) ? undefined : i.photo_url, length_cm: i.length_cm && String(i.length_cm), width_cm: i.width_cm && String(i.width_cm), height_cm: i.height_cm && String(i.height_cm), warranty_months: i.warranty_months, reorder_level: String(i.reorder_level), reorder_quantity: String(i.reorder_quantity), tax_rate_id: i.tax_rate_id,
      packs: i.unit_conversions.map((c) => ({ unit_id: c.unit_id, factor: String(c.factor), selling_price: (same && i.item_unit_prices.find((p) => p.unit_id === c.unit_id)?.selling_price.toString()) || null })),
    });
    await tx.items.update({ where: { id: made_id }, data: { variant_group: group, variant_base: base, variant_options: v.options, sales_account_id: i.sales_account_id, purchase_account_id: i.purchase_account_id } });
    made.push({ id: made_id, name });
  }
  return { name: own_name, made };
}
