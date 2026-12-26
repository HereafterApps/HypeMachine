// Copyright (c) 2026 Raahil Kulshreshtha

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PLATFORMS } from '@hype/core';
import { OAUTH_PLATFORMS } from '@hype/publishing';
import type { AppContext } from '../context.js';
import { escapeHtml } from '../lib/html.js';
import { AccountService } from '../services/account-service.js';

const ProductIds = z.array(z.string().min(1));

export function accountRoutes(ctx: AppContext) {
  return async function routes(app: FastifyInstance) {
    const accounts = new AccountService(ctx);

    // Every linked account across all characters, with the products it may post for.
    app.get('/accounts', async () => accounts.listAll());

    app.put('/accounts/:accountId/products', async (request) => {
      const { accountId } = request.params as { accountId: string };
      const { productIds } = z.object({ productIds: ProductIds }).parse(request.body);
      return accounts.setProducts(accountId, productIds);
    });

    app.get('/personas/:id/accounts', async (request) => {
      const { id } = request.params as { id: string };
      return accounts.list(id);
    });

    // Manual entry: a handle alone is a manual-export destination; with an
    // access token the account publishes through the platform API.
    app.post('/personas/:id/accounts', async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = z
        .object({
          platform: z.enum(PLATFORMS),
          handle: z.string().min(1),
          displayName: z.string().optional(),
          profileUrl: z.string().optional(),
          externalId: z.string().optional(),
          accessToken: z.string().min(1).optional(),
          refreshToken: z.string().min(1).optional(),
          tokenExpiresAt: z.coerce.date().optional(),
          productIds: ProductIds.optional(),
        })
        .parse(request.body);
      await ctx.prisma.persona.findUniqueOrThrow({ where: { id } });
      return reply.code(201).send(await accounts.upsertManual(id, body));
    });

    app.delete('/personas/:id/accounts/:accountId', async (request) => {
      const { id, accountId } = request.params as { id: string; accountId: string };
      await accounts.disconnect(id, accountId);
      return { deleted: true };
    });

    // Which platforms can connect automatically, and whether their OAuth app
    // credentials are configured on this server.
    app.get('/oauth/platforms', async () =>
      OAUTH_PLATFORMS.map((platform) => ({
        platform,
        configured: accounts.oauthClient(platform) != null,
        redirectUri: accounts.redirectUri(platform),
      })),
    );

    app.post('/personas/:id/accounts/oauth/:platform/start', async (request) => {
      const { id, platform } = request.params as { id: string; platform: string };
      const { productIds } = z.object({ productIds: ProductIds.optional() }).parse(request.body ?? {});
      return accounts.oauthStart(id, platform.toUpperCase(), productIds);
    });

    // Browser redirect target. Unauthenticated by design (the platform sends
    // the user's browser here): the encrypted, expiring state parameter is
    // what proves the request belongs to a connect we started.
    app.get('/oauth/:platform/callback', async (request, reply) => {
      const { platform } = request.params as { platform: string };
      const query = request.query as {
        code?: string;
        state?: string;
        error?: string;
        error_description?: string;
      };
      const page = (title: string, message: string, ok: boolean) =>
        reply
          .code(ok ? 200 : 400)
          .type('text/html; charset=utf-8')
          .send(
            `<!doctype html><meta charset="utf-8"><title>${escapeHtml(title)}</title>` +
              `<body style="font:16px sans-serif;background:#0d1017;color:#e6e9f0;padding:48px">` +
              `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>` +
              `<p><a style="color:#4f8cff" href="${escapeHtml(ctx.env.DASHBOARD_BASE_URL)}/accounts">Back to HypeMachine</a></p></body>`,
          );

      if (query.error) {
        return page('Connection cancelled', query.error_description ?? query.error, false);
      }
      if (!query.code || !query.state) {
        return page('Connection failed', 'The platform did not return an authorization code.', false);
      }
      try {
        const account = await accounts.oauthCallback(platform.toUpperCase(), query.code, query.state);
        return page(
          'Account connected',
          `${account.platform} account "${account.handle}" is connected. ${
            account.products.length > 0
              ? `Approved content for ${account.products.map((p) => p.name).join(', ')} now publishes there automatically.`
              : 'Choose which products may post to it on the Accounts page.'
          }`,
          true,
        );
      } catch (error) {
        return page('Connection failed', error instanceof Error ? error.message : String(error), false);
      }
    });
  };
}
