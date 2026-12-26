import type { FastifyInstance } from 'fastify';
import parser from 'cron-parser';
import { z } from 'zod';
import {
  AGGRESSION_LEVELS,
  CADENCE_TYPES,
  CAMPAIGN_TYPES,
  CONTENT_FORMATS,
  CONTENT_TYPES,
  DIRECTNESS_LEVELS,
  MISSION_OPTIMIZATION_TARGETS,
  OPTIMIZATION_TARGETS,
  PLATFORMS,
  PLUG_FREQUENCIES,
  SOURCE_TYPES,
  isDuoFormat,
  isMissionCampaignType,
  slugify,
  type OptimizationTarget,
} from '@hype/core';
import type { AppContext } from '../context.js';
import { HttpError, badRequest, conflict as conflictError } from '../lib/errors.js';
import { GenerationService } from '../services/generation-service.js';
import { ProductService, subjectKey } from '../services/product-service.js';

const CampaignBody = z.object({
  personaId: z.string().min(1),
  productId: z.string().min(1).nullable().optional(),
  formats: z.array(z.enum(CONTENT_FORMATS)).optional(),
  /** Second character for debates and skits. */
  guestPersonaId: z.string().min(1).nullable().optional(),
  name: z.string().min(1),
  campaignType: z.enum(CAMPAIGN_TYPES).default('CUSTOM'),
  objective: z.string().default(''),
  subject: z.string().optional(),
  optimizationTarget: z.enum(OPTIMIZATION_TARGETS).optional(),
  targetAudience: z.string().optional(),
  productName: z.string().optional(),
  productDescription: z.string().optional(),
  productUrl: z.string().optional(),
  directnessLevel: z.enum(DIRECTNESS_LEVELS).default('CASUAL'),
  plugFrequency: z.enum(PLUG_FREQUENCIES).default('WHEN_NATURAL'),
  plugPercentage: z.number().int().min(0).max(100).optional(),
  mainMessage: z.string().optional(),
  productLine: z.string().optional(),
  primaryKpi: z.string().optional(),
  secondaryKpis: z.array(z.string()).default([]),
  startDate: z.coerce.date().optional(),
  endDate: z.coerce.date().optional(),
});

const GuardrailBody = z.object({
  allowedTopics: z.array(z.string()).default([]),
  bannedTopics: z.array(z.string()).default([]),
  allowedClaims: z.array(z.string()).default([]),
  bannedClaims: z.array(z.string()).default([]),
  requiredDisclosures: z.array(z.string()).default([]),
  wordsToAvoid: z.array(z.string()).default([]),
  aggressionLevel: z.enum(AGGRESSION_LEVELS).default('NORMAL'),
  competitorRules: z
    .object({
      allowCompetitorMentions: z.boolean().default(false),
      names: z.array(z.string()).default([]),
    })
    .default({ allowCompetitorMentions: false, names: [] }),
});

/** Exact accounts to post to; empty means any account the product may use. */
const AccountIds = z.array(z.string().min(1)).optional();

/**
 * Learning-loop constraint (build-spec section 2.7): mission campaign types must
 * not optimize for raw engagement/reach. Returns the resolved target or
 * throws with a 4xx-worthy message.
 */
function resolveOptimizationTarget(
  campaignType: string,
  requested: OptimizationTarget | undefined,
): OptimizationTarget {
  if (isMissionCampaignType(campaignType)) {
    if (requested && !(MISSION_OPTIMIZATION_TARGETS as readonly string[]).includes(requested)) {
      throw new Error(
        `${campaignType} campaigns cannot optimize for ${requested} (section 2.7): allowed targets are ${MISSION_OPTIMIZATION_TARGETS.join(', ')}.`,
      );
    }
    return requested ?? 'CLARITY';
  }
  return requested ?? 'REACH';
}

export function campaignRoutes(ctx: AppContext) {
  /**
   * Checks the accounts an operator picked for a campaign. Picking one is an
   * explicit choice, so it also allows the campaign's product to use it.
   */
  async function pickAccounts(personaId: string, productId: string | null, accountIds: string[]) {
    const ids = [...new Set(accountIds)];
    const found = await ctx.prisma.platformAccount.count({ where: { id: { in: ids }, personaId } });
    if (found !== ids.length) {
      throw badRequest('A campaign can only post to accounts of its own character.');
    }
    if (productId) {
      await ctx.prisma.productAccount.createMany({
        data: ids.map((accountId) => ({ productId, accountId })),
        skipDuplicates: true,
      });
    }
    return ids.map((accountId) => ({ accountId }));
  }

  /** Rules for the second character of debates and skits. */
  async function checkGuest(campaign: {
    personaId: string;
    guestPersonaId?: string | null;
    formats?: string[];
    campaignType: string;
  }) {
    const duo = campaign.formats?.some((format) => isDuoFormat(format)) ?? false;
    if (duo && isMissionCampaignType(campaign.campaignType)) {
      // Two sides arguing over a factual or civic topic invites the advocacy section 2.6 forbids.
      throw badRequest(`${campaign.campaignType} campaigns cannot use debates or skits.`);
    }
    if (!campaign.guestPersonaId) {
      if (duo) throw badRequest('Debates and skits need a second character.');
      return;
    }
    if (campaign.guestPersonaId === campaign.personaId) {
      throw badRequest('The second character must be a different one.');
    }
    const [host, guest] = await Promise.all(
      [campaign.personaId, campaign.guestPersonaId].map((id) =>
        ctx.prisma.persona.findUnique({ where: { id }, select: { name: true } }),
      ),
    );
    if (!guest) throw badRequest('The second character does not exist.');
    // Script lines are matched to a character by name.
    if (host?.name.trim().toLowerCase() === guest.name.trim().toLowerCase()) {
      throw badRequest('The two characters need different names.');
    }
  }

  /** The name a product lends to the coordination check. */
  const productFor = (productId: string | null | undefined) =>
    productId ? ctx.prisma.product.findUniqueOrThrow({ where: { id: productId } }) : null;

  /** section 2.4: a different persona may not run an ACTIVE campaign on the same subject. */
  async function findSubjectConflict(
    personaId: string,
    subject: string,
    excludeCampaignId?: string,
  ) {
    if (!subject) return undefined;
    const overlapping = await ctx.prisma.campaign.findMany({
      where: {
        personaId: { not: personaId },
        status: 'ACTIVE',
        ...(excludeCampaignId ? { id: { not: excludeCampaignId } } : {}),
      },
      select: {
        subject: true,
        productName: true,
        product: { select: { name: true } },
        persona: { select: { name: true } },
      },
    });
    return overlapping.find((c) => subjectKey(c) === subject);
  }

  return async function routes(app: FastifyInstance) {
    app.get('/campaigns', async (request) => {
      const { personaId, productId } = request.query as { personaId?: string; productId?: string };
      return ctx.prisma.campaign.findMany({
        where: { ...(personaId ? { personaId } : {}), ...(productId ? { productId } : {}) },
        include: {
          persona: { select: { name: true, slug: true } },
          guestPersona: { select: { id: true, name: true } },
          product: { select: { id: true, name: true } },
          schedules: true,
          _count: { select: { generatedContent: true } },
          generatedContent: {
            where: { status: { in: ['PENDING_APPROVAL', 'NEEDS_EDIT'] } },
            select: { id: true },
          },
        },
        orderBy: { createdAt: 'asc' },
      });
    });

    app.post('/campaigns', async (request, reply) => {
      const raw = (request.body ?? {}) as Record<string, unknown>;
      const guardrails = raw.guardrails ? GuardrailBody.parse(raw.guardrails) : undefined;
      const campaign = CampaignBody.parse(raw);
      const accountIds = AccountIds.parse(raw.accountIds);
      await checkGuest(campaign);
      const product = await productFor(campaign.productId);
      const optimizationTarget = resolveOptimizationTarget(
        campaign.campaignType,
        campaign.optimizationTarget,
      );

      // Coordination guardrail (section 2.4): a different persona may not run an
      // ACTIVE campaign on the same subject at the same time.
      const subject = subjectKey({ ...campaign, product });
      const conflict = await findSubjectConflict(campaign.personaId, subject);
      if (conflict) {
        return reply.code(409).send({
          error: `Coordination guardrail (section 2.4): persona "${conflict.persona.name}" already runs an ACTIVE campaign on subject "${subject}". Multiple personas must not push the same message simultaneously.`,
        });
      }

      const accounts = accountIds
        ? await pickAccounts(campaign.personaId, campaign.productId ?? null, accountIds)
        : [];
      const created = await ctx.prisma.campaign.create({
        data: {
          ...campaign,
          accounts: { create: accounts },
          optimizationTarget,
          slug: slugify(campaign.name),
          guardrailConfig: guardrails
            ? {
                create: {
                  ...guardrails,
                  competitorRules: guardrails.competitorRules as object,
                },
              }
            : { create: {} },
        },
        include: { guardrailConfig: true },
      });
      return reply.code(201).send(created);
    });

    app.get('/campaigns/:id', async (request) => {
      const { id } = request.params as { id: string };
      return ctx.prisma.campaign.findUniqueOrThrow({
        where: { id },
        include: {
          persona: true,
          guestPersona: { select: { id: true, name: true, status: true } },
          product: true,
          accounts: { select: { accountId: true } },
          guardrailConfig: true,
          sources: true,
          schedules: true,
        },
      });
    });

    app.patch('/campaigns/:id', async (request, reply) => {
      const { id } = request.params as { id: string };
      const { guardrails, accountIds: rawAccountIds, ...rest } = (request.body ?? {}) as Record<
        string,
        unknown
      > & {
        guardrails?: z.infer<typeof GuardrailBody>;
      };
      const accountIds = AccountIds.parse(rawAccountIds);
      // Optional fields accept null (or an empty string) to clear them.
      const clearableText = z
        .string()
        .nullable()
        .optional()
        .transform((value) => (value === '' ? null : value));
      // z.coerce.date() would turn null into 1970, so null is matched first.
      const clearableDate = z.union([z.null(), z.coerce.date()]).optional();
      const body = CampaignBody.partial()
        .extend({
          status: z.enum(['ACTIVE', 'PAUSED', 'ARCHIVED']).optional(),
          subject: clearableText,
          targetAudience: clearableText,
          productName: clearableText,
          productDescription: clearableText,
          productUrl: clearableText,
          mainMessage: clearableText,
          productLine: clearableText,
          primaryKpi: clearableText,
          plugPercentage: z.number().int().min(0).max(100).nullable().optional(),
          startDate: clearableDate,
          endDate: clearableDate,
        })
        .omit({ personaId: true })
        .parse(rest);
      // section 2.4 re-check on reactivation or subject/product change - pausing a
      // conflicting campaign and reactivating it later must not slip through.
      if (
        body.status === 'ACTIVE' ||
        body.subject !== undefined ||
        body.productName !== undefined ||
        body.productId !== undefined
      ) {
        const existing = await ctx.prisma.campaign.findUniqueOrThrow({ where: { id } });
        const willBeActive = (body.status ?? existing.status) === 'ACTIVE';
        if (willBeActive) {
          // A field that was sent wins even when it was cleared to null.
          const subject = subjectKey({
            subject: body.subject === undefined ? existing.subject : body.subject,
            productName: body.productName === undefined ? existing.productName : body.productName,
            product: await productFor(body.productId === undefined ? existing.productId : body.productId),
          });
          const conflict = await findSubjectConflict(existing.personaId, subject, id);
          if (conflict) {
            return reply.code(409).send({
              error: `Coordination guardrail (section 2.4): persona "${conflict.persona.name}" already runs an ACTIVE campaign on subject "${subject}".`,
            });
          }
        }
      }
      if (body.guestPersonaId !== undefined || body.formats || body.campaignType) {
        const existing = await ctx.prisma.campaign.findUniqueOrThrow({ where: { id } });
        await checkGuest({
          personaId: existing.personaId,
          guestPersonaId: body.guestPersonaId === undefined ? existing.guestPersonaId : body.guestPersonaId,
          formats: body.formats ?? existing.formats,
          campaignType: body.campaignType ?? existing.campaignType,
        });
      }
      if (body.campaignType || body.optimizationTarget) {
        const existing = await ctx.prisma.campaign.findUniqueOrThrow({ where: { id } });
        const effectiveType = body.campaignType ?? existing.campaignType;
        if (isMissionCampaignType(effectiveType)) {
          // Coerce a carried-over engagement target to CLARITY; reject an
          // explicitly requested one (section 2.7).
          const carriedOver =
            (MISSION_OPTIMIZATION_TARGETS as readonly string[]).includes(
              existing.optimizationTarget,
            )
              ? existing.optimizationTarget
              : undefined;
          body.optimizationTarget = resolveOptimizationTarget(
            effectiveType,
            body.optimizationTarget ?? carriedOver,
          );
        }
      }
      if (guardrails) {
        const parsed = GuardrailBody.parse(guardrails);
        await ctx.prisma.guardrailConfig.upsert({
          where: { campaignId: id },
          update: { ...parsed, competitorRules: parsed.competitorRules as object },
          create: {
            campaignId: id,
            ...parsed,
            competitorRules: parsed.competitorRules as object,
          },
        });
      }
      let accounts: { accountId: string }[] | undefined;
      if (accountIds) {
        const existing = await ctx.prisma.campaign.findUniqueOrThrow({ where: { id } });
        const productId = body.productId === undefined ? existing.productId : body.productId;
        accounts = await pickAccounts(existing.personaId, productId, accountIds);
      }
      return ctx.prisma.campaign.update({
        where: { id },
        data: { ...body, ...(accounts ? { accounts: { deleteMany: {}, create: accounts } } : {}) },
        include: { guardrailConfig: true },
      });
    });

    app.delete('/campaigns/:id', async (request) => {
      const { id } = request.params as { id: string };
      return ctx.prisma.campaign.update({ where: { id }, data: { status: 'ARCHIVED' } });
    });

    app.post('/campaigns/:id/sources', async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = z
        .object({
          type: z.enum(SOURCE_TYPES),
          title: z.string().min(1),
          content: z.string().optional(),
          url: z.string().optional(),
          fileUrl: z.string().optional(),
        })
        .parse(request.body);
      const source = await ctx.prisma.campaignSource.create({
        data: { campaignId: id, ...body },
      });
      return reply.code(201).send(source);
    });

    app.post('/campaigns/:id/schedules', async (request, reply) => {
      const { id } = request.params as { id: string };
      const campaign = await ctx.prisma.campaign.findUniqueOrThrow({ where: { id } });
      if (campaign.campaignType === 'DEBUNK') {
        // section 7.1 open decision: until topic selection is settled, every debunk
        // topic is human-picked per item - no automated generation cadence.
        return reply.code(409).send({
          error:
            'DEBUNK campaigns cannot have automated schedules: a human picks every debunk topic (build-spec section 7.1). Use POST /generation/run/:campaignId with claimToDebunk.',
        });
      }
      const body = z
        .object({
          platform: z.enum(PLATFORMS),
          contentType: z.enum(CONTENT_TYPES),
          cadenceType: z.enum(CADENCE_TYPES).default('INTERVAL'),
          intervalMinutes: z.number().int().positive().optional(),
          cronExpression: z.string().optional(),
          timezone: z.string().default('UTC'),
          isActive: z.boolean().default(true),
          maxDailyCount: z.number().int().positive().optional(),
          quietHoursStart: z.number().int().min(0).max(23).optional(),
          quietHoursEnd: z.number().int().min(0).max(23).optional(),
        })
        .refine(
          (s) => (s.cadenceType === 'CRON' ? Boolean(s.cronExpression) : Boolean(s.intervalMinutes)),
          { message: 'CRON schedules need cronExpression; INTERVAL schedules need intervalMinutes.' },
        )
        .parse(request.body);
      // Validate now so a bad cron/timezone can never reach the scheduler.
      if (body.cronExpression) {
        try {
          parser.parseExpression(body.cronExpression, { tz: body.timezone });
        } catch (error) {
          return reply.code(400).send({
            error: `Invalid cronExpression/timezone: ${error instanceof Error ? error.message : error}`,
          });
        }
      }
      const schedule = await ctx.prisma.contentSchedule.create({
        data: { campaignId: id, ...body, nextRunAt: new Date() },
      });
      return reply.code(201).send(schedule);
    });

    // A run-up to launch day: one draft per platform for each chosen day, each
    // with its publish time set. Every draft still waits for approval.
    app.post('/campaigns/:id/countdown', async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = z
        .object({
          launchAt: z.coerce.date(),
          daysBefore: z.array(z.number().int().min(0).max(60)).min(1).max(10),
          targets: z
            .array(
              z.object({
                platform: z.enum(PLATFORMS),
                contentType: z.enum(['SHORT_VIDEO', 'TEXT_POST', 'THREAD']),
              }),
            )
            .min(1)
            .max(6),
        })
        .parse(request.body);
      const campaign = await ctx.prisma.campaign.findUniqueOrThrow({
        where: { id },
        include: { persona: true, product: true },
      });
      if (campaign.campaignType === 'DEBUNK') {
        throw conflictError('DEBUNK campaigns cannot run a countdown: a human picks every debunk topic.');
      }
      // Checked up front: the drafts are made in the background, where the
      // operator would only find these problems in the job log.
      for (const [what, entity] of [['Campaign', campaign], ['Persona', campaign.persona], ['Product', campaign.product]] as const) {
        if (entity && entity.status !== 'ACTIVE') {
          throw conflictError(`${what} ${entity.name} is ${entity.status}, not ACTIVE.`);
        }
      }
      await new ProductService(ctx).assertWithinBudget(campaign.product);

      const now = Date.now();
      const days = [...new Set(body.daysBefore)].sort((a, b) => b - a);
      const slots = days.map((day) => ({ day, at: new Date(body.launchAt.getTime() - day * 86_400_000) }));
      const upcoming = slots.filter((slot) => slot.at.getTime() > now);
      if (upcoming.length === 0) throw badRequest('Every day in this countdown is already in the past.');

      const generation = new GenerationService(ctx);
      for (const slot of upcoming) {
        for (const target of body.targets) {
          const job = {
            campaignId: id,
            ...target,
            format: slot.day === 0 ? ('LAUNCH' as const) : ('TEASER' as const),
            scheduledFor: slot.at,
            launchAt: body.launchAt,
          };
          if (ctx.dispatcher) await ctx.dispatcher.enqueueGenerate(job);
          else await generation.generate(job);
        }
      }
      return reply.code(202).send({
        drafts: upcoming.length * body.targets.length,
        skippedDays: slots.filter((slot) => !upcoming.includes(slot)).map((slot) => slot.day),
      });
    });

    app.patch('/campaigns/:id/schedules/:scheduleId', async (request) => {
      const { id, scheduleId } = request.params as { id: string; scheduleId: string };
      const body = z
        .object({
          isActive: z.boolean().optional(),
          intervalMinutes: z.number().int().positive().optional(),
          cronExpression: z.string().optional(),
          timezone: z.string().optional(),
          maxDailyCount: z.number().int().positive().nullable().optional(),
          quietHoursStart: z.number().int().min(0).max(23).nullable().optional(),
          quietHoursEnd: z.number().int().min(0).max(23).nullable().optional(),
        })
        .parse(request.body);
      const existing = await ctx.prisma.contentSchedule.findFirstOrThrow({
        where: { id: scheduleId, campaignId: id },
      });
      const cron = body.cronExpression ?? existing.cronExpression;
      if (cron && (body.cronExpression || body.timezone)) {
        try {
          parser.parseExpression(cron, { tz: body.timezone ?? existing.timezone });
        } catch (error) {
          throw new HttpError(
            400,
            `Invalid cronExpression/timezone: ${error instanceof Error ? error.message : error}`,
          );
        }
      }
      return ctx.prisma.contentSchedule.update({
        where: { id: scheduleId },
        data: {
          ...body,
          // Resuming a paused schedule runs it on the next scheduler pass
          // instead of replaying every run it missed.
          ...(body.isActive === true && !existing.isActive ? { nextRunAt: new Date() } : {}),
        },
      });
    });

    app.delete('/campaigns/:id/schedules/:scheduleId', async (request) => {
      const { id, scheduleId } = request.params as { id: string; scheduleId: string };
      const removed = await ctx.prisma.contentSchedule.deleteMany({
        where: { id: scheduleId, campaignId: id },
      });
      return { deleted: removed.count > 0 };
    });

    app.delete('/campaigns/:id/sources/:sourceId', async (request) => {
      const { id, sourceId } = request.params as { id: string; sourceId: string };
      const removed = await ctx.prisma.campaignSource.deleteMany({
        where: { id: sourceId, campaignId: id },
      });
      return { deleted: removed.count > 0 };
    });

    app.get('/campaigns/:id/analytics', async (request) => {
      const { id } = request.params as { id: string };
      const posts = await ctx.prisma.publishedPost.findMany({
        where: { generatedContent: { campaignId: id } },
        include: {
          snapshots: { orderBy: { capturedAt: 'desc' }, take: 1 },
          generatedContent: { select: { contentType: true, hook: true, title: true } },
        },
        orderBy: { publishedAt: 'desc' },
      });
      const insights = await ctx.prisma.learningInsight.findMany({
        where: { campaignId: id },
        orderBy: { createdAt: 'desc' },
      });
      const totals = posts.reduce(
        (acc, p) => {
          const s = p.snapshots[0];
          if (!s) return acc;
          acc.views += s.views;
          acc.likes += s.likes;
          acc.comments += s.comments;
          acc.shares += s.shares;
          return acc;
        },
        { views: 0, likes: 0, comments: 0, shares: 0 },
      );
      return { totals, posts, insights };
    });
  };
}
