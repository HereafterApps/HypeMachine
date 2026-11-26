// Copyright (c) 2026 Raahil Kulshreshtha

import type { GuardrailResult } from '@hype/core';
import type { AppContext } from '../context.js';

/**
 * Sends the "ready for review" notification for a content item. Text content
 * is announced at generation time; short videos are announced once their
 * render finishes (or fails), so the reviewer is only pinged when there is
 * something final to look at.
 */
export async function notifyApprovalRequested(
  ctx: AppContext,
  contentId: string,
  note?: string,
): Promise<void> {
  const content = await ctx.prisma.generatedContent.findUnique({
    where: { id: contentId },
    include: { persona: { select: { name: true } }, campaign: { select: { name: true } } },
  });
  if (!content) return;
  const guardrails = content.guardrailResult as unknown as GuardrailResult | null;
  const dashboardUrl = `${ctx.env.DASHBOARD_BASE_URL}/approvals/${content.id}`;
  const summary = content.hook ?? content.bodyText?.slice(0, 200) ?? 'Content ready for review.';
  await ctx.notifier.notify({
    kind: 'APPROVAL_REQUESTED',
    title: `New ${content.contentType} for ${content.persona.name} / ${content.campaign.name}`,
    body: note ? `${summary}\n${note}` : summary,
    dashboardUrl,
    approval: {
      contentId: content.id,
      personaName: content.persona.name,
      campaignName: content.campaign.name,
      contentType: content.contentType,
      platform: content.platform,
      hook: content.hook ?? '',
      riskLevel: guardrails?.riskLevel ?? 'LOW',
      scheduledFor: content.scheduledFor,
      dashboardUrl,
    },
  });
}
