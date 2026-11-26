// Copyright (c) 2026 Raahil Kulshreshtha
//
// Queue drivers behind the job system. BullMQ over Redis is the production
// driver. The inline driver runs the same jobs inside the API process with no
// Redis at all, so the app runs on a bare developer machine (Windows
// included). Inline jobs are not durable: anything queued is lost on restart,
// which is acceptable because the scheduler re-derives due work from the
// database on every tick.

import { Queue, Worker, type JobsOptions } from 'bullmq';
import { Redis } from 'ioredis';

export const QUEUE_KEYS = ['scheduler', 'generate', 'publish', 'analytics', 'video'] as const;
export type QueueKey = (typeof QUEUE_KEYS)[number];

export interface EnqueueOptions {
  /** Jobs sharing an id are de-duplicated (idempotent enqueue). */
  jobId?: string;
  delayMs?: number;
}

export type JobHandler = (data: any) => Promise<unknown>;

export interface QueueCounts {
  waiting: number;
  active: number;
  failed: number;
}

export interface QueueDriver {
  readonly kind: 'bullmq' | 'inline';
  /** Register the handler for a queue. Call before start(). */
  process(queue: QueueKey, handler: JobHandler, concurrency?: number): void;
  enqueue(queue: QueueKey, data: unknown, options?: EnqueueOptions): Promise<void>;
  /** Run the queue's handler (with empty data) on a fixed interval. */
  repeat(queue: QueueKey, key: string, everyMs: number): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Drop every queued job. Used by tests for a clean slate. */
  reset(): Promise<void>;
  counts(): Promise<Record<QueueKey, QueueCounts>>;
}

const MAX_ATTEMPTS = 3;
const BACKOFF_BASE_MS = 5000;

const BULL_QUEUE_NAMES: Record<QueueKey, string> = {
  scheduler: 'hype-scheduler',
  generate: 'hype-generate',
  publish: 'hype-publish',
  analytics: 'hype-analytics',
  video: 'hype-video',
};

const BULL_JOB_OPTS: JobsOptions = {
  attempts: MAX_ATTEMPTS,
  backoff: { type: 'exponential', delay: BACKOFF_BASE_MS },
  removeOnComplete: 500,
  removeOnFail: 1000,
};

export class BullMqDriver implements QueueDriver {
  readonly kind = 'bullmq' as const;
  private readonly connection: Redis;
  private readonly queues: Record<QueueKey, Queue>;
  private readonly handlers = new Map<QueueKey, { handler: JobHandler; concurrency: number }>();
  private workers: Worker[] = [];

  constructor(private readonly redisUrl: string) {
    this.connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
    this.queues = Object.fromEntries(
      QUEUE_KEYS.map((key) => [
        key,
        new Queue(BULL_QUEUE_NAMES[key], {
          connection: this.connection,
          defaultJobOptions: BULL_JOB_OPTS,
        }),
      ]),
    ) as Record<QueueKey, Queue>;
  }

  process(queue: QueueKey, handler: JobHandler, concurrency = 1): void {
    this.handlers.set(queue, { handler, concurrency });
  }

  async enqueue(queue: QueueKey, data: unknown, options: EnqueueOptions = {}): Promise<void> {
    await this.queues[queue].add(queue, data, {
      ...(options.jobId ? { jobId: options.jobId } : {}),
      ...(options.delayMs ? { delay: options.delayMs } : {}),
    });
  }

  async repeat(queue: QueueKey, key: string, everyMs: number): Promise<void> {
    await this.queues[queue].upsertJobScheduler(key, { every: everyMs }, { name: 'tick' });
  }

  async start(): Promise<void> {
    for (const [queue, { handler, concurrency }] of this.handlers) {
      const worker = new Worker(BULL_QUEUE_NAMES[queue], async (job) => handler(job.data), {
        connection: new Redis(this.redisUrl, { maxRetriesPerRequest: null }),
        concurrency,
      });
      worker.on('failed', (job, error) => {
        console.error(`[${worker.name}] job ${job?.id} failed:`, error.message);
      });
      this.workers.push(worker);
    }
  }

  async stop(): Promise<void> {
    await Promise.allSettled(this.workers.map((w) => w.close()));
    this.workers = [];
    await Promise.allSettled(Object.values(this.queues).map((q) => q.close()));
    await this.connection.quit().catch(() => undefined);
  }

  async reset(): Promise<void> {
    await Promise.all(
      Object.values(this.queues).map((q) => q.obliterate({ force: true }).catch(() => undefined)),
    );
  }

  async counts(): Promise<Record<QueueKey, QueueCounts>> {
    const entries = await Promise.all(
      QUEUE_KEYS.map(async (key) => {
        const counts = await this.queues[key].getJobCounts('waiting', 'delayed', 'active', 'failed');
        return [
          key,
          {
            waiting: (counts.waiting ?? 0) + (counts.delayed ?? 0),
            active: counts.active ?? 0,
            failed: counts.failed ?? 0,
          },
        ] as const;
      }),
    );
    return Object.fromEntries(entries) as Record<QueueKey, QueueCounts>;
  }
}

interface InlineJob {
  data: unknown;
  attempts: number;
}

export interface InlineDriverOptions {
  attempts?: number;
  backoffBaseMs?: number;
}

/** In-process queue: same semantics as the BullMQ driver, minus durability. */
export class InlineDriver implements QueueDriver {
  readonly kind = 'inline' as const;
  private readonly handlers = new Map<QueueKey, { handler: JobHandler; concurrency: number }>();
  private readonly pending = new Map<QueueKey, InlineJob[]>();
  private readonly active = new Map<QueueKey, number>();
  private readonly failed = new Map<QueueKey, number>();
  private readonly running = new Set<Promise<void>>();
  private readonly repeats: { queue: QueueKey; everyMs: number }[] = [];
  private readonly timers = new Set<NodeJS.Timeout>();
  /** Insertion-ordered so the oldest ids can be evicted once the cap is hit. */
  private readonly seenIds = new Set<string>();
  private started = false;
  private readonly attempts: number;
  private readonly backoffBaseMs: number;

  constructor(options: InlineDriverOptions = {}) {
    this.attempts = options.attempts ?? MAX_ATTEMPTS;
    this.backoffBaseMs = options.backoffBaseMs ?? BACKOFF_BASE_MS;
  }

  process(queue: QueueKey, handler: JobHandler, concurrency = 1): void {
    this.handlers.set(queue, { handler, concurrency });
  }

  async enqueue(queue: QueueKey, data: unknown, options: EnqueueOptions = {}): Promise<void> {
    if (options.jobId) {
      if (this.seenIds.has(options.jobId)) return;
      this.seenIds.add(options.jobId);
      if (this.seenIds.size > 2000) {
        const oldest = this.seenIds.values().next().value;
        if (oldest !== undefined) this.seenIds.delete(oldest);
      }
    }
    const job: InlineJob = { data, attempts: 0 };
    if (options.delayMs && options.delayMs > 0) {
      this.later(options.delayMs, () => this.push(queue, job));
    } else {
      this.push(queue, job);
    }
  }

  async repeat(queue: QueueKey, _key: string, everyMs: number): Promise<void> {
    this.repeats.push({ queue, everyMs });
    if (this.started) this.arm(queue, everyMs);
  }

  async start(): Promise<void> {
    this.started = true;
    for (const { queue, everyMs } of this.repeats) this.arm(queue, everyMs);
    for (const queue of QUEUE_KEYS) this.pump(queue);
  }

  async stop(): Promise<void> {
    this.started = false;
    for (const timer of this.timers) {
      clearTimeout(timer);
      clearInterval(timer);
    }
    this.timers.clear();
    // Let in-flight jobs finish so shutdown never abandons a half-done publish.
    await Promise.allSettled([...this.running]);
  }

  async reset(): Promise<void> {
    this.pending.clear();
    this.seenIds.clear();
    this.failed.clear();
  }

  async counts(): Promise<Record<QueueKey, QueueCounts>> {
    return Object.fromEntries(
      QUEUE_KEYS.map((key) => [
        key,
        {
          waiting: this.pending.get(key)?.length ?? 0,
          active: this.active.get(key) ?? 0,
          failed: this.failed.get(key) ?? 0,
        },
      ]),
    ) as Record<QueueKey, QueueCounts>;
  }

  /** Repeating jobs fire once immediately, then on the interval (as BullMQ does). */
  private arm(queue: QueueKey, everyMs: number): void {
    this.push(queue, { data: {}, attempts: 0 });
    const timer = setInterval(() => this.push(queue, { data: {}, attempts: 0 }), everyMs);
    timer.unref();
    this.timers.add(timer);
  }

  private later(delayMs: number, fn: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      fn();
    }, delayMs);
    timer.unref();
    this.timers.add(timer);
  }

  private push(queue: QueueKey, job: InlineJob): void {
    const list = this.pending.get(queue) ?? [];
    list.push(job);
    this.pending.set(queue, list);
    this.pump(queue);
  }

  private pump(queue: QueueKey): void {
    if (!this.started) return;
    const registration = this.handlers.get(queue);
    if (!registration) return;
    const list = this.pending.get(queue) ?? [];
    while (list.length > 0 && (this.active.get(queue) ?? 0) < registration.concurrency) {
      const job = list.shift()!;
      this.active.set(queue, (this.active.get(queue) ?? 0) + 1);
      const run = this.execute(queue, job, registration.handler).finally(() => {
        this.running.delete(run);
        this.active.set(queue, (this.active.get(queue) ?? 1) - 1);
        this.pump(queue);
      });
      this.running.add(run);
    }
  }

  private async execute(queue: QueueKey, job: InlineJob, handler: JobHandler): Promise<void> {
    try {
      await handler(job.data);
    } catch (error) {
      job.attempts += 1;
      const message = error instanceof Error ? error.message : String(error);
      if (job.attempts < this.attempts && this.started) {
        const delay = this.backoffBaseMs * 2 ** (job.attempts - 1);
        this.later(delay, () => this.push(queue, job));
      } else {
        this.failed.set(queue, (this.failed.get(queue) ?? 0) + 1);
        console.error(`[inline:${queue}] job failed after ${job.attempts} attempt(s):`, message);
      }
    }
  }
}

export function createQueueDriver(kind: 'bullmq' | 'inline', redisUrl: string): QueueDriver {
  return kind === 'inline' ? new InlineDriver() : new BullMqDriver(redisUrl);
}
