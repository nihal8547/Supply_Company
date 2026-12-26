import type { Ctx } from '../auth/context.js';
import type { Tx } from '../db.js';
import { RULES, type RuleKey } from '../messaging/rules.js';

export const MODES = ['off', 'suggest', 'approve', 'auto'] as const;
export type Mode = (typeof MODES)[number];
interface Action { key: string; name: string; about: string; modes: readonly Mode[]; start: Mode; needs: string[] }
/** Work that the message rules already do. The Agents page shows it and points there. */
interface Linked { rule: RuleKey }
export interface Agent { key: string; name: string; about: string; actions: Action[]; linked?: Linked[] }

const a = (key: string, name: string, about: string, modes: readonly Mode[], start: Mode, ...needs: string[]): Action => ({ key, name, about, modes, start, needs });
/** suggest: written down until a person accepts it. approve: made and handed in for approval. auto: made, and the approval rules decide. */
export const AGENTS: Agent[] = [
  { key: 'enquiry', name: 'Enquiry', about: 'Reads WhatsApp messages, photos and PDFs of customers and notes what they ask for', actions: [
    a('create', 'Note an enquiry', 'When it is not clear enough for a quotation, or the person is not a customer yet', ['off', 'suggest', 'auto'], 'auto', 'enquiries')] },
  { key: 'quotation', name: 'Quotation', about: 'Prepares quotations and new versions of them from what customers write', actions: [
    a('create', 'Prepare a quotation', 'Items from the message, prices from the price list. It goes out only after approval.', ['off', 'suggest', 'approve', 'auto'], 'approve', 'quotations'),
    a('revise', 'Prepare a new version', 'When the customer asks for a change. Every version needs its own approval.', ['off', 'suggest', 'approve', 'auto'], 'approve', 'quotations')] },
  { key: 'order', name: 'Order', about: 'Turns an accepted quotation, or an LPO, into a sales order', actions: [
    a('create', 'Prepare a sales order', 'An LPO is compared with the quotation, and every difference is shown to the person who approves', ['off', 'suggest', 'approve'], 'approve', 'sales_orders', 'quotations')] },
  { key: 'inventory', name: 'Inventory', about: 'Looks at the stock every morning', actions: [
    a('check', 'Morning stock check', 'Low stock, goods that expire soon and goods that do not move', ['off', 'suggest'], 'suggest', 'stock')] },
  { key: 'purchase', name: 'Purchase', about: 'Prepares purchase orders for what runs low. To read a supplier\'s bill, attach it in Ask.', actions: [
    a('reorder', 'Reorder what runs low', 'One draft order for each supplier, with the reorder quantity of the item', ['off', 'suggest', 'approve', 'auto'], 'suggest', 'purchase_orders', 'stock')] },
  { key: 'invoice', name: 'Invoice', about: 'Sends the invoice after the delivery note is signed', actions: [], linked: [{ rule: 'invoice' }] },
  { key: 'followup', name: 'Follow-up', about: 'Answers customers and reminds them of open quotations', actions: [
    a('reply', 'Write an answer', 'An answer to the customer\'s last message. It always waits for approval.', ['off', 'approve'], 'approve', 'inbox', 'message_log')], linked: [{ rule: 'quotation_followup' }] },
  { key: 'collection', name: 'Collection', about: 'Follows unpaid invoices', actions: [
    a('claim', 'Read payment proofs', 'Marks the invoice when a customer sends a transfer slip. Only staff can clear it.', ['off', 'suggest', 'auto'], 'auto', 'invoices', 'payments_received'),
    a('promise', 'Note a promised date', 'Reminders stop until the day the customer said they would pay', ['off', 'suggest', 'auto'], 'auto', 'follow_ups', 'invoices')], linked: [{ rule: 'payment_reminder' }] },
  { key: 'accounts', name: 'Accounts', about: 'Looks over the books every morning', actions: [
    a('check', 'Morning check of the books', 'Entries of the day before that look unusual, twice entered or without a match in the bank', ['off', 'suggest'], 'suggest', 'expenses', 'financial_reports')] },
  { key: 'report', name: 'Report', about: 'Answers questions on the Ask page and sends the daily report', actions: [], linked: [{ rule: 'owner_report' }] },
];
export const ACTION = new Map(AGENTS.flatMap((g) => g.actions.map((x) => [`${g.key}.${x.key}`, x] as const)));

export type Modes = (agent: string, action: string) => Mode;
/** The mode of every action. A switched-off page, or the switch that stops all agents, means off. */
export async function modes(tx: Tx, me: Ctx): Promise<{ on: boolean; mode: Modes; saved: Modes }> {
  const on = me.modules.has('agents') && (await tx.company_settings.findFirstOrThrow({ select: { agents_enabled: true } })).agents_enabled;
  const rows = new Map((await tx.agent_settings.findMany({ where: { deleted_at: null } })).map((r) => [`${r.agent_key}.${r.action_key}`, r.mode as Mode]));
  const saved: Modes = (g, x) => { const d = ACTION.get(`${g}.${x}`); const m = rows.get(`${g}.${x}`); return !d ? 'off' : m && d.modes.includes(m) ? m : d.start; };
  return { on, saved, mode: (g, x) => (on && ACTION.get(`${g}.${x}`)?.needs.every((n) => me.modules.has(n)) ? saved(g, x) : 'off') };
}
export const ruleName = (k: RuleKey) => RULES[k].name;
