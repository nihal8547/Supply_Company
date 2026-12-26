import { Injectable } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Request } from 'express';
import type { Ctx } from '../auth/context.js';

export interface Answer { status: number; body: any }
export type Call = (method: 'GET' | 'POST' | 'PATCH', path: string, o?: { query?: Record<string, string | number | undefined>; body?: unknown; review?: string | null }) => Promise<Answer>;
const HEADER = 'x-inside';

/**
 * The AI has no door of its own to the data. Whatever it reads or saves goes through the same API as a click on the screen,
 * with the rights of the person it works for, so every check of a route also holds for the AI. The key of a visit is random,
 * lives in memory while the AI works, and is only taken from this machine.
 */
@Injectable()
export class Inside {
  private readonly visits = new Map<string, Ctx>();
  constructor(private readonly host: HttpAdapterHost) {}

  find(req: Request): Ctx | undefined {
    const key = req.headers[HEADER];
    if (typeof key !== 'string' || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')) return undefined;
    return this.visits.get(key);
  }

  async visit<T>(me: Ctx, work: (call: Call) => Promise<T>): Promise<T> {
    const keys: string[] = [];
    const key = (review: string | null) => { const k = randomBytes(32).toString('base64url'); this.visits.set(k, { ...me, ai: { review } }); keys.push(k); return k; };
    const plain = key(null);
    const a = this.host.httpAdapter.getHttpServer().address() as AddressInfo;
    const base = `http://${a.address === '::1' ? '[::1]' : '127.0.0.1'}:${a.port}/api/v1`;
    try {
      return await work(async (method, path, o = {}) => {
        const q = new URLSearchParams(Object.entries(o.query ?? {}).flatMap(([k, v]) => (v === undefined || v === '' ? [] : [[k, String(v)]])));
        const r = await fetch(`${base}${path}${q.size ? `?${q}` : ''}`, { method, redirect: 'error', signal: AbortSignal.timeout(20_000), headers: { [HEADER]: o.review ? key(o.review) : plain, 'content-type': 'application/json' }, ...(method !== 'GET' && { body: JSON.stringify(o.body ?? {}) }) });
        const text = await r.text();
        return { status: r.status, body: text ? JSON.parse(text) : null };
      });
    } finally {
      for (const k of keys) this.visits.delete(k);
    }
  }
}
