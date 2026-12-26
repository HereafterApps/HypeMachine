import parser from 'cron-parser';
import type { ContentFormat, ContentType, Platform } from '@hype/db';
import { PublishError } from '@hype/publishing';
import type { AppContext, JobDispatcher } from '../context.js';
import { GenerationService } from '../services/generation-service.js';
import { PublishingService } from '../services/publishing-service.js';
import { AnalyticsService } from '../services/analytics-service.js';
import { ProductService } from '../services/product-service.js';
import { VideoService } from '../services/video-service.js';
import { createQueueDriver, type QueueDriver } from './driver.js';

export interface GenerateJobData {
  campaignId: string;
  platform: Platform;
  contentType: ContentType;
  scheduleId?: string;
  format?: ContentFormat;
  scheduledFor?: Date;
  launchAt?: Date;
}

export interface PublishJobData {
  contentId: string;
}

export interface VideoJobData {
  contentId: string;
}

/** Max unreviewed items per campaign before generation pauses (section 10). */
const APPROVAL_BACKLOG_LIMIT = 20;

/** Campaigns without a product (civic explainers, debunks) are never held back by one. */
const PRODUCT_ACTIVE = { OR: [{ productId: null }, { product: { status: 'ACTIVE' as const } }] };

/** Wall-clock hour in an IANA timezone (falls back to UTC on bad tz). */
function hourInTimezone(date: Date, timezone: string): number {
  try {
    return Number(
      new Intl.DateTimeFormat('en-GB', {
        hour: '2-digit',
        hour12: false,
        timeZone: timezone,
      }).format(date),
    );
  } catch {
    return date.getUTCHours();
  }
}

/** Next run of a schedule after `now` (cron in the schedule's timezone, or a fixed interval). */
export function computeNextRun(
  schedule: {
    cadenceType: 'CRON' | 'INTERVAL';
    cronExpression: string | null;
    intervalMinutes: number | null;
    timezone: string;
  },
  now: Date,
): Date {
  if (schedule.cadenceType === 'CRON' && schedule.cronExpression) {
    return parser
      .parseExpression(schedule.cronExpression, { currentDate: now, tz: schedule.timezone })
      .next()
      .toDate();
  }
  const minutes = schedule.intervalMinutes ?? 60 * 24;
  return new Date(now.getTime() + minutes * 60_000);
}

export class JobSystem implements JobDispatcher {
  readonly driver: QueueDriver;
  private readonly generation: GenerationService;
  private readonly publishing: PublishingService;
  private readonly analytics: AnalyticsService;
  private readonly video: VideoService;
  private readonly products: ProductService;

  constructor(
    private readonly ctx: AppContext,
    driver?: QueueDriver,
  ) {
    this.driver = driver ?? createQueueDriver(ctx.env.QUEUE_DRIVER, ctx.env.REDIS_URL);
    this.generation = new GenerationService(ctx);
    this.publishing = new PublishingService(ctx);
    this.analytics = new AnalyticsService(ctx);
    this.video = new VideoService(ctx);
    this.products = new ProductService(ctx);

    this.driver.process('scheduler', async () => this.tick());
    this.driver.process('generate', async (data: GenerateJobData) =>
      this.generation.generate({
        ...data,
        // Redis stores job data as JSON, which turns dates into strings.
        scheduledFor: data.scheduledFor && new Date(data.scheduledFor),
        launchAt: data.launchAt && new Date(data.launchAt),
      }), 2);
    this.driver.process('publish', async (data: PublishJobData) => {
      try {
        return await this.publishing.publish(data.contentId);
      } catch (error) {
        // The item is already marked FAILED and the operator told. Trying again
        // by itself cannot help here, and if the platform did not confirm the
        // post it could publish it twice.
        if (error instanceof PublishError && !error.retryable) return undefined;
        throw error;
      }
    }, 2);
    this.driver.process('video', async (data: VideoJobData) => this.video.render(data.contentId), 1);
    this.driver.process('analytics', async () => {
      await this.analytics.ingestAll();
      const campaigns = await this.ctx.prisma.campaign.findMany({
        where: { status: 'ACTIVE' },
        select: { id: true },
      });
      for (const campaign of campaigns) {
        await this.analytics.generateInsights(campaign.id).catch((error) => {
          console.error(`Insight generation failed for ${campaign.id}:`, error);
        });
      }
    });

    // Services reach the queue through the context (see JobDispatcher).
    ctx.dispatcher = this;
  }

  async start(options: { schedulerEveryMs?: number; analyticsEveryMs?: number } = {}) {
    // GenerateScheduledContentJob - every minute (section 18.1).
    await this.driver.repeat('scheduler', 'scheduler-tick', options.schedulerEveryMs ?? 60_000);
    // FetchAnalyticsJob - every 6 hours (section 18.4).
    await this.driver.repeat('analytics', 'analytics-tick', options.analyticsEveryMs ?? 6 * 60 * 60 * 1000);
    await this.driver.start();
  }

  async enqueueVideoRender(contentId: string): Promise<void> {
    // No jobId: a re-render after an edit must not be de-duplicated away.
    await this.driver.enqueue('video', { contentId } satisfies VideoJobData);
  }

  async enqueuePublish(contentId: string): Promise<void> {
    await this.driver.enqueue('publish', { contentId } satisfies PublishJobData);
  }

  async enqueueGenerate(data: GenerateJobData): Promise<void> {
    await this.driver.enqueue('generate', data);
  }

  async queueStatus() {
    return { driver: this.driver.kind, counts: await this.driver.counts() };
  }

  /** One scheduler pass: due schedules to generate; due content to publish. */
  async tick(now: Date = new Date()) {
    const dueSchedules = await this.ctx.prisma.contentSchedule.findMany({
      where: {
        isActive: true,
        nextRunAt: { lte: now },
        campaign: {
          status: 'ACTIVE',
          persona: { status: 'ACTIVE' },
          // Campaigns stop generating past their end date (disposable missions).
          OR: [{ endDate: null }, { endDate: { gte: now } }],
          AND: [PRODUCT_ACTIVE],
        },
      },
      include: { campaign: { include: { product: true } } },
    });

    let generated = 0;
    const backlogByCampaign = new Map<string, number>();
    for (const schedule of dueSchedules) {
      // One broken row (bad cron/timezone) must never brick the whole tick:
      // deactivate it, log, and keep going.
      try {
        // Over budget is a quiet skip, not an error: the schedule resumes next month.
        const skip =
          (await this.shouldSkip(schedule, now, backlogByCampaign)) ||
          (await this.products.isOverBudget(schedule.campaign.product));
        const nextRunAt = computeNextRun(schedule, now);
        await this.ctx.prisma.contentSchedule.update({
          where: { id: schedule.id },
          data: { nextRunAt },
        });
        if (skip) continue;
        await this.driver.enqueue('generate', {
          campaignId: schedule.campaignId,
          platform: schedule.platform,
          contentType: schedule.contentType,
          scheduleId: schedule.id,
        } satisfies GenerateJobData);
        generated++;
      } catch (error) {
        await this.ctx.prisma.contentSchedule.update({
          where: { id: schedule.id },
          data: { isActive: false },
        });
        await this.ctx.prisma.jobLog.create({
          data: {
            jobName: 'GenerateScheduledContentJob',
            campaignId: schedule.campaignId,
            status: 'FAILED',
            error: `Schedule ${schedule.id} deactivated: ${error instanceof Error ? error.message : error}`,
          },
        });
      }
    }

    const dueContent = await this.ctx.prisma.generatedContent.findMany({
      where: {
        status: 'SCHEDULED',
        scheduledFor: { lte: now },
        // Pausing a product, campaign or persona pauses its scheduled publishes too.
        campaign: { status: 'ACTIVE', persona: { status: 'ACTIVE' }, ...PRODUCT_ACTIVE },
      },
      select: { id: true },
    });
    for (const content of dueContent) {
      await this.driver.enqueue(
        'publish',
        { contentId: content.id } satisfies PublishJobData,
        { jobId: `publish-${content.id}` }, // idempotent across ticks
      );
    }

    return { generated, published: dueContent.length };
  }

  private async shouldSkip(
    schedule: {
      id: string;
      campaignId: string;
      maxDailyCount: number | null;
      quietHoursStart: number | null;
      quietHoursEnd: number | null;
      timezone: string;
      platform: Platform;
      contentType: ContentType;
    },
    now: Date,
    backlogByCampaign: Map<string, number>,
  ): Promise<boolean> {
    // Quiet hours (section 10) - evaluated in the schedule's own timezone.
    if (schedule.quietHoursStart != null && schedule.quietHoursEnd != null) {
      const hour = hourInTimezone(now, schedule.timezone);
      const inQuiet =
        schedule.quietHoursStart <= schedule.quietHoursEnd
          ? hour >= schedule.quietHoursStart && hour < schedule.quietHoursEnd
          : hour >= schedule.quietHoursStart || hour < schedule.quietHoursEnd;
      if (inQuiet) return true;
    }
    // Max daily generation count (section 10).
    if (schedule.maxDailyCount != null) {
      const dayStart = new Date(now);
      dayStart.setUTCHours(0, 0, 0, 0);
      const todayCount = await this.ctx.prisma.generatedContent.count({
        where: {
          campaignId: schedule.campaignId,
          platform: schedule.platform,
          contentType: schedule.contentType,
          createdAt: { gte: dayStart },
        },
      });
      if (todayCount >= schedule.maxDailyCount) return true;
    }
    // Approval backlog limit (section 10) - counted once per campaign per tick.
    let backlog = backlogByCampaign.get(schedule.campaignId);
    if (backlog == null) {
      backlog = await this.ctx.prisma.generatedContent.count({
        where: { campaignId: schedule.campaignId, status: 'PENDING_APPROVAL' },
      });
      backlogByCampaign.set(schedule.campaignId, backlog);
    }
    return backlog >= APPROVAL_BACKLOG_LIMIT;
  }

  /** Drops every queued job (tests). */
  async reset() {
    await this.driver.reset();
  }

  async stop() {
    await this.driver.stop();
  }
}
