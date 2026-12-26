import bidiFactory from 'bidi-js';
import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';
import type { Response } from 'express';
import type { Ctx } from '../auth/context.js';
import { companyLogo } from '../common/links.js';
import type { Db, Tx } from '../db.js';
import { agreed } from '../purchases/fx.js';

const require = createRequire(import.meta.url);
const FONT = '@expo-google-fonts/ibm-plex-sans-arabic';
const REGULAR = require.resolve(`${FONT}/400Regular/IBMPlexSansArabic_400Regular.ttf`);
const BOLD = require.resolve(`${FONT}/600SemiBold/IBMPlexSansArabic_600SemiBold.ttf`);
const bidi = bidiFactory();

const WORDS = {
  en: { pick_list: 'Pick List', picked: 'Picked', forCustomer: 'For', deliverOn: 'Deliver on', notTaken: 'Not taken', payment_opening: 'Opening balance', partNo: 'Part no.', warranty: 'Warranty', months: 'months', exchange_difference: 'Exchange difference', statement: 'Statement', period: 'Period', opening: 'Balance before', closing: 'Balance', document: 'Document', invoiced: 'Invoiced', receivedCol: 'Received', billed: 'Billed', paidCol: 'Paid', running: 'Balance', payment: 'Payment', bill: 'Bill', refund: 'Refund', salesperson: 'Salesperson', quotation: 'Quotation', sales_order: 'Sales Order', invoice: 'Invoice', purchase_order: 'Purchase Order', delivery_note: 'Delivery Note', receipt: 'Payment Receipt', payment_voucher: 'Payment Voucher', credit_note: 'Credit Note', supplier_credit: 'Supplier Credit', from_payer: 'Received from', method: 'Paid by', cash: 'Cash', cheque: 'Cheque', bank: 'Bank transfer', card: 'Card', chequeNo: 'Cheque no.', chequeDate: 'Cheque date', received: 'Amount received', given: 'Amount paid', forDocs: 'Used for', docTotal: 'Document total', unused: 'Kept as credit', refunded: 'Given back', source: 'For', reason: 'Reason', expected: 'Expected on', from: 'Ship to', batch: 'Batch', expiry: 'Expiry', signed: 'Received by', signature: 'Signature', supplier: 'Supplier', number: 'Number', date: 'Date', valid: 'Valid until', due: 'Due date', reference: 'Your reference', to: 'To', item: 'Item', qty: 'Qty', price: 'Price', discount: 'Disc. %', amount: 'Amount', subtotal: 'Subtotal', less: 'Discount', tax: 'Tax', total: 'Total', paid: 'Paid', balance: 'Balance due', notes: 'Notes', terms: 'Terms', cr: 'CR', taxNo: 'Tax no.', page: 'Page', draft: 'DRAFT', void: 'VOID' },
  ar: { pick_list: 'قائمة التجهيز', picked: 'تم التجهيز', forCustomer: 'للعميل', deliverOn: 'تاريخ التسليم', notTaken: 'لم يُستلم', payment_opening: 'رصيد افتتاحي', partNo: 'رقم القطعة', warranty: 'الضمان', months: 'شهر', exchange_difference: 'فرق سعر الصرف', statement: 'كشف حساب', period: 'الفترة', opening: 'الرصيد السابق', closing: 'الرصيد', document: 'المستند', invoiced: 'المفوتر', receivedCol: 'المستلم', billed: 'المفوتر', paidCol: 'المدفوع', running: 'الرصيد', payment: 'دفعة', bill: 'فاتورة مورد', refund: 'مبلغ معاد', salesperson: 'مندوب المبيعات', quotation: 'عرض سعر', sales_order: 'أمر بيع', invoice: 'فاتورة', purchase_order: 'أمر شراء', delivery_note: 'إشعار تسليم', receipt: 'سند قبض', payment_voucher: 'سند صرف', credit_note: 'إشعار دائن', supplier_credit: 'إشعار مدين للمورد', from_payer: 'استلمنا من', method: 'طريقة الدفع', cash: 'نقدا', cheque: 'شيك', bank: 'تحويل بنكي', card: 'بطاقة', chequeNo: 'رقم الشيك', chequeDate: 'تاريخ الشيك', received: 'المبلغ المستلم', given: 'المبلغ المدفوع', forDocs: 'مقابل', docTotal: 'إجمالي المستند', unused: 'رصيد دائن', refunded: 'المبلغ المعاد', source: 'مقابل', reason: 'السبب', expected: 'التاريخ المتوقع', from: 'التسليم إلى', batch: 'التشغيلة', expiry: 'الانتهاء', signed: 'استلمها', signature: 'التوقيع', supplier: 'المورد', number: 'الرقم', date: 'التاريخ', valid: 'صالح حتى', due: 'تاريخ الاستحقاق', reference: 'مرجعكم', to: 'إلى', item: 'الصنف', qty: 'الكمية', price: 'السعر', discount: 'خصم %', amount: 'المبلغ', subtotal: 'المجموع الفرعي', less: 'الخصم', tax: 'الضريبة', total: 'الإجمالي', paid: 'المدفوع', balance: 'المبلغ المستحق', notes: 'ملاحظات', terms: 'الشروط', cr: 'س.ت', taxNo: 'الرقم الضريبي', page: 'صفحة', draft: 'مسودة', void: 'ملغاة' },
};
export const PAPER = ['A3', 'A4', 'A5', 'B2', 'B4', 'B5'] as const;
export type Paper = (typeof PAPER)[number];
export type PdfType = 'quotation' | 'sales_order' | 'invoice' | 'purchase_order' | 'delivery_note' | 'pick_list' | 'receipt' | 'payment_voucher' | 'credit_note' | 'supplier_credit' | 'statement';
export interface PdfInput {
  type: PdfType; timezone: string; paper: Paper; lang: 'en' | 'ar'; color: string; decimals: number; currency: string; footer: string | null;
  company: { name: string; name_ar: string | null; address: string | null; phone: string | null; email: string | null; cr_number: string | null; tax_number: string | null };
  logo?: Buffer | null;
  /** By item, where the company wants them on its quotations. */
  photos?: Map<string, Buffer>;
  doc: any;
}
/** Draws a document as PDF, on the paper the company chose. Mixed Arabic and English text is put in reading order line by line. */
export function documentPdf(p: PdfInput): Promise<Buffer> {
  const w = WORDS[p.lang];
  const rtl = p.lang === 'ar';
  const pdf = new PDFDocument({ size: p.paper, margin: 40, autoFirstPage: false, bufferPages: true, info: { Title: `${w[p.type]} ${p.doc.number}`, Author: p.company.name } });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => { pdf.on('data', (c: Buffer) => chunks.push(c)); pdf.on('end', () => resolve(Buffer.concat(chunks))); pdf.on('error', reject); });
  pdf.registerFont('r', REGULAR).registerFont('b', BOLD);
  // Everything is drawn for A4. All A and B papers have the same shape, so other sizes are the same page made larger or smaller.
  const newPage = () => { pdf.addPage(); pdf.scale(pdf.page.width / 595.28); };
  newPage();
  const L = 40, R = 555, W = R - L, INK = '#1c2430', MUTED = '#5d6878';

  /** One line, cut into runs of a single direction and drawn from left to right. */
  const runs = (s: string) => {
    const levels = bidi.getEmbeddingLevels(s); // direction of the first letter, so amounts and English text keep their order in Arabic documents
    const order: number[] = Array.from({ length: s.length }, (_, i) => i);
    for (const [a, b] of bidi.getReorderSegments(s, levels)) order.splice(a, b - a + 1, ...order.slice(a, b + 1).reverse());
    const out: string[] = [];
    for (let i = 0; i < order.length; ) {
      const level = levels.levels[order[i]!]!;
      let j = i;
      while (j < order.length && levels.levels[order[j]!] === level) j++;
      const part = order.slice(i, j).sort((x, y) => x - y);
      const run = part.map((k) => s[k]).join('');
      // The PDF library turns the letters of an Arabic word around, but not the order of the words.
      if (level % 2) out.push(...run.split(/( )/).filter(Boolean).reverse());
      else out.push(run);
      i = j;
    }
    return out;
  };
  const wrap = (s: string, width: number) => {
    const lines: string[] = [];
    for (const para of s.split(/\r?\n/)) {
      let line = '';
      for (let word of para.split(' ')) {
        const next = line ? `${line} ${word}` : word;
        if (pdf.widthOfString(next) <= width) { line = next; continue; }
        if (line) lines.push(line);
        while (pdf.widthOfString(word) > width && word.length > 1) {
          let n = word.length - 1;
          while (n > 1 && pdf.widthOfString(word.slice(0, n)) > width) n--;
          lines.push(word.slice(0, n));
          word = word.slice(n);
        }
        line = word;
      }
      lines.push(line);
    }
    return lines;
  };
  /** `align` is start or end of the reading direction. Returns the height used. */
  const text = (s: string, x: number, y: number, width: number, o: { size?: number; bold?: boolean; color?: string; align?: 'start' | 'end' } = {}) => {
    const size = o.size ?? 9;
    pdf.font(o.bold ? 'b' : 'r').fontSize(size).fillColor(o.color ?? INK);
    const lines = wrap(s, width);
    const right = (o.align === 'end') !== rtl;
    lines.forEach((l, i) => {
      if (!l) return;
      const parts = runs(l);
      let at = right ? x + width - parts.reduce((n, r) => n + pdf.widthOfString(r), 0) : x;
      for (const r of parts) { pdf.text(r, at, y + i * size * 1.45, { lineBreak: false }); at += pdf.widthOfString(r); }
    });
    return lines.length * size * 1.45;
  };
  const side = (x: number, width: number) => (rtl ? L + R - x - width : x); // mirrors a column for Arabic
  const money = (v: unknown) => Number(v).toLocaleString('en-US', { minimumFractionDigits: p.decimals, maximumFractionDigits: p.decimals });
  const amount = (v: unknown) => `${money(v)} ${p.currency}`;
  const date = (v: string | Date) => new Date(v).toLocaleDateString('en-GB', { timeZone: 'UTC' });

  const c = p.company;
  const name = (rtl && c.name_ar) || c.name;
  let y = 40;
  if (p.logo) { pdf.image(p.logo, side(L, 180), y, { fit: [180, 52], align: rtl ? 'right' : undefined }); y += 60; }
  y += text(name, side(L, 300), y, 300, { size: 15, bold: true });
  for (const s of [c.address, [c.phone, c.email].filter(Boolean).join('  '), [c.cr_number && `${w.cr}: ${c.cr_number}`, c.tax_number && `${w.taxNo}: ${c.tax_number}`].filter(Boolean).join('  ')]) if (s) y += text(s, side(L, 300), y + 2, 300, { color: MUTED });
  text(w[p.type], side(355, 200), 38, 200, { size: 20, bold: true, color: p.color, align: 'end' });
  if (['draft', 'pending_approval', 'void', 'cancelled'].includes(p.doc.status)) text(['void', 'cancelled'].includes(p.doc.status) ? w.void : w.draft, side(355, 200), 68, 200, { size: 11, bold: true, color: '#b91c1c', align: 'end' });
  y = Math.max(y, 90) + 14;
  pdf.moveTo(L, y).lineTo(R, y).lineWidth(0.7).strokeColor('#d5dae1').stroke();
  y += 14;

  const pick = p.type === 'pick_list'; // for the store: with a box to tick on paper
  const voucher = p.type === 'receipt' || p.type === 'payment_voucher'; // money that came or went, with the documents it paid
  const credit = p.type === 'credit_note' || p.type === 'supplier_credit';
  const account = p.type === 'statement'; // everything between the company and one customer or supplier
  const cust = p.doc.customer;
  let left = y + text(['purchase_order', 'payment_voucher', 'supplier_credit'].includes(p.type) || p.doc.side === 'supplier' ? w.supplier : p.type === 'receipt' ? w.from_payer : p.type === 'pick_list' ? w.forCustomer : w.to, side(L, 280), y, 280, { color: MUTED });
  left += text((rtl && cust.name_ar) || cust.name, side(L, 280), left, 280, { size: 11, bold: true });
  for (const s of [cust.address, cust.phone, cust.tax_number && `${w.taxNo}: ${cust.tax_number}`]) if (s) left += text(s, side(L, 280), left, 280, { color: MUTED });
  let right = y;
  const facts: [string, string | null][] = [[w.number, p.doc.number], [w.date, date(p.doc.doc_date)], [w.deliverOn, pick && p.doc.delivery_date ? date(p.doc.delivery_date) : null], [w.period, account ? `${date(p.doc.from)} - ${date(p.doc.to)}` : null], [w.valid, p.type === 'quotation' && p.doc.valid_until ? date(p.doc.valid_until) : null], [w.due, p.type === 'invoice' ? date(p.doc.due_date) : null], [w.expected, p.type === 'purchase_order' && p.doc.expected_on ? date(p.doc.expected_on) : null], [w.from, p.type === 'purchase_order' ? p.doc.warehouse : null], [w.reference, p.doc.customer_reference ?? null], [w.salesperson, p.doc.salesman ?? null],
    [w.method, voucher ? (p.doc.method === 'opening' ? w.payment_opening : w[p.doc.method as 'cash']) : null], [w.chequeNo, p.doc.cheque?.cheque_number ?? null], [w.chequeDate, p.doc.cheque ? date(p.doc.cheque.due_on) : null], [w.reference, voucher ? p.doc.reference : null], [w.source, credit ? p.doc.document : null]];
  for (const [k, v] of facts) if (v) { text(k, side(355, 90), right, 90, { color: MUTED }); right += text(v, side(445, 110), right, 110, { align: 'end', bold: k === w.number }) + 2; }
  y = Math.max(left, right) + 16;

  if (voucher) {
    text(p.type === 'receipt' ? w.received : w.given, side(L, 200), y + 3, 200, { size: 11, bold: true });
    y += text(amount(p.doc.amount), side(255, 300), y, 300, { size: 15, bold: true, align: 'end', color: p.color }) + 16;
  }
  if (account) {
    text(w.closing, side(L, 200), y + 3, 200, { size: 11, bold: true });
    y += text(amount(p.doc.closing), side(255, 300), y, 300, { size: 15, bold: true, align: 'end', color: p.color }) + 16;
  }
  const lines: any[] = voucher ? p.doc.allocations : account && Number(p.doc.opening) ? [{ opening: true, balance: p.doc.opening }, ...p.doc.lines] : p.doc.lines;
  const discounts = lines.some((l: any) => Number(l.discount_percent) > 0);
  const note = pick || p.type === 'delivery_note'; // goods only, without prices
  const batches = note && lines.some((l: any) => l.batches.length);
  const cols: [string, number, 'start' | 'end'][] = account ? [[w.date, 75, 'start'], [w.document, 185, 'start'], [p.doc.side === 'supplier' ? w.billed : w.invoiced, 85, 'end'], [p.doc.side === 'supplier' ? w.paidCol : w.receivedCol, 85, 'end'], [w.running, 85, 'end']] : voucher ? [['#', 20, 'start'], [w.forDocs, 210, 'start'], [w.date, 85, 'start'], [w.docTotal, 100, 'end'], [w.amount, 100, 'end']] : pick ? [['#', 20, 'start'], [w.item, batches ? 230 : 350, 'start'], ...(batches ? [[w.batch, 70, 'start'], [w.expiry, 65, 'start']] as [string, number, 'start'][] : []), [w.qty, batches ? 70 : 85, 'end'], [w.picked, 60, 'end']] : note ? (batches ? [['#', 20, 'start'], [w.item, 255, 'start'], [w.batch, 95, 'start'], [w.expiry, 70, 'start'], [w.qty, 75, 'end']] : [['#', 20, 'start'], [w.item, 395, 'start'], [w.qty, 100, 'end']]) : discounts ? [['#', 20, 'start'], [w.item, 230, 'start'], [w.qty, 70, 'end'], [w.price, 65, 'end'], [w.discount, 50, 'end'], [w.amount, 80, 'end']] : [['#', 20, 'start'], [w.item, 265, 'start'], [w.qty, 75, 'end'], [w.price, 70, 'end'], [w.amount, 85, 'end']];
  const row = (cells: string[], bold = false, color = INK) => { let x = L; let h = 0; cols.forEach(([, cw, align], i) => { h = Math.max(h, text(cells[i]!, side(x + 4, cw - 8), y, cw - 8, { bold, color, align })); x += cw; }); return h; };
  const head = () => { pdf.rect(L, y - 5, W, 23).fill(p.color); row(cols.map(([n]) => n), true, '#ffffff'); y += 25; };
  const room = (h: number, onNew?: () => void) => { if (y + h > 775) { newPage(); y = 45; onNew?.(); } };
  if (lines.length) head();
  lines.forEach((l: any, i: number) => {
    const title = account ? (l.opening ? w.opening : `${w[l.kind as 'invoice']} ${l.number}`) : voucher ? l.number : rtl && l.name_ar ? l.name_ar : l.description;
    pdf.font('r').fontSize(9);
    const photo = p.photos?.get(l.item_id);
    const beside = photo ? 46 : 0; // the photo stands before the name
    const under = [l.sku, l.part_number && `${w.partNo} ${l.part_number}`, l.warranty_months && `${w.warranty}: ${l.warranty_months} ${w.months}`, l.sent_quantity && `${w.notTaken}: ${+(Number(l.sent_quantity) - Number(l.quantity)).toFixed(4)} ${l.unit}`].filter(Boolean).join('  ·  ');
    room(Math.max(wrap(title, cols[1]![1] - 8 - beside).length * 13 + 22, photo ? 50 : 0), head);
    const top = y;
    const sum = (v: unknown) => (Number(v) ? money(v) : '');
    const cells = account ? [l.opening ? '' : date(l.date), title, sum(l.debit ?? 0), sum(l.credit ?? 0), money(l.balance)] : voucher ? [String(i + 1), title, date(l.doc_date), money(l.total), money(l.amount)] : note ? [String(i + 1), title, ...(batches ? [l.batches.map((b: any) => b.batch_number).join('\n'), l.batches.map((b: any) => (b.expires_on ? date(b.expires_on) : '-')).join('\n')] : []), `${Number(l.quantity)} ${l.unit}`, ...(pick ? [''] : [])] : [String(i + 1), title, `${Number(l.quantity)} ${l.unit}`, money(l.unit_price), ...(discounts ? [String(Number(l.discount_percent))] : []), money(l.line_total)];
    let h = row(photo ? cells.map((c, k) => (k === 1 ? '' : c)) : cells);
    if (pick) pdf.rect(side(R - 18, 13), top, 13, 13).lineWidth(0.9).strokeColor('#5d6878').stroke();
    if (photo) { pdf.image(photo, side(L + 24, 38), top, { fit: [38, 38], align: 'center', valign: 'center' }); h = Math.max(h, text(title, side(L + 24 + beside, cols[1]![1] - 8 - beside), y, cols[1]![1] - 8 - beside)); }
    if (under) h += text(under, side(L + 24 + beside, cols[1]![1] - 8 - beside), y + h, cols[1]![1] - 8 - beside, { size: 7.5, color: MUTED });
    y += Math.max(h, photo ? 40 : 0) + 5;
    pdf.moveTo(L, y).lineTo(R, y).lineWidth(0.5).strokeColor('#e3e7ec').stroke();
    y += 6;
  });

  const d = p.doc;
  const totals: [string, string, boolean][] = note || voucher || account ? [] : [[w.subtotal, amount(d.subtotal), false]];
  if (voucher) { const back = d.refunds.reduce((n: number, r: any) => n + (r.status === 'posted' ? Number(r.amount) : 0), 0); if (back) totals.push([w.refunded, amount(back), false]); if (Number(d.unused) > 0) totals.push([w.unused, amount(d.unused), true]); }
  if (Number(d.discount_total) > 0) totals.push([w.less, `-${amount(d.discount_total)}`, false]);
  if (Number(d.tax_total) > 0) totals.push([w.tax, amount(d.tax_total), false]);
  if (!note && !voucher && !account) totals.push([w.total, amount(d.total), true]);
  if (Number(d.amount_paid) > 0) totals.push([w.paid, amount(d.amount_paid), false], [w.balance, amount(Number(d.total) - Number(d.amount_paid)), true]);
  room(totals.length * 20 + 10);
  y += 6;
  for (const [k, v, bold] of totals) { text(k, side(325, 100), y, 100, { bold, size: bold ? 11 : 9 }); y += text(v, side(425, 126), y, 126, { bold, size: bold ? 11 : 9, align: 'end' }) + 4; }
  for (const [k, v] of [[w.reason, credit ? d.reason : null], [w.notes, d.notes], [w.terms, d.terms]] as [string, string | null][]) {
    if (!v) continue;
    pdf.font('r').fontSize(9);
    room(Math.min(wrap(v, W).length * 13 + 30, 300));
    y += 12 + text(k, side(L, W), y + 10, W, { bold: true });
    for (const para of v.split('\n')) { pdf.font('r').fontSize(9); room(wrap(para, W).length * 13); y += text(para || ' ', side(L, W), y, W, { color: MUTED }); }
  }
  if (voucher) { room(70); y += 46; pdf.moveTo(side(335, 220), y).lineTo(side(335, 220) + 220, y).lineWidth(0.7).strokeColor('#9aa4b2').stroke(); text(w.signature, side(335, 220), y + 4, 220, { color: MUTED }); }
  if ((note && !pick) || d.signature) {
    room(120);
    y += 24;
    text(`${w.signed}: ${d.received_by ?? ''}`, side(L, 250), y, 250);
    if (d.delivered_at) text(new Date(d.delivered_at).toLocaleDateString('en-GB', { timeZone: p.timezone }), side(L, 250), y + 16, 250, { color: MUTED });
    text(w.signature, side(335, 220), y, 220);
    if (d.signature) pdf.image(d.signature.content, side(335, 180), y + 14, { fit: [180, 60] });
    pdf.moveTo(side(335, 220), y + 80).lineTo(side(335, 220) + 220, y + 80).lineWidth(0.7).strokeColor('#9aa4b2').stroke();
  }
  const { count } = pdf.bufferedPageRange();
  for (let i = 0; i < count; i++) {
    pdf.switchToPage(i);
    pdf.page.margins.bottom = 0;
    if (p.footer) text(p.footer.replaceAll('\n', ' ').slice(0, 160), side(L, 430), 805, 430, { size: 7.5, color: MUTED });
    text(`${w.page} ${i + 1} / ${count}`, side(475, 80), 805, 80, { size: 7.5, color: MUTED, align: 'end' });
  }
  pdf.end();
  return done;
}

/** Photos of the first items only: every one makes the file that goes to the customer larger. */
async function photosOf(tx: Tx, lines: { item_id: string | null }[]) {
  const ids = [...new Set(lines.flatMap((l) => l.item_id ?? []))].slice(0, 60);
  const rows = await tx.attachments.findMany({ where: { entity_type: 'item', file_name: 'photo', entity_id: { in: ids }, deleted_at: null }, select: { entity_id: true, content: true } });
  return new Map(rows.flatMap((r) => (r.content ? [[r.entity_id!, Buffer.from(r.content)] as const] : [])));
}
/** Loads a document inside its company and draws it. The one way every PDF is made. */
export async function drawPdf(db: Db, me: Ctx, type: PdfType, lang: 'en' | 'ar' | undefined, load: (tx: Tx) => Promise<any>) {
  const branding = await db.platform((tx) => tx.platform_settings.findUniqueOrThrow({ where: { id: 1 } }));
  const input = await db.tenant(me.companyId, async (tx): Promise<PdfInput> => {
    const s = await tx.company_settings.findFirstOrThrow();
    const doc = agreed(await load(tx), s.currency);
    const currency = doc.currency ?? s.currency;
    const { decimals } = await tx.currencies.findUniqueOrThrow({ where: { code: currency } });
    return { type, timezone: s.timezone, paper: s.paper_size as Paper, lang: lang ?? ((doc.customer.document_language ?? s.document_language) as 'en' | 'ar'), decimals, doc, currency, footer: s.document_footer, color: branding.primary_color, company: await tx.companies.findUniqueOrThrow({ where: { id: me.companyId } }), photos: type === 'quotation' && s.quotation_photos ? await photosOf(tx, doc.lines) : undefined, logo: await companyLogo(tx, me.companyId).then((f) => f?.content && Buffer.from(f.content)) };
  });
  return { file: await documentPdf(input), name: `${type === 'statement' ? 'Statement-' : ''}${input.doc.number.replace(/[^\w.-]/g, '_')}.pdf` };
}
export async function sendPdf(db: Db, me: Ctx, res: Response, type: PdfType, lang: 'en' | 'ar' | undefined, load: (tx: Tx) => Promise<any>) {
  const { file, name } = await drawPdf(db, me, type, lang, load);
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${name}"` }).send(file);
}
