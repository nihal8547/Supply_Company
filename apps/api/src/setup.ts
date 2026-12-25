/** Run after migrations, as the database owner: API login, reference data, first plan and first platform admin. Safe to repeat. */
import { existsSync } from 'node:fs';
import pg from 'pg';
import { hashPassword, newPassword } from './auth/passwords.js';
import { ALL_PERMISSIONS, MODULES } from './modules.registry.js';

if (existsSync('../../.env')) process.loadEnvFile('../../.env');
const admin = process.env.DATABASE_ADMIN_URL;
const runtime = process.env.DATABASE_URL;
if (!admin || !runtime) throw new Error('Set DATABASE_ADMIN_URL and DATABASE_URL');

const { username, password } = new URL(runtime);
if (username !== 'supply_app') throw new Error('DATABASE_URL must use the supply_app role: row-level security does not protect other roles');
const db = new pg.Client({ connectionString: admin });
await db.connect();
try {
  await db.query('BEGIN');
  await db.query("SELECT set_config('app.platform', 'on', true)");
  await db.query(`ALTER ROLE supply_app LOGIN PASSWORD ${db.escapeLiteral(decodeURIComponent(password))}`);
  for (const [code, name, symbol, decimals, gcc] of [
    ['QAR', 'Qatari Riyal', 'QR', 2, true], ['SAR', 'Saudi Riyal', 'SAR', 2, true], ['AED', 'UAE Dirham', 'AED', 2, true],
    ['KWD', 'Kuwaiti Dinar', 'KD', 3, true], ['BHD', 'Bahraini Dinar', 'BD', 3, true], ['OMR', 'Omani Rial', 'OMR', 3, true],
    ['USD', 'US Dollar', '$', 2, false], ['EUR', 'Euro', '€', 2, false], ['CNY', 'Chinese Yuan', '¥', 2, false], ['INR', 'Indian Rupee', '₹', 2, false],
  ]) await db.query('INSERT INTO currencies VALUES ($1,$2,$3,$4,$5) ON CONFLICT (code) DO UPDATE SET name=$2, symbol=$3, decimals=$4, is_gcc=$5', [code, name, symbol, decimals, gcc]);

  for (const [sort, m] of MODULES.entries()) {
    await db.query('INSERT INTO modules (key,name,group_key,is_core,sort) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (key) DO UPDATE SET name=$2, group_key=$3, is_core=$4, sort=$5', [m.key, m.name, m.group, !!m.core, sort]);
  }
  await db.query('DELETE FROM modules WHERE key <> ALL ($1)', [MODULES.map((m) => m.key)]);
  await db.query('DELETE FROM module_dependencies');
  for (const m of MODULES) for (const d of m.dependsOn ?? []) await db.query('INSERT INTO module_dependencies VALUES ($1,$2)', [m.key, d]);
  await db.query("INSERT INTO permissions SELECT split_part(p,':',1), split_part(p,':',2) FROM unnest($1::text[]) p ON CONFLICT DO NOTHING", [ALL_PERMISSIONS]);
  await db.query("DELETE FROM permissions WHERE module_key || ':' || action <> ALL ($1)", [ALL_PERMISSIONS]);

  await db.query('INSERT INTO platform_settings (id) VALUES (1) ON CONFLICT DO NOTHING');
  if (!(await db.query('SELECT 1 FROM plans LIMIT 1')).rowCount) {
    await db.query("INSERT INTO plans (name, max_users, max_whatsapp_numbers) VALUES ('Standard', 25, 5)");
  }
  const { PLATFORM_ADMIN_EMAIL: email, PLATFORM_ADMIN_PASSWORD: pass } = process.env;
  if (!(await db.query('SELECT 1 FROM users WHERE is_platform_admin LIMIT 1')).rowCount) {
    if (!email || !pass) throw new Error('Set PLATFORM_ADMIN_EMAIL and PLATFORM_ADMIN_PASSWORD to create the first platform admin');
    await db.query("INSERT INTO users (email, name, password_hash, is_platform_admin) VALUES (lower($1), 'Platform Admin', $2, true)", [email, await hashPassword(newPassword.parse(pass))]);
  }
  await db.query('COMMIT');
  console.log('Database is ready');
} catch (e) {
  await db.query('ROLLBACK');
  throw e;
} finally {
  await db.end();
}
