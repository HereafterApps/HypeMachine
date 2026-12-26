import { isDuoFormat, parseDialogue, type GuardrailResult } from '@hype/core';
import type { AppContext } from '../context.js';
import { GenerationService } from './generation-service.js';
import { PublishingService } from './publishing-service.js';
import { buildPolicyFromCampaign } from './guardrail-policy.js';
import { badRequest, conflict } from '../lib/errors.js';
import { VIDEO_PENDING, VideoService } from './video-service.js';

const QUICK_ACTION_INSTRUCTIONS: Record<string, string> = {
  REGENERATE: 'Produce a fresh take on the same brief.',
  MAKE_FUNNIER: 'Make it noticeably funnier while staying in persona.',
  MAKE_SHORTER: 'Make it significantly shorter and punchier.',
  MAKE_MORE_SUBTLE: 'Make any product mention more subtle (or drop it).',
  MAKE_MORE_DIRECT: 'Make the product mention more direct and confident.',
  CHANGE_HOOK: 'Keep the substance but write a completely different hook.',
  CHANGE_CTA: 'Keep the content but change the call to action.',
  CHANGE_PLATFORM:
    'Rework the content so it fits a different platform format; the operator will retarget it.',
  CHANGE_VISUAL_STYLE: 'Keep the script but propose a different visual treatment.',
};

/** Launch time a countdown draft was written for, so a rewrite counts to the same day. */
function readLaunchAt(metadata: unknown): Date | undefined {
  const value = (metadata as { launchAt?: unknown } | null)?.launchAt;
  return typeof value === 'string' ? new Date(value) : undefined;
}

/** How late a countdown post may still go out. */
const TEASER_GRACE_MS = 6 * 60 * 60 * 1000;

/** Approval workflow (product-plan section 7.5, section 11). Human approval is mandatory. */
export class ApprovalService {
  private readonly publishing: PublishingService;
  private readonly generation: GenerationService;
  private readonly video: VideoService;

  constructor(private readonly ctx: AppContext) {
    this.publishing = new PublishingService(ctx);
    this.generation = new GenerationService(ctx);
    this.video = new VideoService(ctx);
  }

  private async loadContent(contentId: string) {
    return this.ctx.prisma.generatedContent.findUniqueOrThrow({
      where: { id: contentId },
    });
  }

  async approve(contentId: string, userId?: string) {
    const content = await this.ctx.prisma.generatedContent.findUniqueOrThrow({
      where: { id: contentId },
      include: { campaign: { select: { campaignType: true } }, videoAsset: true },
    });
    if (content.status !== 'PENDING_APPROVAL') {
      throw new Error(`Content is ${content.status}; only PENDING_APPROVAL can be approved.`);
    }
    // The reviewer approves the final cut, not a script whose video is still
    // being produced (product-plan section 6.9).
    if (content.videoAsset && VIDEO_PENDING.includes(content.videoAsset.status)) {
      throw conflict(
        `Video is still rendering (${content.videoAsset.status}); approve once the final video is ready.`,
      );
    }
    const guardrails = content.guardrailResult as unknown as GuardrailResult | null;
    // Defensive: content that never went through guardrails is unapprovable.
    if (!guardrails) {
      throw new Error('Content has no guardrail result and cannot be approved - regenerate it.');
    }
    if (guardrails.blockers.length > 0) {
      throw new Error(
        `Content has guardrail blockers and cannot be approved: ${guardrails.blockers.join('; ')}`,
      );
    }
    // Belt-and-braces for build-spec section 2.6: the pipeline blocks this too, but
    // a cite-less debunk must never be approvable even if the stored result
    // predates a policy change. Replies on own posts are exempt.
    const isReply = ['REPLY', 'DM_REPLY', 'WHATSAPP_MESSAGE'].includes(content.contentType);
    if (
      content.campaign.campaignType === 'DEBUNK' &&
      !isReply &&
      !content.sourceCitations.some((c) => c.trim().length >= 8)
    ) {
      throw new Error(
        'DEBUNK content without a primary-source citation cannot be approved.',
      );
    }

    // "7 days to go" is wrong if it is approved late, so it must not go out now.
    if (
      content.format === 'TEASER' &&
      content.scheduledFor &&
      content.scheduledFor.getTime() < Date.now() - TEASER_GRACE_MS
    ) {
      throw conflict('This countdown post missed its day. Give it a new publish time or reject it.');
    }

    const scheduled = content.scheduledFor && content.scheduledFor.getTime() > Date.now();
    // Atomic status claim: two concurrent approvals cannot both pass.
    const claimed = await this.ctx.prisma.generatedContent.updateMany({
      where: { id: contentId, status: 'PENDING_APPROVAL' },
      data: { status: scheduled ? 'SCHEDULED' : 'APPROVED' },
    });
    if (claimed.count === 0) {
      throw new Error('Content is no longer PENDING_APPROVAL; only PENDING_APPROVAL can be approved.');
    }

    await this.ctx.prisma.approval.updateMany({
      where: { generatedContentId: contentId, status: 'PENDING' },
      data: {
        status: 'APPROVED',
        action: 'APPROVE',
        approvedByUserId: userId,
        approvedAt: new Date(),
      },
    });
    const updated = await this.loadContent(contentId);

    // section 11.2: no future schedule to publish immediately.
    if (!scheduled) {
      await this.publishing.publish(contentId);
      return this.loadContent(contentId);
    }
    return updated;
  }

  async reject(contentId: string, reason: string, userId?: string) {
    const content = await this.loadContent(contentId);
    if (!['PENDING_APPROVAL', 'NEEDS_EDIT'].includes(content.status)) {
      throw new Error(`Content is ${content.status}; cannot reject.`);
    }
    await this.ctx.prisma.approval.updateMany({
      where: { generatedContentId: contentId, status: 'PENDING' },
      data: {
        status: 'REJECTED',
        action: 'REJECT',
        approvedByUserId: userId,
        rejectionReason: reason,
        rejectedAt: new Date(),
      },
    });
    const updated = await this.ctx.prisma.generatedContent.update({
      where: { id: contentId },
      data: { status: 'REJECTED' },
    });
    // section 11.3: rejections become learning memory (unless the persona's
    // memory is switched off).
    const persona = await this.ctx.prisma.persona.findUniqueOrThrow({
      where: { id: content.personaId },
      select: { memoryEnabled: true },
    });
    if (content.hook && persona.memoryEnabled) {
      await this.ctx.prisma.personaMemory.create({
        data: {
          personaId: content.personaId,
          type: 'FAILED_HOOK',
          title: `Rejected: ${content.hook.slice(0, 60)}`,
          content: `Hook "${content.hook}" was rejected by reviewer. Reason: ${reason}`,
          importance: 0.6,
          source: 'approval-rejection',
        },
      });
    }
    return updated;
  }

  async edit(
    contentId: string,
    edits: {
      title?: string;
      hook?: string;
      script?: string;
      caption?: string;
      bodyText?: string;
      hashtags?: string[];
      cta?: string;
      sourceCitations?: string[];
      scheduledFor?: Date | null;
      editInstruction?: string;
    },
    userId?: string,
  ) {
    const content = await this.loadContent(contentId);
    if (!['PENDING_APPROVAL', 'NEEDS_EDIT', 'REJECTED'].includes(content.status)) {
      throw new Error(`Content is ${content.status}; cannot edit.`);
    }
    const { editInstruction, ...fields } = edits;
    await this.assertDialogue(content, fields.script ?? content.script);
    await this.ctx.prisma.approval.updateMany({
      where: { generatedContentId: contentId, status: 'PENDING' },
      data: { status: 'NEEDS_EDIT', action: 'EDIT', approvedByUserId: userId, editInstruction },
    });

    // Re-run guardrails against the edited text (section 11.4) so a bad edit can't
    // sneak past the checks that ran at generation time.
    const merged = { ...content, ...Object.fromEntries(
      Object.entries(fields).filter(([, v]) => v !== undefined),
    ) };
    const campaign = await this.ctx.prisma.campaign.findUniqueOrThrow({
      where: { id: content.campaignId },
      include: { guardrailConfig: true, product: true },
    });
    const guardrails = await this.ctx.pipeline.evaluate({
      policy: buildPolicyFromCampaign(campaign),
      platform: content.platform,
      title: merged.title,
      hook: merged.hook,
      script: merged.script,
      caption: merged.caption,
      bodyText: merged.bodyText,
      cta: merged.cta,
      hashtags: merged.hashtags ?? content.hashtags,
      sourceCitations: merged.sourceCitations ?? content.sourceCitations,
    });

    const updated = await this.ctx.prisma.generatedContent.update({
      where: { id: contentId },
      data: {
        ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)),
        riskScore: guardrails.riskScore,
        guardrailResult: JSON.parse(JSON.stringify(guardrails)),
        status: guardrails.passed ? 'PENDING_APPROVAL' : 'NEEDS_EDIT',
      },
    });
    // Fresh pending approval for the edited version.
    await this.ctx.prisma.approval.create({
      data: { generatedContentId: contentId, status: 'PENDING', requestedVia: 'edit' },
    });
    // The rendered video burns in the script and the thumbnail shows the
    // title: editing either makes the existing video stale.
    const videoStale =
      content.contentType === 'SHORT_VIDEO' &&
      ((fields.script !== undefined && fields.script !== content.script) ||
        (fields.title !== undefined && fields.title !== content.title));
    if (videoStale) await this.video.queueRender(contentId);
    return updated;
  }

  /** An edited two-character script must still say who speaks every line. */
  private async assertDialogue(
    content: { format: string | null; personaId: string; guestPersonaId: string | null },
    script: string | null,
  ): Promise<void> {
    if (!isDuoFormat(content.format) || !content.guestPersonaId) return;
    const [host, guest] = await Promise.all(
      [content.personaId, content.guestPersonaId].map((id) =>
        this.ctx.prisma.persona.findUniqueOrThrow({ where: { id }, select: { name: true } }),
      ),
    );
    try {
      parseDialogue(script ?? '', [host!.name, guest!.name]);
    } catch (error) {
      throw badRequest(error instanceof Error ? error.message : String(error));
    }
  }

  /** Sets or clears the publish time of a draft or an already-approved item. */
  async schedule(contentId: string, scheduledFor: Date | null) {
    const content = await this.loadContent(contentId);
    const editable = ['PENDING_APPROVAL', 'NEEDS_EDIT', 'APPROVED', 'SCHEDULED'];
    if (!editable.includes(content.status)) {
      throw conflict(`Content is ${content.status}; its schedule can no longer change.`);
    }
    const future = scheduledFor != null && scheduledFor.getTime() > Date.now();
    // Approved items flip between SCHEDULED (future time) and APPROVED
    // (publish now); drafts keep their review status.
    const status =
      content.status === 'APPROVED' || content.status === 'SCHEDULED'
        ? future
          ? 'SCHEDULED'
          : 'APPROVED'
        : content.status;
    const updated = await this.ctx.prisma.generatedContent.update({
      where: { id: contentId },
      data: { scheduledFor, status },
    });
    if (status === 'APPROVED') {
      await this.publishing.publish(contentId);
      return this.loadContent(contentId);
    }
    return updated;
  }

  /** Quick actions (section 11.5) - generates a fresh draft, then archives the old one. */
  async regenerate(contentId: string, action: string, instruction?: string, userId?: string) {
    const content = await this.loadContent(contentId);
    if (!['PENDING_APPROVAL', 'NEEDS_EDIT', 'REJECTED'].includes(content.status)) {
      throw new Error(`Content is ${content.status}; cannot regenerate published or archived items.`);
    }
    const extra =
      instruction ??
      QUICK_ACTION_INSTRUCTIONS[action] ??
      QUICK_ACTION_INSTRUCTIONS.REGENERATE!;

    // DEBUNK regeneration must keep the human-picked claim (section 7.1).
    const claimToDebunk = content.generationPrompt?.match(
      /The specific claim to debunk \(human-selected\): "([^"]+)"/,
    )?.[1];

    const previous = [content.title, content.hook, content.bodyText]
      .filter(Boolean)
      .join(' / ')
      .slice(0, 300);
    // Generate the replacement FIRST - if it fails, the reviewer's original
    // draft is untouched instead of silently destroyed.
    const result = await this.generation.generate({
      campaignId: content.campaignId,
      platform: content.platform,
      contentType: content.contentType,
      scheduledFor: content.scheduledFor ?? undefined,
      claimToDebunk,
      format: content.format ?? undefined,
      launchAt: readLaunchAt(content.generationMetadata),
      extraInstructions: `${extra}\nThe previous draft was: "${previous}". Produce a replacement, not a copy.`,
    });

    await this.ctx.prisma.approval.updateMany({
      where: { generatedContentId: contentId, status: 'PENDING' },
      data: {
        status: 'REJECTED',
        action,
        approvedByUserId: userId,
        editInstruction: extra,
        rejectedAt: new Date(),
      },
    });
    await this.ctx.prisma.generatedContent.update({
      where: { id: contentId },
      data: { status: 'ARCHIVED' },
    });
    return result;
  }
}
