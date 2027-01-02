/**
 * The one list of modules. Sidebar, permissions, API access, buttons on other pages and agent
 * tools are all derived from it, so disabling a module removes every trace of it at once.
 */
export const ACTIONS = ['view', 'create', 'edit', 'delete', 'approve', 'send', 'export'] as const;
export type Action = (typeof ACTIONS)[number];

export interface ModuleDef {
  key: string;
  name: string;
  group: string;
  path: string;
  actions: readonly Action[];
  /** Cannot be disabled. */
  core?: boolean;
  /** Disabled whenever one of these is disabled. */
  dependsOn?: string[];
  /** Build phase that delivers the page. */
  phase: number;
}

export const GROUPS = [
  { key: 'home', name: 'Home' },
  { key: 'crm', name: 'CRM' },
  { key: 'sales', name: 'Sales' },
  { key: 'purchases', name: 'Purchases' },
  { key: 'inventory', name: 'Inventory' },
  { key: 'van', name: 'Van Sales & Fleet' },
  { key: 'accounts', name: 'Accounts' },
  { key: 'reports', name: 'Reports' },
  { key: 'ai', name: 'AI' },
  { key: 'automation', name: 'Automation' },
  { key: 'settings', name: 'Settings' },
] as const;

const DOC = ACTIONS;
const MASTER = ['view', 'create', 'edit', 'delete', 'export'] as const;
const PAGE = ['view', 'export'] as const;
const CONFIG = ['view', 'edit'] as const;

type Extra = Pick<ModuleDef, 'core' | 'dependsOn'>;
const m = (group: string, phase: number, key: string, name: string, actions: readonly Action[], extra: Extra = {}): ModuleDef => ({
  key, name, group, actions, phase, path: `/${key.replaceAll('_', '-')}`, ...extra,
});

export const MODULES: ModuleDef[] = [
  m('home', 1, 'dashboard', 'Dashboard', ['view'], { core: true }),
  m('home', 2, 'approvals', 'Approvals', ['view', 'approve'], { core: true }),
  m('home', 2, 'tasks', 'Tasks & Reminders', MASTER),

  m('crm', 6, 'inbox', 'Inbox', ['view', 'send'], { dependsOn: ['whatsapp'] }),
  m('crm', 2, 'enquiries', 'Enquiries', MASTER),
  m('crm', 2, 'follow_ups', 'Follow-ups', DOC, { dependsOn: ['quotations'] }),
  m('crm', 2, 'customers', 'Customers', MASTER, { core: true }),
  m('crm', 9, 'customer_portal', 'Customer Portal', ['view', 'create', 'edit']),

  m('sales', 2, 'quotations', 'Quotations', DOC),
  m('sales', 2, 'sales_orders', 'Sales Orders', DOC),
  m('sales', 10, 'take_orders', 'Take Orders', ['view', 'create'], { dependsOn: ['sales_orders'] }),
  m('sales', 3, 'delivery_notes', 'Delivery Notes', DOC, { dependsOn: ['stock'] }),
  m('sales', 2, 'invoices', 'Invoices', DOC),
  m('sales', 6, 'recurring_invoices', 'Recurring Invoices', MASTER, { dependsOn: ['invoices'] }),
  m('sales', 4, 'payments_received', 'Payments Received', DOC, { dependsOn: ['invoices'] }),
  m('sales', 4, 'credit_notes', 'Credit Notes & Returns', DOC, { dependsOn: ['invoices'] }),

  m('purchases', 3, 'suppliers', 'Suppliers', MASTER),
  m('purchases', 3, 'purchase_orders', 'Purchase Orders', DOC, { dependsOn: ['suppliers'] }),
  m('purchases', 3, 'goods_receipts', 'Goods Receipt', DOC, { dependsOn: ['suppliers', 'stock'] }),
  m('purchases', 3, 'bills', 'Bills', DOC, { dependsOn: ['suppliers'] }),
  m('purchases', 4, 'payments_made', 'Payments Made', DOC, { dependsOn: ['bills'] }),
  m('purchases', 4, 'supplier_credits', 'Supplier Credits', DOC, { dependsOn: ['bills'] }),

  m('inventory', 10, 'store_orders', 'Store Orders', ['view', 'edit'], { dependsOn: ['sales_orders', 'delivery_notes'] }),
  m('inventory', 2, 'items', 'Items', MASTER, { core: true }),
  m('inventory', 3, 'stock', 'Stock', PAGE),
  m('inventory', 3, 'batches', 'Batches & Expiry', MASTER, { dependsOn: ['stock'] }),
  m('inventory', 3, 'transfers', 'Transfers', DOC, { dependsOn: ['stock'] }),
  m('inventory', 3, 'stock_counts', 'Adjustments & Stock Count', DOC, { dependsOn: ['stock'] }),
  m('inventory', 2, 'price_lists', 'Price Lists', MASTER),

  m('van', 5, 'van_loading', 'Van Loading', DOC, { dependsOn: ['van_sales'] }),
  m('van', 5, 'van_sales', 'Van Sales', DOC, { dependsOn: ['vehicles', 'stock', 'invoices'] }),
  m('van', 5, 'van_settlement', 'Van Settlement', DOC, { dependsOn: ['van_sales'] }),
  m('van', 5, 'routes', 'Routes', MASTER, { dependsOn: ['vehicles'] }),
  m('van', 5, 'trips', 'Trips', MASTER, { dependsOn: ['vehicles'] }),
  m('van', 5, 'vehicles', 'Vehicles & Drivers', MASTER),
  m('van', 5, 'live_tracking', 'Live Tracking', ['view'], { dependsOn: ['trips'] }),

  m('accounts', 4, 'chart_of_accounts', 'Chart of Accounts', MASTER, { core: true }),
  m('accounts', 4, 'banking', 'Banking', MASTER),
  m('accounts', 4, 'daily_collections', 'Daily Collections', PAGE, { dependsOn: ['payments_received'] }),
  m('accounts', 4, 'cheques', 'Cheques (PDC)', MASTER, { dependsOn: ['banking'] }),
  m('accounts', 4, 'expenses', 'Expenses', DOC),
  m('accounts', 4, 'journals', 'Journals', DOC),
  m('accounts', 6, 'recurring_journals', 'Recurring Journals', MASTER, { dependsOn: ['journals'] }),
  m('accounts', 4, 'period_closing', 'Period Closing', ['view', 'approve']),
  m('accounts', 4, 'day_closing', 'Day Closing', ['view', 'create', 'approve']),

  m('reports', 4, 'financial_reports', 'Financial', PAGE),
  m('reports', 4, 'ageing_reports', 'Receivables & Payables', PAGE),
  m('reports', 4, 'sales_reports', 'Sales Reports', PAGE, { dependsOn: ['invoices'] }),
  m('reports', 4, 'sales_performance', 'Sales Performance', ['view', 'edit', 'export'], { dependsOn: ['invoices'] }),
  m('reports', 4, 'inventory_reports', 'Inventory Reports', PAGE, { dependsOn: ['stock'] }),
  m('reports', 6, 'daily_report', 'Daily Report', CONFIG, { dependsOn: ['day_closing'] }),
  m('reports', 5, 'van_reports', 'Van & Fleet Reports', PAGE, { dependsOn: ['vehicles'] }),

  m('ai', 7, 'ask', 'Ask', ['view']),
  m('ai', 11, 'knowledge', 'Knowledge', ['view', 'create', 'edit', 'delete']),
  m('ai', 7, 'agents', 'Agents', CONFIG),
  m('ai', 7, 'agent_activity', 'Agent Activity', PAGE, { dependsOn: ['agents'] }),

  m('automation', 6, 'whatsapp', 'WhatsApp', MASTER),
  m('automation', 6, 'message_log', 'Message Log', ['view', 'approve', 'export']),
  m('automation', 6, 'automation_rules', 'Rules', CONFIG),

  m('settings', 1, 'company', 'Company', CONFIG, { core: true }),
  m('settings', 1, 'users', 'Users & Roles', MASTER, { core: true }),
  m('settings', 1, 'modules', 'Modules & Sidebar', CONFIG, { core: true }),
  m('settings', 2, 'templates', 'Templates', CONFIG, { core: true }),
  m('settings', 3, 'import_export', 'Import & Export', ['view'], { core: true }),
  m('settings', 1, 'approval_rules', 'Approval Rules', MASTER, { core: true }),
  m('settings', 2, 'trash', 'Trash', CONFIG, { core: true }),
  m('settings', 1, 'audit_log', 'Audit Log', PAGE, { core: true }),
];

export const MODULE_BY_KEY = new Map(MODULES.map((x) => [x.key, x]));

/** Things one module shows on another module's page. Each is visible only when `needs` is allowed. */
export interface LinkDef {
  page: string;
  key: string;
  label: string;
  kind: 'button' | 'tab' | 'card' | 'agent';
  needs: [string, Action];
}
export const LINKS: LinkDef[] = [
  { page: 'enquiries', key: 'create_quotation', label: 'Create quotation', kind: 'button', needs: ['quotations', 'create'] },
  { page: 'quotations', key: 'to_sales_order', label: 'Convert to sales order', kind: 'button', needs: ['sales_orders', 'create'] },
  { page: 'quotations', key: 'to_invoice', label: 'Convert to invoice', kind: 'button', needs: ['invoices', 'create'] },
  { page: 'quotations', key: 'create_po', label: 'Create PO', kind: 'button', needs: ['purchase_orders', 'create'] },
  { page: 'sales_orders', key: 'create_po', label: 'Create PO', kind: 'button', needs: ['purchase_orders', 'create'] },
  { page: 'sales_orders', key: 'to_delivery', label: 'Create delivery note', kind: 'button', needs: ['delivery_notes', 'create'] },
  { page: 'sales_orders', key: 'to_invoice', label: 'Create invoice', kind: 'button', needs: ['invoices', 'create'] },
  { page: 'delivery_notes', key: 'to_invoice', label: 'Create invoice', kind: 'button', needs: ['invoices', 'create'] },
  { page: 'invoices', key: 'record_payment', label: 'Record payment', kind: 'button', needs: ['payments_received', 'create'] },
  { page: 'invoices', key: 'repeat', label: 'Make recurring', kind: 'button', needs: ['recurring_invoices', 'create'] },
  { page: 'journals', key: 'repeat', label: 'Make recurring', kind: 'button', needs: ['recurring_journals', 'create'] },
  { page: 'invoices', key: 'credit_note', label: 'Create credit note', kind: 'button', needs: ['credit_notes', 'create'] },
  { page: 'purchase_orders', key: 'to_receipt', label: 'Receive goods', kind: 'button', needs: ['goods_receipts', 'create'] },
  { page: 'purchase_orders', key: 'to_bill', label: 'Create bill', kind: 'button', needs: ['bills', 'create'] },
  { page: 'goods_receipts', key: 'to_bill', label: 'Create bill', kind: 'button', needs: ['bills', 'create'] },
  { page: 'bills', key: 'record_payment', label: 'Record payment', kind: 'button', needs: ['payments_made', 'create'] },
  { page: 'customers', key: 'quotations', label: 'Quotations', kind: 'tab', needs: ['quotations', 'view'] },
  { page: 'customers', key: 'sales_orders', label: 'Sales orders', kind: 'tab', needs: ['sales_orders', 'view'] },
  { page: 'customers', key: 'invoices', label: 'Invoices', kind: 'tab', needs: ['invoices', 'view'] },
  { page: 'customers', key: 'payments', label: 'Payments', kind: 'tab', needs: ['payments_received', 'view'] },
  { page: 'suppliers', key: 'purchase_orders', label: 'Purchase orders', kind: 'tab', needs: ['purchase_orders', 'view'] },
  { page: 'suppliers', key: 'bills', label: 'Bills', kind: 'tab', needs: ['bills', 'view'] },
  { page: 'items', key: 'stock', label: 'Stock', kind: 'tab', needs: ['stock', 'view'] },
  { page: 'items', key: 'batches', label: 'Batches', kind: 'tab', needs: ['batches', 'view'] },
  { page: 'dashboard', key: 'enquiries', label: 'Open enquiries', kind: 'card', needs: ['enquiries', 'view'] },
  { page: 'dashboard', key: 'quotations', label: 'Quotations awaiting reply', kind: 'card', needs: ['quotations', 'view'] },
  { page: 'dashboard', key: 'invoices', label: 'Unpaid invoices', kind: 'card', needs: ['invoices', 'view'] },
  { page: 'dashboard', key: 'purchase_orders', label: 'Open purchase orders', kind: 'card', needs: ['purchase_orders', 'view'] },
  { page: 'dashboard', key: 'bills', label: 'Unpaid bills', kind: 'card', needs: ['bills', 'view'] },
  { page: 'agents', key: 'purchase', label: 'Purchase agent', kind: 'agent', needs: ['purchase_orders', 'view'] },
  { page: 'agents', key: 'quotation', label: 'Quotation agent', kind: 'agent', needs: ['quotations', 'view'] },
  { page: 'agents', key: 'invoice', label: 'Invoice agent', kind: 'agent', needs: ['invoices', 'view'] },
];

export type ModuleState = 'enabled' | 'hidden' | 'disabled';

/** Modules that actually work: in the plan, not disabled, and with every dependency working too. */
export function effectiveModules(states: ReadonlyMap<string, ModuleState>, planKeys: readonly string[]): Set<string> {
  const on = new Set(
    MODULES.filter((x) => x.core || ((planKeys.length === 0 || planKeys.includes(x.key)) && states.get(x.key) !== 'disabled')).map((x) => x.key),
  );
  for (let changed = true; changed; ) {
    changed = false;
    for (const x of MODULES) {
      if (on.has(x.key) && !x.core && x.dependsOn?.some((d) => !on.has(d))) changed = on.delete(x.key);
    }
  }
  return on;
}

/** Every module that stops working when `key` is disabled (not counting `key`). */
export function dependentsOf(key: string): string[] {
  const all = effectiveModules(new Map(), []);
  const without = effectiveModules(new Map([[key, 'disabled']]), []);
  return [...all].filter((k) => k !== key && !without.has(k));
}

export const perm = (module: string, action: Action) => `${module}:${action}`;
export const ALL_PERMISSIONS = MODULES.flatMap((x) => x.actions.map((a) => perm(x.key, a)));

/** Optional modules turned off for a sector when its company is created. */
export const SECTORS: Record<string, { name: string; off: string[] }> = {
  general: { name: 'General trading', off: [] },
  plastic: { name: 'Plastic & packaging', off: ['batches'] },
  food: { name: 'Food & beverages', off: [] },
  building: { name: 'Building materials', off: ['batches'] },
  cleaning: { name: 'Cleaning & hygiene', off: ['batches'] },
  horeca: { name: 'Restaurant & hotel supply', off: [] },
  office: { name: 'Office & stationery', off: ['batches', 'van_sales'] },
  electrical: { name: 'Electrical, plumbing & spare parts', off: ['batches', 'van_sales'] },
  safety: { name: 'Safety & uniforms', off: ['batches', 'van_sales'] },
};
