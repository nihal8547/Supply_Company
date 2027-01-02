import { HttpException, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Redis } from 'ioredis';
import { config } from '../config.js';

/**
 * Fixed-window counters. Redis shares them between API instances; without Redis (or while it is
 * down) each instance counts on its own, so a Redis outage never removes the limits.
 */
@Injectable()
export class RateLimiter implements OnModuleDestroy {
  private readonly log = new Logger('RateLimit');
  private readonly memory = new Map<string, { n: number; until: number }>();
  private readonly redis = config.redisUrl
    ? new Redis(config.redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false, retryStrategy: (n) => Math.min(n * 500, 10_000) })
    : null;
  private readonly sweep = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of this.memory) if (v.until < now) this.memory.delete(k);
  }, 30_000).unref();

  constructor() {
    this.redis?.on('error', (e) => this.log.warn(`Redis unavailable, counting in memory: ${e.message}`));
  }

  async hit(key: string, limit: number, seconds: number, /** In place of the seconds, when they would be many. */ say?: string) {
    const { n, wait } = await this.count(`rl:${key}`, seconds);
    if (n > limit) throw new HttpException({ message: say ?? `Too many requests. Try again in ${wait} seconds.`, retryAfter: wait }, 429);
    return { remaining: limit - n, reset: wait };
  }

  private async count(key: string, seconds: number) {
    if (this.redis?.status === 'ready') {
      try {
        const r = await this.redis.multi().incr(key).expire(key, seconds, 'NX').ttl(key).exec();
        if (r) return { n: Number(r[0]?.[1]), wait: Math.max(1, Number(r[2]?.[1])) };
      } catch { /* fall through to memory */ }
    }
    const now = Date.now();
    let e = this.memory.get(key);
    if (!e || e.until < now) this.memory.set(key, (e = { n: 0, until: now + seconds * 1000 }));
    e.n++;
    return { n: e.n, wait: Math.max(1, Math.ceil((e.until - now) / 1000)) };
  }

  onModuleDestroy() {
    clearInterval(this.sweep);
    this.redis?.disconnect();
  }
}
