import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, Patch, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { Allow, Me, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { Id, text, Zod } from '../common/http.js';
import { Db, type Tx } from '../db.js';
import { condition, decide, type Facts, type Rule } from './engine.js';

const DOCS = ['quotation', 'sales_order', 'purchase_order'] as const;
type Doc = (typeof DOCS)[number];
const rule = z.strictObject({
  name: text(100), document_type: z.enum(DOCS), outcome: z.enum(['auto_approve', 'require_user']), approver_id: z.uuid().nullable().default(null),
  is_active: z.boolean().default(true), conditions: z.array(condition).min(1, 'Add at least one condition').max(10),
}).refine((r) => (r.outcome === 'require_user') === !!r.approver_id, { message: 'Choose who approves', path: ['approver_id'] });
type RuleInput = z.infer<typeof rule>;
const switches = z.strictObject({ quotation: z.boolean(), sales_order: z.boolean(), purchase_order: z.boolean(), /** Orders taken at the customer go to the store at once. */ field_order: z.boolean() }).partial();
const order = z.strictObject({ document_type: z.enum(DOCS), ids: z.array(z.uuid()).max(200) });

@Controller()
export class ApprovalsController {
  constructor(private readonly db: Db) {}

  @Allow('approval_rules', 'view') @Get('approval-rules')
  list(@Me() me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => {
      const s = await tx.company_settings.findFirstOrThrow();
      return {
        switches: { quotation: s.auto_approval_quotation, sales_order: s.auto_approval_sales_order, purchase_order: s.auto_approval_purchase_order, field_order: s.field_orders_direct },
        rules: await tx.approval_rules.findMany({ where: { deleted_at: null }, orderBy: { position: 'asc' }, include: { approval_rule_conditions: { select: { field: true, operator: true, value: true } }, users: { select: { name: true } } } }),
        users: await tx.users.findMany({ where: { deleted_at: null, status: 'active' }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
        roles: await tx.roles.findMany({ where: { deleted_at: null }, select: { id: true, name: true } }),
        customer_groups: await tx.customer_groups.findMany({ where: { deleted_at: null }, select: { id: true, name: true } }),
      };
    });
  }

  @Allow('approval_rules', 'edit') @Put('approval-rules/switches')
  setSwitches(@Me() me: Ctx, @Body(new Zod(switches)) b: z.infer<typeof switches>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const s = await tx.company_settings.findFirstOrThrow();
      await tx.company_settings.update({ where: { id: s.id }, data: { auto_approval_quotation: b.quotation, auto_approval_sales_order: b.sales_order, auto_approval_purchase_order: b.purchase_order, field_orders_direct: b.field_order } });
      await audit(tx, me, 'update', 'approval_rules', s.id, `Auto approval: ${Object.entries(b).map(([k, v]) => `${k} ${v ? 'on' : 'off'}`).join(', ')}`);
      return { ok: true };
    });
  }

  @Allow('approval_rules', 'edit') @Put('approval-rules/order')
  reorder(@Me() me: Ctx, @Body(new Zod(order)) b: z.infer<typeof order>) {
    return this.db.tenant(me.companyId, async (tx) => {
      const known = await tx.approval_rules.findMany({ where: { document_type: b.document_type, deleted_at: null }, select: { id: true } });
      if (known.length !== b.ids.length || new Set([...known.map((k) => k.id), ...b.ids]).size !== known.length) throw new BadRequestException('The rules changed meanwhile. Reload the page.');
      for (const [position, id] of b.ids.entries()) await tx.approval_rules.update({ where: { id }, data: { position } });
      await audit(tx, me, 'update', 'approval_rules', null, `Changed the order of ${b.document_type} rules`);
      return { ok: true };
    });
  }

  @Allow('approval_rules', 'create') @Post('approval-rules')
  create(@Me() me: Ctx, @Body(new Zod(rule)) { conditions, ...data }: RuleInput) {
    return this.db.tenant(me.companyId, async (tx) => {
      await this.checkApprover(tx, data.approver_id);
      const position = await tx.approval_rules.count({ where: { document_type: data.document_type } });
      const r = await tx.approval_rules.create({ data: { ...data, position, company_id: me.companyId, created_by: me.userId } });
      await tx.approval_rule_conditions.createMany({ data: conditions.map((c) => ({ ...c, rule_id: r.id, company_id: me.companyId })) });
      await audit(tx, me, 'create', 'approval_rules', r.id, `Added approval rule ${r.name}`, { after: { ...data, conditions } });
      return r;
    });
  }

  @Allow('approval_rules', 'edit') @Patch('approval-rules/:id')
  edit(@Me() me: Ctx, @Param('id', Id) id: string, @Body(new Zod(rule)) { conditions, ...data }: RuleInput) {
    return this.db.tenant(me.companyId, async (tx) => {
      const before = await tx.approval_rules.findFirst({ where: { id, deleted_at: null }, include: { approval_rule_conditions: true } });
      if (!before) throw new NotFoundException('Rule not found');
      await this.checkApprover(tx, data.approver_id);
      const r = await tx.approval_rules.update({ where: { id }, data });
      await tx.approval_rule_conditions.deleteMany({ where: { rule_id: id } });
      await tx.approval_rule_conditions.createMany({ data: conditions.map((c) => ({ ...c, rule_id: id, company_id: me.companyId })) });
      await audit(tx, me, 'update', 'approval_rules', id, `Changed approval rule ${r.name}`, { before, after: { ...data, conditions } });
      return r;
    });
  }

  @Allow('approval_rules', 'delete') @Delete('approval-rules/:id')
  remove(@Me() me: Ctx, @Param('id', Id) id: string) {
    return this.db.tenant(me.companyId, async (tx) => {
      const r = await tx.approval_rules.update({ where: { id, deleted_at: null }, data: { deleted_at: new Date(), is_active: false } });
      await audit(tx, me, 'delete', 'approval_rules', id, `Deleted approval rule ${r.name}`);
      return { ok: true };
    });
  }

  /** Which documents of the last 30 days this rule alone would have decided. Nothing is changed. */
  @Allow('approval_rules', 'view') @Post('approval-rules/preview')
  preview(@Me() me: Ctx, @Body(new Zod(rule)) b: RuleInput) {
    return this.db.tenant(me.companyId, async (tx) => {
      const docs = await recentDocuments(tx, b.document_type);
      const candidate: Rule = { id: 'preview', name: b.name, outcome: b.outcome, approverId: b.approver_id, conditions: b.conditions };
      const hit = docs.filter((d) => decide(true, [candidate], d.facts).ruleId !== null);
      return { checked: docs.length, matched: hit.length, documents: hit.slice(0, 50).map((d) => ({ number: d.number, date: d.date, party: d.party, amount: d.facts.amount })) };
    });
  }

  private async checkApprover(tx: Tx, id: string | null) {
    if (id && !(await tx.users.findFirst({ where: { id, deleted_at: null, status: 'active' } }))) throw new BadRequestException('Unknown approver');
  }
}

export async function activeRules(tx: Tx, document_type: Doc): Promise<Rule[]> {
  const rows = await tx.approval_rules.findMany({ where: { document_type, is_active: true, deleted_at: null }, orderBy: { position: 'asc' }, include: { approval_rule_conditions: true } });
  return rows.map((r) => ({ id: r.id, name: r.name, outcome: r.outcome, approverId: r.approver_id, conditions: r.approval_rule_conditions.map(({ field, operator, value }) => ({ field, operator, value })) }));
}

async function recentDocuments(tx: Tx, type: Doc) {
  const where = { doc_date: { gte: new Date(Date.now() - 30 * 86_400_000) }, deleted_at: null };
  const opts = { where, take: 2000, orderBy: { doc_date: 'desc' as const } };
  const lines = { select: { discount_percent: true, unit_price: true, unit_cost: true } };
  const party = { select: { name: true, group_id: true } };
  const roles = new Map<string, string[]>();
  for (const r of await tx.user_roles.findMany({ select: { user_id: true, role_id: true } })) roles.set(r.user_id, [...(roles.get(r.user_id) ?? []), r.role_id]);

  const rows =
    type === 'quotation' ? (await tx.quotations.findMany({ ...opts, include: { quotation_items: lines, customers: party } })).map((d) => ({ d, items: d.quotation_items, partyId: d.customer_id, name: d.customers.name, group: d.customers.group_id, margin: d.margin_percent }))
    : type === 'sales_order' ? (await tx.sales_orders.findMany({ ...opts, include: { sales_order_items: lines, customers: party } })).map((d) => ({ d, items: d.sales_order_items, partyId: d.customer_id, name: d.customers.name, group: d.customers.group_id, margin: d.margin_percent }))
    : (await tx.purchase_orders.findMany({ ...opts, include: { purchase_order_items: { select: { discount_percent: true, unit_price: true } }, suppliers: { select: { name: true, group_name: true } } } }))
        .map((d) => ({ d, items: d.purchase_order_items.map((i) => ({ ...i, unit_cost: null })), partyId: d.supplier_id, name: d.suppliers.name, group: d.suppliers.group_name, margin: null }));

  return rows.map(({ d, items, partyId, name, group, margin }) => {
    const facts: Facts = {
      amount: d.total.toString(), marginPercent: margin?.toString() ?? null,
      discountPercent: items.reduce((max, i) => Math.max(max, Number(i.discount_percent)), 0).toString(),
      partyId, partyGroup: group, createdByKind: d.ai_generated ? 'agent' : 'user', createdBy: d.created_by, creatorRoles: roles.get(d.created_by ?? '') ?? [],
      // The credit position of a past day is not stored, so the preview cannot apply that stop.
      overCreditLimit: false, aiUnsure: false,
      belowCost: items.some((i) => i.unit_cost !== null && i.unit_price.mul(1 - Number(i.discount_percent) / 100).lt(i.unit_cost)),
    };
    return { number: d.number, date: d.doc_date, party: name, facts };
  });
}
