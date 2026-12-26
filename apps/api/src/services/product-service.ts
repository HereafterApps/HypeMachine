// Copyright (c) 2026 Raahil Kulshreshtha

import type { Campaign, Product } from '@hype/db';
import type { AppContext } from '../context.js';
import { conflict } from '../lib/errors.js';

type CampaignWithProduct = Campaign & { product: Product | null };

/** A campaign's own product fields win; anything left empty comes from its product. */
export function inheritedFields(campaign: CampaignWithProduct) {
  const product = campaign.product;
  return {
    productName: campaign.productName || product?.name || null,
    productDescription: campaign.productDescription || product?.description || null,
    productUrl: campaign.productUrl || product?.url || null,
    targetAudience: campaign.targetAudience || product?.targetAudience || null,
    mainMessage: campaign.mainMessage || product?.mainMessage || null,
    brandVoice: product?.brandVoice || null,
  };
}

/** Key of the cross-persona coordination check (build-spec section 2.4). */
export function subjectKey(campaign: {
  subject?: string | null;
  productName?: string | null;
  product?: { name: string } | null;
}): string {
  return (campaign.subject || campaign.productName || campaign.product?.name || '').trim().toLowerCase();
}

/** Budgets run per calendar month in UTC, like the rest of the cost report. */
export function monthStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export class ProductService {
  constructor(private readonly ctx: AppContext) {}

  /** Approximate spend this month (LLM, voice, avatar) for the given products. */
  async spendThisMonth(productIds: string[]): Promise<Map<string, number>> {
    const spend = new Map(productIds.map((id) => [id, 0]));
    const campaigns = await this.ctx.prisma.campaign.findMany({
      where: { productId: { in: productIds } },
      select: { id: true, productId: true },
    });
    const costs = await this.ctx.prisma.jobLog.groupBy({
      by: ['campaignId'],
      where: { campaignId: { in: campaigns.map((c) => c.id) }, createdAt: { gte: monthStart() } },
      _sum: { costUsd: true },
    });
    const costByCampaign = new Map(costs.map((row) => [row.campaignId, row._sum.costUsd ?? 0]));
    for (const campaign of campaigns) {
      const id = campaign.productId!;
      spend.set(id, (spend.get(id) ?? 0) + (costByCampaign.get(campaign.id) ?? 0));
    }
    return spend;
  }

  async isOverBudget(product: Product | null): Promise<boolean> {
    if (product?.monthlyBudgetUsd == null) return false;
    const spent = (await this.spendThisMonth([product.id])).get(product.id) ?? 0;
    return spent >= product.monthlyBudgetUsd;
  }

  /**
   * Stops paid work once the month's budget is used up. The item that crosses
   * the line still finishes, because its cost is only known afterwards.
   */
  async assertWithinBudget(product: Product | null): Promise<void> {
    if (await this.isOverBudget(product)) {
      throw conflict(
        `${product!.name} has used its monthly budget of $${product!.monthlyBudgetUsd!.toFixed(2)}. Raise the budget on the product page, or wait for next month.`,
      );
    }
  }
}
