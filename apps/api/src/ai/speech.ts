import { config } from '../config.js';

export const canHear = () => !!config.speechUrl;
/** Turns a voice message into text. Null when no speech server is set up, or it could not make anything of it. */
export async function hear(audio: Uint8Array, mime: string, name = 'voice'): Promise<string | null> {
  if (!config.speechUrl) return null;
  const form = new FormData();
  form.set('model', config.speechModel);
  form.set('file', new Blob([new Uint8Array(audio)], { type: mime }), `${name}.${{ 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/webm': 'webm' }[mime] ?? 'wav'}`);
  const r = await fetch(`${config.speechUrl.replace(/\/+$/, '')}/v1/audio/transcriptions`, { method: 'POST', body: form, signal: AbortSignal.timeout(60_000), headers: config.speechKey ? { authorization: `Bearer ${config.speechKey}` } : {} }).catch(() => null);
  if (!r?.ok) return null;
  const text = ((await r.json().catch(() => null)) as { text?: unknown } | null)?.text;
  return typeof text === 'string' && text.trim() ? text.trim().slice(0, 4000) : null;
}
