import { existsSync } from 'node:fs';
import { defineConfig } from 'prisma/config';

if (existsSync('../../.env')) process.loadEnvFile('../../.env');

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  // Migrations run as the owner; the API itself connects as supply_app, which row-level security applies to.
  datasource: { url: process.env.DATABASE_ADMIN_URL ?? '' },
});
