import { BadRequestException, Body, ConflictException, Controller, Get, Param, Put } from '@nestjs/common';
import { z } from 'zod';
import { loadModules } from '../auth/access.js';
import { Allow, Me, type Ctx } from '../auth/context.js';
import { audit } from '../common/audit.js';
import { Zod } from '../common/http.js';
import { Db, type Tx } from '../db.js';
import { dependentsOf, GROUPS, MODULE_BY_KEY, MODULES } from '../modules.registry.js';

const setState = z.strictObject({ state: z.enum(['enabled', 'hidden', 'disabled']), confirm: z.boolean().default(false) });
const setOrder = z.strictObject({ keys: z.array(z.string()).max(MODULES.length) });

/** Unfinished work that would be left behind when a module is switched off. */
const OPEN_WORK: Record<string, (tx: Tx) => Promise<number>> = {
  enquiries: (tx) => tx.enquiries.count({ where: { status: { in: ['new', 'in_progress'] }, deleted_at: null } }),
  quotations: (tx) => tx.quotations.count({ where: { status: { in: ['draft', 'pending_approval', 'approved', 'sent'] }, deleted_at: null } }),
  sales_orders: (tx) => tx.sales_orders.count({ where: { status: { in: ['draft', 'pending_approval', 'approved', 'partially_delivered'] }, deleted_at: null } }),
  delivery_notes: (tx) => tx.delivery_notes.count({ where: { status: { in: ['draft', 'dispatched'] }, deleted_at: null } }),
  invoices: (tx) => tx.invoices.count({ where: { status: { in: ['draft', 'pending_approval'] }, deleted_at: null } }),
  purchase_orders: (tx) => tx.purchase_orders.count({ where: { status: { in: ['draft', 'pending_approval', 'approved', 'sent', 'partially_received'] }, deleted_at: null } }),
  goods_receipts: (tx) => tx.goods_receipts.count({ where: { status: 'draft', deleted_at: null } }),
  bills: (tx) => tx.bills.count({ where: { status: 'draft', deleted_at: null } }),
  trips: (tx) => tx.trips.count({ where: { status: { in: ['planned', 'in_progress'] }, deleted_at: null } }),
  van_loading: (tx) => tx.van_loads.count({ where: { status: { in: ['draft', 'store_confirmed'] }, deleted_at: null } }),
  van_settlement: (tx) => tx.van_settlements.count({ where: { status: { in: ['draft', 'pending_approval'] }, deleted_at: null } }),
};

@Controller('modules')
export class ModulesController {
  constructor(private readonly db: Db) {}

  @Allow('modules', 'view') @Get()
  list(@Me() me: Ctx) {
    return this.db.tenant(me.companyId, async (tx) => {
      const { states, sort, planKeys, effective } = await loadModules(tx);
      const rows = MODULES.map((m, i) => ({
        key: m.key, name: m.name, group: m.group, core: !!m.core, state: states.get(m.key) ?? 'enabled', sort: sort.get(m.key) ?? i,
        in_plan: !!m.core || planKeys.length === 0 || planKeys.includes(m.key), working: effective.has(m.key),
        depends_on: (m.dependsOn ?? []).map((k) => MODULE_BY_KEY.get(k)!.name),
      }));
      return GROUPS.map((g) => ({ ...g, modules: rows.filter((r) => r.group === g.key).sort((a, b) => a.sort - b.sort) }));
    });
  }

  @Allow('modules', 'edit') @Put('order')
  order(@Me() me: Ctx, @Body(new Zod(setOrder)) { keys }: z.infer<typeof setOrder>) {
    if (new Set(keys).size !== keys.length || keys.some((k) => !MODULE_BY_KEY.has(k))) throw new BadRequestException('Unknown or repeated module');
    return this.db.tenant(me.companyId, async (tx) => {
      for (const [sort, module_key] of keys.entries()) {
        await tx.company_modules.upsert({ where: { company_id_module_key: { company_id: me.companyId, module_key } }, create: { company_id: me.companyId, module_key, sort }, update: { sort } });
      }
      await audit(tx, me, 'update', 'module', null, 'Changed the sidebar order');
      return { ok: true };
    });
  }

  @Allow('modules', 'edit') @Put(':key')
  set(@Me() me: Ctx, @Param('key') key: string, @Body(new Zod(setState)) b: z.infer<typeof setState>) {
    const m = MODULE_BY_KEY.get(key);
    if (!m) throw new BadRequestException('Unknown module');
    if (m.core && b.state === 'disabled') throw new ConflictException(`${m.name} is needed by the other modules and cannot be disabled`);
    // Hiding this page would leave no way back to it from the sidebar.
    if (key === 'modules' && b.state !== 'enabled') throw new ConflictException('This page cannot be hidden');
    return this.db.tenant(me.companyId, async (tx) => {
      if (b.state === 'disabled' && !b.confirm) {
        const affected = [key, ...dependentsOf(key).filter((k) => me.modules.has(k))];
        const open: { name: string; count: number }[] = [];
        for (const k of affected) {
          const count = (await OPEN_WORK[k]?.(tx)) ?? 0;
          if (count) open.push({ name: MODULE_BY_KEY.get(k)!.name, count });
        }
        const also = affected.slice(1).map((k) => MODULE_BY_KEY.get(k)!.name);
        if (open.length || also.length) throw new ConflictException({ message: 'Please confirm', code: 'CONFIRM_DISABLE', open, also });
      }
      await tx.company_modules.upsert({
        where: { company_id_module_key: { company_id: me.companyId, module_key: key } },
        create: { company_id: me.companyId, module_key: key, state: b.state, created_by: me.userId }, update: { state: b.state },
      });
      await audit(tx, me, 'update', 'module', null, `${m.name}: ${me.moduleStates.get(key) ?? 'enabled'} → ${b.state}`);
      return { ok: true };
    });
  }
}
