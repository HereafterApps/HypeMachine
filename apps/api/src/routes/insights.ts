// Copyright (c) 2026 Raahil Kulshreshtha
//
// Read-only rollups for the control room: dashboard, analytics, calendar,
// and cost tracking (product-plan sections 6.2, 6.10, 6.12, 25).

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { computeNextRun } from '../jobs/queue.js';

interface PostRow {
  id: string;
  publishedAt: Date;
  platform: string;
  platformUrl: string | null;
  generatedContentId: string;
  generatedContent: {
    platform: string;
    contentType: string;
    hook: string | null;
    title: string | null;
    campaignId: string;
    personaId: string;
    persona: { name: string };
    campaign: { name: string };
  };
  snapshots: {
    views: number;
    likes: number;
    comments: number;
    shares: number;
    saves: number;
    clicks: number;
    engagementRate: number;
    missionMetric: number | null;
  }[];
}

interface Totals {
  posts: number;
  withMetrics: number;
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  clicks: number;
  engagementRate: number;
}

/** Sums latest-snapshot metrics; engagement is interactions over views. */
function totalsFor(posts: PostRow[]): Totals {
  const totals: Totals = {
    posts: posts.length, withMetrics: 0, views: 0, likes: 0, comments: 0, shares: 0, saves: 0, clicks: 0,
    engagementRate: 0,
  };
  for (const post of posts) {
    const s = post.snapshots[0];
    if (!s) continue;
    totals.withMetrics++;
    totals.views += s.views;
    totals.likes += s.likes;
    totals.comments += s.comments;
    totals.shares += s.shares;
    totals.saves += s.saves;
    totals.clicks += s.clicks;
  }
  const interactions = totals.likes + totals.comments + totals.shares + totals.saves;
  totals.engagementRate = totals.views > 0 ? Math.round((interactions / totals.views) * 10000) / 100 : 0;
  return totals;
}

function groupBy(posts: PostRow[], keyOf: (post: PostRow) => { key: string; label: string }) {
  const groups = new Map<string, { label: string; posts: PostRow[] }>();
  for (const post of posts) {
    const { key, label } = keyOf(post);
    const group = groups.get(key) ?? { label, posts: [] };
    group.posts.push(post);
    groups.set(key, group);
  }
  return [...groups.entries()]
    .map(([key, group]) => ({ key, label: group.label, ...totalsFor(group.posts) }))
    .sort((a, b) => b.views - a.views);
}

function summarize(post: PostRow) {
  const s = post.snapshots[0];
  return {
    id: post.id,
    contentId: post.generatedContentId,
    hook: post.generatedContent.hook ?? post.generatedContent.title ?? '(untitled)',
    platform: post.generatedContent.platform,
    publishedVia: post.platform,
    platformUrl: post.platformUrl,
    contentType: post.generatedContent.contentType,
    persona: post.generatedContent.persona.name,
    campaign: post.generatedContent.campaign.name,
    publishedAt: post.publishedAt,
    views: s?.views ?? 0,
    engagementRate: s?.engagementRate ?? 0,
    missionMetric: s?.missionMetric ?? null,
  };
}

const POST_INCLUDE = {
  snapshots: { orderBy: { capturedAt: 'desc' as const }, take: 1 },
  generatedContent: {
    select: {
      platform: true,
      contentType: true,
      hook: true,
      title: true,
      campaignId: true,
      personaId: true,
      persona: { select: { name: true } },
      campaign: { select: { name: true } },
    },
  },
};

export function insightRoutes(ctx: AppContext) {
  return async function routes(app: FastifyInstance) {
    // "What is the influence factory doing right now?" (section 6.2)
    app.get('/dashboard', async () => {
      const now = new Date();
      const dayStart = new Date(now);
      dayStart.setUTCHours(0, 0, 0, 0);
      const dayEnd = new Date(dayStart.getTime() + 86_400_000);
      const since24h = new Date(now.getTime() - 86_400_000);

      const [
        pendingApprovals, needsEdit, scheduledToday, videosGenerated, postsPublished,
        activePersonas, activeCampaigns, failedJobs24h, failedPublishes,
      ] = await Promise.all([
        ctx.prisma.generatedContent.count({ where: { status: 'PENDING_APPROVAL' } }),
        ctx.prisma.generatedContent.count({ where: { status: 'NEEDS_EDIT' } }),
        ctx.prisma.generatedContent.count({
          where: { status: 'SCHEDULED', scheduledFor: { gte: dayStart, lt: dayEnd } },
        }),
        ctx.prisma.videoAsset.count({ where: { status: 'COMPLETE' } }),
        ctx.prisma.publishedPost.count(),
        ctx.prisma.persona.count({ where: { status: 'ACTIVE' } }),
        ctx.prisma.campaign.count({ where: { status: 'ACTIVE' } }),
        ctx.prisma.jobLog.count({ where: { status: 'FAILED', createdAt: { gte: since24h } } }),
        ctx.prisma.generatedContent.count({ where: { status: 'FAILED' } }),
      ]);

      const posts = (await ctx.prisma.publishedPost.findMany({
        include: POST_INCLUDE,
        orderBy: { publishedAt: 'desc' },
        take: 500,
      })) as unknown as PostRow[];
      const totals = totalsFor(posts);
      const measured = posts.filter((p) => (p.snapshots[0]?.views ?? 0) > 0);
      const bestHook = [...measured].sort(
        (a, b) => b.snapshots[0]!.engagementRate - a.snapshots[0]!.engagementRate,
      )[0];

      const [nextGenerations, latestInsights, failedJobs, activePersonaList] = await Promise.all([
        ctx.prisma.contentSchedule.findMany({
          where: {
            isActive: true,
            nextRunAt: { not: null },
            campaign: { status: 'ACTIVE', persona: { status: 'ACTIVE' } },
          },
          include: { campaign: { select: { id: true, name: true, persona: { select: { name: true } } } } },
          orderBy: { nextRunAt: 'asc' },
          take: 5,
        }),
        ctx.prisma.learningInsight.findMany({
          include: { campaign: { select: { name: true } }, persona: { select: { name: true } } },
          orderBy: { createdAt: 'desc' },
          take: 5,
        }),
        ctx.prisma.jobLog.findMany({
          where: { status: 'FAILED' },
          orderBy: { createdAt: 'desc' },
          take: 5,
        }),
        ctx.prisma.persona.findMany({
          where: { status: 'ACTIVE' },
          select: { id: true, name: true, personaType: true },
          orderBy: { updatedAt: 'desc' },
          take: 5,
        }),
      ]);

      return {
        counts: {
          pendingApprovals, needsEdit, scheduledToday, videosGenerated, postsPublished,
          activePersonas, activeCampaigns, failedJobs24h, failedPublishes,
        },
        totals,
        topPlatform: groupBy(measured, (p) => ({
          key: p.generatedContent.platform, label: p.generatedContent.platform,
        }))[0]?.key ?? null,
        bestHook: bestHook ? summarize(bestHook) : null,
        activePersonas: activePersonaList,
        nextGenerations: nextGenerations.map((s) => ({
          id: s.id,
          campaignId: s.campaign.id,
          campaign: s.campaign.name,
          persona: s.campaign.persona.name,
          platform: s.platform,
          contentType: s.contentType,
          nextRunAt: s.nextRunAt,
        })),
        recentPublished: posts.slice(0, 5).map(summarize),
        topContent: [...measured]
          .sort((a, b) => b.snapshots[0]!.views - a.snapshots[0]!.views)
          .slice(0, 5)
          .map(summarize),
        latestInsights,
        failedJobs,
        queue: ctx.dispatcher ? await ctx.dispatcher.queueStatus() : null,
      };
    });

    // Analytics page (section 6.12), optionally scoped to a persona or campaign.
    app.get('/analytics/overview', async (request) => {
      const query = z
        .object({
          personaId: z.string().optional(),
          campaignId: z.string().optional(),
          productId: z.string().optional(),
        })
        .parse(request.query);
      const scope = {
        ...(query.personaId ? { personaId: query.personaId } : {}),
        ...(query.campaignId ? { campaignId: query.campaignId } : {}),
        ...(query.productId ? { campaign: { productId: query.productId } } : {}),
      };
      const posts = (await ctx.prisma.publishedPost.findMany({
        where: Object.keys(scope).length ? { generatedContent: scope } : undefined,
        include: POST_INCLUDE,
        orderBy: { publishedAt: 'desc' },
        take: 2000,
      })) as unknown as PostRow[];
      const measured = posts.filter((p) => (p.snapshots[0]?.views ?? 0) > 0);
      const byEngagement = [...measured].sort(
        (a, b) => b.snapshots[0]!.engagementRate - a.snapshots[0]!.engagementRate,
      );
      const byViews = [...measured].sort((a, b) => b.snapshots[0]!.views - a.snapshots[0]!.views);
      const best = byEngagement.slice(0, 5);
      // "Worst" only means something with enough posts to compare, and never
      // repeats an item already listed as best.
      const worst =
        byEngagement.length >= 4 ? byEngagement.slice(-5).filter((p) => !best.includes(p)).reverse() : [];

      const hours = new Map<number, PostRow[]>();
      for (const post of measured) {
        const hour = post.publishedAt.getUTCHours();
        hours.set(hour, [...(hours.get(hour) ?? []), post]);
      }

      const insights = await ctx.prisma.learningInsight.findMany({
        where: scope,
        include: { campaign: { select: { name: true } }, persona: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
        take: 10,
      });

      return {
        totals: totalsFor(posts),
        byPlatform: groupBy(posts, (p) => ({
          key: p.generatedContent.platform, label: p.generatedContent.platform,
        })),
        byCampaign: groupBy(posts, (p) => ({
          key: p.generatedContent.campaignId, label: p.generatedContent.campaign.name,
        })),
        byContentType: groupBy(posts, (p) => ({
          key: p.generatedContent.contentType, label: p.generatedContent.contentType,
        })),
        bestHooks: best.map(summarize),
        worstHooks: worst.map(summarize),
        bestPostingHours: [...hours.entries()]
          .map(([hourUtc, group]) => ({ hourUtc, ...totalsFor(group) }))
          .sort((a, b) => b.engagementRate - a.engagementRate)
          .slice(0, 5),
        topVideos: byViews.filter((p) => p.generatedContent.contentType === 'SHORT_VIDEO').slice(0, 5).map(summarize),
        topTextPosts: byViews.filter((p) => p.generatedContent.contentType !== 'SHORT_VIDEO').slice(0, 5).map(summarize),
        insights,
      };
    });

    // Calendar (section 6.10): what will generate, what will post, what posted,
    // what failed, and campaign start/end dates.
    app.get('/calendar', async (request) => {
      const now = new Date();
      const query = z
        .object({ from: z.coerce.date().optional(), to: z.coerce.date().optional() })
        .parse(request.query);
      const from = query.from ?? new Date(now.getTime() - 7 * 86_400_000);
      const to = query.to ?? new Date(now.getTime() + 30 * 86_400_000);
      const range = { gte: from, lte: to };

      const [schedules, scheduled, published, failed, campaigns] = await Promise.all([
        ctx.prisma.contentSchedule.findMany({
          where: { isActive: true, campaign: { status: 'ACTIVE', persona: { status: 'ACTIVE' } } },
          include: { campaign: { select: { id: true, name: true, endDate: true, persona: { select: { name: true } } } } },
        }),
        ctx.prisma.generatedContent.findMany({
          where: {
            scheduledFor: range,
            status: { in: ['PENDING_APPROVAL', 'NEEDS_EDIT', 'APPROVED', 'SCHEDULED', 'FAILED'] },
          },
          include: { persona: { select: { name: true } }, campaign: { select: { id: true, name: true } } },
          take: 500,
        }),
        ctx.prisma.publishedPost.findMany({
          where: { publishedAt: range },
          include: POST_INCLUDE,
          take: 500,
        }),
        ctx.prisma.jobLog.findMany({
          where: { status: 'FAILED', createdAt: range },
          orderBy: { createdAt: 'desc' },
          take: 100,
        }),
        ctx.prisma.campaign.findMany({
          where: { OR: [{ startDate: range }, { endDate: range }] },
          include: { persona: { select: { name: true } } },
        }),
      ]);

      const events: {
        id: string;
        type: 'GENERATION' | 'SCHEDULED_POST' | 'PUBLISHED' | 'FAILED_JOB' | 'CAMPAIGN_START' | 'CAMPAIGN_END';
        at: Date;
        title: string;
        platform?: string;
        status?: string;
        contentId?: string;
        campaignId?: string;
        campaign?: string;
        persona?: string;
      }[] = [];

      // Project each schedule forward through the window (capped so a
      // one-minute interval cannot flood the calendar).
      const MAX_PER_SCHEDULE = 60;
      for (const schedule of schedules) {
        let at = schedule.nextRunAt ?? now;
        const end = schedule.campaign.endDate && schedule.campaign.endDate < to ? schedule.campaign.endDate : to;
        for (let i = 0; i < MAX_PER_SCHEDULE && at <= end; i++) {
          if (at >= from) {
            events.push({
              id: `${schedule.id}-${at.getTime()}`,
              type: 'GENERATION',
              at,
              title: `Generate ${schedule.contentType.replaceAll('_', ' ').toLowerCase()}`,
              platform: schedule.platform,
              campaignId: schedule.campaign.id,
              campaign: schedule.campaign.name,
              persona: schedule.campaign.persona.name,
            });
          }
          try {
            at = computeNextRun(schedule, at);
          } catch {
            break; // unparseable cron: the scheduler deactivates it on its next tick
          }
        }
      }
      for (const content of scheduled) {
        events.push({
          id: content.id,
          type: 'SCHEDULED_POST',
          at: content.scheduledFor!,
          title: content.hook ?? content.title ?? content.contentType,
          platform: content.platform,
          status: content.status,
          contentId: content.id,
          campaignId: content.campaign.id,
          campaign: content.campaign.name,
          persona: content.persona.name,
        });
      }
      for (const post of published as unknown as PostRow[]) {
        events.push({
          id: post.id,
          type: 'PUBLISHED',
          at: post.publishedAt,
          title: post.generatedContent.hook ?? post.generatedContent.title ?? post.generatedContent.contentType,
          platform: post.generatedContent.platform,
          contentId: post.generatedContentId,
          campaignId: post.generatedContent.campaignId,
          campaign: post.generatedContent.campaign.name,
          persona: post.generatedContent.persona.name,
        });
      }
      for (const job of failed) {
        events.push({
          id: job.id,
          type: 'FAILED_JOB',
          at: job.createdAt,
          title: `${job.jobName}: ${(job.error ?? 'failed').slice(0, 120)}`,
          contentId: job.contentId ?? undefined,
          campaignId: job.campaignId ?? undefined,
        });
      }
      for (const campaign of campaigns) {
        for (const [type, at] of [['CAMPAIGN_START', campaign.startDate], ['CAMPAIGN_END', campaign.endDate]] as const) {
          if (at && at >= from && at <= to) {
            events.push({
              id: `${campaign.id}-${type}`,
              type,
              at,
              title: `${campaign.name} ${type === 'CAMPAIGN_START' ? 'starts' : 'ends'}`,
              campaignId: campaign.id,
              campaign: campaign.name,
              persona: campaign.persona.name,
            });
          }
        }
      }

      events.sort((a, b) => a.at.getTime() - b.at.getTime());
      return { from, to, events };
    });

    // Cost tracking (section 25). Costs are approximate: LLM cost comes from
    // token usage, voice and avatar from provider list prices; local
    // rendering, storage, and publishing are free and counted as zero.
    app.get('/analytics/costs', async () => {
      const logs = await ctx.prisma.jobLog.findMany({
        where: { costUsd: { gt: 0 } },
        orderBy: { createdAt: 'desc' },
        take: 10_000,
      });
      const campaigns = await ctx.prisma.campaign.findMany({
        select: { id: true, name: true, personaId: true, persona: { select: { name: true } } },
      });
      const campaignById = new Map(campaigns.map((c) => [c.id, c]));

      const categories = { llm: 0, voice: 0, avatar: 0, render: 0 };
      const byJob = new Map<string, number>();
      const byCampaign = new Map<string, number>();
      const byPersona = new Map<string, { name: string; cost: number }>();
      let total = 0;

      for (const log of logs) {
        const cost = log.costUsd ?? 0;
        total += cost;
        byJob.set(log.jobName, (byJob.get(log.jobName) ?? 0) + cost);

        const breakdown = (log.metadata as { costs?: Record<string, number> } | null)?.costs;
        if (breakdown && log.jobName === 'GenerateVideoJob') {
          categories.voice += breakdown.voiceUsd ?? 0;
          categories.avatar += breakdown.avatarUsd ?? 0;
          categories.render += breakdown.renderUsd ?? 0;
        } else {
          categories.llm += cost; // generation and insight jobs are LLM spend
        }

        const campaign = log.campaignId ? campaignById.get(log.campaignId) : undefined;
        if (campaign) {
          byCampaign.set(campaign.id, (byCampaign.get(campaign.id) ?? 0) + cost);
          const persona = byPersona.get(campaign.personaId) ?? { name: campaign.persona.name, cost: 0 };
          persona.cost += cost;
          byPersona.set(campaign.personaId, persona);
        }
      }

      const [publishedCount, viewTotals] = await Promise.all([
        ctx.prisma.publishedPost.count(),
        ctx.prisma.publishedPost.findMany({
          select: { snapshots: { orderBy: { capturedAt: 'desc' }, take: 1, select: { views: true } } },
          take: 5000,
        }),
      ]);
      const totalViews = viewTotals.reduce((sum, p) => sum + (p.snapshots[0]?.views ?? 0), 0);
      const round = (value: number) => Math.round(value * 10000) / 10000;

      return {
        totalUsd: round(total),
        categories: Object.fromEntries(Object.entries(categories).map(([k, v]) => [k, round(v)])),
        byJob: [...byJob.entries()].map(([jobName, cost]) => ({ jobName, costUsd: round(cost) })),
        byCampaign: [...byCampaign.entries()]
          .map(([id, cost]) => ({ id, name: campaignById.get(id)!.name, costUsd: round(cost) }))
          .sort((a, b) => b.costUsd - a.costUsd),
        byPersona: [...byPersona.entries()]
          .map(([id, value]) => ({ id, name: value.name, costUsd: round(value.cost) }))
          .sort((a, b) => b.costUsd - a.costUsd),
        publishedPosts: publishedCount,
        costPerPublishedPostUsd: publishedCount > 0 ? round(total / publishedCount) : null,
        totalViews,
        costPer1kViewsUsd: totalViews > 0 ? round(total / (totalViews / 1000)) : null,
      };
    });
  };
}
