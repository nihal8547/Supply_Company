import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { config } from './config.js';
import { Prisma, PrismaClient } from './generated/prisma/client.js';

export type Tx = Prisma.TransactionClient;
export { Prisma };

/**
 * There is no way to query outside a scope: every transaction names the company it works for,
 * and PostgreSQL row-level security refuses everything else.
 */
@Injectable()
export class Db implements OnModuleDestroy {
  private readonly client = new PrismaClient({
    adapter: new PrismaPg({ connectionString: config.databaseUrl(), max: 20, statement_timeout: 15_000 }),
    transactionOptions: { maxWait: 5_000, timeout: 20_000 },
  });

  /** One company's data. */
  tenant<T>(companyId: string, fn: (tx: Tx) => Promise<T>, timeout?: number): Promise<T> {
    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.company_id', ${companyId}, true), set_config('app.platform', '', true)`;
      return fn(tx);
    }, timeout ? { timeout } : undefined);
  }

  /** Login, sessions and platform administration: companies, users, plans and usage. Business tables stay closed. */
  platform<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.company_id', '', true), set_config('app.platform', 'on', true)`;
      return fn(tx);
    });
  }

  /** Moves an open platform transaction into a company, for creating one with its first data. */
  async enterCompany(tx: Tx, companyId: string) {
    await tx.$executeRaw`SELECT set_config('app.company_id', ${companyId}, true)`;
  }

  async ping() {
    await this.client.$queryRaw`SELECT 1`;
  }

  async onModuleDestroy() {
    await this.client.$disconnect();
  }
}
