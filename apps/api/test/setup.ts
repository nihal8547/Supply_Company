import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import pg from 'pg';

/** A fresh database for every run, next to the development one. */
export default async function setup() {
  if (existsSync('../../.env')) process.loadEnvFile('../../.env');
  const to = (url: string | undefined, name: string) => { const u = new URL(url!); u.pathname = `/${name}`; return u.toString(); };
  const env = {
    DATABASE_ADMIN_URL: to(process.env.DATABASE_ADMIN_URL, 'supply_test'), DATABASE_URL: to(process.env.DATABASE_URL, 'supply_test'),
    PLATFORM_ADMIN_EMAIL: 'root@test.local', PLATFORM_ADMIN_PASSWORD: 'first-Secret-77', WEB_ORIGIN: 'http://web.test', REDIS_URL: '', TRUST_PROXY: '1',
  };
  const db = new pg.Client({ connectionString: to(process.env.DATABASE_ADMIN_URL, 'postgres') });
  await db.connect();
  await db.query('DROP DATABASE IF EXISTS supply_test WITH (FORCE)');
  await db.query('CREATE DATABASE supply_test');
  await db.end();
  Object.assign(process.env, env);
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], { env: process.env, stdio: 'pipe' });
  execFileSync('node', ['dist/setup.js'], { env: process.env, stdio: 'pipe' });
}
