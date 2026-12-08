import { z } from 'zod';

export const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));
export type MailSettings = {
  host: string;
  port: number;
  user: string;
  password: string;
  from: string;
};

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production']).default('development'),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_PATH: z.string().min(1).default('./data/portkey.sqlite'),
  FRONTEND_ORIGIN: z.url(),
  AUTH_KEY_HEX: z.string().regex(/^[a-fA-F0-9]{64}$/),
  SMTP_HOST: z.string().regex(/^[a-zA-Z0-9.-]+$/),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_USER: z.string().min(1),
  SMTP_PASSWORD: z.string().min(1),
  SMTP_FROM: emailSchema,
}).superRefine((env, ctx) => {
  const origin = URL.parse(env.FRONTEND_ORIGIN);
  const localHttp = origin?.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
  if (origin?.origin !== env.FRONTEND_ORIGIN ||
    (origin.protocol !== 'https:' && (env.NODE_ENV === 'production' || !localHttp))) {
    ctx.addIssue({ code: 'custom', path: ['FRONTEND_ORIGIN'], message: 'Expected a trusted HTTP(S) origin' });
  }
  if (env.NODE_ENV === 'production' && env.DATABASE_PATH === ':memory:') {
    ctx.addIssue({ code: 'custom', path: ['DATABASE_PATH'], message: 'Expected a persistent database' });
  }
});

export function loadConfig(input: NodeJS.ProcessEnv) {
  const result = envSchema.safeParse(input);
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map((issue) => issue.path.join('.')))];
    throw new Error(`Invalid or missing environment settings: ${fields.join(', ')}`);
  }
  const env = result.data;
  return {
    host: env.HOST,
    port: env.PORT,
    databasePath: env.DATABASE_PATH,
    frontendOrigin: env.FRONTEND_ORIGIN,
    secureCookies: env.NODE_ENV === 'production' || env.FRONTEND_ORIGIN.startsWith('https:'),
    authKey: Buffer.from(env.AUTH_KEY_HEX, 'hex'),
    smtp: {
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      user: env.SMTP_USER,
      password: env.SMTP_PASSWORD,
      from: env.SMTP_FROM,
    } satisfies MailSettings,
  };
}
