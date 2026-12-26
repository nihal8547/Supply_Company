import PDFDocument from 'pdfkit';
import { z } from 'zod';

/** Whether a picture can be put in a PDF. One that cannot would stop every document it belongs on. */
export function drawable(content: Buffer) {
  try { new PDFDocument({ size: 'A4' }).image(content, 0, 0, { fit: [10, 10] }); return true; } catch { return false; }
}

const START: Record<string, (b: Buffer) => boolean> = {
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
};
/** A small PNG can unpack into gigabytes, so its measurements are read before anything opens it. */
const huge = (mime: string, b: Buffer) => mime === 'image/png' && (b.length < 24 || b.readUInt32BE(16) * b.readUInt32BE(20) > 8_000_000);
/** A picture sent by the browser. The content is checked, not only what it says it is. */
export const picture = (kb: number) =>
  z.string().max(Math.ceil((kb * 1024 * 4) / 3) + 100, `At most ${kb} KB`).transform((v, c) => {
    const m = /^data:(image\/png|image\/jpeg);base64,([A-Za-z0-9+/]+=*)$/.exec(v);
    const content = m && Buffer.from(m[2]!, 'base64');
    if (!m || !content || !START[m[1]!]!(content) || huge(m[1]!, content) || !drawable(content)) { c.addIssue({ code: 'custom', message: 'Not a PNG or JPEG picture of a normal size' }); return z.NEVER; }
    return { mime: m[1]!, content };
  });
