import type { PrismaClient } from '@hype/db';
import { getPrisma } from '@hype/db';
import { createNotifier, type Notifier } from '@hype/notifications';
import { PublishingRegistry } from '@hype/publishing';
import { createStorageAdapter, type StorageAdapter } from '@hype/storage';
import { createVideoPipeline, type VideoPipeline } from '@hype/video';
import { loadEnv, type Env } from './env.js';
import { TokenCrypto } from './lib/crypto.js';
import { PipelineClient } from './lib/pipeline-client.js';

/**
 * How services hand work to the job queue. The JobSystem installs itself
 * here; when no job system is running (unit tests, scripts) the dispatcher is
 * null and services degrade to "not queued".
 */
export interface JobDispatcher {
  enqueueVideoRender(contentId: string): Promise<void>;
  enqueuePublish(contentId: string): Promise<void>;
  enqueueGenerate(data: {
    campaignId: string;
    platform: import('@hype/db').Platform;
    contentType: import('@hype/db').ContentType;
    format?: import('@hype/db').ContentFormat;
    scheduledFor?: Date;
    launchAt?: Date;
  }): Promise<void>;
  queueStatus(): Promise<{
    driver: string;
    counts: Record<string, { waiting: number; active: number; failed: number }>;
  }>;
}

export interface AppContext {
  env: Env;
  prisma: PrismaClient;
  /** Python pipeline service: generation, guardrails, learning insights. */
  pipeline: PipelineClient;
  storage: StorageAdapter;
  notifier: Notifier;
  publishing: PublishingRegistry;
  crypto: TokenCrypto;
  /** Script-to-finished-video pipeline (voice, avatar, render). */
  video: VideoPipeline;
  dispatcher: JobDispatcher | null;
  /** Injectable for tests: OAuth token exchange and profile calls. */
  fetchImpl: typeof fetch;
}

export function createContext(overrides: Partial<AppContext> = {}): AppContext {
  const env = overrides.env ?? loadEnv();
  const storage = overrides.storage ?? createStorageAdapter(env.STORAGE_DRIVER);
  return {
    env,
    prisma: overrides.prisma ?? getPrisma(),
    pipeline: overrides.pipeline ?? new PipelineClient(env.PIPELINE_URL, env.PIPELINE_TOKEN),
    storage,
    notifier: overrides.notifier ?? createNotifier(),
    publishing: overrides.publishing ?? new PublishingRegistry(storage),
    crypto: overrides.crypto ?? new TokenCrypto(env.TOKEN_ENCRYPTION_KEY),
    video: overrides.video ?? createVideoPipeline(),
    dispatcher: overrides.dispatcher ?? null,
    fetchImpl: overrides.fetchImpl ?? fetch,
  };
}
