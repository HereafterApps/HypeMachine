import { existsSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { config as dotenv } from 'dotenv';
import { z } from 'zod';

// Load .env from the nearest of: cwd, then the monorepo root.
let envDir = resolve('.');
for (const candidate of [resolve('.env'), resolve('../../.env')]) {
  if (existsSync(candidate)) {
    dotenv({ path: candidate });
    envDir = dirname(candidate);
    break;
  }
}

// A relative storage dir means "relative to the .env file", not to whichever
// workspace the process happens to start in (pnpm --filter changes cwd).
const storageDir = process.env.STORAGE_LOCAL_DIR ?? './storage';
process.env.STORAGE_LOCAL_DIR = isAbsolute(storageDir) ? storageDir : resolve(envDir, storageDir);

const optional = z
  .string()
  .optional()
  .transform((value) => (value && value.trim().length > 0 ? value.trim() : undefined));

const EnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().default('redis://127.0.0.1:6379'),
  // "bullmq" needs Redis; "inline" runs jobs inside the API process.
  QUEUE_DRIVER: z.enum(['bullmq', 'inline']).default('bullmq'),
  API_PORT: z.coerce.number().default(3001),
  API_TOKEN: z.string().min(1).default('change-me'),
  // Public base URL of this API, used for OAuth redirect URIs.
  API_PUBLIC_URL: z.string().default('http://localhost:3001'),
  PIPELINE_URL: z.string().default('http://127.0.0.1:8300'),
  PIPELINE_TOKEN: z.string().default('dev-pipeline-token'),
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  NOTIFY_CHANNELS: z.string().default('console'),
  DASHBOARD_BASE_URL: z.string().default('http://localhost:3000'),
  TOKEN_ENCRYPTION_KEY: z.string().min(16).default('dev-only-encryption-key-change-me'),
  UPLOAD_MAX_MB: z.coerce.number().positive().default(200),
  // OAuth apps for automatic publishing (all optional; without them the
  // platform falls back to manual export).
  YOUTUBE_CLIENT_ID: optional,
  YOUTUBE_CLIENT_SECRET: optional,
  YOUTUBE_PRIVACY_STATUS: z.enum(['public', 'unlisted', 'private']).default('public'),
  X_CLIENT_ID: optional,
  X_CLIENT_SECRET: optional,
  LINKEDIN_CLIENT_ID: optional,
  LINKEDIN_CLIENT_SECRET: optional,
  // Meta app id and secret, for Instagram Reels.
  INSTAGRAM_CLIENT_ID: optional,
  INSTAGRAM_CLIENT_SECRET: optional,
  INSTAGRAM_LOGIN_CONFIG_ID: optional,
});

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(overrides: Partial<Env> = {}): Env {
  return EnvSchema.parse({ ...process.env, ...overrides });
}
