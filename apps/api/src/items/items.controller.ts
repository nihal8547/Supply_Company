import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { Allow, CHOOSES, Me, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { columns, Id, optionalText, page, sorted, text, Zod } from '../common/http.js';
import { nextNumber } from '../common/numbers.js';
import { contains, hideCost } from '../common/scope.js';
import { Db, Prisma, type Tx } from '../db.js';
import { parseGs1 } from '../inventory/gs1.js';
import { levels } from '../inventory/stock.js';
import { picture } from '../common/picture.js';
import { alternatives, setAlternatives } from './alternatives.js';
import { copyItemPhoto, dropItemPhoto, isOwnPhoto, itemPhoto, setItemPhoto } from './photo.js';
import { addVariants, siblings, variantsInput, type VariantsInput } from './variants.js';

export const price = z.string().trim().regex(/^\d{1,12}(\.\d{1,4})?$/, 'Enter a price').refine((v) => Number(v) > 0, 'Must be more than 0');
export const quantity = z.string().trim().regex(/^\d{1,12}(\.\d{1,4})?$/, 'Enter a number');
const measure = quantity.nullish();
const barcode = z.string().trim().min(3).max(60).regex(/^[\x21-\x7e]+$/, 'Letters, numbers and symbols only');
export const itemFields = z.strictObject({
  sku: z.string().trim().max(60).optional(), name: text(200), name_ar: optionalText(200), description: optionalText(2000),
  category_id: z.uuid(), brand_id: z.uuid().nullish(), base_unit_id: z.uuid(), selling_price: price, purchase_price: price,
  track_expiry: z.boolean(), track_stock: z.boolean().default(true), shelf_life_days: z.int().min(1).max(36_500).nullish(), storage: z.enum(['dry', 'chilled', 'frozen']).nullish(),
  origin_country: z.string().regex(/^[A-Z]{2}$/, 'Two-letter country code').nullish(), weight_kg: measure, length_cm: measure, width_cm: measure, height_cm: measure, part_number: optionalText(60), warranty_months: z.int().min(1).max(600).nullish(), hs_code: optionalText(30), photo_url: z.url({ protocol: /^https$/ }).max(500).nullish(),
  reorder_level: quantity.default('0'), reorder_quantity: quantity.default('0'), tax_rate_id: z.uuid().nullish(), is_active: z.boolean().default(true),
  barcodes: z.array(z.strictObject({ barcode, unit_id: z.uuid().nullish() })).max(20).default([]),
  /** Items that can be given in place of this one. Left out: they stay as they are. */
  alternatives: z.array(z.uuid()).max(50).optional(),
  /** How many base units one pack holds, with its own price if it has one. */
  packs: z.array(z.strictObject({ unit_id: z.uuid(), factor: quantity.refine((v) => Number(v) > 0, 'Must be more than 0'), selling_price: price.nullish() })).max(10).default([]),
});
type ItemInput = z.infer<typeof itemFields>;
const photoInput = z.strictObject({ photo: picture(140) });
const listQuery = page.extend({ category_id: z.uuid().optional(), brand_id: z.uuid().optional(), expiry: z.enum(['true', 'false']).optional(), active: z.enum(['true', 'false']).optional() });
const include = {
  categories: { select: { id: true, name: true } }, brands: { select: { id: true, name: true } }, units: { select: { id: true, name: true, symbol: true, allow_fraction: true } },
  item_barcodes: { select: { barcode: true, unit_id: true } }, unit_conversions: { select: { unit_id: true, factor: true, units: { select: { name: true, symbol: true } } } }, item_unit_prices: { select: { unit_id: true, selling_price: true } },
} satisfies Prisma.itemsInclude;
type Loaded = Prisma.itemsGetPayload<{ include: typeof include }>;
export const shape = ({ categories, brands, units, item_barcodes, unit_conversions, item_unit_prices, ...i }: Loaded) => ({
  ...i, category: categories, brand: brands, unit: units, barcodes: item_barcodes,
  packs: unit_conversions.map((c) => ({ unit_id: c.unit_id, name: c.units.name, symbol: c.units.symbol, factor: c.factor, selling_price: item_unit_prices.find((p) => p.unit_id === c.unit_id)?.selling_price ?? null, price: item_unit_prices.find((p) => p.unit_id === c.unit_id)?.selling_price ?? i.selling_price.mul(c.factor) })),
});

export async function saveItem(tx: Tx, me: Pick<Ctx, 'companyId' | 'userId'>, id: string | null, b: ItemInput, import_job_id?: string) {
  const { barcodes, packs, sku, alternatives: others, ...data } = b;
  if (packs.some((p) => p.unit_id === data.base_unit_id)) throw new BadRequestException('A pack cannot use the base unit');
  const before = id ? await tx.items.findFirst({ where: { id, deleted_at: null } }) : null;
  if (id && !before) throw new NotFoundException('Item not found');
  if (before && before.base_unit_id !== data.base_unit_id && (await itemUsed(tx, id!))) throw new ConflictException('The unit cannot change once the item is used in a document');
  const item = id
    ? await tx.items.update({ where: { id }, data: { ...data, ...(sku && { sku }) } })
    : await tx.items.create({ data: { ...data, sku: sku || (await nextNumber(tx, 'item')), company_id: me.companyId, created_by: me.userId, import_job_id } });
  for (const field of ['selling_price', 'purchase_price'] as const) {
    if (!before || !before[field].eq(item[field])) await tx.item_price_history.create({ data: { company_id: me.companyId, created_by: me.userId, item_id: item.id, field, old_value: before?.[field], new_value: item[field] } });
  }
  // A link to another site, or none, takes the place of a photo that was kept here.
  if (isOwnPhoto(before?.photo_url ?? null) && data.photo_url !== undefined) await dropItemPhoto(tx, item.id);
  if (others) await setAlternatives(tx, me, item.id, others);
  const own = { company_id: me.companyId, item_id: item.id };
  await tx.item_barcodes.deleteMany({ where: { item_id: item.id } });
  await tx.item_unit_prices.deleteMany({ where: { item_id: item.id } });
  await tx.unit_conversions.deleteMany({ where: { item_id: item.id } });
  await tx.item_barcodes.createMany({ data: barcodes.map((x) => ({ ...own, ...x })) });
  await tx.unit_conversions.createMany({ data: packs.map((p) => ({ ...own, unit_id: p.unit_id, factor: p.factor })) });
  await tx.item_unit_prices.createMany({ data: packs.flatMap((p) => (p.selling_price ? [{ ...own, unit_id: p.unit_id, selling_price: p.selling_price }] : [])) });
  return { before, item };
}
export async function itemUsed(tx: Tx, id: string) {
  const [r] = await tx.$queryRaw<{ used: boolean }[]>`SELECT EXISTS (SELECT 1 FROM quotation_items WHERE item_id = ${id}::uuid) OR EXISTS (SELECT 1 FROM sales_order_items WHERE item_id = ${id}::uuid)
    OR EXISTS (SELECT 1 FROM invoice_items WHERE item_id = ${id}::uuid) OR EXISTS (SELECT 1 FROM purchase_order_items WHERE item_id = ${id}::uuid) OR EXISTS (SELECT 1 FROM stock_movements WHERE item_id = ${id}::uuid)
    OR EXISTS (SELECT 1 FROM enquiry_items WHERE item_id = ${id}::uuid) AS used`;
  return !!r?.used;
}

@Controller('items')
export class ItemsController {
  constructor(private readonly db: Db) {}

  @Allow('items', 'view', CHOOSES.item) @Get()
  list(@Me() me: Ctx, @Query(new Zod(listQuery)) q: z.infer<typeof listQuery>) {
    const where: Prisma.itemsWhereInput = {
      deleted_at: null, category_id: q.category_id, brand_id: q.brand_id, track_expiry: q.expiry ? q.expiry === 'true' : undefined, is_active: q.active ? q.active === 'true' : undefined,
      ...(q.q && { OR: [{ name: contains(q.q) }, { name_ar: contains(q.q) }, { sku: contains(q.q) }, { part_number: contains(q.q) }, { item_barcodes: { some: { barcode: q.q } } }] }),
    };
    return this.db.tenant(me.companyId, async (tx) => hideCost(me, {
      total: await tx.items.count({ where }),
      rows: (await tx.items.findMany({ where, include, orderBy: sorted<Prisma.itemsOrderByWithRelationInput>(q.sort, { ...columns('name', 'sku', 'selling_price', 'created_at', ...(me.canSeeCost ? ['purchase_price'] : [])), category: (d) => ({ categories: { name: d } }) }, [{ name: 'asc' }]), skip: (q.page - 1) * q.size, take: q.size })).map(shape),
    }));
  }

  /** Choices for the item form. */
  @Allow('items', 'view') @Get('options')
  options(@Me() me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => ({
      categories: await tx.categories.findMany({ where: { deleted_at: null }, orderBy: { name: 'asc' }, select: { id: true, name: true, track_expiry_default: true } }),
      brands: await tx.brands.findMany({ where: { deleted_at: null }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
      units: await tx.units.findMany({ where: { deleted_at: null }, orderBy: { created_at: 'asc' }, select: { id: true, name: true, symbol: true, allow_fraction: true } }),
      tax_rates: await tx.tax_rates.findMany({ where: { deleted_at: null, is_active: true }, select: { id: true, name: true, percent: true } }),
    }));
  }

  /** What a scanner reads: the item and which pack the barcode is on. 404 means a new barcode. */
  @Allow('items', 'view', CHOOSES.item) @Get('barcode/:code')
  scan(@Me() me: Ctx, @Param('code') code: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const gs1 = parseGs1(code.slice(0, 200));
      const g = gs1?.gtin;
      // A product code is printed with 8, 12, 13 or 14 digits; the shorter ones are padded with zeros inside a GS1 code.
      const codes = g ? [g, ...[13, 12, 8].filter((n) => /^0+$/.test(g.slice(0, 14 - n))).map((n) => g.slice(14 - n))] : [code.slice(0, 60)];
      const b = await tx.item_barcodes.findFirst({ where: { barcode: { in: codes }, items: { deleted_at: null } }, include: { items: { include } } });
      if (!b) throw new NotFoundException('No item has this barcode');
      return hideCost(me, { unit_id: b.unit_id ?? b.items.base_unit_id, item: shape(b.items), ...(gs1 && { batch_number: gs1.batch_number, expires_on: gs1.expires_on, manufactured_on: gs1.manufactured_on, quantity: gs1.quantity }) });
    });
  }

  @Allow('items', 'view', CHOOSES.item) @Get(':id')
  one(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const i = await tx.items.findFirst({ where: { id, deleted_at: null }, include });
      if (!i) throw new NotFoundException('Item not found');
      const prices = me.canSeeCost ? undefined : 'selling_price';
      const group = await siblings(tx, i.variant_group);
      const have = group.length && me.permissions.has('stock:view') ? await levels(tx, group.map((x) => x.id)) : null;
      const variants = group.map((x) => ({ id: x.id, name: x.name, sku: x.sku, options: x.variant_options, selling_price: x.selling_price, purchase_price: x.purchase_price, is_active: x.is_active, on_hand: x.track_stock ? (have?.get(x.id)?.on_hand ?? null) : null }));
      return hideCost(me, { ...shape(i), variants, alternatives: (await alternatives(tx, me, [id])).get(id) ?? [], price_history: await tx.item_price_history.findMany({ where: { item_id: id, field: prices }, orderBy: { created_at: 'desc' }, take: 20 }) });
    });
  }

  /** Whoever may choose this item for a document may see what it looks like. */
  @Allow('items', 'view', CHOOSES.item) @Get(':id/photo')
  async photo(@Me() me: Ctx, @Param('id', Id) id: string, @Res() res: Response) {
    const f = await this.db.tenant(me.companyId, (tx) => itemPhoto(tx, id));
    if (!f?.content) throw new NotFoundException('No photo');
    res.set({ 'Content-Type': f.mime_type, 'Content-Disposition': 'inline', 'Cache-Control': 'private, max-age=604800, immutable' }).send(Buffer.from(f.content));
  }
  @Allow('items', 'edit') @Put(':id/photo')
  setPhoto(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(photoInput)) b: z.infer<typeof photoInput>) { return this.changePhoto(me, id, b.photo); }
  @Allow('items', 'edit') @Delete(':id/photo')
  removePhoto(@Me() me: Ctx, @Param('id', Id) id: string) { return this.changePhoto(me, id, null); }
  private changePhoto(me: Ctx, id: string, p: { mime: string; content: Buffer } | null) {
    return this.db.tenant(me.companyId, async (tx) => {
      const i = await tx.items.findFirst({ where: { id, deleted_at: null } });
      if (!i) throw new NotFoundException('Item not found');
      const photo_url = await setItemPhoto(tx, me, id, p);
      await audit(tx, me, 'update', 'item', id, `${p ? 'Changed' : 'Removed'} the photo of ${i.name}`);
      return { photo_url };
    });
  }

  @Allow('items', 'create') @Post()
  create(@Me() me: Ctx, @Body(new Zod(itemFields)) b: ItemInput) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { item } = await saveItem(tx, me, null, b);
      await audit(tx, me, 'create', 'item', item.id, `Added item ${item.name}`, { after: b });
      return hideCost(me, item);
    });
  }

  /** The same product in other sizes, colours or thicknesses. */
  @Allow('items', 'create') @Post(':id/variants')
  variants(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(variantsInput)) b: VariantsInput) {
    if (!me.permissions.has('items:edit')) throw new ForbiddenException('You do not have permission to do this');
    return this.db.tenant(me.companyId, async (tx) => {
      const r = await addVariants(tx, me, id, b, async (x) => { const { item } = await saveItem(tx, me, null, new Zod(itemFields).transform(x)); await copyItemPhoto(tx, me, id, item.id); return item; });
      await audit(tx, me, 'update', 'item', id, r.made.length ? `Added variants of ${r.name}: ${r.made.map((x) => x.name).join(', ')}`.slice(0, 500) : `Changed the variant of ${r.name}`);
      return r;
    });
  }

  @Allow('items', 'edit') @Patch(':id')
  edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(itemFields)) b: ItemInput) {
    // A person who cannot see the cost could otherwise overwrite it without knowing.
    if (!me.canSeeCost) throw new BadRequestException('Editing items needs permission to see cost prices');
    return this.db.tenant(me.companyId, async (tx) => {
      const { before, item } = await saveItem(tx, me, id, b);
      await audit(tx, me, 'update', 'item', id, `Changed item ${item.name}`, { before, after: item });
      return item;
    });
  }

  @Allow('items', 'delete') @Delete(':id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const i = await tx.items.findFirst({ where: { id, deleted_at: null } });
      if (!i) throw new NotFoundException('Item not found');
      if (await itemUsed(tx, id)) throw new ConflictException('This item is used in documents. Make it inactive instead.');
      await tx.items.update({ where: { id }, data: { deleted_at: new Date() } });
      await audit(tx, me, 'delete', 'item', id, `Deleted item ${i.name}`);
      return { ok: true };
    });
  }

  /** Gives an item without a barcode one of our own: EAN-13 in the range reserved for use inside a company. */
  @Allow('items', 'edit') @Post(':id/barcode')
  generate(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const i = await tx.items.findFirst({ where: { id, deleted_at: null } });
      if (!i) throw new NotFoundException('Item not found');
      const [last] = await tx.$queryRaw<{ n: number }[]>`SELECT coalesce(max(substr(barcode, 3, 10)::bigint), 0)::int AS n FROM item_barcodes WHERE barcode ~ '^20[0-9]{11}$'`;
      const body = `20${String((last?.n ?? 0) + 1).padStart(10, '0')}`;
      const sum = [...body].reduce((s, d, k) => s + Number(d) * (k % 2 ? 3 : 1), 0);
      const row = await tx.item_barcodes.create({ data: { company_id: me.companyId, created_by: me.userId, item_id: id, barcode: `${body}${(10 - (sum % 10)) % 10}` } });
      await audit(tx, me, 'update', 'item', id, `Made barcode ${row.barcode} for ${i.name}`);
      return { barcode: row.barcode };
    });
  }

  @Allow('items', 'create') @Post('categories')
  addCategory(@Me() me: Ctx, @Body(new Zod(z.strictObject({ name: text(100), track_expiry_default: z.boolean().default(false) }))) b: { name: string; track_expiry_default: boolean }) {
    return this.db.tenant(me.companyId, (tx) => tx.categories.create({ data: { ...b, company_id: me.companyId, created_by: me.userId } }));
  }
  @Allow('items', 'create') @Post('brands')
  addBrand(@Me() me: Ctx, @Body(new Zod(z.strictObject({ name: text(100) }))) b: { name: string }) {
    return this.db.tenant(me.companyId, (tx) => tx.brands.create({ data: { ...b, company_id: me.companyId, created_by: me.userId } }));
  }
}

const priceList = z.strictObject({
  name: text(100), valid_from: z.iso.date().nullish(), valid_to: z.iso.date().nullish(), is_active: z.boolean().default(true),
  items: z.array(z.strictObject({ item_id: z.uuid(), unit_id: z.uuid(), min_quantity: quantity.refine((v) => Number(v) > 0, 'Must be more than 0').default('1'), price })).max(2000),
}).refine((p) => !p.valid_from || !p.valid_to || p.valid_from <= p.valid_to, { message: 'Must be after the start date', path: ['valid_to'] });
type PriceListInput = z.infer<typeof priceList>;

const priceListQuery = page.extend({ active: z.enum(['true', 'false']).optional() });
@Controller('price-lists')
export class PriceListsController {
  constructor(private readonly db: Db) {}
  @Allow('price_lists', 'view') @Get()
  list(@Me() me: Ctx, @Query(new Zod(priceListQuery)) q: z.infer<typeof priceListQuery>) {
    const where: Prisma.price_listsWhereInput = { deleted_at: null, is_active: q.active ? q.active === 'true' : undefined, ...(q.q && { name: contains(q.q) }) };
    return this.db.tenant(me.companyId, async (tx) => ({
      total: await tx.price_lists.count({ where }),
      rows: (await tx.price_lists.findMany({ where, orderBy: sorted<Prisma.price_listsOrderByWithRelationInput>(q.sort, columns('name', 'valid_from', 'valid_to', 'is_active'), [{ name: 'asc' }]), skip: (q.page - 1) * q.size, take: q.size, include: { _count: { select: { price_list_items: true, customers: true } } } })).map(({ _count, ...p }) => ({ ...p, item_count: _count.price_list_items, customer_count: _count.customers })),
    }));
  }
  @Allow('price_lists', 'view') @Get(':id')
  one(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const p = await tx.price_lists.findFirst({ where: { id, deleted_at: null }, include: { price_list_items: { orderBy: [{ items: { name: 'asc' } }, { min_quantity: 'asc' }], include: { items: { include }, units: { select: { symbol: true } } } } } });
      if (!p) throw new NotFoundException('Price list not found');
      const { price_list_items, ...rest } = p;
      return hideCost(me, { ...rest, items: price_list_items.map((r) => ({ item_id: r.item_id, unit_id: r.unit_id, unit: r.units.symbol, min_quantity: r.min_quantity, price: r.price, normal_price: r.unit_id === r.items.base_unit_id ? r.items.selling_price : (shape(r.items).packs.find((x) => x.unit_id === r.unit_id)?.price ?? r.items.selling_price), item: shape(r.items) })) });
    });
  }
  @Allow('price_lists', 'create') @Post()
  create(@Me() me: Ctx, @Body(new Zod(priceList)) b: PriceListInput) { return this.save(me, null, b); }
  @Allow('price_lists', 'edit') @Patch(':id')
  edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(priceList)) b: PriceListInput) { return this.save(me, id, b); }

  private save(me: Ctx, id: string | null, { items, ...b }: PriceListInput) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { currency } = await tx.company_settings.findFirstOrThrow();
      const data = { ...b, valid_from: b.valid_from ? new Date(b.valid_from) : null, valid_to: b.valid_to ? new Date(b.valid_to) : null, currency };
      if (id && !(await tx.price_lists.findFirst({ where: { id, deleted_at: null } }))) throw new NotFoundException('Price list not found');
      const units = new Map<string, Set<string>>();
      for (const i of await tx.items.findMany({ where: { id: { in: items.map((x) => x.item_id) } }, include: { unit_conversions: true } })) units.set(i.id, new Set([i.base_unit_id, ...i.unit_conversions.map((c) => c.unit_id)]));
      if (items.some((x) => !units.get(x.item_id)?.has(x.unit_id))) throw new BadRequestException('One of the items is not sold in the chosen unit');
      const p = id ? await tx.price_lists.update({ where: { id }, data }) : await tx.price_lists.create({ data: { ...data, company_id: me.companyId, created_by: me.userId } });
      await tx.price_list_items.deleteMany({ where: { price_list_id: p.id } });
      await tx.price_list_items.createMany({ data: items.map((x) => ({ ...x, price_list_id: p.id, company_id: me.companyId })) });
      await audit(tx, me, id ? 'update' : 'create', 'price_list', p.id, `${id ? 'Changed' : 'Added'} price list ${p.name} (${items.length} prices)`);
      return p;
    });
  }
  @Allow('price_lists', 'delete') @Delete(':id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const used = await tx.customers.count({ where: { price_list_id: id, deleted_at: null } }) + (await tx.customer_groups.count({ where: { price_list_id: id, deleted_at: null } }));
      if (used) throw new ConflictException(`${used} customers or groups still use this price list`);
      const p = await tx.price_lists.update({ where: { id, deleted_at: null }, data: { deleted_at: new Date() } });
      await audit(tx, me, 'delete', 'price_list', id, `Deleted price list ${p.name}`);
      return { ok: true };
    });
  }
}
