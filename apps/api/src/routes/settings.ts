import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CONTENT_FORMATS, CONTENT_TYPES, PLATFORMS } from '@hype/core';
import { OAUTH_PLATFORMS } from '@hype/publishing';
import { describeVideoProviders } from '@hype/video';
import type { AppContext } from '../context.js';
import { conflict } from '../lib/errors.js';
import { PERSONA_TEMPLATES, CAMPAIGN_TEMPLATES } from '../lib/templates.js';
import { AccountService } from '../services/account-service.js';
import { GenerationService } from '../services/generation-service.js';
import { PublishingService } from '../services/publishing-service.js';
import { VideoService } from '../services/video-service.js';

export function settingsRoutes(ctx: AppContext) {
  return async function routes(app: FastifyInstance) {
    const accounts = new AccountService(ctx);

    // Provider health page (product-plan section 21, phase 7).
    app.get('/settings/providers', async () => {
      const [pipeline, video, queue] = await Promise.all([
        ctx.pipeline
          .health()
          .then((h) => ({ reachable: true, provider: h.provider, url: ctx.env.PIPELINE_URL }))
          .catch(() => ({ reachable: false, provider: 'unknown', url: ctx.env.PIPELINE_URL })),
        describeVideoProviders().catch(() => null),
        ctx.dispatcher ? ctx.dispatcher.queueStatus().catch(() => null) : Promise.resolve(null),
      ]);
      return {
        pipeline,
        storage: { driver: ctx.storage.driver },
        notifications: { channels: ctx.env.NOTIFY_CHANNELS.split(',').map((c) => c.trim()) },
        queue: queue ?? { driver: ctx.env.QUEUE_DRIVER, counts: null },
        video,
        publishing: {
          implemented: ctx.publishing.implementedPlatforms(),
          manualOnly: ctx.publishing.manualOnlyPlatforms(),
          oauth: OAUTH_PLATFORMS.map((platform) => ({
            platform,
            configured: accounts.oauthClient(platform) != null,
            redirectUri: accounts.redirectUri(platform),
          })),
        },
      };
    });

    const sendTest = async () => {
      await ctx.notifier.notify({
        kind: 'ANALYTICS_MILESTONE',
        title: 'Hype Machine test notification',
        body: 'If you can read this, your notification channels are wired up.',
        dashboardUrl: ctx.env.DASHBOARD_BASE_URL,
      });
      return { sent: true, channels: ctx.env.NOTIFY_CHANNELS.split(',').map((c) => c.trim()) };
    };
    // Both send through every configured channel; a failing channel is
    // logged by the notifier without blocking the others.
    app.post('/settings/test-discord', sendTest);
    app.post('/settings/test-email', sendTest);

    // Jobs / observability page data (section 24).
    app.get('/settings/jobs', async (request) => {
      const query = z
        .object({
          status: z.enum(['SUCCEEDED', 'FAILED']).optional(),
          jobName: z.string().optional(),
          take: z.coerce.number().int().min(1).max(500).default(100),
        })
        .parse(request.query);
      const { take, ...where } = query;
      return ctx.prisma.jobLog.findMany({ where, orderBy: { createdAt: 'desc' }, take });
    });

    // Retry control for failed jobs. Each retry is a fresh run of the same
    // work with the same inputs; guardrails and the approval gate still apply.
    app.post('/settings/jobs/:id/retry', async (request) => {
      const { id } = request.params as { id: string };
      const job = await ctx.prisma.jobLog.findUniqueOrThrow({ where: { id } });
      if (job.status !== 'FAILED') throw conflict('Only FAILED jobs can be retried.');
      const details = (job.metadata ?? {}) as {
        platform?: string;
        contentType?: string;
        format?: string;
        scheduledFor?: string;
        launchAt?: string;
      };

      switch (job.jobName) {
        case 'GenerateContentJob': {
          const platform = z.enum(PLATFORMS).safeParse(details.platform);
          const contentType = z.enum(CONTENT_TYPES).safeParse(details.contentType);
          if (!job.campaignId || !platform.success || !contentType.success) {
            throw conflict('This generation job did not record enough detail to retry. Use Generate Now on the campaign.');
          }
          const result = await new GenerationService(ctx).generate({
            campaignId: job.campaignId,
            platform: platform.data,
            contentType: contentType.data,
            format: z.enum(CONTENT_FORMATS).safeParse(details.format).data,
            scheduledFor: details.scheduledFor ? new Date(details.scheduledFor) : undefined,
            launchAt: details.launchAt ? new Date(details.launchAt) : undefined,
          });
          return { retried: job.jobName, contentId: result.content.id };
        }
        case 'PublishApprovedContentJob': {
          if (!job.contentId) throw conflict('This publish job has no content id to retry.');
          await new PublishingService(ctx).publish(job.contentId);
          return { retried: job.jobName, contentId: job.contentId };
        }
        case 'GenerateVideoJob': {
          if (!job.contentId) throw conflict('This video job has no content id to retry.');
          const queued = await new VideoService(ctx).queueRender(job.contentId);
          if (!queued) throw conflict('No video renderer is available to retry this job.');
          return { retried: job.jobName, contentId: job.contentId };
        }
        default:
          throw conflict(`${job.jobName} runs on its own schedule and cannot be retried by hand.`);
      }
    });

    // Starter templates for the persona and campaign wizards (phase 7).
    app.get('/templates', async () => ({
      personas: PERSONA_TEMPLATES,
      campaigns: CAMPAIGN_TEMPLATES,
    }));
  };
}
