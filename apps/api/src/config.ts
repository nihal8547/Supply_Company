const required = (name: string) => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set. Copy .env.example to .env and fill it in.`);
  return v;
};
export const config = {
  databaseUrl: () => required('DATABASE_URL'),
  redisUrl: process.env.REDIS_URL,
  port: Number(process.env.API_PORT ?? 4000),
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:3000',
  trustProxy: Number(process.env.TRUST_PROXY ?? 0),
  /** The n8n webhook that passes messages on to Evolution API and mail. Empty: messages wait in the queue. */
  gatewayUrl: process.env.MESSAGE_GATEWAY_URL ?? '',
  gatewayKey: process.env.MESSAGE_GATEWAY_KEY ?? '',
  /** What n8n must show when it hands over incoming messages. */
  hookKey: process.env.MESSAGE_HOOK_KEY ?? '',
  /** The mailbox that n8n reads, such as inbox@example.com. Its mail server must accept inbox+anything@example.com. Empty: answers go to the company's own address. */
  mailInbox: process.env.MESSAGE_MAIL_INBOX ?? '',
  /** Locks the keys that are stored in the database. Without one, the password of the database does it. */
  settingsKey: process.env.SETTINGS_KEY ?? '',
  /** The AI, when nothing is set on the AI page of the platform (see ai/setup.ts). Empty key: everything else works, and the AI pages say that it is not set up. */
  aiKey: process.env.ANTHROPIC_API_KEY ?? '',
  aiModel: process.env.AI_MODEL ?? '',
  aiUrl: process.env.ANTHROPIC_BASE_URL ?? '',
  geminiUrl: process.env.GEMINI_BASE_URL ?? '',
  /** A speech-to-text server with the /v1/audio/transcriptions route, such as a Whisper container of your own. Empty: voice messages are left to people. */
  speechUrl: process.env.SPEECH_URL ?? '',
  speechKey: process.env.SPEECH_KEY ?? '',
  speechModel: process.env.SPEECH_MODEL ?? '',
  /** Set to "off" on servers that should only answer requests. */
  worker: process.env.WORKER !== 'off',
  production: process.env.NODE_ENV === 'production',
};
