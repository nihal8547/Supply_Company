import { hash, verify } from '@node-rs/argon2';
import { randomInt } from 'node:crypto';
import { z } from 'zod';

const OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };
export const hashPassword = (p: string) => hash(p, OPTIONS);

/** Checked when the email is unknown, so the reply takes as long as for a real account. */
const DUMMY = hashPassword('no-such-user');
export const verifyPassword = async (stored: string | undefined, p: string) => (await verify(stored ?? (await DUMMY), p)) && stored !== undefined;

const COMMON = ['password', '12345678', 'qwerty', 'welcome', 'admin123'];
export const newPassword = z
  .string().min(10, 'Use at least 10 characters').max(128)
  .refine((p) => /[a-z]/i.test(p) && /\d/.test(p), 'Use letters and numbers')
  .refine((p) => !COMMON.some((c) => p.toLowerCase().includes(c)), 'This password is too easy to guess');

const ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ';
export function temporaryPassword() {
  const letters = Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  return `${letters.slice(0, 6)}-${letters.slice(6)}-${randomInt(100, 1000)}`;
}
