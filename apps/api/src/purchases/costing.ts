import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { optionalText } from '../common/http.js';
import { Prisma, type Tx } from '../db.js';
import { quantity } from '../items/items.controller.js';

const D = Prisma.Decimal;
type Dec = Prisma.Decimal;
export const amount = z.string().trim().regex(/^\d{1,12}(\.\d{1,4})?$/, 'Enter an amount');
const percent = z.string().regex(/^\d{1,3}(\.\d{1,4})?$/, 'Enter a percentage').refine((v) => Number(v) <= 100, 'At most 100');
/** A purchase line is an item, or on bills also a plain cost such as freight, with the account it belongs to. */
export const purchaseLine = z.strictObject({
  item_id: z.uuid().nullish(), unit_id: z.uuid().nullish(), account_id: z.uuid().nullish(), description: optionalText(500), quantity, unit_price: amount.nullish(), discount_percent: percent.default('0'), tax_rate_id: z.uuid().nullish(),
  purchase_order_item_id: z.uuid().nullish(), goods_receipt_item_id: z.uuid().nullish(),
});
export type PurchaseLine = z.input<typeof purchaseLine>;
export interface CostedLine {
  item_id: string | null; unit_id: string | null; unit_factor: Dec; description: string; quantity: Dec; unit_price: Dec; discount_percent: Dec; tax_rate_id: string | null; tax_percent: Dec; tax_amount: Dec; line_total: Dec;
  account_id: string | null; purchase_order_item_id: string | null; goods_receipt_item_id: string | null;
}

/** Accounts a purchase line may go to. Customers, stock and cash are kept by their own documents, so they are not among them. */
export const LINE_ACCOUNTS = {
  deleted_at: null, is_active: true, bank_accounts: { none: {} }, AND: [{ OR: [{ type: { in: ['expense', 'asset'] } }, { system_key: { in: ['grn_clearing', 'opening_equity'] } }] }, { OR: [{ system_key: null }, { system_key: { notIn: ['receivable', 'inventory', 'pdc_receivable', 'van_cash', 'cash', 'petty_cash', 'bank'] } }] }],
} satisfies Prisma.accountsWhereInput;

/** Totals of a purchase document. Without a typed price: this supplier's price, then the item's purchase price. */
export async function costLines(tx: Tx, supplierId: string | null, input: PurchaseLine[], decimals: number) {
  const ids = input.flatMap((l) => (l.item_id ? [l.item_id] : []));
  const items = new Map((await tx.items.findMany({ where: { id: { in: ids }, deleted_at: null }, include: { unit_conversions: true, tax_rates: true } })).map((i) => [i.id, i]));
  const own = new Map(supplierId ? (await tx.supplier_items.findMany({ where: { supplier_id: supplierId, item_id: { in: ids } } })).map((s) => [s.item_id, s.price]) : []);
  const rates = await tx.tax_rates.findMany({ where: { deleted_at: null, is_active: true } });
  const accounts = new Set((await tx.accounts.findMany({ where: LINE_ACCOUNTS, select: { id: true } })).map((a) => a.id));
  const round = (d: Dec) => d.toDecimalPlaces(decimals, D.ROUND_HALF_UP);
  let gross = new D(0), net = new D(0), tax = new D(0);
  const lines = input.map((l, n): CostedLine => {
    const item = l.item_id ? items.get(l.item_id) : null;
    if (l.item_id && !item) throw new BadRequestException(`Line ${n + 1}: this item does not exist any more`);
    if (!item && (!l.account_id || !l.description)) throw new BadRequestException(`Line ${n + 1}: choose an item, or a description and an account`);
    if (l.account_id && !accounts.has(l.account_id)) throw new BadRequestException(`Line ${n + 1}: choose an account`);
    const factor = !item || l.unit_id === item.base_unit_id ? new D(1) : item.unit_conversions.find((c) => c.unit_id === l.unit_id)?.factor;
    if (!factor) throw new BadRequestException(`${item!.name} does not have this unit`);
    const quantity = new D(l.quantity);
    if (quantity.lte(0)) throw new BadRequestException(`Line ${n + 1}: the quantity must be more than 0`);
    const unit_price = l.unit_price ? new D(l.unit_price) : item ? round((own.get(item.id) ?? item.purchase_price).mul(factor)) : new D(0);
    const rate = (l.tax_rate_id ? rates.find((r) => r.id === l.tax_rate_id) : undefined) ?? item?.tax_rates ?? rates.find((r) => r.is_default);
    const discount = new D(l.discount_percent || 0);
    const before = round(quantity.mul(unit_price));
    const line_total = round(before.mul(new D(100).minus(discount)).div(100));
    const tax_amount = round(line_total.mul(rate?.percent ?? 0).div(100));
    gross = gross.plus(before); net = net.plus(line_total); tax = tax.plus(tax_amount);
    return {
      item_id: item?.id ?? null, unit_id: item ? l.unit_id! : null, unit_factor: factor, description: l.description?.trim() || item!.name, quantity, unit_price, discount_percent: discount, tax_rate_id: rate?.id ?? null, tax_percent: rate?.percent ?? new D(0), tax_amount, line_total,
      account_id: l.account_id ?? null, purchase_order_item_id: l.purchase_order_item_id ?? null, goods_receipt_item_id: l.goods_receipt_item_id ?? null,
    };
  });
  return { lines, totals: { subtotal: gross, discount_total: gross.minus(net), tax_total: tax, total: net.plus(tax) } };
}
