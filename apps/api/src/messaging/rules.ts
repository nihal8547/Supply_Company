import { z } from 'zod';
import type { Tx } from '../db.js';

/** off: never. ask: written and kept until a person approves it. auto: sent by itself. */
const mode = z.enum(['off', 'ask', 'auto']);
const days = z.int().min(1).max(60);
export const RULES = {
  quotation: { name: 'Send a quotation when it is approved', input: z.strictObject({ mode }), start: { mode: 'auto' } },
  sales_order: { name: 'Send a confirmation when a sales order is approved', input: z.strictObject({ mode }), start: { mode: 'off' } },
  invoice: { name: 'Send an invoice when it is posted, such as after the delivery note is signed', input: z.strictObject({ mode }), start: { mode: 'auto' } },
  payment_received: { name: 'Send a receipt when a payment is recorded', input: z.strictObject({ mode }), start: { mode: 'off' } },
  purchase_order: { name: 'Send a purchase order to the supplier when it is approved', input: z.strictObject({ mode }), start: { mode: 'ask' } },
  quotation_followup: { name: 'Follow up a quotation without an answer', input: z.strictObject({ mode, after_days: days }), start: { mode: 'ask', after_days: 3 } },
  payment_due_soon: { name: 'Remind customers before an invoice is due', input: z.strictObject({ mode, before_days: z.int().min(1).max(30) }), start: { mode: 'ask', before_days: 3 } },
  payment_reminder: { name: 'Remind customers of unpaid invoices', input: z.strictObject({ mode, after_days: z.int().min(0).max(60), every_days: days }), start: { mode: 'ask', after_days: 1, every_days: 7 } },
  quotation_expiry: { name: 'Mark quotations as expired after their last day', input: z.strictObject({ mode: z.enum(['off', 'auto']) }), start: { mode: 'auto' } },
  owner_report: { name: 'Send the daily report when the day is closed', input: z.strictObject({ mode: z.enum(['off', 'auto']), recipients: z.array(z.string().trim().max(30)).max(5) }), start: { mode: 'auto', recipients: [] as string[] } },
} as const;
export type RuleKey = keyof typeof RULES;
export type RuleValue<K extends RuleKey> = z.infer<(typeof RULES)[K]['input']>;

export async function rule<K extends RuleKey>(tx: Tx, key: K): Promise<RuleValue<K>> {
  const row = await tx.automation_rules.findFirst({ where: { key, deleted_at: null } });
  const parsed = RULES[key].input.safeParse({ ...RULES[key].start, ...((row?.config as object) ?? {}), ...(row && !row.is_enabled && { mode: 'off' }) });
  return (parsed.success ? parsed.data : RULES[key].start) as RuleValue<K>;
}
