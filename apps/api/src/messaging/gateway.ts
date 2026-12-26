import { Injectable } from '@nestjs/common';
import { config } from '../config.js';

export type Action = 'create' | 'qr' | 'state' | 'logout' | 'delete' | 'send_text' | 'send_file' | 'send_email' | 'media';
/** `sent` is false when the message certainly did not leave, and null when nobody can say. */
export class GatewayError extends Error {
  constructor(message: string, readonly sent: false | null, readonly retry: boolean, readonly notFound = false) { super(message); }
}
interface Reply { status: number; body: any }

/**
 * The only way out. n8n holds the keys of Evolution API and of the mail server; this program knows neither. It asks n8n for
 * one of a fixed list of actions, and n8n answers with the status and the body it got.
 */
@Injectable()
export class Gateway {
  get ready() { return !!config.gatewayUrl && !!config.gatewayKey; }

  async call(action: Action, data: Record<string, unknown>, seconds = 60): Promise<any> {
    if (!this.ready) throw new GatewayError('WhatsApp is not set up on this server yet', false, true);
    let r: Response;
    try {
      r = await fetch(config.gatewayUrl, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(seconds * 1000),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${config.gatewayKey}` }, body: JSON.stringify({ action, ...data }),
      });
    } catch (e) {
      const code = String((e as { cause?: { code?: string } }).cause?.code ?? '');
      const never = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'EHOSTUNREACH', 'ENETUNREACH'].includes(code);
      throw new GatewayError(never ? 'The message service cannot be reached' : 'The message service did not answer', never ? false : null, never);
    }
    // n8n itself refused: its workflow did not run, so nothing was sent.
    if (r.status === 401 || r.status === 403 || r.status === 404) throw new GatewayError(r.status === 404 ? 'The n8n workflow is switched off' : 'n8n does not accept our key', false, true);
    const reply = (await r.json().catch(() => null)) as Reply | null;
    if (!r.ok || typeof reply?.status !== 'number') throw new GatewayError('The message service gave an answer that cannot be read', null, false);
    if (reply.status >= 200 && reply.status < 300) return reply.body;
    const text = JSON.stringify(reply.body ?? '');
    if (/"exists":\s*false/.test(text)) throw new GatewayError('This number is not on WhatsApp', false, false);
    if (reply.status === 404) throw new GatewayError('This number is not known to Evolution API', false, true, true);
    if (reply.status >= 500 || reply.status === 0) throw new GatewayError(/connection closed|not connected/i.test(text) ? 'The WhatsApp number is not connected' : 'WhatsApp did not accept the message', /connection closed|not connected/i.test(text) ? false : null, /connection closed|not connected/i.test(text));
    throw new GatewayError(/connection closed|not connected/i.test(text) ? 'The WhatsApp number is not connected' : `WhatsApp refused it (${reply.status})`, false, reply.status === 429 || /connection closed|not connected/i.test(text));
  }
}
