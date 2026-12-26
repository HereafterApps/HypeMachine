import { engagementRate, type AnalyticsMetrics } from '@hype/core';
import { MetricsUnavailableError, PublishError } from '@hype/publishing';
import type { AppContext } from '../context.js';
import { AccountService } from './account-service.js';
import { withJobLog } from './job-log.js';

/** Analytics ingestion + learning loop (build-spec M4, product-plan section 7.8/section 12). */
export class AnalyticsService {
  private readonly accounts: AccountService;

  constructor(private readonly ctx: AppContext) {
    this.accounts = new AccountService(ctx);
  }

  /** Manual metric entry fallback - also used by tests. */
  async recordMetrics(
    publishedPostId: string,
    metrics: Omit<AnalyticsMetrics, 'engagementRate'> & { engagementRate?: number },
  ) {
    const rate = metrics.engagementRate ?? engagementRate(metrics);
    return this.ctx.prisma.analyticsSnapshot.create({
      data: {
        publishedPostId,
        views: metrics.views,
        likes: metrics.likes,
        comments: metrics.comments,
        shares: metrics.shares,
        saves: metrics.saves,
        clicks: metrics.clicks,
        engagementRate: rate,
        sentimentScore: metrics.sentimentScore,
        missionMetric: metrics.missionMetric,
        rawMetrics: metrics.raw ? JSON.parse(JSON.stringify(metrics.raw)) : undefined,
      },
    });
  }

  /** Fetches metrics from providers for every LIVE post (FetchAnalyticsJob). */
  async ingestAll() {
    return withJobLog(this.ctx, { jobName: 'FetchAnalyticsJob' }, async () => {
      const posts = await this.ctx.prisma.publishedPost.findMany({
        // Manual exports have no API to ask; their metrics are entered by hand.
        where: { status: 'LIVE', platform: { not: 'MANUAL_EXPORT' } },
        include: { account: true, generatedContent: { select: { campaign: true } } },
      });
      let fetched = 0;
      let failed = 0;
      let skipped = 0;
      for (const post of posts) {
        const provider = this.ctx.publishing.get(post.platform);
        if (!provider) continue;
        // Posts from before accounts were recorded fall back to the campaign's account.
        const account =
          post.account ??
          (await this.accounts.findForPublishing(post.generatedContent.campaign, post.platform));
        const accessToken = account ? await this.accounts.getAccessToken(account) : null;
        if (!accessToken) {
          skipped++; // account disconnected or expired: nothing to authenticate with
          continue;
        }
        try {
          const metrics = await provider.fetchMetrics(post.platformPostId, { accessToken });
          await this.recordMetrics(post.id, metrics);
          fetched++;
        } catch (error) {
          if (error instanceof MetricsUnavailableError) {
            skipped++;
            continue;
          }
          if (account && error instanceof PublishError && error.authExpired) {
            await this.accounts.markExpired(
              account.id,
              `${post.platform} rejected the access token while fetching metrics. Reconnect the account.`,
            );
          }
          // One flaky post must not abort ingestion for every other post.
          failed++;
          console.error(`Metrics fetch failed for post ${post.id}:`, error);
        }
      }
      return { fetched, failed, skipped, scanned: posts.length };
    });
  }

  /**
   * Learning loop: compare performance across a campaign's posts via the
   * pipeline service, store the insight AND write it into persona memory so
   * future generations adapt. Mission campaigns are never optimized for raw
   * engagement (build-spec section 2.7) - the pipeline enforces the instruction.
   */
  async generateInsights(campaignId: string) {
    return withJobLog(
      this.ctx,
      { jobName: 'GenerateLearningInsightsJob', campaignId, provider: 'pipeline' },
      async () => {
        const campaign = await this.ctx.prisma.campaign.findUniqueOrThrow({
          where: { id: campaignId },
          include: { persona: true },
        });
        const posts = await this.ctx.prisma.publishedPost.findMany({
          where: { generatedContent: { campaignId } },
          include: {
            snapshots: { orderBy: { capturedAt: 'desc' }, take: 1 },
            generatedContent: true,
          },
        });
        const withMetrics = posts.filter((p) => p.snapshots.length > 0);
        if (withMetrics.length < 2) {
          return { insight: null, reason: 'Need at least 2 posts with metrics to compare.' };
        }

        // The 6-hourly job would otherwise append near-identical insights
        // (and persona memories) forever - only learn when there is new data.
        const latestInsight = await this.ctx.prisma.learningInsight.findFirst({
          where: { campaignId },
          orderBy: { createdAt: 'desc' },
        });
        if (latestInsight) {
          const newestSnapshot = withMetrics.reduce(
            (max, p) => Math.max(max, p.snapshots[0]!.capturedAt.getTime()),
            0,
          );
          if (newestSnapshot <= latestInsight.createdAt.getTime()) {
            return {
              insight: null,
              reason: 'No new metrics since the last insight - nothing new to learn.',
            };
          }
        }

        const performanceLines = withMetrics.map((p) => {
          const s = p.snapshots[0]!;
          const c = p.generatedContent;
          const mission = s.missionMetric != null ? ` missionMetric=${s.missionMetric}` : '';
          return `- [${c.contentType}/${p.platform}] hook="${c.hook ?? ''}" views=${s.views} engagement=${s.engagementRate}%${mission} broll=${c.contentType === 'SHORT_VIDEO' ? 'yes' : 'n/a'}`;
        });

        const result = await this.ctx.pipeline.insights({
          persona: {
            name: campaign.persona.name,
            backstory: campaign.persona.backstory,
            worldview: campaign.persona.worldview,
            speakingStyle: campaign.persona.speakingStyle,
            tone: campaign.persona.tone,
            humorStyle: campaign.persona.humorStyle,
            disclosureText: campaign.persona.disclosureText,
            memoryHighlights: [],
          },
          campaignName: campaign.name,
          objective: campaign.objective,
          optimizationTarget: campaign.optimizationTarget,
          performanceLines,
        });

        const data = result.insight;
        const insight = await this.ctx.prisma.learningInsight.create({
          data: {
            personaId: campaign.personaId,
            campaignId,
            insight: data.insight,
            evidence: data.evidence,
            confidence: data.confidence,
            actionRecommendation: data.actionRecommendation,
          },
        });

        // Every learning insight becomes persona memory (section 12.3), unless
        // the persona's memory is switched off. The insight itself is always
        // kept and still feeds this campaign's prompts.
        if (campaign.persona.memoryEnabled) {
          await this.ctx.prisma.personaMemory.create({
            data: {
              personaId: campaign.personaId,
              type: 'CAMPAIGN_LEARNING',
              title: data.insight.slice(0, 80),
              content: `${data.insight} (confidence ${data.confidence}) - ${data.actionRecommendation}`,
              importance: Math.max(0.4, data.confidence),
              source: `insight:${insight.id}`,
            },
          });
        }

        return { insight, costUsd: result.usage.costUsd };
      },
    );
  }
}
