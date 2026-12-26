/** For when no platform admin can sign in any more. Run on the server: node dist/reset-admin.js [email]. Prints a temporary password. */
import { existsSync } from 'node:fs';
import pg from 'pg';
import { hashPassword, temporaryPassword } from './auth/passwords.js';

if (existsSync('../../.env')) process.loadEnvFile('../../.env');
const db = new pg.Client({ connectionString: process.env.DATABASE_ADMIN_URL });
await db.connect();
try {
  await db.query('BEGIN');
  await db.query("SELECT set_config('app.platform', 'on', true)");
  const email = process.argv[2];
  const { rows } = await db.query('SELECT id, email FROM users WHERE is_platform_admin AND deleted_at IS NULL AND ($1::text IS NULL OR lower(email) = lower($1)) ORDER BY created_at', [email ?? null]);
  if (rows.length !== 1) {
    console.error(rows.length ? `There are several platform admins. Name one: ${rows.map((r) => r.email).join(', ')}` : 'There is no platform admin with this email');
    process.exitCode = 1;
  } else {
    const password = temporaryPassword();
    await db.query("UPDATE users SET password_hash = $2, must_change_password = true, status = 'active', failed_logins = 0, locked_until = NULL WHERE id = $1", [rows[0].id, await hashPassword(password)]);
    await db.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [rows[0].id]);
    await db.query("INSERT INTO platform_logs (user_id, user_name, action, summary) VALUES ($1, 'Server', 'reset_password', $2)", [rows[0].id, `New temporary password for ${rows[0].email}, made on the server`]);
    console.log(`Sign in as ${rows[0].email} with this temporary password: ${password}`);
  }
  await db.query('COMMIT');
} finally {
  await db.end();
}
