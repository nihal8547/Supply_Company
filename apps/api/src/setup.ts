/** Run after migrations, as the database owner: API login, reference data, first plan and first platform admin. Safe to repeat. */
import { existsSync } from 'node:fs';
import pg from 'pg';
import { hashPassword, newPassword } from './auth/passwords.js';
import { ALL_PERMISSIONS, MODULES } from './modules.registry.js';
import { ROLE_SEEDS, seedKeys } from './platform/provision.js';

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
    ['GBP', 'British Pound', '£', 2, false], ['TRY', 'Turkish Lira', '₺', 2, false], ['CHF', 'Swiss Franc', 'CHF', 2, false], ['JPY', 'Japanese Yen', '¥', 0, false], ['KRW', 'South Korean Won', '₩', 0, false], ['THB', 'Thai Baht', '฿', 2, false], ['MYR', 'Malaysian Ringgit', 'RM', 2, false], ['SGD', 'Singapore Dollar', 'S$', 2, false],
    ['VND', 'Vietnamese Dong', '₫', 0, false], ['IDR', 'Indonesian Rupiah', 'Rp', 2, false], ['PKR', 'Pakistani Rupee', 'Rs', 2, false], ['BDT', 'Bangladeshi Taka', '৳', 2, false], ['LKR', 'Sri Lankan Rupee', 'Rs', 2, false], ['EGP', 'Egyptian Pound', 'E£', 2, false], ['JOD', 'Jordanian Dinar', 'JD', 3, false],
  ]) await db.query('INSERT INTO currencies VALUES ($1,$2,$3,$4,$5) ON CONFLICT (code) DO UPDATE SET name=$2, symbol=$3, decimals=$4, is_gcc=$5', [code, name, symbol, decimals, gcc]);

  for (const [sort, m] of MODULES.entries()) {
    await db.query('INSERT INTO modules (key,name,group_key,is_core,sort) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (key) DO UPDATE SET name=$2, group_key=$3, is_core=$4, sort=$5', [m.key, m.name, m.group, !!m.core, sort]);
  }
  await db.query('DELETE FROM modules WHERE key <> ALL ($1)', [MODULES.map((m) => m.key)]);
  await db.query('DELETE FROM module_dependencies');
  for (const m of MODULES) for (const d of m.dependsOn ?? []) await db.query('INSERT INTO module_dependencies VALUES ($1,$2)', [m.key, d]);
  const added = await db.query("INSERT INTO permissions SELECT split_part(p,':',1), split_part(p,':',2) FROM unnest($1::text[]) p ON CONFLICT DO NOTHING RETURNING module_key || ':' || action AS key", [ALL_PERMISSIONS]);
  await db.query("DELETE FROM permissions WHERE module_key || ':' || action <> ALL ($1)", [ALL_PERMISSIONS]);

  // Rights that did not exist before are given to the roles that would start with them today. Rights a company took away stay away.
  const fresh = new Set(added.rows.map((r) => r.key as string));
  for (const r of ROLE_SEEDS) {
    const keys = seedKeys(r).filter((k) => fresh.has(k));
    if (keys.length) await db.query("INSERT INTO role_permissions (company_id, role_id, module_key, action) SELECT r.company_id, r.id, split_part(p,':',1), split_part(p,':',2) FROM roles r, unnest($2::text[]) p WHERE r.system_key = $1 AND r.deleted_at IS NULL ON CONFLICT DO NOTHING", [r.key, keys]);
  }

  await db.query('INSERT INTO platform_settings (id) VALUES (1) ON CONFLICT DO NOTHING');
  if (!(await db.query('SELECT 1 FROM plans LIMIT 1')).rowCount) {
    await db.query("INSERT INTO plans (name, max_users, max_whatsapp_numbers, monthly_ai_budget) VALUES ('Standard', 25, 5, 20)");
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
