import { BadRequestException } from '@nestjs/common';
import { Prisma, type Tx } from '../db.js';

const D = Prisma.Decimal;
type Dec = Prisma.Decimal;
export interface LineInput { item_id: string; unit_id: string; description?: string | null; quantity: string; unit_price?: string | null; discount_percent?: string; tax_rate_id?: string | null; sales_order_item_id?: string }
export interface Line {
  item_id: string; unit_id: string; unit_factor: Dec; description: string; quantity: Dec; unit_price: Dec; discount_percent: Dec;
  tax_rate_id: string | null; tax_percent: Dec; tax_amount: Dec; line_total: Dec; unit_cost: Dec; sales_order_item_id?: string;
}
export interface Priced {
  lines: Line[]; subtotal: Dec; discount_total: Dec; tax_total: Dec; total: Dec; margin_percent: Dec | null; below_cost: boolean; max_discount: Dec;
}

/**
 * Prices a document. Prices, tax, cost and totals always come from here, never from the browser or an AI.
 * Price order: the customer's price list, their group's list, the pack's own price, the item's selling price.
 */
export async function priceLines(tx: Tx, customerId: string | null, date: Date, input: LineInput[], decimals: number, inactive = false): Promise<Priced> {
  const items = new Map(
    (await tx.items.findMany({ where: { id: { in: input.map((l) => l.item_id) }, deleted_at: null }, include: { unit_conversions: true, item_unit_prices: true, tax_rates: true, units: { select: { name: true } } } })).map((i) => [i.id, i]),
  );
  const customer = customerId ? await tx.customers.findUnique({ where: { id: customerId }, select: { price_list_id: true, customer_groups: { select: { price_list_id: true } } } }) : null;
  const listIds = [customer?.price_list_id, customer?.customer_groups?.price_list_id].filter((x): x is string => !!x);
  const listed = listIds.length
    ? await tx.price_list_items.findMany({
        where: { item_id: { in: [...items.keys()] }, price_lists: { id: { in: listIds }, is_active: true, deleted_at: null, AND: [{ OR: [{ valid_from: null }, { valid_from: { lte: date } }] }, { OR: [{ valid_to: null }, { valid_to: { gte: date } }] }] } },
        orderBy: { min_quantity: 'desc' },
      })
    : [];
  const rates = await tx.tax_rates.findMany({ where: { deleted_at: null, is_active: true } });
  const defaultRate = rates.find((r) => r.is_default);
  const round = (d: Dec) => d.toDecimalPlaces(decimals, D.ROUND_HALF_UP);

  let gross = new D(0), net = new D(0), tax = new D(0), cost = new D(0), maxDiscount = new D(0);
  let belowCost = false;
  const lines = input.map((l, n): Line => {
    const item = items.get(l.item_id);
    if (!item) throw new BadRequestException(`Line ${n + 1}: this item does not exist any more`);
    if (!item.is_active && !inactive) throw new BadRequestException(`${item.name} is inactive`);
    const factor = l.unit_id === item.base_unit_id ? new D(1) : item.unit_conversions.find((c) => c.unit_id === l.unit_id)?.factor;
    if (!factor) throw new BadRequestException(`${item.name} is not sold in this unit`);
    const quantity = new D(l.quantity);
    if (quantity.lte(0)) throw new BadRequestException(`${item.name}: the quantity must be more than 0`);

    const fromLists = () => {
      for (const id of listIds) {
        const own = listed.filter((p) => p.price_list_id === id && p.item_id === item.id);
        const exact = own.find((p) => p.unit_id === l.unit_id && p.min_quantity.lte(quantity));
        if (exact) return exact.price;
        const base = own.find((p) => p.unit_id === item.base_unit_id && p.min_quantity.lte(quantity.mul(factor)));
        if (base) return base.price.mul(factor);
      }
      return null;
    };
    const unit_price = l.unit_price != null && l.unit_price !== '' ? new D(l.unit_price) : round(fromLists() ?? item.item_unit_prices.find((p) => p.unit_id === l.unit_id)?.selling_price ?? item.selling_price.mul(factor));
    const discount = new D(l.discount_percent || 0);
    const rate = (l.tax_rate_id ? rates.find((r) => r.id === l.tax_rate_id) : undefined) ?? item.tax_rates ?? defaultRate;
    const before = round(quantity.mul(unit_price));
    const line_total = round(before.mul(new D(100).minus(discount)).div(100));
    const tax_amount = round(line_total.mul(rate?.percent ?? 0).div(100));
    const unit_cost = (item.average_cost.gt(0) ? item.average_cost : item.purchase_price).mul(factor);
    const lineCost = unit_cost.mul(quantity);
    gross = gross.plus(before); net = net.plus(line_total); tax = tax.plus(tax_amount); cost = cost.plus(lineCost);
    if (discount.gt(maxDiscount)) maxDiscount = discount;
    if (line_total.lt(lineCost)) belowCost = true;
    return {
      item_id: item.id, unit_id: l.unit_id, unit_factor: factor, description: l.description?.trim() || item.name, quantity, unit_price, discount_percent: discount,
      tax_rate_id: rate?.id ?? null, tax_percent: rate?.percent ?? new D(0), tax_amount, line_total, unit_cost, sales_order_item_id: l.sales_order_item_id,
    };
  });
  return {
    lines, subtotal: gross, discount_total: gross.minus(net), tax_total: tax, total: net.plus(tax), max_discount: maxDiscount, below_cost: belowCost,
    margin_percent: net.gt(0) ? D.max(net.minus(cost).div(net).mul(100), -99999).toDecimalPlaces(4) : null,
  };
}
