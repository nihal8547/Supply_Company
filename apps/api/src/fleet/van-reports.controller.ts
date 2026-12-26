import { Controller, Get, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { answer, found, paged } from '../accounts/reports.controller.js';
import { Allow, Me, type Ctx } from '../auth/context.js';
import { arrange, Zod } from '../common/http.js';
import { settings } from '../common/links.js';
import { day, today } from '../common/scope.js';
import { Db, Prisma } from '../db.js';

type Dec = Prisma.Decimal;
const zero = new Prisma.Decimal(0);
const query = z.strictObject({ report: z.enum(['van', 'salesman', 'route', 'settlements', 'costs']).default('van'), from: z.iso.date().optional(), to: z.iso.date().optional(), page: z.coerce.number().int().min(1).max(1000).default(1), q: z.string().trim().max(100).optional(), sort: z.string().max(40).optional(), format: z.enum(['xlsx']).optional() });
const NAMES = { van: 'Sales by Van', salesman: 'Van Sales by Salesperson', route: 'Sales by Route', settlements: 'Settlement Differences', costs: 'Vehicle Costs' };
/** Every figure is without tax, except money collected. */
@Controller('van-reports')
export class VanReportsController {
  constructor(private readonly db: Db) {}
  @Allow('van_reports', 'view') @Get()
  report(@Me() me: Ctx, @Res() res: Response, @Query(new Zod(query)) q: z.infer<typeof query>) {
    return answer(this.db, me, res, 'van_reports', NAMES[q.report], q.format, async (tx) => {
      const now = today((await settings(tx)).timezone);
      const to = q.to ? day(q.to) : now;
      const from = q.from ? day(q.from) : new Date(`${to.toISOString().slice(0, 7)}-01`);
      const own = (c: string) => (me.ownRecordsOnly ? Prisma.sql`AND ${Prisma.raw(c)} = ${me.userId}::uuid` : Prisma.empty);
      const span = (c: string) => Prisma.sql`${Prisma.raw(c)} BETWEEN ${from}::date AND ${to}::date`;
      const branch = (c: string) => (me.branchIds.length ? Prisma.sql`AND (${Prisma.raw(c)} IS NULL OR ${Prisma.raw(c)} = ANY (${me.branchIds}::uuid[]))` : Prisma.empty);
      const sum = (rows: Record<string, any>[], ...keys: string[]) => Object.fromEntries(keys.map((k) => [k, rows.reduce((n, r) => n.plus(r[k] ?? 0), zero)]));
      let rows: Record<string, any>[];
      let columns: string[];
      let totals: string[];
      if (q.report === 'settlements') {
        rows = await tx.$queryRaw`
          SELECT s.id, s.number, s.settlement_date AS date, v.name AS van, u.name AS salesman, s.expected_cash, s.counted_cash, s.counted_cash - s.expected_cash AS cash_difference, s.stock_difference_value AS stock_difference, s.difference_reason AS reason
          FROM van_settlements s JOIN vehicles v ON v.id = s.vehicle_id JOIN users u ON u.id = s.salesman_id LEFT JOIN warehouses w ON w.vehicle_id = v.id AND w.deleted_at IS NULL
          WHERE s.status = 'approved' AND s.deleted_at IS NULL AND ${span('s.settlement_date')} ${own('s.salesman_id')} ${branch('w.branch_id')} ORDER BY s.settlement_date DESC, s.created_at DESC LIMIT 20000`;
        if (!me.canSeeCost) rows = rows.map(({ stock_difference: _s, ...r }) => r);
        columns = ['number', 'date', 'van', 'salesman', 'expected_cash', 'counted_cash', 'cash_difference', ...(me.canSeeCost ? ['stock_difference'] : [])];
        totals = ['expected_cash', 'counted_cash', 'cash_difference', ...(me.canSeeCost ? ['stock_difference'] : [])];
      } else if (q.report === 'costs') {
        // Distance is what the odometer readings of the period say, so it needs two readings.
        rows = me.ownRecordsOnly ? [] : await tx.$queryRaw`
          SELECT v.id, v.name AS van, v.registration, coalesce(sum(e.amount) FILTER (WHERE e.kind = 'fuel'), 0) AS fuel, coalesce(sum(e.amount) FILTER (WHERE e.kind = 'service'), 0) AS service, coalesce(sum(e.amount) FILTER (WHERE e.kind = 'fine'), 0) AS fines, coalesce(sum(e.amount) FILTER (WHERE e.kind = 'other'), 0) AS other,
            sum(e.amount) AS total, coalesce(sum(e.litres), 0) AS litres, max(e.odometer_km) - min(e.odometer_km) AS km, CASE WHEN max(e.odometer_km) > min(e.odometer_km) THEN round(sum(e.amount) / (max(e.odometer_km) - min(e.odometer_km)), 3) END AS cost_per_km
          FROM vehicles v JOIN vehicle_expenses e ON e.vehicle_id = v.id AND e.deleted_at IS NULL AND ${span('e.spent_on')} GROUP BY v.id ORDER BY total DESC, v.name`;
        columns = ['van', 'registration', 'fuel', 'service', 'fines', 'other', 'total', 'litres', 'km', 'cost_per_km'];
        totals = ['fuel', 'service', 'fines', 'other', 'total', 'litres'];
      } else {
        const { id, name, join, pay } = {
          van: { id: 'w.vehicle_id', name: 'v.name', join: '', pay: 'p.vehicle_id' },
          salesman: { id: 'd.salesman_id', name: 'u.name', join: '', pay: 'p.salesman_id' },
          route: { id: 'r.id', name: "coalesce(r.name, 'No route')", join: 'LEFT JOIN LATERAL (SELECT x.id, x.name FROM route_stops t JOIN routes x ON x.id = t.route_id AND x.deleted_at IS NULL WHERE t.customer_id = d.customer_id ORDER BY (x.salesman_id = d.salesman_id) DESC NULLS LAST, x.created_at LIMIT 1) r ON true', pay: 'r.id' },
        }[q.report];
        const raw = Prisma.raw;
        const docs = (table: string, sign: number) => Prisma.sql`
          SELECT ${raw(id)} AS id, ${raw(name)} AS name, ${raw(sign > 0 ? '1' : '0')} AS sales, ${raw(sign > 0 ? 'd.total - d.tax_total' : '0')} AS sold, ${raw(sign < 0 ? 'd.total - d.tax_total' : '0')} AS returned, 0 AS collected
          FROM ${raw(table)} d JOIN warehouses w ON w.id = ${raw(sign > 0 ? 'd.warehouse_id' : '(SELECT coalesce(max(o.warehouse_id::text)::uuid, d.warehouse_id) FROM invoices o WHERE o.id = d.invoice_id)')} AND w.vehicle_id IS NOT NULL JOIN vehicles v ON v.id = w.vehicle_id LEFT JOIN users u ON u.id = d.salesman_id ${raw(join)}
          WHERE d.status = 'posted' AND d.deleted_at IS NULL AND ${span('d.doc_date')} ${own('d.salesman_id')} ${branch('w.branch_id')}`;
        const seller = q.report === 'route' ? raw(join.replaceAll('d.', 'p.')) : Prisma.empty;
        rows = await tx.$queryRaw`
          SELECT id, max(name) AS name, sum(sales)::int AS sales, sum(sold) AS sold, sum(returned) AS returned, sum(sold) - sum(returned) AS net, sum(collected) AS collected FROM (
            ${docs('invoices', 1)} UNION ALL ${docs('credit_notes', -1)} UNION ALL
            SELECT ${raw(pay)}, ${raw(name)}, 0, 0, 0, p.amount FROM payments_received p JOIN vehicles v ON v.id = p.vehicle_id LEFT JOIN warehouses w ON w.vehicle_id = v.id AND w.deleted_at IS NULL LEFT JOIN users u ON u.id = p.salesman_id ${seller}
            WHERE p.status = 'posted' AND ${span('p.payment_date')} ${own('p.salesman_id')} ${branch('w.branch_id')}) t GROUP BY id ORDER BY net DESC, name`;
        columns = ['name', 'sales', 'sold', 'returned', 'net', 'collected'];
        totals = ['sales', 'sold', 'returned', 'net', 'collected'];
      }
      rows = found(rows, q.q, ['number', 'name', 'van', 'registration', 'salesman', 'reason']);
      const total = sum(rows, ...totals) as Record<string, Dec>;
      return { report: q.report, from, to, cost: me.canSeeCost, total: rows.length, rows: paged(arrange(rows, q.sort, Object.fromEntries(columns.map((c) => [c, c]))), q), totals: total };
    }, (r) => r.rows.map(({ id: _, ...x }) => x));
  }
}
