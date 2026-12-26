import { contentDisclosure } from '@hype/core';
import { contentTypeForKey } from '@hype/storage';
import { PublishError, type MediaFile, type PublishInput } from '@hype/publishing';
import type { AppContext } from '../context.js';
import { AccountService } from './account-service.js';
import { withJobLog } from './job-log.js';

export interface PublishOptions {
  /** Skip the platform API and write a manual-export bundle instead. */
  forceManual?: boolean;
}

/** Publishes approved content via the provider registry (product-plan section 7.6). */
export class PublishingService {
  private readonly accounts: AccountService;

  constructor(private readonly ctx: AppContext) {
    this.accounts = new AccountService(ctx);
  }

  async publish(contentId: string, options: PublishOptions = {}) {
    return withJobLog(
      this.ctx,
      { jobName: 'PublishApprovedContentJob', contentId },
      async () => {
        const content = await this.ctx.prisma.generatedContent.findUniqueOrThrow({
          where: { id: contentId },
          include: { persona: true, guestPersona: true, campaign: true, videoAsset: true },
        });
        // Atomic claim: concurrent publish attempts (route vs scheduler, or
        // queue retries) cannot double-post. FAILED is claimable so a
        // transient provider error can be retried.
        const claimed = await this.ctx.prisma.generatedContent.updateMany({
          where: { id: contentId, status: { in: ['APPROVED', 'SCHEDULED', 'FAILED'] } },
          data: { status: 'PUBLISHING' },
        });
        if (claimed.count === 0) {
          throw new Error(
            `Content ${contentId} is ${content.status}; only APPROVED/SCHEDULED content can publish.`,
          );
        }

        const account = await this.accounts.findForPublishing(content.campaign, content.platform);
        // A refresh failure marks the account EXPIRED and yields null, which
        // routes this publish to manual export instead of failing it.
        const accessToken =
          account && !options.forceManual ? await this.accounts.getAccessToken(account) : null;

        const input: PublishInput = {
          contentId: content.id,
          personaSlug: content.persona.slug,
          campaignSlug: content.campaign.slug,
          contentType: content.contentType,
          title: content.title,
          hook: content.hook,
          script: content.script,
          caption: content.caption,
          bodyText: content.bodyText,
          hashtags: content.hashtags,
          cta: content.cta,
          videoUrl: content.videoAsset?.finalVideoUrl ?? null,
          thumbnailUrl: content.videoAsset?.thumbnailUrl ?? null,
          video: await this.loadMedia(content.videoAsset?.finalVideoUrl, 'video'),
          thumbnail: await this.loadMedia(content.videoAsset?.thumbnailUrl, 'thumbnail'),
          subtitles: await this.loadMedia(content.videoAsset?.subtitlesUrl, 'subtitles'),
          disclosureText: contentDisclosure(content),
          accountHandle: account?.handle ?? null,
          accountExternalId: account?.externalId ?? null,
          accessToken,
          platformOptions: { privacyStatus: this.ctx.env.YOUTUBE_PRIVACY_STATUS },
        };

        const provider = options.forceManual
          ? this.ctx.publishing.manualExport
          : this.ctx.publishing.resolve(content.platform, input);

        let result;
        try {
          result = await provider.publish(input);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          // Provider failure: the post is NOT live - FAILED is accurate and
          // retryable (via the claim above).
          await this.ctx.prisma.generatedContent.update({
            where: { id: content.id },
            data: { status: 'FAILED', lastError: message.slice(0, 2000) },
          });
          if (account && error instanceof PublishError && error.authExpired) {
            await this.accounts.markExpired(
              account.id,
              `${content.platform} rejected the access token. Reconnect the account.`,
            );
          }
          await this.ctx.notifier.notify({
            kind: 'PUBLISH_FAILED',
            title: `Publish failed: ${content.persona.name} / ${content.campaign.name}`,
            body: message,
            dashboardUrl: `${this.ctx.env.DASHBOARD_BASE_URL}/content?status=FAILED`,
          });
          throw error;
        }

        // Past this point the post IS live: never mark FAILED. If a DB write
        // below fails, the row stays PUBLISHING for reconciliation instead of
        // inviting a duplicate publish.
        const published = await this.ctx.prisma.publishedPost.upsert({
          where: { generatedContentId: content.id },
          update: {},
          create: {
            generatedContentId: content.id,
            platform: provider.platform,
            accountId: provider.platform === 'MANUAL_EXPORT' ? null : account?.id,
            platformPostId: result.platformPostId,
            platformUrl: result.platformUrl,
            rawResponse: JSON.parse(JSON.stringify(result.rawResponse ?? null)),
          },
        });
        await this.ctx.prisma.generatedContent.update({
          where: { id: content.id },
          data: { status: 'PUBLISHED', lastError: null },
        });
        await this.ctx.notifier.notify({
          kind: 'PUBLISH_SUCCEEDED',
          title: `Published: ${content.persona.name} / ${content.campaign.name}`,
          body:
            provider.platform === 'MANUAL_EXPORT'
              ? `Export bundle ready for manual upload: ${result.platformUrl ?? result.platformPostId}`
              : `Live at ${result.platformUrl ?? result.platformPostId}`,
        });
        return { published, provider: provider.platform };
      },
    );
  }

  /** Reads a stored media file. Only URLs inside our own storage are read. */
  private async loadMedia(
    url: string | null | undefined,
    name: string,
  ): Promise<MediaFile | null> {
    if (!url) return null;
    const key = this.ctx.storage.keyFromUrl(url);
    if (!key || !(await this.ctx.storage.exists(key))) return null;
    const extension = key.includes('.') ? key.slice(key.lastIndexOf('.')) : '';
    return {
      data: await this.ctx.storage.get(key),
      contentType: contentTypeForKey(key),
      filename: `${name}${extension}`,
    };
  }
}
