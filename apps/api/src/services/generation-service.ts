import type { GuardrailResult } from '@hype/core';
import type { Campaign, ContentType, GeneratedContent, Platform } from '@hype/db';
import type { AppContext } from '../context.js';
import type { PipelineUsage } from '../lib/pipeline-client.js';
import { conflict } from '../lib/errors.js';
import { MemoryService } from './memory-service.js';
import { withJobLog, type JobLogMeta } from './job-log.js';
import { notifyApprovalRequested } from './approval-notify.js';
import { VideoService } from './video-service.js';
import { buildPolicyFromCampaign, contentPlugType } from './guardrail-policy.js';

export interface GenerateRequest {
  campaignId: string;
  platform: Platform;
  contentType: ContentType;
  extraInstructions?: string;
  scheduledFor?: Date;
  /** For replies: the audience comment/DM being answered (own posts only). */
  replyingTo?: string;
  /**
   * DEBUNK campaigns: the specific claim to debunk, chosen by a human.
   * Required for every DEBUNK generation - topic selection is human-per-item
   * until build-spec section 7.1 is resolved.
   */
  claimToDebunk?: string;
}

const PLUG_TARGETS: Record<string, number | null> = {
  EVERY_POST: 100,
  MOST_POSTS: 80,
  HALF_POSTS: 50,
  WHEN_NATURAL: null, // model decides
  OCCASIONAL: 30,
  RARE: 10,
};

/**
 * Orchestrates content generation: loads context from the DB, delegates
 * generation + guardrail checks to the Python pipeline service, persists the
 * result, and opens the approval.
 */
export class GenerationService {
  private readonly memory: MemoryService;
  private readonly video: VideoService;

  constructor(private readonly ctx: AppContext) {
    this.memory = new MemoryService(ctx);
    this.video = new VideoService(ctx);
  }

  async generate(request: GenerateRequest): Promise<{
    content: GeneratedContent;
    guardrails: GuardrailResult;
  }> {
    const meta: JobLogMeta = {
      jobName: 'GenerateContentJob',
      campaignId: request.campaignId,
      provider: 'pipeline',
      // Enough to re-run the job from the jobs page.
      metadata: { platform: request.platform, contentType: request.contentType },
    };
    return withJobLog(this.ctx, meta, async () => {
      const result = await this.generateInner(request);
      meta.contentId = result.content.id;
      meta.personaId = result.content.personaId;
      meta.metadata = { ...meta.metadata, costs: { llmUsd: result.usage.costUsd } };
      return { ...result, costUsd: result.usage.costUsd };
    });
  }

  private async generateInner(request: GenerateRequest): Promise<{
    content: GeneratedContent;
    guardrails: GuardrailResult;
    usage: PipelineUsage;
  }> {
    if (request.contentType === 'IMAGE_CAROUSEL') {
      throw conflict('IMAGE_CAROUSEL generation is not available: no image provider is configured.');
    }
    const campaign = await this.ctx.prisma.campaign.findUniqueOrThrow({
      where: { id: request.campaignId },
      include: { persona: true, guardrailConfig: true, sources: true },
    });
    if (campaign.status !== 'ACTIVE') {
      throw new Error(`Campaign ${campaign.slug} is ${campaign.status}, not ACTIVE.`);
    }
    if (campaign.persona.status !== 'ACTIVE') {
      throw new Error(`Persona ${campaign.persona.slug} is ${campaign.persona.status}, not ACTIVE.`);
    }
    if (campaign.campaignType === 'DEBUNK' && !request.claimToDebunk) {
      throw new Error(
        'DEBUNK generation requires claimToDebunk: a human picks every debunk topic (build-spec section 7.1 open decision - conservative default).',
      );
    }
    await this.assertNoCrossPersonaCoordination(campaign);

    const recent = await this.ctx.prisma.generatedContent.findMany({
      where: {
        campaignId: campaign.id,
        contentType: request.contentType,
        // Rejected/archived churn must not skew plug pacing or dedupe context.
        status: { notIn: ['REJECTED', 'ARCHIVED', 'FAILED'] },
      },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
    const includePlug = this.decidePlug(campaign, recent);

    const learnings = await this.ctx.prisma.learningInsight.findMany({
      where: { campaignId: campaign.id },
      orderBy: { createdAt: 'desc' },
      take: 5,
    });
    // A persona with memory switched off generates from its profile alone.
    const memories = campaign.persona.memoryEnabled
      ? await this.memory.search(
          campaign.personaId,
          `${campaign.productName ?? ''} ${campaign.objective}`,
        )
      : [];

    const extras = [
      request.extraInstructions,
      request.claimToDebunk
        ? `The specific claim to debunk (human-selected): "${request.claimToDebunk}"`
        : undefined,
      request.replyingTo
        ? `You are replying, as the persona, to this comment on the persona's OWN post:\n"${request.replyingTo}"`
        : undefined,
    ]
      .filter(Boolean)
      .join('\n');

    const generated = await this.ctx.pipeline.generate({
      outputKind: request.contentType,
      platform: request.platform,
      contentType: request.contentType,
      persona: {
        name: campaign.persona.name,
        backstory: campaign.persona.backstory,
        worldview: campaign.persona.worldview,
        speakingStyle: campaign.persona.speakingStyle,
        tone: campaign.persona.tone,
        humorStyle: campaign.persona.humorStyle,
        disclosureText: campaign.persona.disclosureText,
        memoryHighlights: memories.map((m) => ({ type: m.type, content: m.content })),
      },
      campaign: {
        name: campaign.name,
        campaignType: campaign.campaignType,
        subject: campaign.subject,
        objective: campaign.objective,
        productName: campaign.productName,
        productDescription: campaign.productDescription,
        productUrl: campaign.productUrl,
        targetAudience: campaign.targetAudience,
        directnessLevel: campaign.directnessLevel,
        plugFrequency: campaign.plugFrequency,
        plugPercentage: campaign.plugPercentage,
        mainMessage: campaign.mainMessage,
        productLine: campaign.productLine,
        sources: campaign.sources.map((s) => ({
          type: s.type,
          title: s.title,
          content: s.content ?? s.url ?? '',
        })),
        learnings: learnings.map((l) => l.insight),
      },
      policy: buildPolicyFromCampaign(campaign),
      includePlug: includePlug ?? null,
      extraInstructions: extras || null,
      recentSummaries: recent.map(
        (c) => c.hook ?? c.title ?? c.bodyText?.slice(0, 120) ?? '',
      ),
      recentTexts: recent.map((c) =>
        [c.title, c.hook, c.script, c.bodyText].filter(Boolean).join('\n'),
      ),
    });

    const { fields, plugType, guardrails, usage } = generated;
    const content = await this.ctx.prisma.generatedContent.create({
      data: {
        personaId: campaign.personaId,
        campaignId: campaign.id,
        platform: request.platform,
        contentType: request.contentType,
        status: guardrails.passed ? 'PENDING_APPROVAL' : 'NEEDS_EDIT',
        title: fields.title,
        hook: fields.hook,
        script: fields.script,
        caption: fields.caption,
        bodyText: fields.bodyText,
        hashtags: fields.hashtags,
        cta: fields.cta,
        sourceCitations: generated.sourceCitations,
        generationPrompt: generated.generationPrompt,
        generationMetadata: { ...generated.metadata, plugType, usage: { ...usage } },
        riskScore: guardrails.riskScore,
        guardrailResult: JSON.parse(JSON.stringify(guardrails)),
        scheduledFor: request.scheduledFor,
      },
    });

    await this.ctx.prisma.approval.create({
      data: { generatedContentId: content.id, status: 'PENDING', requestedVia: 'system' },
    });

    let renderQueued = false;
    if (request.contentType === 'SHORT_VIDEO') {
      // The storyboard is captured now; the video job (voice, avatar, b-roll,
      // render) turns it into the final MP4 the reviewer approves.
      await this.ctx.prisma.videoAsset.create({
        data: {
          generatedContentId: content.id,
          status: 'STORYBOARD',
          provider: 'manual',
          storyboardJson: generated.metadata as object,
        },
      });
      renderQueued = await this.video.queueRender(content.id);
    }

    // A queued video announces itself when the render finishes, so the
    // reviewer is pinged once, with the final cut.
    if (!renderQueued) await notifyApprovalRequested(this.ctx, content.id);

    return { content, guardrails, usage };
  }

  /**
   * Sockpuppet-coordination guardrail (build-spec section 2.4): block generation
   * when a DIFFERENT persona is simultaneously running an active campaign on
   * the same subject - many personas pushing one message simulates organic
   * consensus, which disclosure per-account does not cure.
   */
  private async assertNoCrossPersonaCoordination(campaign: Campaign) {
    const subject = (campaign.subject ?? campaign.productName ?? '').trim().toLowerCase();
    if (!subject) return;
    const overlapping = await this.ctx.prisma.campaign.findMany({
      where: {
        id: { not: campaign.id },
        personaId: { not: campaign.personaId },
        status: 'ACTIVE',
      },
      select: { subject: true, productName: true, persona: { select: { name: true } } },
    });
    const conflicts = overlapping.filter(
      (c) => ((c.subject ?? c.productName ?? '').trim().toLowerCase() || null) === subject,
    );
    if (conflicts.length > 0) {
      throw new Error(
        `Coordination guardrail (section 2.4): persona(s) ${conflicts
          .map((c) => `"${c.persona.name}"`)
          .join(', ')} already run an ACTIVE campaign on subject "${subject}". ` +
          `Multiple personas must not push the same message simultaneously - pause one campaign first.`,
      );
    }
  }

  /** Deterministic plug pacing toward the campaign's target ratio. */
  private decidePlug(campaign: Campaign, recent: GeneratedContent[]): boolean | undefined {
    const target =
      campaign.plugFrequency === 'CUSTOM_PERCENTAGE'
        ? (campaign.plugPercentage ?? 50)
        : PLUG_TARGETS[campaign.plugFrequency];
    if (target == null) return undefined; // WHEN_NATURAL - model decides
    if (recent.length === 0) return true;
    const plugged = recent.filter((c) => contentPlugType(c) !== 'NONE').length;
    return (plugged / recent.length) * 100 < target;
  }
}
