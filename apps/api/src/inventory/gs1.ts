/** What a GS1 barcode (GS1-128 or DataMatrix) says. */
export interface Gs1 { gtin: string; batch_number: string | null; expires_on: string | null; manufactured_on: string | null; quantity: string | null }

/** Fixed lengths, by the first two digits of the identifier. Others end at a separator. */
const FIXED: Record<string, number> = { '00': 18, '01': 14, '02': 14, '11': 6, '12': 6, '13': 6, '15': 6, '16': 6, '17': 6, '20': 2 };
const date = (s: string) => {
  const [y, m, d] = [Number(s.slice(0, 2)), Number(s.slice(2, 4)), Number(s.slice(4, 6))];
  const now = new Date().getUTCFullYear();
  // The century is the one that puts the year closest to today.
  let year = Math.floor(now / 100) * 100 + y;
  if (year - now > 50) year -= 100; else if (now - year > 49) year += 100;
  const day = d || new Date(Date.UTC(year, m, 0)).getUTCDate(); // day 00 means the end of the month
  const v = new Date(Date.UTC(year, m - 1, day));
  return v.getUTCMonth() === m - 1 && v.getUTCDate() === day ? v.toISOString().slice(0, 10) : null;
};

/** Reads both the raw code from a scanner and the printed form with brackets. Null means an ordinary barcode. */
export function parseGs1(raw: string): Gs1 | null {
  const found = new Map<string, string>();
  const code = raw.trim().replace(/^\][A-Za-z]\d/, '');
  if (code.startsWith('(')) {
    for (const [, ai, v] of code.matchAll(/\((\d{2,4})\)([^(]*)/g)) found.set(ai!, v!.trim());
  } else {
    if (!/^(01|02)\d{14}/.test(code) || code.length < 18) return null;
    let i = 0;
    while (i < code.length) {
      if (code[i] === '\x1d') { i++; continue; }
      const ai = code.slice(i, i + 2);
      const n = FIXED[ai];
      if (n) { found.set(ai, code.slice(i + 2, i + 2 + n)); i += 2 + n; continue; }
      if (!['10', '21', '30', '37'].includes(ai)) break; // what follows cannot be read safely
      const end = code.indexOf('\x1d', i);
      found.set(ai, code.slice(i + 2, end < 0 ? undefined : end));
      if (end < 0) break;
      i = end + 1;
    }
  }
  const gtin = found.get('01') ?? found.get('02');
  if (!gtin || !/^\d{14}$/.test(gtin)) return null;
  const day = (ai: string) => { const v = found.get(ai); return v && /^\d{6}$/.test(v) ? date(v) : null; };
  const count = found.get('37') ?? found.get('30');
  return { gtin, batch_number: found.get('10')?.slice(0, 60) || null, expires_on: day('17') ?? day('15'), manufactured_on: day('11'), quantity: count && /^\d{1,8}$/.test(count) ? String(Number(count)) : null };
}
