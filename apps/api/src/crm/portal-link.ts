import { systemCtx } from '../common/system.js';
import { config } from '../config.js';
import type { Tx } from '../db.js';

export const portalUrl = (companyId: string, token: string) => `${config.webOrigin}/portal/${companyId.replaceAll('-', '')}${token}`;
/** The customer's own page, if they have one and the company uses it. */
export async function portalLink(tx: Tx, customerId: string) {
  const p = await tx.customer_portals.findUnique({ where: { customer_id: customerId } });
  if (!p || !(await systemCtx(tx, p.company_id)).modules.has('customer_portal')) return null;
  return portalUrl(p.company_id, p.token);
}
const ABOUT = new Set(['quotation', 'quotation_followup', 'invoice', 'statement', 'payment_due_soon', 'payment_reminder']);
/** A message to a customer who has a page of their own ends with its address. */
export async function withPortal(tx: Tx, purpose: string, party: { kind: string; id: string; language: string }, body: string) {
  const link = party.kind === 'customer' && ABOUT.has(purpose) ? await portalLink(tx, party.id) : null;
  if (!link) return body;
  const line = purpose.startsWith('quotation') ? ['See it and answer online:', 'للاطلاع والرد عبر الإنترنت:'] : ['See your account online:', 'للاطلاع على حسابكم عبر الإنترنت:'];
  return `${body}\n\n${line[party.language === 'ar' ? 1 : 0]}\n${link}`;
}
