import type { Tx } from '../db.js';

/** Next document number. The row lock makes numbers unique and gapless even when many people save at once. */
export async function nextNumber(tx: Tx, type: string): Promise<string> {
  const [r] = await tx.$queryRaw<{ prefix: string; n: number; padding: number }[]>`
    UPDATE number_sequences SET next_number = next_number + 1 WHERE document_type = ${type} RETURNING prefix, next_number - 1 AS n, padding`;
  if (!r) throw new Error(`No number sequence for ${type}`);
  return `${r.prefix}${String(r.n).padStart(r.padding, '0')}`;
}
