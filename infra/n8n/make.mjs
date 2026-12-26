/**
 * Makes everything n8n needs to carry messages: two workflows, their credentials and the keys for .env.
 *
 *   node infra/n8n/make.mjs --n8n https://n8n.example.com --app https://erp.example.com --evolution http://evolution:8080 \
 *     [--smtp-host mail.example.com --smtp-port 465 --smtp-user user --mail-from sales@example.com]
 *     [--imap-host mail.example.com --imap-port 993 --imap-user inbox@example.com]
 *
 * With --imap-user, emails that customers send come into the Inbox. That mailbox must accept inbox+anything@example.com.
 * EVOLUTION_API_KEY, SMTP_PASSWORD and IMAP_PASSWORD are read from the environment, so they do not end up in the shell history.
 * The files go to infra/n8n/out, which git ignores. Run it again with --keep to use the same keys.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values: o } = parseArgs({ options: { n8n: { type: 'string' }, app: { type: 'string' }, evolution: { type: 'string' }, 'smtp-host': { type: 'string' }, 'smtp-port': { type: 'string', default: '465' }, 'smtp-user': { type: 'string' }, 'mail-from': { type: 'string', default: '' }, 'imap-host': { type: 'string' }, 'imap-port': { type: 'string', default: '993' }, 'imap-user': { type: 'string', default: '' }, keep: { type: 'boolean', default: false } } });
const url = (name) => { try { return new URL(o[name]).toString().replace(/\/$/, ''); } catch { console.error(`--${name} needs an address, such as https://${name}.example.com`); process.exit(1); } };
const [n8n, app, evolution] = ['n8n', 'app', 'evolution'].map(url);
const out = join(dirname(fileURLToPath(import.meta.url)), 'out');
mkdirSync(out, { recursive: true, mode: 0o700 });
const file = join(out, 'keys.json');
const keys = o.keep && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { gateway: randomBytes(32).toString('hex'), hook: randomBytes(32).toString('hex'), incoming: randomBytes(32).toString('hex') };
const save = (name, value) => writeFileSync(join(out, name), typeof value === 'string' ? value : JSON.stringify(value, null, 2), { mode: 0o600 });

const code = (jsCode) => ({ type: 'n8n-nodes-base.code', typeVersion: 2, parameters: { jsCode } });
const header = (id, name) => ({ httpHeaderAuth: { id, name } });
const http = (parameters, credentials) => ({
  type: 'n8n-nodes-base.httpRequest', typeVersion: 4.2, credentials,
  parameters: { authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth', ...parameters },
});
const json = (body) => ({ sendBody: true, contentType: 'raw', rawContentType: 'application/json', body });
/** Answers never stop the workflow: the app decides what an error means. */
const answers = { response: { response: { fullResponse: true, neverError: true, responseFormat: 'json' } }, timeout: 50_000, redirect: { redirect: { followRedirects: false } } };

function workflow(id, name, nodes, wires) {
  return {
    id, name, active: true, pinData: {},
    // Customers' messages and documents pass through; n8n keeps no copy of them.
    settings: { executionOrder: 'v1', saveDataSuccessExecution: 'none', saveDataErrorExecution: 'none', saveManualExecutions: false, saveExecutionProgress: false },
    nodes: Object.entries(nodes).map(([n, node], i) => ({ id: `${id}-${i}`, name: n, position: [i * 220, node.y ?? 0], ...node, y: undefined })),
    connections: Object.fromEntries(Object.entries(wires).map(([from, outputs]) => [from, { main: outputs.map((to) => (to ? [{ node: to, type: 'main', index: 0 }] : [])) }])),
  };
}

const PLAN = `// One of a fixed list of actions becomes one call. Anything else is refused.
const s = $('Settings').first().json;
const b = $('Webhook').first().json.body ?? {};
const one = (v) => encodeURIComponent(String(v));
const known = /^wb-[0-9a-f-]{36}-[0-9a-f]{8}$/.test(String(b.instance ?? ''));
const to = /^[0-9]{7,15}$/.test(String(b.number ?? ''));
const file = b.file && typeof b.file.base64 === 'string' ? b.file : null;
const call = (method, path, body = {}) => [{ json: { route: method === 'POST' ? 'write' : 'read', method, url: s.evolution_url + path, body: JSON.stringify(body) } }];
const refuse = (message) => [{ json: { route: 'refused', status: 400, body: { message } } }];
if (b.action === 'send_email') {
  if (!/^[^\\s@,;<>]+@[^\\s@,;<>]+$/.test(String(b.to ?? ''))) return refuse('Unknown address');
  if (!s.mail_from) return refuse('Email is not set up in n8n');
  const clean = (v) => String(v ?? '').replace(/[\\r\\n"<>]/g, ' ').trim().slice(0, 200);
  return [{ json: { route: 'mail', from: '"' + clean(b.from_name) + '" <' + s.mail_from + '>', to: b.to, reply_to: clean(b.reply_to), subject: clean(b.subject), text: String(b.text ?? ''), attach: file ? 'file' : '' },
    ...(file && { binary: { file: { data: file.base64, mimeType: file.mime, fileName: clean(file.name) } } }) }];
}
if (!known) return refuse('Unknown number');
switch (b.action) {
  case 'create': return call('POST', '/instance/create', { instanceName: b.instance, integration: 'WHATSAPP-BAILEYS', qrcode: true, groupsIgnore: true, rejectCall: false, alwaysOnline: false, readMessages: false, readStatus: false, syncFullHistory: false,
    webhook: { enabled: true, url: s.incoming_url, headers: { authorization: 'Bearer ' + s.incoming_key }, byEvents: false, base64: false, events: ['MESSAGES_UPSERT', 'MESSAGES_UPDATE', 'CONNECTION_UPDATE'] } });
  case 'qr': return call('GET', '/instance/connect/' + one(b.instance));
  case 'state': return call('GET', '/instance/connectionState/' + one(b.instance));
  case 'logout': return call('DELETE', '/instance/logout/' + one(b.instance));
  case 'delete': return call('DELETE', '/instance/delete/' + one(b.instance));
  case 'send_text': return to ? call('POST', '/message/sendText/' + one(b.instance), { number: b.number, text: String(b.text ?? '') }) : refuse('Unknown address');
  case 'send_file': return to && file ? call('POST', '/message/sendMedia/' + one(b.instance), { number: b.number, mediatype: 'document', mimetype: file.mime, fileName: file.name, caption: String(b.text ?? ''), media: file.base64 }) : refuse('Unknown address or file');
  case 'media': return call('POST', '/chat/getBase64FromMediaMessage/' + one(b.instance), { message: { key: { id: String(b.id ?? '') } }, convertToMp4: false });
}
return refuse('Unknown action');`;
const ANSWER = `// The same shape for every answer: the status and the body, or why nobody answered.
const j = $input.first().json;
if (typeof j.statusCode === 'number') return [{ json: { status: j.statusCode, body: j.body ?? null } }];
const text = JSON.stringify(j.error ?? j);
const never = /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH/.test(text);
return [{ json: never ? { status: 503, body: { message: 'Evolution API is not connected' } } : { status: 0, body: { message: 'No answer' } } }];`;
const MAILED = `const j = $input.first().json;
if (!j.error) return [{ json: { status: 200, body: { key: { id: j.messageId ?? null } } } }];
// The mail server never got the message when the connection or the login failed.
const text = JSON.stringify(j.error);
return [{ json: /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EAUTH|Invalid login|ECONNECTION/.test(text) ? { status: 503, body: { message: 'The mail server is not connected' } } : { status: /\\b5\\d\\d\\b/.test(text) ? 400 : 0, body: { message: 'The mail server refused it' } } }];`;

const MAIL = `// Only what the app needs of an email, with its files. No more than 15 MB of files goes along.
const out = [];
for (const [i, item] of $input.all().entries()) {
  const j = item.json;
  const h = Object.fromEntries(Object.entries(j.headers ?? {}).map(([k, v]) => [k.toLowerCase(), [v].flat().map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('\\n')]));
  const people = (v) => [v].flat().flatMap((x) => x?.value ?? []).map((x) => String(x.address ?? ''));
  const from = [j.from].flat()[0]?.value?.[0] ?? {};
  const files = [];
  let size = 0;
  for (const [key, f] of Object.entries(item.binary ?? {})) {
    const data = await this.helpers.getBinaryDataBuffer(i, key);
    size += data.length;
    if (files.length < 10 && size <= 15 * 1024 * 1024) files.push({ name: f.fileName ?? '', mime: f.mimeType ?? '', base64: data.toString('base64') });
  }
  const plain = String(j.html ?? '').replace(/<(style|script)[\\s\\S]*?<\\/\\1>/gi, '').replace(/<(br|\\/p|\\/div|\\/tr)[^>]*>/gi, '\\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  out.push({ json: { body: JSON.stringify({
    id: String(j.messageId ?? j.attributes?.uid ?? Date.now() + '-' + i), to: [...people(j.to), ...people(j.cc), ...(h['delivered-to'] ?? '').split('\\n'), ...(h['x-original-to'] ?? '').split('\\n'), ...(h['envelope-to'] ?? '').split('\\n')].map((x) => x.replace(/^[^+@]*?([^\\s"<>:,]+@[^\\s"<>,]+).*$/, '$1')).filter(Boolean).slice(0, 50),
    from: { address: from.address ?? '', name: from.name ?? '' }, subject: String(j.subject ?? '').slice(0, 2000), text: String(j.text || plain).slice(0, 500000), date: j.date ? new Date(j.date).toISOString() : null,
    automatic: /auto-(replied|generated|notified)/i.test(h['auto-submitted'] ?? '') || 'x-autoreply' in h || 'x-autorespond' in h, bulk: 'list-unsubscribe' in h || 'list-id' in h || 'list' in h || /bulk|junk/i.test(h.precedence ?? ''),
    forged: /dmarc=fail/i.test(h['authentication-results'] ?? ''), files }) } });
}
return out;`;

const route = (name) => ({ conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 }, combinator: 'and', conditions: [{ id: name, leftValue: '={{ $json.route }}', rightValue: name, operator: { type: 'string', operation: 'equals' } }] }, renameOutput: true, outputKey: name });
const evo = header('supplyEvolution01', 'Supply: Evolution API');
save('supply-gateway.json', workflow('supplyGateway001', 'Supply: send', {
  Webhook: { type: 'n8n-nodes-base.webhook', typeVersion: 2, webhookId: 'supply-gateway', parameters: { httpMethod: 'POST', path: 'supply-gateway', authentication: 'headerAuth', responseMode: 'responseNode', options: {} }, credentials: header('supplyGateway001', 'Supply: app to n8n') },
  Settings: { type: 'n8n-nodes-base.set', typeVersion: 3.4, parameters: { mode: 'raw', jsonOutput: JSON.stringify({ evolution_url: evolution, incoming_url: `${n8n}/webhook/supply-incoming`, incoming_key: keys.incoming, mail_from: o['mail-from'] }), options: {} } },
  Plan: code(PLAN),
  Route: { type: 'n8n-nodes-base.switch', typeVersion: 3.2, parameters: { rules: { values: ['write', 'read', 'mail', 'refused'].map(route) }, options: {} } },
  Write: { ...http({ method: 'POST', url: '={{ $json.url }}', ...json('={{ $json.body }}'), options: answers }, evo), y: -200, onError: 'continueRegularOutput' },
  Read: { ...http({ method: '={{ $json.method }}', url: '={{ $json.url }}', options: answers }, evo), y: -60, onError: 'continueRegularOutput' },
  Mail: { type: 'n8n-nodes-base.emailSend', typeVersion: 2.1, y: 80, onError: 'continueRegularOutput', credentials: { smtp: { id: 'supplySmtp000001', name: 'Supply: mail' } }, parameters: { fromEmail: '={{ $json.from }}', toEmail: '={{ $json.to }}', subject: '={{ $json.subject }}', emailFormat: 'text', text: '={{ $json.text }}', options: { appendAttribution: false, replyTo: '={{ $json.reply_to }}', attachments: '={{ $json.attach }}' } } },
  Answer: { ...code(ANSWER), y: -120 },
  Mailed: { ...code(MAILED), y: 80 },
  Refused: { ...code("const { status, body } = $input.first().json; return [{ json: { status, body } }];"), y: 220 },
  Respond: { type: 'n8n-nodes-base.respondToWebhook', typeVersion: 1.1, parameters: { respondWith: 'json', responseBody: '={{ JSON.stringify($json) }}', options: { responseCode: 200 } } },
}, { Webhook: ['Settings'], Settings: ['Plan'], Plan: ['Route'], Route: ['Write', 'Read', 'Mail', 'Refused'], Write: ['Answer'], Read: ['Answer'], Mail: ['Mailed'], Answer: ['Respond'], Mailed: ['Respond'], Refused: ['Respond'] }));

// Evolution API gets its answer after the app has stored the message, so it tries again when the app is down.
save('supply-incoming.json', workflow('supplyIncoming01', 'Supply: incoming', {
  Webhook: { type: 'n8n-nodes-base.webhook', typeVersion: 2, webhookId: 'supply-incoming', parameters: { httpMethod: 'POST', path: 'supply-incoming', authentication: 'headerAuth', responseMode: 'lastNode', responseData: 'noData', options: {} }, credentials: header('supplyIncoming01', 'Supply: Evolution to n8n') },
  Clean: code(`// Evolution API sends its own key along. It goes no further than here.
const b = $('Webhook').first().json.body ?? {};
return [{ json: { body: JSON.stringify({ event: String(b.event ?? ''), instance: String(b.instance ?? ''), data: b.data ?? null }) } }];`),
  App: { ...http({ method: 'POST', url: `${app}/api/v1/hooks/whatsapp`, ...json('={{ $json.body }}'), options: { timeout: 20_000, redirect: { redirect: { followRedirects: false } } } }, header('supplyApp0000001', 'Supply: n8n to app')), retryOnFail: true, maxTries: 3, waitBetweenTries: 2000 },
}, { Webhook: ['Clean'], Clean: ['App'] }));

// Reads the mailbox and hands every new email to the app, which knows from the address for which company it is.
if (o['imap-user']) save('supply-mail.json', workflow('supplyMail000001', 'Supply: incoming mail', {
  Mailbox: { type: 'n8n-nodes-base.emailReadImap', typeVersion: 2, parameters: { mailbox: 'INBOX', postProcessAction: 'read', format: 'resolved', dataPropertyAttachmentsPrefixName: 'file_', options: { customEmailConfig: '["UNSEEN"]' } }, credentials: { imap: { id: 'supplyImap000001', name: 'Supply: mailbox' } } },
  Read: code(MAIL),
  App: { ...http({ method: 'POST', url: `${app}/api/v1/hooks/email`, ...json('={{ $json.body }}'), options: { timeout: 30_000, redirect: { redirect: { followRedirects: false } } } }, header('supplyApp0000001', 'Supply: n8n to app')), retryOnFail: true, maxTries: 5, waitBetweenTries: 5000 },
}, { Mailbox: ['Read'], Read: ['App'] }));

const auth = (id, name, key, value) => ({ id, name, type: 'httpHeaderAuth', data: { name: key, value } });
save('credentials.json', [
  auth('supplyGateway001', 'Supply: app to n8n', 'Authorization', `Bearer ${keys.gateway}`),
  auth('supplyIncoming01', 'Supply: Evolution to n8n', 'Authorization', `Bearer ${keys.incoming}`),
  auth('supplyApp0000001', 'Supply: n8n to app', 'Authorization', `Bearer ${keys.hook}`),
  auth('supplyEvolution01', 'Supply: Evolution API', 'apikey', process.env.EVOLUTION_API_KEY ?? 'FILL IN'),
  ...(o['imap-user'] ? [{ id: 'supplyImap000001', name: 'Supply: mailbox', type: 'imap', data: { user: o['imap-user'], password: process.env.IMAP_PASSWORD ?? '', host: o['imap-host'] ?? 'FILL IN', port: Number(o['imap-port']), secure: o['imap-port'] === '993' } }] : []),
  { id: 'supplySmtp000001', name: 'Supply: mail', type: 'smtp', data: { host: o['smtp-host'] ?? 'FILL IN', port: Number(o['smtp-port']), secure: o['smtp-port'] === '465', user: o['smtp-user'] ?? '', password: process.env.SMTP_PASSWORD ?? '' } },
]);
save('keys.json', keys);
save('app.env', `MESSAGE_GATEWAY_URL=${n8n}/webhook/supply-gateway\nMESSAGE_GATEWAY_KEY=${keys.gateway}\nMESSAGE_HOOK_KEY=${keys.hook}\nMESSAGE_MAIL_INBOX=${o['imap-user']}\n`);
console.log(`Written to ${out}:\n  credentials.json, supply-gateway.json, supply-incoming.json${o['imap-user'] ? ', supply-mail.json' : ''}  import these into n8n\n  app.env  add these lines to .env of the app`);
