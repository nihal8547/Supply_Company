import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { config } from '../config.js';

/** Made from something that is not in the database, so a copy or a backup of the database gives nobody the keys in it. */
const key = () => Buffer.from(hkdfSync('sha256', config.settingsKey || decodeURIComponent(new URL(config.databaseUrl()).password), 'supply', 'stored keys', 32));

/** Locks a key that has to be stored. */
export function seal(text: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return `v1.${Buffer.concat([iv, c.getAuthTag(), body]).toString('base64')}`;
}
/** Null when it was locked with another key, such as after moving to a server with other passwords. */
export function unseal(sealed: string): string | null {
  try {
    const b = Buffer.from(sealed.slice(3), 'base64');
    const d = createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch { return null; }
}
