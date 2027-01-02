import type { Tx } from '../db.js';
import { ACTIONS, MODULE_BY_KEY, MODULES, SECTORS, type Action } from '../modules.registry.js';

type Grant = [modules: string[], actions: readonly Action[]];
interface RoleSeed { key: string; name: string; description: string; own?: boolean; cost?: boolean; grants: Grant[] }

const group = (...g: string[]) => MODULES.filter((m) => g.includes(m.group)).map((m) => m.key);
const ALL = ACTIONS;
const WORK: Action[] = ['view', 'create', 'edit'];
const HOME = ['dashboard', 'tasks'];

/** Everyone may ask the assistant, and read the company's documents that are meant for them. It only knows and does what the role allows. */
export const ROLE_SEEDS: RoleSeed[] = [
  { key: 'admin', name: 'Admin', description: 'Everything except changing the owner', cost: true, grants: [[MODULES.map((m) => m.key), ALL]] },
  { key: 'sales_manager', name: 'Sales Manager', description: 'CRM, sales, price lists and team approvals', cost: true,
    grants: [[[...HOME, 'approvals'], ALL], [group('crm', 'sales'), ALL], [['price_lists', 'sales_performance', 'store_orders'], ALL], [['routes', 'trips'], [...WORK, 'delete']], [['agent_activity', 'items', 'stock', 'sales_reports', 'ageing_reports', 'van_sales', 'van_loading', 'van_settlement', 'live_tracking', 'van_reports', 'vehicles'], ['view', 'export']], [['whatsapp', 'message_log', 'automation_rules'], ['view', 'approve', 'export']]] },
  { key: 'salesman', name: 'Salesman', description: 'Own customers, enquiries, quotations and orders; no cost prices', own: true,
    grants: [[HOME, WORK], [['inbox', 'customers', 'enquiries', 'follow_ups', 'quotations', 'sales_orders'], [...WORK, 'send']], [['customer_portal', 'take_orders'], ['view', 'create']], [['invoices', 'items', 'stock', 'price_lists', 'sales_performance'], ['view']]] },
  { key: 'van_salesman', name: 'Van Salesman', description: 'Own route, orders, van stock, van invoices and settlement; no cost prices', own: true,
    grants: [[['dashboard', 'customers', 'items', 'routes', 'price_lists', 'sales_performance'], ['view']], [['van_loading', 'van_sales', 'van_settlement', 'payments_received'], [...WORK, 'send']], [['take_orders'], ['view', 'create']]] },
  { key: 'purchase', name: 'Purchase', description: 'Suppliers, purchase orders, goods receipt and bills', cost: true,
    grants: [[HOME, WORK], [['suppliers', 'purchase_orders', 'goods_receipts', 'bills', 'supplier_credits'], [...WORK, 'send', 'export']], [['items', 'stock', 'batches'], ['view', 'export']], [['inbox'], ['view', 'send']]] },
  { key: 'storekeeper', name: 'Storekeeper', description: 'Inventory, goods receipt, preparing orders and delivery; no prices',
    grants: [[HOME, WORK], [['goods_receipts', 'delivery_notes', 'batches', 'transfers', 'stock_counts', 'van_loading', 'store_orders'], WORK], [['items', 'stock'], ['view']]] },
  { key: 'accountant', name: 'Accountant', description: 'Accounts, invoices, payments and reports', cost: true,
    grants: [[HOME, WORK], [group('accounts', 'reports'), ALL], [['invoices', 'payments_received', 'credit_notes', 'bills', 'payments_made', 'supplier_credits'], ALL], [['approvals', 'van_settlement'], ALL], [['vehicles'], WORK], [['agent_activity', 'customers', 'suppliers', 'sales_orders', 'purchase_orders', 'van_sales', 'van_loading'], ['view', 'export']], [['inbox', 'whatsapp', 'message_log', 'automation_rules', 'recurring_invoices'], ['view', 'create', 'edit', 'delete', 'approve', 'send', 'export']]] },
  { key: 'driver', name: 'Driver', description: 'Own trips and deliveries', own: true, grants: [[['trips', 'delivery_notes'], ['view', 'edit']]] },
  { key: 'viewer', name: 'Viewer / Auditor', description: 'Can look, cannot change', cost: true, grants: [[MODULES.filter((m) => m.group !== 'settings' || m.key === 'audit_log').map((m) => m.key), ['view', 'export']]] },
];

/** The rights a role starts with, as "module:action". */
export const seedKeys = (r: RoleSeed) => [...new Set(['ask:view', 'knowledge:view', ...r.grants.flatMap(([mods, actions]) => mods.flatMap((k) => (MODULE_BY_KEY.get(k)?.actions ?? []).filter((a) => actions.includes(a)).map((a) => `${k}:${a}`)))])];

/** code, English name, Arabic name, type, system key */
const ACCOUNTS: [string, string, string, string, string][] = [
  ['1000', 'Cash', 'النقدية', 'asset', 'cash'],
  ['1010', 'Petty Cash', 'العهدة النقدية', 'asset', 'petty_cash'],
  ['1020', 'Van Cash', 'نقدية السيارات', 'asset', 'van_cash'],
  ['1100', 'Bank', 'البنك', 'asset', 'bank'],
  ['1200', 'Accounts Receivable', 'الذمم المدينة', 'asset', 'receivable'],
  ['1210', 'PDC Receivable', 'شيكات آجلة مستلمة', 'asset', 'pdc_receivable'],
  ['1300', 'Inventory', 'المخزون', 'asset', 'inventory'],
  ['1400', 'Tax Receivable', 'ضريبة مدينة', 'asset', 'tax_receivable'],
  ['1500', 'Fixed Assets', 'الأصول الثابتة', 'asset', 'fixed_assets'],
  ['2000', 'Accounts Payable', 'الذمم الدائنة', 'liability', 'payable'],
  ['2010', 'PDC Payable', 'شيكات آجلة صادرة', 'liability', 'pdc_payable'],
  ['2100', 'GRN Clearing', 'تسوية استلام البضائع', 'liability', 'grn_clearing'],
  ['2200', 'Tax Payable', 'ضريبة مستحقة', 'liability', 'tax_payable'],
  ['2300', 'Customer Advances', 'دفعات مقدمة من العملاء', 'liability', 'customer_advances'],
  ['3000', "Owner's Equity", 'حقوق المالك', 'equity', 'equity'],
  ['3100', 'Retained Earnings', 'الأرباح المحتجزة', 'equity', 'retained_earnings'],
  ['3200', 'Opening Balance Equity', 'أرصدة افتتاحية', 'equity', 'opening_equity'],
  ['4000', 'Sales', 'المبيعات', 'income', 'sales'],
  ['4100', 'Sales Returns', 'مردودات المبيعات', 'income', 'sales_returns'],
  ['4200', 'Other Income', 'إيرادات أخرى', 'income', 'other_income'],
  ['5000', 'Cost of Goods Sold', 'تكلفة البضاعة المباعة', 'expense', 'cogs'],
  ['5100', 'Stock Loss', 'خسائر المخزون', 'expense', 'stock_loss'],
  ['5200', 'Exchange Gain / Loss', 'فروقات العملة', 'expense', 'exchange'],
  ['5300', 'Cash Difference', 'فروقات النقدية', 'expense', 'cash_difference'],
  ['6000', 'Salaries', 'الرواتب', 'expense', 'salaries'],
  ['6100', 'Rent', 'الإيجار', 'expense', 'rent'],
  ['6200', 'Vehicle Expense', 'مصاريف السيارات', 'expense', 'vehicle_expense'],
  ['6300', 'Utilities', 'الخدمات', 'expense', 'utilities'],
  ['6900', 'General Expense', 'مصاريف عامة', 'expense', 'general_expense'],
];
const UNITS: [string, string, boolean][] = [
  ['Piece', 'pc', false], ['Pack', 'pack', false], ['Carton', 'ctn', false], ['Pallet', 'plt', false],
  ['Kilogram', 'kg', true], ['Litre', 'L', true], ['Metre', 'm', true], ['Sheet', 'sheet', false], ['Ton', 't', true],
];
export const SEQUENCES: Record<string, string> = {
  customer: 'CUS-', supplier: 'SUP-', item: 'ITM-', enquiry: 'ENQ-', quotation: 'QT-', sales_order: 'SO-', delivery_note: 'DN-', invoice: 'INV-',
  credit_note: 'CN-', payment_received: 'RCP-', purchase_order: 'PO-', goods_receipt: 'GRN-', bill: 'BILL-', payment_made: 'PAY-', supplier_credit: 'SC-', refund: 'RF-',
  journal: 'JV-', expense: 'EXP-', stock_transfer: 'TRF-', stock_count: 'CNT-', van_load: 'VL-', van_settlement: 'VS-', trip: 'TRP-',
};

/** First data of a new company. Runs inside the transaction that creates it, scoped to it. */
export async function provisionCompany(tx: Tx, company: { id: string; name: string; sector: string }, currency: string, planId: string) {
  const company_id = company.id;
  await tx.subscriptions.create({ data: { company_id, plan_id: planId } });
  await tx.company_settings.create({ data: { company_id, currency } });
  const branch = await tx.branches.create({ data: { company_id, name: 'Main branch', code: 'MAIN', is_default: true } });
  await tx.warehouses.create({ data: { company_id, name: 'Main warehouse', code: 'MAIN', branch_id: branch.id } });
  await tx.sending_rules.create({ data: { company_id } });
  await tx.tax_rates.create({ data: { company_id, name: 'No tax', percent: 0, is_default: true } });
  await tx.categories.createMany({ data: [{ company_id, name: 'General' }, { company_id, name: 'Food', track_expiry_default: true }] });
  await tx.units.createMany({ data: UNITS.map(([name, symbol, allow_fraction]) => ({ company_id, name, symbol, allow_fraction })) });
  await tx.accounts.createMany({ data: ACCOUNTS.map(([code, name, name_ar, type, system_key]) => ({ company_id, code, name, name_ar, type, system_key })) });
  const money = await tx.accounts.findMany({ where: { system_key: { in: ['cash', 'petty_cash', 'bank'] } } });
  await tx.bank_accounts.createMany({ data: money.map((a) => ({ company_id, account_id: a.id, name: a.name, kind: a.system_key! })) });
  await tx.number_sequences.createMany({ data: Object.entries(SEQUENCES).map(([document_type, prefix]) => ({ company_id, document_type, prefix })) });
  await tx.company_modules.createMany({ data: (SECTORS[company.sector]?.off ?? []).map((module_key) => ({ company_id, module_key, state: 'disabled' })) });
  for (const r of ROLE_SEEDS) {
    const role = await tx.roles.create({
      data: { company_id, name: r.name, description: r.description, system_key: r.key, own_records_only: !!r.own, can_see_cost: !!r.cost, approve_limit: r.grants.some(([, a]) => a.includes('approve')) ? null : 0 },
    });
    const keys = seedKeys(r);
    await tx.role_permissions.createMany({ data: keys.map((k) => ({ company_id, role_id: role.id, module_key: k.split(':')[0]!, action: k.split(':')[1]! })) });
  }
}
