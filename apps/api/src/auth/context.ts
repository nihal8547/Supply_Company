import { createParamDecorator, ExecutionContext, ForbiddenException, SetMetadata } from '@nestjs/common';
import type { Request } from 'express';
import type { Action, ModuleState } from '../modules.registry.js';

export interface Identity {
  sessionId: string;
  userId: string;
  userName: string;
  email: string;
  language: string;
  isPlatformAdmin: boolean;
  mustChangePassword: boolean;
  ip: string;
}
/** Who is asking, for which company, and what they may do. Built once per request by the guard. */
export interface Ctx extends Identity {
  companyId: string;
  isOwner: boolean;
  roleIds: string[];
  modules: Set<string>;
  moduleStates: Map<string, ModuleState>;
  moduleSort: Map<string, number>;
  /** Permissions of modules that are switched on, as "module:action". */
  permissions: Set<string>;
  canSeeCost: boolean;
  ownRecordsOnly: boolean;
  /** null = no limit. */
  approveLimit: string | null;
  /** Empty = every branch. */
  branchIds: string[];
  /** Platform admin looking at a company with its permission; read-only. */
  support: boolean;
  /** Set while the AI does something with these rights. `review`: why a person must look at what it makes, whatever the approval rules say. */
  ai?: { review: string | null };
  /** The AI works on a customer's chat: of the company's documents it may read only those meant for customers. */
  forCustomer?: boolean;
}
export type AuthedRequest = Request & { identity?: Identity; ctx?: Ctx };

export const ACCESS = 'access';
export type Access = { kind: 'public' } | { kind: 'machine' } | { kind: 'signed-in' } | { kind: 'platform' } | { kind: 'member' } | { kind: 'perm'; module: string; action: Action; or?: readonly string[] };
/** Every route must carry one of these; the guard refuses routes without one. */
export const Public = () => SetMetadata(ACCESS, { kind: 'public' } satisfies Access);
/** Only for n8n. Its key is checked before the request body is read (see hook.controller.ts). */
export const Machine = () => SetMetadata(ACCESS, { kind: 'machine' } satisfies Access);
/** Any signed-in account, even before its first password change. */
export const SignedIn = () => SetMetadata(ACCESS, { kind: 'signed-in' } satisfies Access);
export const PlatformAdmin = () => SetMetadata(ACCESS, { kind: 'platform' } satisfies Access);
export const Member = () => SetMetadata(ACCESS, { kind: 'member' } satisfies Access);
export const Allow = (module: string, action: Action, or?: readonly string[]) => SetMetadata(ACCESS, { kind: 'perm', module, action, or } satisfies Access);
/**
 * Whoever makes one of these documents has to choose a customer, supplier or item, also without the right to open those pages.
 * They then get the names to choose from, and nothing else about them.
 */
const makes = (...modules: string[]) => modules.flatMap((m) => [`${m}:create`, `${m}:edit`]);
export const CHOOSES = {
  customer: makes('enquiries', 'quotations', 'sales_orders', 'invoices', 'credit_notes', 'payments_received', 'van_sales', 'routes', 'follow_ups').concat('delivery_notes:create', 'trips:create'),
  supplier: makes('purchase_orders', 'goods_receipts', 'bills', 'supplier_credits', 'payments_made', 'expenses'),
  item: makes('enquiries', 'quotations', 'sales_orders', 'invoices', 'credit_notes', 'purchase_orders', 'goods_receipts', 'bills', 'supplier_credits', 'price_lists', 'suppliers', 'transfers', 'stock_counts', 'van_loading', 'van_sales').concat('delivery_notes:create'),
};

/** A POST that saves nothing, such as working out prices while someone types. It counts as a read. */
export const SAVES_NOTHING = 'saves-nothing';
export const SavesNothing = () => SetMetadata(SAVES_NOTHING, true);

const req = (c: ExecutionContext) => c.switchToHttp().getRequest<AuthedRequest>();
export const Me = createParamDecorator((_: unknown, c: ExecutionContext) => {
  const ctx = req(c).ctx;
  if (!ctx) throw new ForbiddenException();
  return ctx;
});
export const Who = createParamDecorator((_: unknown, c: ExecutionContext) => {
  const id = req(c).identity;
  if (!id) throw new ForbiddenException();
  return id;
});

export function ownerOnly(ctx: Ctx) {
  if (!ctx.isOwner) throw new ForbiddenException('Only the company owner can do this');
}
