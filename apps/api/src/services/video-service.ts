// Copyright (c) 2026 Raahil Kulshreshtha

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { disclosureFor, isDuoFormat, parseDialogue } from '@hype/core';
import type { PersonaAsset, VideoAssetStatus } from '@hype/db';
import { contentTypeForKey } from '@hype/storage';
import { VideoPipelineError, type ProduceDialogue, type Storyboard } from '@hype/video';
import type { AppContext } from '../context.js';
import { conflict } from '../lib/errors.js';
import { notifyApprovalRequested } from './approval-notify.js';
import { withJobLog, type JobLogMeta } from './job-log.js';
import { ProductService } from './product-service.js';

/** Content statuses a video may still be (re)rendered in. */
const RENDERABLE_CONTENT: readonly string[] = ['DRAFT_GENERATED', 'PENDING_APPROVAL', 'NEEDS_EDIT'];
/** A render job has claimed the asset and is working on it. */
export const VIDEO_IN_PROGRESS: readonly VideoAssetStatus[] = ['VOICE', 'AVATAR', 'BROLL', 'RENDERING'];
/** Queued or rendering: approval must wait for the final video. */
export const VIDEO_PENDING: readonly VideoAssetStatus[] = ['PENDING', ...VIDEO_IN_PROGRESS];
/** A claim older than this is assumed to belong to a crashed worker. */
const STALE_CLAIM_MS = 20 * 60 * 1000;

export type RenderOutcome =
  | { status: 'COMPLETE'; durationSec: number; costUsd: number; warnings: string[] }
  | { status: 'SKIPPED'; reason: string }
  | { status: 'FAILED'; error: string };

/**
 * Turns a short-video draft (script + storyboard) into a finished vertical
 * video (product-plan sections 7.4, 9, 18.2): voice, optional avatar, b-roll,
 * burned-in captions and disclosure label, thumbnail, subtitles.
 */
export class VideoService {
  constructor(private readonly ctx: AppContext) {}

  async isAvailable(): Promise<boolean> {
    try {
      return await this.ctx.video.isAvailable();
    } catch {
      return false;
    }
  }

  /**
   * Queues a render and marks the asset PENDING so the draft cannot be
   * approved before its final video exists. Returns false (and changes
   * nothing) when no job system or no renderer is available: the draft then
   * stays a storyboard for manual production.
   */
  async queueRender(contentId: string): Promise<boolean> {
    if (!this.ctx.dispatcher || !(await this.isAvailable())) return false;
    await this.ctx.prisma.videoAsset.upsert({
      where: { generatedContentId: contentId },
      update: { status: 'PENDING', error: null },
      create: { generatedContentId: contentId, status: 'PENDING' },
    });
    await this.ctx.dispatcher.enqueueVideoRender(contentId);
    return true;
  }

  /** GenerateVideoJob. `force` re-renders even a COMPLETE asset. */
  async render(contentId: string, options: { force?: boolean } = {}): Promise<RenderOutcome> {
    const meta: JobLogMeta = { jobName: 'GenerateVideoJob', contentId, provider: 'video' };
    try {
      return await withJobLog(this.ctx, meta, () => this.renderInner(contentId, options, meta));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Only an asset this job still owns is marked FAILED: an edit may have
      // re-queued it (PENDING) while the render was running.
      await this.ctx.prisma.videoAsset.updateMany({
        where: { generatedContentId: contentId, status: { in: [...VIDEO_IN_PROGRESS] } },
        data: { status: 'FAILED', error: message.slice(0, 2000) },
      });
      const retryable = error instanceof VideoPipelineError && error.retryable;
      if (retryable) throw error; // the queue retries with backoff
      await this.ctx.notifier.notify({
        kind: 'JOB_FAILED',
        title: 'Video render failed',
        body: message.slice(0, 500),
        dashboardUrl: `${this.ctx.env.DASHBOARD_BASE_URL}/approvals/${contentId}`,
      });
      await notifyApprovalRequested(
        this.ctx,
        contentId,
        'Video render failed - only the storyboard is available. Retry the render or export manually.',
      ).catch(() => undefined);
      return { status: 'FAILED', error: message };
    }
  }

  private async renderInner(
    contentId: string,
    options: { force?: boolean },
    meta: JobLogMeta,
  ): Promise<RenderOutcome & { costUsd?: number }> {
    const content = await this.ctx.prisma.generatedContent.findUnique({
      where: { id: contentId },
      include: {
        persona: { include: { assets: true } },
        guestPersona: { include: { assets: true } },
        campaign: { include: { sources: true, product: true } },
        videoAsset: true,
      },
    });
    if (!content) return { status: 'SKIPPED', reason: 'Content no longer exists.' };
    meta.personaId = content.personaId;
    meta.campaignId = content.campaignId;
    if (content.contentType !== 'SHORT_VIDEO') {
      throw conflict(`Only SHORT_VIDEO content has a video to render (this is ${content.contentType}).`);
    }
    if (!RENDERABLE_CONTENT.includes(content.status)) {
      return { status: 'SKIPPED', reason: `Content is ${content.status}; nothing to render.` };
    }
    if (!content.script?.trim()) {
      throw new VideoPipelineError('Content has no script to render.', 'SETUP', false);
    }

    // Atomic claim so two workers never render the same asset. COMPLETE is
    // only re-claimed on request; a stale in-progress claim (crashed worker)
    // is taken over.
    const claimable: VideoAssetStatus[] = ['PENDING', 'STORYBOARD', 'FAILED'];
    if (options.force) claimable.push('COMPLETE');
    const claimed = await this.ctx.prisma.videoAsset.updateMany({
      where: {
        generatedContentId: contentId,
        OR: [
          { status: { in: claimable } },
          {
            status: { in: [...VIDEO_IN_PROGRESS] },
            updatedAt: { lt: new Date(Date.now() - STALE_CLAIM_MS) },
          },
        ],
      },
      data: { status: 'VOICE', error: null },
    });
    if (claimed.count === 0) {
      return {
        status: 'SKIPPED',
        reason: `Video is ${content.videoAsset?.status ?? 'missing'}; another render owns it or it is already complete.`,
      };
    }

    // Checked after the claim, so a refusal shows as FAILED with this reason.
    await new ProductService(this.ctx).assertWithinBudget(content.campaign.product);

    const workDir = await mkdtemp(join(tmpdir(), 'hype-video-'));
    try {
      const warnings: string[] = [];
      const assetDir = workDir;
      const personaAsset = (types: string[], assets: PersonaAsset[] = content.persona.assets) => {
        const matches = assets.filter((a) => types.includes(a.type));
        return matches.find((a) => a.isDefault) ?? matches[0];
      };

      const faceImagePath = await this.materialize(
        personaAsset(['FACE_REFERENCE', 'AVATAR_LOOK'])?.url, assetDir, 'face', warnings,
      );
      const backgroundImagePath = await this.materialize(
        personaAsset(['ROOM_BACKGROUND'])?.url, assetDir, 'background', warnings,
      );
      const musicPath = await this.materialize(personaAsset(['MUSIC'])?.url, assetDir, 'music', warnings);
      const logoPath = await this.materialize(personaAsset(['LOGO'])?.url, assetDir, 'logo', warnings);

      // B-roll candidates: campaign demo footage first (it shows the product),
      // then the persona's own b-roll library.
      const brollUrls = [
        ...content.campaign.sources
          .filter((s) => ['APP_VIDEO', 'APP_SCREENSHOT'].includes(s.type) && s.fileUrl)
          .map((s) => s.fileUrl!),
        ...content.persona.assets
          .filter((a) => ['SCREEN_RECORDING', 'BROLL'].includes(a.type))
          .map((a) => a.url),
      ];
      const brollPaths: string[] = [];
      const brollUrlByPath = new Map<string, string>();
      for (const [index, url] of brollUrls.entries()) {
        const path = await this.materialize(url, assetDir, `broll-${index}`, warnings);
        if (path) {
          brollPaths.push(path);
          brollUrlByPath.set(path, url);
        }
      }

      const { guestPersona } = content;
      let dialogue: ProduceDialogue | undefined;
      if (isDuoFormat(content.format)) {
        // Without the guest the labels would be read aloud, so stop instead.
        if (!guestPersona) {
          throw new VideoPipelineError('The second character of this video no longer exists. Regenerate it.', 'SETUP');
        }
        let lines: ProduceDialogue['lines'];
        try {
          lines = parseDialogue(content.script, [content.persona.name, guestPersona.name]);
        } catch (error) {
          throw new VideoPipelineError(error instanceof Error ? error.message : String(error), 'SETUP');
        }
        const guestImagePath = await this.materialize(
          personaAsset(['FACE_REFERENCE', 'AVATAR_LOOK'], guestPersona.assets)?.url, assetDir, 'guest-face', warnings,
        );
        dialogue = {
          speakers: [
            {
              name: content.persona.name,
              voiceId: content.persona.voiceId ?? undefined,
              imagePath: faceImagePath ?? undefined,
            },
            {
              name: guestPersona.name,
              voiceId: guestPersona.voiceId ?? undefined,
              imagePath: guestImagePath ?? undefined,
            },
          ],
          lines,
        };
      }

      const setStage = async (status: VideoAssetStatus) => {
        // Conditional: if an edit re-queued the asset meanwhile (PENDING), this
        // render is stale and must not write over it.
        await this.ctx.prisma.videoAsset.updateMany({
          where: { generatedContentId: contentId, status: { in: [...VIDEO_IN_PROGRESS] } },
          data: { status },
        });
      };

      const result = await this.ctx.video.produce({
        workDir,
        title: content.title,
        hook: content.hook,
        script: content.script,
        dialogue,
        caption: content.caption,
        disclosureText: disclosureFor(content.persona, guestPersona),
        storyboard: (content.videoAsset?.storyboardJson ?? undefined) as Storyboard | undefined,
        assets: {
          faceImagePath: faceImagePath ?? undefined,
          backgroundImagePath: backgroundImagePath ?? undefined,
          brollPaths,
          musicPath: musicPath ?? undefined,
          logoPath: logoPath ?? undefined,
        },
        voiceId: content.persona.voiceId ?? undefined,
        avatarId: content.persona.avatarId ?? undefined,
        onStage: (stage) => setStage(stage),
      });
      warnings.push(...result.warnings);

      const baseKey = `videos/${content.persona.slug}/${content.campaign.slug}/${content.id}`;
      const upload = async (path: string, name: string) => {
        const key = `${baseKey}/${name}${extname(path)}`;
        return (await this.ctx.storage.put(key, await readFile(path), contentTypeForKey(key))).url;
      };
      const finalVideoUrl = await upload(result.videoPath, 'final');
      const thumbnailUrl = await upload(result.thumbnailPath, 'thumbnail');
      const subtitlesUrl = await upload(result.subtitlesPath, 'subtitles');
      const voiceUrl = result.voicePath ? await upload(result.voicePath, 'voice') : null;
      const avatarVideoUrl = result.avatarVideoPath ? await upload(result.avatarVideoPath, 'avatar') : null;

      meta.provider = result.providers.renderer;
      meta.metadata = { costs: result.costs, providers: result.providers };

      const saved = await this.ctx.prisma.videoAsset.updateMany({
        where: { generatedContentId: contentId, status: { in: [...VIDEO_IN_PROGRESS] } },
        data: {
          status: 'COMPLETE',
          finalVideoUrl,
          thumbnailUrl,
          subtitlesUrl,
          voiceUrl,
          avatarVideoUrl,
          brollUrls: result.brollUsed.map((path) => brollUrlByPath.get(path) ?? path),
          provider: result.providers.renderer,
          durationSec: result.durationSec,
          costUsd: result.costs.totalUsd,
          metadata: JSON.parse(
            JSON.stringify({
              providers: result.providers,
              costs: result.costs,
              warnings,
              width: result.width,
              height: result.height,
            }),
          ),
          error: null,
        },
      });
      if (saved.count === 0) {
        return {
          status: 'SKIPPED',
          reason: 'Content changed while rendering; a fresh render is queued.',
          costUsd: result.costs.totalUsd,
        };
      }

      await notifyApprovalRequested(this.ctx, contentId, 'Final video is ready to preview.').catch(
        (error) => console.error('Approval notification failed:', error),
      );
      return {
        status: 'COMPLETE',
        durationSec: result.durationSec,
        costUsd: result.costs.totalUsd,
        warnings,
      };
    } finally {
      await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /**
   * Copies a stored asset to a local file for the renderer. Only URLs inside
   * our own storage are read; anything else (an external link an operator
   * pasted) is skipped with a warning instead of being fetched.
   */
  private async materialize(
    url: string | null | undefined,
    dir: string,
    name: string,
    warnings: string[],
  ): Promise<string | null> {
    if (!url) return null;
    const key = this.ctx.storage.keyFromUrl(url);
    if (!key || !(await this.ctx.storage.exists(key))) {
      warnings.push(`Asset not found in storage, skipped: ${url}`);
      return null;
    }
    const path = join(dir, `${name}${extname(key)}`);
    await writeFile(path, await this.ctx.storage.get(key));
    return path;
  }
}
