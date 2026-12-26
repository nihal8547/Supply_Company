import { Prisma, type Tx } from '../db.js';

/** What can be sent by itself, who it goes to and from which number. */
export const PURPOSES = {
  quotation: { name: 'Quotation', job: 'sales', document: true },
  sales_order: { name: 'Sales order', job: 'sales', document: true },
  invoice: { name: 'Invoice', job: 'accounts', document: true },
  payment_received: { name: 'Payment receipt', job: 'accounts', document: true },
  purchase_order: { name: 'Purchase order', job: 'purchase', document: true },
  statement: { name: 'Statement', job: 'accounts', document: true },
  quotation_followup: { name: 'Quotation follow-up', job: 'sales', document: false },
  payment_reminder: { name: 'Payment reminder', job: 'accounts', document: false },
  payment_due_soon: { name: 'Reminder before the due date', job: 'accounts', document: false },
  owner_report: { name: 'Daily report', job: 'accounts', document: false },
  reply: { name: 'Reply', job: 'sales', document: false },
} as const;
export type Purpose = keyof typeof PURPOSES;

/** {{name}} marks what is filled in. The keys are also the list of allowed marks. */
export const TEMPLATES: Record<string, { marks: string[]; en: string; ar: string }> = {
  quotation: { marks: ['customer', 'number', 'total', 'valid_until', 'company'],
    en: 'Dear {{customer}},\n\nPlease find attached our quotation {{number}} for {{total}}, valid until {{valid_until}}.\nReply here to confirm or to ask for a change.\n\n{{company}}',
    ar: 'السادة {{customer}}،\n\nمرفق عرض السعر رقم {{number}} بمبلغ {{total}}، صالح حتى {{valid_until}}.\nيرجى الرد هنا للتأكيد أو لطلب أي تعديل.\n\n{{company}}' },
  sales_order: { marks: ['customer', 'number', 'total', 'company'],
    en: 'Dear {{customer}},\n\nThank you. Your order {{number}} for {{total}} is confirmed. The details are attached.\n\n{{company}}',
    ar: 'السادة {{customer}}،\n\nشكرًا لكم. تم تأكيد طلبكم رقم {{number}} بمبلغ {{total}}. التفاصيل مرفقة.\n\n{{company}}' },
  invoice: { marks: ['customer', 'number', 'total', 'balance', 'due_date', 'company'],
    en: 'Dear {{customer}},\n\nPlease find attached invoice {{number}} for {{total}}. Balance {{balance}}, due on {{due_date}}.\n\nThank you,\n{{company}}',
    ar: 'السادة {{customer}}،\n\nمرفق الفاتورة رقم {{number}} بمبلغ {{total}}. الرصيد المستحق {{balance}} بتاريخ {{due_date}}.\n\nشكرًا لكم،\n{{company}}' },
  payment_received: { marks: ['customer', 'number', 'total', 'company'],
    en: 'Dear {{customer}},\n\nWe received your payment of {{total}}. The receipt {{number}} is attached.\n\nThank you,\n{{company}}',
    ar: 'السادة {{customer}}،\n\nاستلمنا دفعتكم بمبلغ {{total}}. سند القبض رقم {{number}} مرفق.\n\nشكرًا لكم،\n{{company}}' },
  purchase_order: { marks: ['customer', 'number', 'total', 'company'],
    en: 'Dear {{customer}},\n\nPlease find attached our purchase order {{number}}. Kindly confirm the delivery date.\n\n{{company}}',
    ar: 'السادة {{customer}}،\n\nمرفق أمر الشراء رقم {{number}}. يرجى تأكيد موعد التسليم.\n\n{{company}}' },
  quotation_followup: { marks: ['customer', 'number', 'total', 'valid_until', 'company'],
    en: 'Dear {{customer}},\n\nWe would like to follow up on our quotation {{number}} for {{total}}, valid until {{valid_until}}. Do you have any questions, or would you like a change?\n\n{{company}}',
    ar: 'السادة {{customer}}،\n\nنود المتابعة بخصوص عرض السعر رقم {{number}} بمبلغ {{total}}، صالح حتى {{valid_until}}. هل لديكم أي استفسار أو تعديل؟\n\n{{company}}' },
  statement: { marks: ['customer', 'period', 'balance', 'company'],
    en: 'Dear {{customer}},\n\nPlease find attached your statement of account for {{period}}. Balance {{balance}}.\nIf anything does not match your records, please reply here.\n\nThank you,\n{{company}}',
    ar: 'السادة {{customer}}،\n\nمرفق كشف الحساب للفترة {{period}}. الرصيد {{balance}}.\nإذا كان هناك أي اختلاف عن سجلاتكم يرجى الرد هنا.\n\nشكرًا لكم،\n{{company}}' },
  payment_due_soon: { marks: ['customer', 'list', 'balance', 'company'],
    en: 'Dear {{customer}},\n\nThis is a friendly note that these invoices will be due soon:\n{{list}}\n\nTotal {{balance}}. If you have already paid, please send us the receipt here.\n\nThank you,\n{{company}}',
    ar: 'السادة {{customer}}،\n\nنود إعلامكم بأن الفواتير التالية ستستحق قريبًا:\n{{list}}\n\nالإجمالي {{balance}}. إذا تم السداد يرجى إرسال الإيصال هنا.\n\nشكرًا لكم،\n{{company}}' },
  payment_reminder: { marks: ['customer', 'list', 'balance', 'company'],
    en: 'Dear {{customer}},\n\nThis is a friendly reminder of the open invoices below:\n{{list}}\n\nTotal {{balance}}. If you have already paid, please send us the receipt here.\n\nThank you,\n{{company}}',
    ar: 'السادة {{customer}}،\n\nنود تذكيركم بالفواتير المستحقة التالية:\n{{list}}\n\nالإجمالي {{balance}}. إذا تم السداد يرجى إرسال الإيصال هنا.\n\nشكرًا لكم،\n{{company}}' },
};
export async function template(tx: Tx, key: string, language: string): Promise<string> {
  const own = await tx.message_templates.findFirst({ where: { key, language, deleted_at: null } });
  return own?.body ?? TEMPLATES[key]![language === 'ar' ? 'ar' : 'en'];
}
export const fill = (body: string, values: Record<string, string>) => body.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => values[k] ?? '').replace(/\n{3,}/g, '\n\n').trim();

export const money = (v: Prisma.Decimal | string, currency: string, decimals: number) => {
  const [whole, part] = new Prisma.Decimal(v).toFixed(decimals).split('.');
  return `${currency} ${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${part ? `.${part}` : ''}`;
};
export const date = (d: Date | null | undefined) => (d ? new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(d) : '');

const DIAL: Record<string, string> = { QAR: '974', SAR: '966', AED: '971', KWD: '965', BHD: '973', OMR: '968' };
/** Digits with the country code, as WhatsApp names a number. A short local number gets the company's country. */
export function phoneDigits(raw: string | null | undefined, currency: string): string | null {
  if (!raw) return null;
  const s = raw.replace(/[^\d+]/g, '');
  let d = s.replace(/\D/g, '');
  if (s.startsWith('+')) { /* complete */ } else if (d.startsWith('00')) d = d.slice(2);
  else if (d.length <= 8 || (d.startsWith('0') && d.length <= 10)) d = (DIAL[currency] ?? '') + d.replace(/^0+/, '');
  else if (d.length === 9 && ['966', '971'].includes(DIAL[currency] ?? '')) d = DIAL[currency] + d;
  return d.length >= 10 && d.length <= 15 ? d : null;
}
