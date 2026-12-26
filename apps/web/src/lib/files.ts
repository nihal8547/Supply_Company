import { base64 } from '@/components/ai/voice';

export interface Upload { name: string; mime: string; data: string }
export const KINDS = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
/** Photos of a phone are far larger than what is needed to read them. */
export async function shrink(f: File): Promise<Upload> {
  if (!f.type.startsWith('image/') || f.size < 700_000) return { name: f.name, mime: f.type, data: await base64(f) };
  const img = await createImageBitmap(f);
  const by = Math.min(1, 2000 / Math.max(img.width, img.height));
  const c = Object.assign(document.createElement('canvas'), { width: Math.round(img.width * by), height: Math.round(img.height * by) });
  c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
  const b = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.85));
  return { name: f.name, mime: 'image/jpeg', data: await base64(b!) };
}
