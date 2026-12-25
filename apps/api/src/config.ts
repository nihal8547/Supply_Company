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
  production: process.env.NODE_ENV === 'production',
};
