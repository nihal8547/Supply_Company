import { ForbiddenException } from '@nestjs/common';
import type { Ctx } from '../auth/context.js';
import { Prisma } from '../generated/prisma/client.js';
import { z } from 'zod';

/** What a rule can look at. Amounts are in the company's currency. */
export interface Facts {
  amount: string;
  marginPercent: string | null;
  discountPercent: string;
  partyId: string;
  partyGroup: string | null;
  createdByKind: 'user' | 'agent';
  createdBy: string | null;
  creatorRoles: string[];
  /** Any of these sends the document to a person, whatever the rules say. */
  overCreditLimit: boolean;
  belowCost: boolean;
  aiUnsure: boolean;
}
export interface Rule {
  id: string;
  name: string;
  outcome: string;
  approverId: string | null;
  conditions: { field: string; operator: string; value: unknown }[];
}
export type Decision = { approve: true; ruleId: string; reason: string } | { approve: false; approverId: string | null; ruleId: string | null; reason: string };

const amount = z.string().regex(/^\d{1,12}(\.\d{1,4})?$/, 'Enter an amount');
const percent = z.string().regex(/^-?\d{1,3}(\.\d{1,4})?$/, 'Enter a percentage');
export const condition = z.discriminatedUnion('field', [
  z.strictObject({ field: z.literal('amount'), operator: z.enum(['above', 'below']), value: amount }),
  z.strictObject({ field: z.literal('amount_between'), operator: z.literal('between'), value: z.tuple([amount, amount]).refine(([a, b]) => new Prisma.Decimal(a).lte(b), 'The first amount must be the smaller one') }),
  z.strictObject({ field: z.literal('margin_percent'), operator: z.literal('at_least'), value: percent }),
  z.strictObject({ field: z.literal('discount_percent'), operator: z.literal('at_most'), value: percent }),
  z.strictObject({ field: z.literal('party'), operator: z.literal('in'), value: z.array(z.uuid()).min(1).max(500) }),
  z.strictObject({ field: z.literal('party_group'), operator: z.literal('in'), value: z.array(z.string().max(100)).min(1).max(100) }),
  z.strictObject({ field: z.literal('created_by_kind'), operator: z.literal('is'), value: z.enum(['user', 'agent']) }),
  z.strictObject({ field: z.literal('created_by'), operator: z.literal('in'), value: z.array(z.uuid()).min(1).max(100) }),
  z.strictObject({ field: z.literal('creator_role'), operator: z.literal('in'), value: z.array(z.uuid()).min(1).max(100) }),
]);

function matches(c: Rule['conditions'][number], f: Facts): boolean {
  const parsed = condition.safeParse(c);
  if (!parsed.success) return false; // a condition we cannot read never lets anything through
  const v = parsed.data;
  const d = (x: string) => new Prisma.Decimal(x);
  switch (v.field) {
    case 'amount': return v.operator === 'above' ? d(f.amount).gt(v.value) : d(f.amount).lt(v.value);
    case 'amount_between': return d(f.amount).gte(v.value[0]) && d(f.amount).lte(v.value[1]);
    case 'margin_percent': return f.marginPercent !== null && d(f.marginPercent).gte(v.value);
    case 'discount_percent': return d(f.discountPercent).lte(v.value);
    case 'party': return v.value.includes(f.partyId);
    case 'party_group': return f.partyGroup !== null && v.value.includes(f.partyGroup);
    case 'created_by_kind': return f.createdByKind === v.value;
    case 'created_by': return f.createdBy !== null && v.value.includes(f.createdBy);
    case 'creator_role': return f.creatorRoles.some((r) => v.value.includes(r));
  }
}

/** Rules are read top to bottom; the first match decides. No match means a person decides. */
export function decide(enabled: boolean, rules: Rule[], f: Facts): Decision {
  const manual = (reason: string): Decision => ({ approve: false, approverId: null, ruleId: null, reason });
  if (f.overCreditLimit) return manual('Over the credit limit');
  if (f.belowCost) return manual('Priced below cost');
  if (f.aiUnsure) return manual('The AI was not sure about an item');
  if (!enabled) return manual('Auto approval is off');
  const rule = rules.find((r) => r.conditions.length > 0 && r.conditions.every((c) => matches(c, f)));
  if (!rule) return manual('No rule matched');
  return rule.outcome === 'auto_approve'
    ? { approve: true, ruleId: rule.id, reason: `Rule “${rule.name}”` }
    : { approve: false, approverId: rule.approverId, ruleId: rule.id, reason: `Rule “${rule.name}”` };
}

/** Who may decide: the right itself, the person a rule names, and the amount limit of the role. */
export function mayApprove(me: Ctx, module: string, a: { amount: Prisma.Decimal | null; approver_id: string | null }) {
  if (!me.permissions.has(`${module}:approve`)) throw new ForbiddenException('You do not have permission to approve this');
  if (a.approver_id && a.approver_id !== me.userId && !me.isOwner) throw new ForbiddenException('A rule gives this approval to someone else');
  if (me.approveLimit !== null && a.amount?.gt(me.approveLimit)) throw new ForbiddenException(`You can approve up to ${me.approveLimit}`);
}
