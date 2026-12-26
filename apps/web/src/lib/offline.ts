'use client';
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from './api';

export interface VanCustomer { id: string; name: string; phone: string | null; code: string; address: string | null; lists: string[]; owes: string; credit_limit: string; credit_left: string }
export interface PhoneItem { id: string; name: string; sku: string; barcodes: { barcode: string; unit_id: string | null }[]; tax_percent: string; selling_price: string; base_unit_id: string; units: { id: string; symbol: string; factor: string; price: string }[] }
export interface VanItem extends PhoneItem { in_van: string; expired: string; next_expiry: string | null }
/** `free` is what no other order claims yet. Null when nobody counts this item, or the company does not use stock. */
export interface OrderItem extends PhoneItem { free: string | null; reorder_level: string }
interface PriceRow { price_list_id: string; item_id: string; unit_id: string; min_quantity: string; price: string }
interface Stop { customer_id: string; route_id: string; route: string; position: number; visit: string | null }
/** What the server gave this phone to take orders with. */
export interface OrderDay { at: string; date: string; currency: string; decimals: number; more: boolean; customers: VanCustomer[]; route: Stop[]; items: OrderItem[]; prices: PriceRow[] }
/** What the server gave this phone to sell with. */
export interface VanDay {
  at: string; date: string; van: { id: string; name: string; registration: string }; settling: { id: string; number: string } | null; currency: string; decimals: number; offline_credit_limit: string; cheques: boolean;
  customers: VanCustomer[]; route: Stop[]; items: VanItem[]; prices: PriceRow[];
}
export interface SaleBody { client_ref: string; vehicle_id: string; customer_id: string; sold_at: string; notes: string | null; lines: { item_id: string; unit_id: string; quantity: string; unit_price: string }[]; payment: { method: string; amount: string; reference?: string | null; cheque?: { number: string; bank_name: string; due_on: string } | null } | null; received_by: string | null; signature: string | null }
export interface MoneyBody { client_ref: string; vehicle_id: string; customer_id: string; paid_at: string; method: string; amount: string; reference: string | null; notes: string | null; cheque: { number: string; bank_name: string; due_on: string } | null }
export interface OrderBody { client_ref: string; customer_id: string; taken_at: string; delivery_date: string | null; notes: string | null; lines: { item_id: string; unit_id: string; quantity: string; unit_price: string }[] }
/** Something done on this phone that the server does not have yet. */
export type Waiting = { ref: string; user: string; company: string; at: string; customer: string; total: string; error?: string } & ({ kind: 'sale'; body: SaleBody } | { kind: 'payment'; body: MoneyBody } | { kind: 'order'; body: OrderBody });
export interface Sent { id: string; number: string; status?: string; reason?: string | null; total?: string; amount_paid?: string; /** Items the store does not have enough of. */ short?: { item_id: string; name: string; free: string; ordered: string }[] }

let opened: Promise<IDBDatabase> | null = null;
const db = () => (opened ??= new Promise((ok, no) => {
  const r = indexedDB.open('webbea-van', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('day', { keyPath: 'user' }); r.result.createObjectStore('queue', { keyPath: 'ref' }); };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => { opened = null; no(new Error('This phone does not let the page keep data. Turn off private browsing.')); };
}));
async function store<T>(name: 'day' | 'queue', mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const d = await db();
  return new Promise((ok, no) => { const tx = d.transaction(name, mode, { durability: 'strict' }); const r = work(tx.objectStore(name)); tx.oncomplete = () => ok(r.result as T); tx.onerror = tx.onabort = () => no(new Error('This phone could not save. Free some space and try again.')); });
}
const changed = () => dispatchEvent(new Event('van-queue'));

export const keepDay = (user: string, day: VanDay) => store('day', 'readwrite', (s) => s.put({ user, day }));
export const keptDay = async (user: string) => (await store<{ day: VanDay } | undefined>('day', 'readonly', (s) => s.get(user)))?.day ?? null;
const orders = (user: string) => `${user}:orders`;
export const keepOrderDay = (user: string, day: OrderDay) => store('day', 'readwrite', (s) => s.put({ user: orders(user), day }));
export const keptOrderDay = async (user: string) => (await store<{ day: OrderDay } | undefined>('day', 'readonly', (s) => s.get(orders(user))))?.day ?? null;
export const waiting = async (user: string) => (await store<Waiting[]>('queue', 'readonly', (s) => s.getAll())).filter((w) => w.user === user).sort((a, b) => a.at.localeCompare(b.at));
export const drop = async (ref: string) => { await store('queue', 'readwrite', (s) => s.delete(ref)); changed(); };
const put = async (w: Waiting) => { await store('queue', 'readwrite', (s) => s.put(w)); changed(); };
/** After signing out nothing of the company stays, except what is not sent yet: that belongs to the person who made it. */
export async function forget(user: string) {
  try { await store('day', 'readwrite', (s) => s.delete(user)); await store('day', 'readwrite', (s) => s.delete(orders(user))); } catch { /* nothing was kept */ }
  navigator.serviceWorker?.controller?.postMessage('forget');
}
/** No answer, or the server is busy: nothing is wrong with what was sent, so it is sent again later. */
const later = (e: unknown) => !(e instanceof ApiError) || e.status === 0 || e.status === 401 || e.status === 429 || e.status >= 500;
const post = (w: Waiting) => api<Sent>('POST', { sale: '/van-sales', payment: '/van-sales/payments', order: '/take-orders' }[w.kind], w.body);

/** Saved on the phone first, then sent. Nothing is lost when the connection breaks in between, and a second send changes nothing. */
export async function send(w: Waiting): Promise<Sent | null> {
  await put(w);
  return navigator.locks.request('van-queue', async () => {
    try { const r = await post(w); await drop(w.ref); return r; } catch (e) { if (later(e)) return null; await drop(w.ref); throw e; }
  });
}
/** Sends what waits, the oldest first. What the server refuses stays with its reason, for a person to look at. */
export async function sendAll(user: string): Promise<{ sent: number; left: number }> {
  return navigator.locks.request('van-queue', async () => {
    let sent = 0;
    for (const w of await waiting(user)) {
      try { await post(w); await drop(w.ref); sent++; } catch (e) { if (later(e)) break; await put({ ...w, error: (e as Error).message }); }
    }
    return { sent, left: (await waiting(user)).length };
  });
}
/** What this phone still has to send, kept up to date. Sends by itself when the connection is back. Orders and van sales are shown on their own pages. */
export function useQueue(user: string, onSent?: () => void, orders = false) {
  const [rows, setRows] = useState<Waiting[] | null>(null);
  const [busy, setBusy] = useState(false);
  const read = useCallback(() => void waiting(user).then((w) => setRows(w.filter((x) => (x.kind === 'order') === orders)), () => setRows([])), [user, orders]);
  const sync = useCallback(async () => { setBusy(true); try { if ((await sendAll(user)).sent) onSent?.(); } catch { /* shown as still waiting */ } finally { setBusy(false); } }, [user, onSent]);
  useEffect(() => { read(); addEventListener('van-queue', read); return () => removeEventListener('van-queue', read); }, [read]);
  useEffect(() => {
    void sync();
    const t = setInterval(() => { if (navigator.onLine) void waiting(user).then((w) => { if (w.some((x) => !x.error)) void sync(); }, () => {}); }, 60_000);
    addEventListener('online', sync);
    return () => { clearInterval(t); removeEventListener('online', sync); };
  }, [sync, user]);
  return { rows, busy, sync };
}
/** Keeps the selling and ordering pages for later, once per visit. */
export function useOfflinePage() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
    void navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).then((r) => r.active?.postMessage('keep'), () => {});
  }, []);
}

const round = (n: number, d: number) => Number(`${Math.round(Number(`${n.toFixed(8)}e${d}`))}e-${d}`);
export interface Pick<I extends PhoneItem = VanItem> { item: I; unit_id: string; quantity: string; /** Agreed with the customer instead of the normal price. */ price?: string }
/**
 * Prices without a connection, in the server's order: the customer's list, the group's list, the pack's price, the item's
 * price. Only for the screen of this phone: the server works everything out again when the sale is sent.
 */
export function priceHere(day: { decimals: number; prices: PriceRow[] }, customer: VanCustomer, picks: Pick<PhoneItem>[]) {
  let subtotal = 0, tax = 0;
  const lines = picks.map(({ item, unit_id, quantity, price: agreed }) => {
    const unit = item.units.find((u) => u.id === unit_id)!;
    const [q, f] = [Number(quantity) || 0, Number(unit.factor)];
    let price: number | null = null;
    for (const list of customer.lists) {
      const own = day.prices.filter((p) => p.price_list_id === list && p.item_id === item.id);
      const exact = own.find((p) => p.unit_id === unit_id && Number(p.min_quantity) <= q);
      const base = own.find((p) => p.unit_id === item.base_unit_id && Number(p.min_quantity) <= q * f);
      if (exact) { price = Number(exact.price); break; }
      if (base) { price = Number(base.price) * f; break; }
    }
    const list_price = round(price ?? Number(unit.price), day.decimals);
    const unit_price = agreed ? Number(agreed) || 0 : list_price;
    const line_total = round(q * unit_price, day.decimals);
    subtotal += line_total;
    tax += round((line_total * Number(item.tax_percent)) / 100, day.decimals);
    return { unit_price: agreed || unit_price.toFixed(day.decimals), list_price: list_price.toFixed(day.decimals), line_total: line_total.toFixed(day.decimals) };
  });
  return { lines, subtotal: round(subtotal, day.decimals).toFixed(day.decimals), tax_total: round(tax, day.decimals).toFixed(day.decimals), total: round(subtotal + tax, day.decimals).toFixed(day.decimals) };
}
