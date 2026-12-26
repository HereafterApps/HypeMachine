// Copyright (c) 2026 Raahil Kulshreshtha

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { slugify } from '@hype/core';
import type { AppContext } from '../context.js';
import { badRequest } from '../lib/errors.js';
import { AccountService } from '../services/account-service.js';
import { ProductService } from '../services/product-service.js';

/** Null or an empty string clears an optional text field. */
const clearable = z
  .string()
  .nullable()
  .optional()
  .transform((value) => (value === undefined ? undefined : value?.trim() || null));
const webUrl = clearable.refine((value) => !value || /^https?:\/\/\S+$/i.test(value), {
  message: 'Must be a web address starting with http:// or https://',
});
const lines = z.array(z.string().trim().min(1));

const ProductBody = z.object({
  name: z.string().trim().min(1),
  description: z.string().optional(),
  url: webUrl,
  targetAudience: clearable,
  mainMessage: clearable,
  brandVoice: clearable,
  facts: lines.optional(),
  bannedClaims: lines.optional(),
  bannedTopics: lines.optional(),
  monthlyBudgetUsd: z.number().positive().nullable().optional(),
  waitlistEnabled: z.boolean().optional(),
  waitlistHeadline: clearable,
});

/** Quoted CSV cell. A leading = + - @ would run as a formula in Excel. */
function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function productRoutes(ctx: AppContext) {
  return async function routes(app: FastifyInstance) {
    const products = new ProductService(ctx);
    const accounts = new AccountService(ctx);
    const waitlistUrl = (slug: string) => `${ctx.env.API_PUBLIC_URL.replace(/\/+$/, '')}/w/${slug}`;

    app.get('/products', async () => {
      const rows = await ctx.prisma.product.findMany({
        include: {
          _count: { select: { accounts: true, signups: true } },
          campaigns: { select: { id: true, status: true } },
        },
        orderBy: { createdAt: 'asc' },
      });
      const spend = await products.spendThisMonth(rows.map((row) => row.id));
      const waiting = await ctx.prisma.generatedContent.groupBy({
        by: ['campaignId'],
        where: { status: { in: ['PENDING_APPROVAL', 'NEEDS_EDIT'] } },
        _count: { _all: true },
      });
      const waitingBy = new Map(waiting.map((row) => [row.campaignId, row._count._all]));
      return rows.map(({ campaigns, _count, ...row }) => ({
        ...row,
        waitlistUrl: waitlistUrl(row.slug),
        spentThisMonthUsd: spend.get(row.id) ?? 0,
        campaignCount: campaigns.length,
        activeCampaignCount: campaigns.filter((c) => c.status === 'ACTIVE').length,
        pendingApprovals: campaigns.reduce((sum, c) => sum + (waitingBy.get(c.id) ?? 0), 0),
        accountCount: _count.accounts,
        signupCount: _count.signups,
      }));
    });

    app.post('/products', async (request, reply) => {
      const body = ProductBody.parse(request.body);
      const slug = slugify(body.name);
      if (!slug) throw badRequest('The product name needs at least one letter (a to z) or number.');
      return reply.code(201).send(await ctx.prisma.product.create({ data: { ...body, slug } }));
    });

    app.get('/products/:id', async (request) => {
      const { id } = request.params as { id: string };
      const { _count, ...product } = await ctx.prisma.product.findUniqueOrThrow({
        where: { id },
        include: {
          _count: { select: { signups: true } },
          campaigns: {
            include: {
              persona: { select: { name: true, slug: true } },
              schedules: true,
              _count: { select: { generatedContent: true } },
              generatedContent: {
                where: { status: { in: ['PENDING_APPROVAL', 'NEEDS_EDIT'] } },
                select: { id: true },
              },
            },
            orderBy: { createdAt: 'asc' },
          },
        },
      });
      return {
        ...product,
        waitlistUrl: waitlistUrl(product.slug),
        signupCount: _count.signups,
        spentThisMonthUsd: (await products.spendThisMonth([id])).get(id) ?? 0,
        accounts: await accounts.listAll({ productId: id }),
      };
    });

    // The slug never changes: it is the public waitlist address.
    app.patch('/products/:id', async (request) => {
      const { id } = request.params as { id: string };
      const body = ProductBody.partial()
        .extend({ status: z.enum(['ACTIVE', 'PAUSED', 'ARCHIVED']).optional() })
        .parse(request.body);
      return ctx.prisma.product.update({ where: { id }, data: body });
    });

    app.delete('/products/:id', async (request) => {
      const { id } = request.params as { id: string };
      return ctx.prisma.product.update({ where: { id }, data: { status: 'ARCHIVED' } });
    });

    // --- waitlist sign-ups ---
    app.get('/products/:id/signups', async (request) => {
      const { id } = request.params as { id: string };
      return ctx.prisma.waitlistSignup.findMany({
        where: { productId: id },
        orderBy: { createdAt: 'desc' },
        take: 500,
      });
    });

    app.get('/products/:id/signups.csv', async (request, reply) => {
      const { id } = request.params as { id: string };
      const rows = await ctx.prisma.waitlistSignup.findMany({
        where: { productId: id },
        orderBy: { createdAt: 'asc' },
      });
      const csv = [
        'email,signed_up_at,consent',
        ...rows.map((r) => [r.email, r.createdAt.toISOString(), r.consentText].map(csvCell).join(',')),
      ].join('\r\n');
      return reply.type('text/csv; charset=utf-8').send(csv);
    });

    // Privacy requests: a person's entry is really deleted, not archived.
    app.delete('/products/:id/signups/:signupId', async (request) => {
      const { id, signupId } = request.params as { id: string; signupId: string };
      const removed = await ctx.prisma.waitlistSignup.deleteMany({ where: { id: signupId, productId: id } });
      return { deleted: removed.count > 0 };
    });
  };
}
