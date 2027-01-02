import { aiSetup } from './setup.js';

export const canHear = () => aiSetup().on && !!aiSetup().speechUrl;
/** Turns a voice message into text. Null when no speech server is set up, or it could not make anything of it. */
export async function hear(audio: Uint8Array, mime: string, name = 'voice'): Promise<string | null> {
  const { speechUrl, speechKey, speechModel } = aiSetup();
  if (!canHear()) return null;
  const form = new FormData();
  form.set('model', speechModel);
  form.set('file', new Blob([new Uint8Array(audio)], { type: mime }), `${name}.${{ 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/webm': 'webm' }[mime] ?? 'wav'}`);
  const r = await fetch(`${speechUrl.replace(/\/+$/, '')}/v1/audio/transcriptions`, { method: 'POST', body: form, signal: AbortSignal.timeout(60_000), headers: speechKey ? { authorization: `Bearer ${speechKey}` } : {} }).catch(() => null);
  if (!r?.ok) return null;
  const text = ((await r.json().catch(() => null)) as { text?: unknown } | null)?.text;
  return typeof text === 'string' && text.trim() ? text.trim().slice(0, 4000) : null;
}
