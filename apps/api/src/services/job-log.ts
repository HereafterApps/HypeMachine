import type { AppContext } from '../context.js';

export interface JobLogMeta {
  jobName: string;
  jobId?: string;
  personaId?: string;
  campaignId?: string;
  contentId?: string;
  provider?: string;
  /** Cost breakdown and whatever a retry needs to re-run the job. */
  metadata?: Record<string, unknown>;
}

/**
 * Observability wrapper (product-plan sections 24, 25). `meta` is read when
 * the job finishes, so the job body may fill in ids it only learns midway
 * (for example the content id a generation creates).
 */
export async function withJobLog<T>(
  ctx: AppContext,
  meta: JobLogMeta,
  fn: () => Promise<T & { costUsd?: number }>,
): Promise<T & { costUsd?: number }> {
  const startedAt = Date.now();
  try {
    const result = await fn();
    await ctx.prisma.jobLog.create({
      data: {
        ...meta,
        metadata: meta.metadata ? JSON.parse(JSON.stringify(meta.metadata)) : undefined,
        status: 'SUCCEEDED',
        durationMs: Date.now() - startedAt,
        costUsd: result?.costUsd,
      },
    });
    return result;
  } catch (error) {
    await ctx.prisma.jobLog
      .create({
        data: {
          ...meta,
          metadata: meta.metadata ? JSON.parse(JSON.stringify(meta.metadata)) : undefined,
          status: 'FAILED',
          durationMs: Date.now() - startedAt,
          error: error instanceof Error ? error.message : String(error),
        },
      })
      .catch(() => undefined);
    throw error;
  }
}
