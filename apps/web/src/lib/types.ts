export interface Named { id: string; name: string }
export interface Unit extends Named { symbol: string; allow_fraction: boolean }
export interface Pack { unit_id: string; name: string; symbol: string; factor: string; selling_price: string | null; /** Its own price, or worked out from the unit price. */ price: string }
export interface Item extends Named {
  sku: string; name_ar: string | null; description: string | null; category: Named; brand: Named | null; unit: Unit; category_id: string; brand_id: string | null; base_unit_id: string; selling_price: string; purchase_price?: string;
  track_expiry: boolean; track_stock: boolean; shelf_life_days: number | null; storage: string | null; origin_country: string | null; weight_kg: string | null; hs_code: string | null; photo_url: string | null; part_number: string | null; warranty_months: number | null; length_cm: string | null; width_cm: string | null; height_cm: string | null; reorder_level: string; reorder_quantity: string; tax_rate_id: string | null; is_active: boolean;
  barcodes: { barcode: string; unit_id: string | null }[]; packs: Pack[]; variant_base: string | null; variant_options: Record<string, string> | null; variants?: { id: string; name: string; sku: string; options: Record<string, string>; selling_price: string; is_active: boolean; on_hand?: string }[];
  alternatives?: { id: string; name: string; sku: string; selling_price: string; unit: string; is_active: boolean; on_hand: string | null; free: string | null }[];
  price_history?: { id: string; field: string; old_value: string | null; new_value: string; created_at: string }[];
}
export interface Customer extends Named {
  code: string; name_ar: string | null; phone: string | null; email: string | null; whatsapp: string | null; cr_number: string | null; tax_number: string | null; group_id: string | null; price_list_id: string | null; salesman_id: string | null; branch_id: string | null;
  payment_terms_days: number; credit_limit: string; document_language: 'en' | 'ar' | null; notes: string | null; is_active: boolean; salesman: string | null; balance?: string;
}
/** Units an item is sold in: its own, then its packs. */
export const unitsOf = (i: Item) => [{ id: i.unit.id, name: i.unit.name, symbol: i.unit.symbol, factor: '1' }, ...i.packs.map((p) => ({ id: p.unit_id, name: p.name, symbol: p.symbol, factor: p.factor }))];
