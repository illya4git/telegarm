import { z } from 'zod';

const Env = z.object({
  TG_API_ID: z.coerce.number().int().positive(),
  TG_API_HASH: z.string().regex(/^[0-9a-f]{32}$/i),
  /** Pre-shared key baked into the watch build (also editable in app settings). */
  CLIENT_KEY: z.string().trim().min(16),
  /** base64/base64url, 32 bytes: AES-256-GCM key that seals Telegram tokens. */
  TOKEN_KEY: z
    .string()
    .transform((s) => Buffer.from(s, 'base64url'))
    .refine((b) => b.length === 32, 'TOKEN_KEY must decode to 32 bytes'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().default(8080),
  SESSION_IDLE_SEC: z.coerce.number().int().positive().default(600),
  MAX_SESSIONS: z.coerce.number().int().positive().default(8),
  /** Header carrying the real client IP (set by Cloudflare / Caddy). */
  CLIENT_IP_HEADER: z.string().default('cf-connecting-ip'),
  TG_TEST_MODE: z.stringbool().default(false),
  /** mtcute log level: 0 off, 1 error, 2 warn, 3 info, 4 debug, 5 verbose. */
  TG_LOG_LEVEL: z.coerce.number().int().min(0).max(5).default(1),
  /** Shown in Telegram → Settings → Devices. */
  TG_DEVICE_MODEL: z.string().default('Garmin watch'),
});

export type Config = z.infer<typeof Env>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const res = Env.safeParse(env);
  if (!res.success) {
    const issues = res.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${issues}`);
  }
  return res.data;
}
