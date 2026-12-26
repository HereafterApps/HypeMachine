import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CONTENT_FORMATS, CONTENT_STATUSES, CONTENT_TYPES, PLATFORMS } from '@hype/core';
import type { AppContext } from '../context.js';
import { conflict } from '../lib/errors.js';
import { GenerationService } from '../services/generation-service.js';
import { ApprovalService } from '../services/approval-service.js';
import { AccountService } from '../services/account-service.js';
import { VideoService } from '../services/video-service.js';

export function contentRoutes(ctx: AppContext) {
  return async function routes(app: FastifyInstance) {
    const generation = new GenerationService(ctx);
    const approvals = new ApprovalService(ctx);
    const video = new VideoService(ctx);
    const accounts = new AccountService(ctx);

    // --- Generation routes (section 17) ---
    app.post('/generation/run/:campaignId', async (request, reply) => {
      const { campaignId } = request.params as { campaignId: string };
      const body = z
        .object({
          platform: z.enum(PLATFORMS),
          contentType: z.enum(CONTENT_TYPES),
          extraInstructions: z.string().optional(),
          scheduledFor: z.coerce.date().optional(),
          replyingTo: z.string().optional(),
          claimToDebunk: z.string().min(1).optional(),
          format: z.enum(CONTENT_FORMATS).optional(),
        })
        .parse(request.body);
      const result = await generation.generate({ campaignId, ...body });
      return reply.code(201).send(result);
    });

    // "Generate Now" across every active schedule of a campaign (section 26 step 6).
    app.post('/generation/run', async (request, reply) => {
      const body = z.object({ campaignId: z.string().min(1) }).parse(request.body);
      const schedules = await ctx.prisma.contentSchedule.findMany({
        where: { campaignId: body.campaignId, isActive: true },
      });
      if (schedules.length === 0) {
        return reply.code(400).send({ error: 'Campaign has no active schedules.' });
      }
      const results = [];
      const errors: { platform: string; contentType: string; error: string }[] = [];
      for (const schedule of schedules) {
        try {
          results.push(
            await generation.generate({
              campaignId: body.campaignId,
              platform: schedule.platform,
              contentType: schedule.contentType,
            }),
          );
        } catch (error) {
          errors.push({
            platform: schedule.platform,
            contentType: schedule.contentType,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      if (results.length === 0 && errors.length > 0) {
        return reply.code(502).send({ error: 'All generations failed.', failures: errors });
      }
      return reply.code(201).send(errors.length ? { results, failures: errors } : results);
    });

    // --- Content queue (section 6.8) ---
    app.get('/content', async (request) => {
      const query = z
        .object({
          personaId: z.string().optional(),
          campaignId: z.string().optional(),
          productId: z.string().optional(),
          platform: z.enum(PLATFORMS).optional(),
          contentType: z.enum(CONTENT_TYPES).optional(),
          status: z.enum(CONTENT_STATUSES).optional(),
          riskLevel: z.enum(['LOW', 'MEDIUM', 'HIGH']).optional(),
          scheduledFrom: z.coerce.date().optional(),
          scheduledTo: z.coerce.date().optional(),
          take: z.coerce.number().int().min(1).max(200).default(50),
        })
        .parse(request.query);
      const { take, riskLevel, scheduledFrom, scheduledTo, productId, ...filters } = query;
      // Same thresholds as riskLevelFromScore in @hype/core.
      const riskRange = {
        LOW: { lt: 30 },
        MEDIUM: { gte: 30, lt: 60 },
        HIGH: { gte: 60 },
      } as const;
      const where = {
        ...filters,
        ...(productId ? { campaign: { productId } } : {}),
        ...(riskLevel ? { riskScore: riskRange[riskLevel] } : {}),
        ...(scheduledFrom || scheduledTo
          ? { scheduledFor: { ...(scheduledFrom ? { gte: scheduledFrom } : {}), ...(scheduledTo ? { lte: scheduledTo } : {}) } }
          : {}),
      };
      return ctx.prisma.generatedContent.findMany({
        where,
        include: {
          persona: { select: { name: true, slug: true } },
          guestPersona: { select: { id: true, name: true } },
          campaign: { select: { name: true, slug: true, product: { select: { id: true, name: true } } } },
          videoAsset: true,
          approvals: { orderBy: { createdAt: 'desc' }, take: 1 },
        },
        orderBy: { createdAt: 'desc' },
        take,
      });
    });

    app.get('/content/:id', async (request) => {
      const { id } = request.params as { id: string };
      return ctx.prisma.generatedContent.findUniqueOrThrow({
        where: { id },
        include: {
          persona: true,
          guestPersona: { select: { id: true, name: true, disclosureText: true } },
          campaign: true,
          videoAsset: true,
          approvals: { orderBy: { createdAt: 'desc' } },
          publishedPost: true,
        },
      });
    });

    // The account an item would post to if it were approved now (null = export bundle).
    app.get('/content/:id/destination', async (request) => {
      const { id } = request.params as { id: string };
      const content = await ctx.prisma.generatedContent.findUniqueOrThrow({
        where: { id },
        include: { campaign: { include: { product: true } } },
      });
      const account = await accounts.findForPublishing(content.campaign, content.platform);
      const blocked =
        account === null &&
        (await ctx.prisma.platformAccount.count({
          where: { personaId: content.personaId, platform: content.platform },
        })) > 0;
      return {
        product: content.campaign.product?.name ?? null,
        account: account ? { handle: account.handle, authStatus: account.authStatus } : null,
        // The character has an account here, but this product or campaign may not use it.
        accountNotAllowed: blocked,
      };
    });

    // Content edits route through the approval workflow so guardrails re-run
    // and the pending approval resets - no back door around the section 2 checks.
    app.patch('/content/:id', async (request) => {
      const { id } = request.params as { id: string };
      const body = z
        .object({
          title: z.string().optional(),
          hook: z.string().optional(),
          script: z.string().optional(),
          caption: z.string().optional(),
          bodyText: z.string().optional(),
          hashtags: z.array(z.string()).optional(),
          cta: z.string().optional(),
          sourceCitations: z.array(z.string()).optional(),
          scheduledFor: z.coerce.date().nullable().optional(),
        })
        .parse(request.body);
      return approvals.edit(id, body);
    });

    // (Re)render the final video for a short-video draft.
    app.post('/content/:id/video/render', async (request) => {
      const { id } = request.params as { id: string };
      const content = await ctx.prisma.generatedContent.findUniqueOrThrow({ where: { id } });
      if (content.contentType !== 'SHORT_VIDEO') {
        throw conflict('Only SHORT_VIDEO content has a video to render.');
      }
      if (!['DRAFT_GENERATED', 'PENDING_APPROVAL', 'NEEDS_EDIT'].includes(content.status)) {
        throw conflict(`Content is ${content.status}; its video can no longer be re-rendered.`);
      }
      const queued = await video.queueRender(id);
      if (!queued) {
        throw conflict(
          'No video renderer is available. Install ffmpeg (or set FFMPEG_PATH) and restart the API.',
        );
      }
      return { queued: true };
    });

    // Set or clear the publish time (approved items re-schedule; drafts keep
    // their review status).
    app.post('/content/:id/schedule', async (request) => {
      const { id } = request.params as { id: string };
      const body = z.object({ scheduledFor: z.coerce.date().nullable() }).parse(request.body);
      return approvals.schedule(id, body.scheduledFor);
    });

    app.delete('/content/:id', async (request) => {
      const { id } = request.params as { id: string };
      const content = await ctx.prisma.generatedContent.findUniqueOrThrow({ where: { id } });
      if (['PUBLISHED', 'PUBLISHING'].includes(content.status)) {
        throw conflict(
          `Content is ${content.status}; it is the record of a live post and cannot be archived.`,
        );
      }
      return ctx.prisma.generatedContent.update({
        where: { id },
        data: { status: 'ARCHIVED' },
      });
    });
  };
}
