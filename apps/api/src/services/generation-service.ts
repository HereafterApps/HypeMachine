import { isDuoFormat, isMissionCampaignType, parseDialogue, type GuardrailResult } from '@hype/core';
import type { Campaign, ContentFormat, ContentType, GeneratedContent, Persona, Platform, Product } from '@hype/db';
import type { AppContext } from '../context.js';
import type { PipelineUsage } from '../lib/pipeline-client.js';
import { conflict } from '../lib/errors.js';
import { MemoryService } from './memory-service.js';
import { withJobLog, type JobLogMeta } from './job-log.js';
import { notifyApprovalRequested } from './approval-notify.js';
import { ProductService, inheritedFields, subjectKey } from './product-service.js';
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
  /** Kind of show; when missing, the campaign's formats take turns. */
  format?: ContentFormat;
  /** Launch time a TEASER counts down to. */
  launchAt?: Date;
}

/** Replies answer one person, so they are never an episode, teaser or story. */
const REPLY_TYPES: ContentType[] = ['REPLY', 'DM_REPLY', 'WHATSAPP_MESSAGE'];
const DAY_MS = 86_400_000;

const PLUG_TARGETS: Record<string, number | null> = {
  EVERY_POST: 100,
  MOST_POSTS: 80,
  HALF_POSTS: 50,
  WHEN_NATURAL: null, // model decides
  OCCASIONAL: 30,
  RARE: 10,
};

function personaContext(persona: Persona, memories: { type: string; content: string }[] = []) {
  return {
    name: persona.name,
    backstory: persona.backstory,
    worldview: persona.worldview,
    speakingStyle: persona.speakingStyle,
    tone: persona.tone,
    humorStyle: persona.humorStyle,
    disclosureText: persona.disclosureText,
    memoryHighlights: memories.map((m) => ({ type: m.type, content: m.content })),
  };
}

/** A script nobody can voice goes back for an edit instead of failing later in the render. */
function withDialogueCheck(
  guardrails: GuardrailResult,
  script: string,
  names: [string, string],
): GuardrailResult {
  try {
    parseDialogue(script, names);
    return guardrails;
  } catch (error) {
    const problem = error instanceof Error ? error.message : String(error);
    return { ...guardrails, passed: false, requiredEdits: [...guardrails.requiredEdits, problem] };
  }
}

/**
 * Orchestrates content generation: loads context from the DB, delegates
 * generation + guardrail checks to the Python pipeline service, persists the
 * result, and opens the approval.
 */
export class GenerationService {
  private readonly memory: MemoryService;
  private readonly video: VideoService;
  private readonly products: ProductService;

  constructor(private readonly ctx: AppContext) {
    this.memory = new MemoryService(ctx);
    this.video = new VideoService(ctx);
    this.products = new ProductService(ctx);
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
      metadata: {
        platform: request.platform,
        contentType: request.contentType,
        format: request.format,
        scheduledFor: request.scheduledFor,
        launchAt: request.launchAt,
      },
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
      include: { persona: true, guestPersona: true, product: true, guardrailConfig: true, sources: true },
    });
    if (campaign.status !== 'ACTIVE') {
      throw new Error(`Campaign ${campaign.slug} is ${campaign.status}, not ACTIVE.`);
    }
    if (campaign.persona.status !== 'ACTIVE') {
      throw new Error(`Persona ${campaign.persona.slug} is ${campaign.persona.status}, not ACTIVE.`);
    }
    if (campaign.product && campaign.product.status !== 'ACTIVE') {
      throw new Error(`Product ${campaign.product.name} is ${campaign.product.status}, not ACTIVE.`);
    }
    await this.products.assertWithinBudget(campaign.product);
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

    const inherited = inheritedFields(campaign);
    const format = REPLY_TYPES.includes(request.contentType)
      ? null
      : (request.format ?? (await this.nextFormat(campaign, request.contentType)));
    const guest = isDuoFormat(format) ? this.requireGuest(campaign, request.contentType) : null;

    const learnings = await this.ctx.prisma.learningInsight.findMany({
      where: { campaignId: campaign.id },
      orderBy: { createdAt: 'desc' },
      take: 5,
    });
    // A persona with memory switched off generates from its profile alone.
    const memories = campaign.persona.memoryEnabled
      ? await this.memory.search(
          campaign.personaId,
          `${inherited.productName ?? ''} ${campaign.objective}`,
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
      persona: personaContext(campaign.persona, memories),
      guest: guest ? personaContext(guest) : null,
      campaign: {
        name: campaign.name,
        campaignType: campaign.campaignType,
        subject: campaign.subject,
        objective: campaign.objective,
        ...inherited,
        directnessLevel: campaign.directnessLevel,
        plugFrequency: campaign.plugFrequency,
        plugPercentage: campaign.plugPercentage,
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
      contentFormat: format,
      formatNotes: format ? await this.formatNotes(campaign.id, format, request) : null,
      recentSummaries: recent.map(
        (c) => c.hook ?? c.title ?? c.bodyText?.slice(0, 120) ?? '',
      ),
      recentTexts: recent.map((c) =>
        [c.title, c.hook, c.script, c.bodyText].filter(Boolean).join('\n'),
      ),
    });

    const { fields, plugType, usage } = generated;
    const guardrails = guest
      ? withDialogueCheck(generated.guardrails, fields.script ?? '', [campaign.persona.name, guest.name])
      : generated.guardrails;
    const content = await this.ctx.prisma.generatedContent.create({
      data: {
        personaId: campaign.personaId,
        campaignId: campaign.id,
        platform: request.platform,
        contentType: request.contentType,
        format,
        guestPersonaId: guest?.id ?? null,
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
        generationMetadata: {
          ...generated.metadata,
          plugType,
          usage: { ...usage },
          ...(request.launchAt ? { launchAt: request.launchAt.toISOString() } : {}),
        },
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
  private async assertNoCrossPersonaCoordination(campaign: Campaign & { product: Product | null }) {
    const subject = subjectKey(campaign);
    if (!subject) return;
    const overlapping = await this.ctx.prisma.campaign.findMany({
      where: {
        id: { not: campaign.id },
        personaId: { not: campaign.personaId },
        status: 'ACTIVE',
      },
      select: {
        subject: true,
        productName: true,
        product: { select: { name: true } },
        persona: { select: { name: true } },
      },
    });
    const conflicts = overlapping.filter((c) => subjectKey(c) === subject);
    if (conflicts.length > 0) {
      throw new Error(
        `Coordination guardrail (section 2.4): persona(s) ${conflicts
          .map((c) => `"${c.persona.name}"`)
          .join(', ')} already run an ACTIVE campaign on subject "${subject}". ` +
          `Multiple personas must not push the same message simultaneously - pause one campaign first.`,
      );
    }
  }

  /**
   * The second character for a DEBATE or SKIT. The coordination check above
   * still covers them: a guest with a campaign of their own on this subject
   * would be two accounts pushing one message, and is refused.
   */
  private requireGuest(campaign: Campaign & { guestPersona: Persona | null }, contentType: ContentType): Persona {
    if (contentType !== 'SHORT_VIDEO') {
      throw conflict('Debates and skits need two characters, so they can only be short videos.');
    }
    if (isMissionCampaignType(campaign.campaignType)) {
      throw conflict(`${campaign.campaignType} campaigns cannot use debates or skits.`);
    }
    const guest = campaign.guestPersona;
    if (!guest) throw conflict('Debates and skits need a second character. Choose one in the campaign settings.');
    if (guest.status !== 'ACTIVE') throw conflict(`Persona ${guest.name} is ${guest.status}, not ACTIVE.`);
    return guest;
  }

  /** The campaign format that has waited longest, so a schedule cycles through all of them. */
  private async nextFormat(campaign: Campaign, contentType: ContentType): Promise<ContentFormat | null> {
    // Two characters can only share a video, so text posts take turns between the rest.
    const formats = campaign.formats.filter((f) => contentType === 'SHORT_VIDEO' || !isDuoFormat(f));
    if (formats.length === 0) return null;
    const used = await this.ctx.prisma.generatedContent.groupBy({
      by: ['format'],
      where: { campaignId: campaign.id, format: { in: formats } },
      _max: { createdAt: true },
    });
    const lastUsed = new Map(used.map((row) => [row.format, row._max.createdAt?.getTime() ?? 0]));
    return formats.sort((a, b) => (lastUsed.get(a) ?? 0) - (lastUsed.get(b) ?? 0))[0]!;
  }

  /** Facts only the database knows: the episode number, the days left to launch. */
  private async formatNotes(
    campaignId: string,
    format: ContentFormat,
    request: GenerateRequest,
  ): Promise<string | null> {
    if (format === 'CHARACTER_SHOW') {
      const made = await this.ctx.prisma.generatedContent.count({
        where: { campaignId, format, status: { notIn: ['REJECTED', 'ARCHIVED', 'FAILED'] } },
      });
      return `This is episode ${made + 1}.`;
    }
    if (request.launchAt) {
      const goesOut = request.scheduledFor ?? new Date();
      const days = Math.round((request.launchAt.getTime() - goesOut.getTime()) / DAY_MS);
      return days > 0
        ? `When this goes out there are exactly ${days} day(s) left until launch.`
        : 'This goes out on launch day.';
    }
    return null;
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
