import writeXlsxFile, { type Row } from 'write-excel-file/node';

export const ENTITIES = ['items', 'customers', 'suppliers', 'price_lists', 'unpaid_invoices', 'unpaid_bills', 'customer_advances', 'supplier_advances'] as const;
export type Entity = (typeof ENTITIES)[number];
/** name, required, other names people use in their files, what to write, example */
interface Column { key: string; required: boolean; aliases: string[]; help: string; example: string }
const c = (key: string, required: boolean, aliases: string[], help: string, example: string): Column => ({ key, required, aliases, help, example });

/** The one description of an import file: the template, the guide inside it and the column matching all come from here. */
export const COLUMNS: Record<Entity, Column[]> = {
  items: [
    c('name', true, ['item', 'item name', 'product', 'product name'], 'Text, up to 200 letters', 'Paper Cup 500ml'),
    c('sku', false, ['code', 'item code', 'product code'], 'Your own code, once per item. Made automatically when empty', 'CUP-500'),
    c('unit', true, ['uom', 'base unit'], 'The smallest unit you sell, as named in your units: Piece, Pack, Carton, Kilogram…', 'Piece'),
    c('selling_price', true, ['price', 'sales price', 'rate', 'sale price'], 'Price of one unit, more than 0', '1.50'),
    c('purchase_price', true, ['cost', 'cost price', 'buying price'], 'Cost of one unit, more than 0', '1.00'),
    c('category', false, ['group'], 'A new category is added when it does not exist', 'Cups'),
    c('barcode', false, ['ean', 'upc'], 'Once per item. Format the column as text in Excel', '6291234567890'),
    c('name_ar', false, ['arabic name', 'name in arabic'], 'Name for Arabic documents', 'كوب ورقي'),
    c('description', false, ['details'], 'Text, up to 2,000 letters', ''),
    c('pack_unit', false, [], 'A larger unit you also sell', 'Carton'),
    c('pack_quantity', false, ['pcs per carton', 'pack size'], 'How many units one pack holds. Needed with a pack unit', '24'),
    c('pack_price', false, ['carton price'], 'Price of one pack, if it has its own', '33'),
    c('track_expiry', false, ['expiry'], 'yes or no', 'yes'),
    c('reorder_level', false, ['min stock'], 'Order again when stock falls to this', '100'),
    c('reorder_quantity', false, [], 'How many to order then', '500'),
    c('part_number', false, ['part no', 'part #', 'model', 'model number'], 'Number the maker gave it', 'LC1D09'),
    c('warranty_months', false, ['warranty'], 'How many months', '12'),
    c('weight_kg', false, ['weight'], 'Weight of one unit in kg', '0.45'),
    c('hs_code', false, [], 'Customs code', ''),
    c('origin_country', false, ['origin'], 'Two letters: QA, CN, IN…', 'CN'),
    c('variant_of', false, ['item group', 'variant group', 'parent'], 'For the same product in several sizes or colours: one name for all of them. Fill in size, colour or thickness too', 'Safety Vest'),
    c('size', false, [], 'Only with variant_of', 'L'),
    c('colour', false, ['color'], 'Only with variant_of', 'Orange'),
    c('thickness', false, ['gauge'], 'Only with variant_of', ''),
    c('opening_stock', false, ['stock', 'quantity', 'qty'], 'How many units you have now, for new items only', '240'),
    c('batch_number', false, ['batch', 'lot', 'lot number'], 'Batch of the opening stock', 'L-2026-04'),
    c('expiry_date', false, ['exp date', 'expires on', 'best before'], 'Year-month-day. Needed for opening stock of items that track expiry', '2027-10-31'),
  ],
  customers: [
    c('name', true, ['customer', 'customer name', 'company'], 'Text, up to 200 letters', 'Al Noor Trading'), c('code', false, ['customer code'], 'Your own code, once per customer. Made automatically when empty', 'C-001'),
    c('phone', false, ['mobile', 'telephone'], 'With country code', '+974 5555 1234'), c('whatsapp', false, [], 'With country code', '+974 5555 1234'), c('email', false, ['e-mail'], '', 'info@example.com'),
    c('address', false, [], '', 'Street 15'), c('city', false, [], '', 'Doha'), c('cr_number', false, ['cr', 'cr no'], 'Commercial registration', '12345'), c('tax_number', false, ['vat number', 'trn'], '', ''),
    c('credit_limit', false, ['limit'], 'Amount in your currency', '5000'), c('payment_terms_days', false, ['payment terms', 'credit days'], 'Days to pay', '30'), c('name_ar', false, ['arabic name'], '', 'النور للتجارة'), c('notes', false, ['remarks'], '', ''),
  ],
  suppliers: [
    c('name', true, ['supplier', 'supplier name', 'vendor', 'company'], 'Text, up to 200 letters', 'Gulf Packaging Factory'), c('code', false, ['supplier code', 'vendor code'], 'Your own code, once per supplier. Made automatically when empty', 'S-001'),
    c('phone', false, ['mobile', 'telephone'], 'With country code', '+974 4444 1234'), c('whatsapp', false, [], 'With country code', '+974 5555 1234'), c('email', false, ['e-mail'], '', 'sales@example.com'), c('address', false, [], '', 'Industrial Area, Doha'),
    c('cr_number', false, ['cr', 'cr no'], 'Commercial registration', '12345'), c('tax_number', false, ['vat number', 'trn'], '', ''), c('payment_terms_days', false, ['payment terms', 'credit days'], 'Days you have to pay', '30'),
    c('lead_time_days', false, ['lead time', 'delivery days'], 'Days from order to delivery', '7'), c('group_name', false, ['group'], '', 'Packaging'), c('currency', false, ['paid in'], 'Only when it is not your own, such as USD', ''), c('exchange_rate', false, ['rate'], 'What 1 of that currency is worth in yours', ''), c('notes', false, ['remarks'], '', ''),
  ],
  price_lists: [
    c('price_list', true, ['list', 'list name', 'price list name'], 'Name of the list. A new one is added when it does not exist', 'Hotels'), c('sku', true, ['item code', 'code', 'item'], 'The SKU of the item, or its full name', 'CUP-500'), c('unit', false, ['uom'], 'One of the units the item is sold in. Empty: its smallest unit', 'Carton'),
    c('price', true, ['rate', 'selling price'], 'Price of one of these units, more than 0', '30'), c('min_quantity', false, ['from quantity', 'min qty'], 'The price counts from this quantity on. Empty: 1', '1'),
  ],
  unpaid_invoices: [
    c('customer', true, ['customer name', 'customer code', 'name'], 'Name or code of a customer that is already here', 'Al Noor Trading'), c('number', true, ['invoice number', 'invoice no', 'invoice'], 'The number the invoice had', '1045'), c('date', true, ['invoice date'], 'Year-month-day', '2026-11-20'),
    c('due_date', false, ['due'], 'Year-month-day. Empty: from the payment terms of the customer', '2026-12-20'), c('amount_due', true, ['balance', 'open amount', 'unpaid', 'balance due'], 'What is still to be paid, not the full amount', '750.00'), c('full_amount', false, ['total', 'invoice total'], 'The full amount of the invoice, only to be shown', '1000.00'),
  ],
  unpaid_bills: [
    c('supplier', true, ['supplier name', 'supplier code', 'vendor', 'name'], 'Name or code of a supplier that is already here', 'Gulf Packaging Factory'), c('number', true, ['bill number', 'invoice number', 'invoice no'], 'The number on the invoice of the supplier', 'F-2231'), c('date', true, ['bill date', 'invoice date'], 'Year-month-day', '2026-11-25'),
    c('due_date', false, ['due'], 'Year-month-day. Empty: from the payment terms of the supplier', '2026-12-25'), c('amount_due', true, ['balance', 'open amount', 'unpaid', 'balance due'], 'What you still have to pay', '1200.00'), c('full_amount', false, ['total', 'bill total'], 'The full amount of the bill, only to be shown', '2000.00'),
  ],
  customer_advances: [
    c('customer', true, ['customer name', 'customer code', 'name'], 'Name or code of a customer that is already here', 'Al Noor Trading'), c('date', true, ['payment date', 'paid on'], 'Year-month-day', '2026-11-28'),
    c('amount', true, ['advance', 'balance', 'credit'], 'What is still left of the advance', '500.00'), c('reference', false, ['receipt', 'receipt number', 'number'], 'Number of the old receipt or transfer', 'R-118'),
  ],
  supplier_advances: [
    c('supplier', true, ['supplier name', 'supplier code', 'name'], 'Name or code of a supplier that is already here', 'Gulf Packaging Factory'), c('date', true, ['payment date', 'paid on'], 'Year-month-day', '2026-11-28'),
    c('amount', true, ['advance', 'balance', 'credit'], 'What is still left of the advance', '500.00'), c('reference', false, ['receipt', 'receipt number', 'number'], 'Number of the old receipt or transfer', 'R-118'),
  ],
};
const bold = (value: string, extra: object = {}) => ({ value, type: String, fontWeight: 'bold' as const, ...extra });
const cell = (value: string) => ({ value, type: String });

/** An Excel file with an empty sheet to fill in, an example, and what each column takes. Required columns carry a star. */
export async function template(entity: Entity): Promise<Buffer> {
  const cols = COLUMNS[entity];
  const head: Row = cols.map((x) => bold(x.required ? `${x.key} *` : x.key, { backgroundColor: x.required ? '#fde9c8' : '#e8ecf1' }));
  const widths = cols.map((x) => ({ width: Math.max(14, x.key.length + 4, x.example.length + 2) }));
  const guide: Row[] = [[bold('Column'), bold('Required'), bold('What to write'), bold('Example')], ...cols.map((x): Row => [cell(x.key), cell(x.required ? 'Yes' : 'No'), cell(x.help), cell(x.example)])];
  return writeXlsxFile([
    { data: [head], sheet: entity[0]!.toUpperCase() + entity.slice(1).replaceAll('_', ' '), columns: widths, stickyRowsCount: 1 },
    { data: [head, cols.map((x) => cell(x.example))], sheet: 'Example', columns: widths },
    { data: guide, sheet: 'Guide', columns: [{ width: 22 }, { width: 10 }, { width: 80 }, { width: 24 }] },
  ]).toBuffer();
}
/** Any list as one Excel sheet. Text is stored as text, so nothing in it can run as a formula. */
export function sheet(name: string, rows: Record<string, unknown>[]): Promise<Buffer> {
  const keys = Object.keys(rows[0] ?? {});
  const one = (v: unknown) => (v === null || v === undefined ? null : v instanceof Date ? cell(v.toISOString().slice(0, 10)) : typeof v === 'object' || typeof v === 'number' ? { value: Number(v), type: Number } : cell(String(v)));
  return writeXlsxFile([keys.map((k) => bold(k, { backgroundColor: '#e8ecf1' })), ...rows.map((r) => keys.map((k) => one(r[k])))] as Row[], { sheet: name.slice(0, 31), columns: keys.map((k) => ({ width: Math.max(12, k.length + 3) })), stickyRowsCount: 1 }).toBuffer();
}
