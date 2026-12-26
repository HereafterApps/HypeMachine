import { createHash, timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { Prisma } from '@hype/db';
import { PublishError } from '@hype/publishing';
import type { AppContext } from './context.js';
import { HttpError } from './lib/errors.js';
import { PipelineError } from './lib/pipeline-client.js';
import { personaRoutes } from './routes/personas.js';
import { campaignRoutes } from './routes/campaigns.js';
import { contentRoutes } from './routes/content.js';
import { approvalRoutes } from './routes/approvals.js';
import { publishingRoutes } from './routes/publishing.js';
import { settingsRoutes } from './routes/settings.js';
import { accountRoutes } from './routes/accounts.js';
import { fileRoutes } from './routes/files.js';
import { insightRoutes } from './routes/insights.js';
import { productRoutes } from './routes/products.js';
import { waitlistRoutes } from './routes/waitlist.js';

/** OAuth redirect targets: the platform sends the user's browser here without our token. */
const OAUTH_CALLBACK = /^\/oauth\/[a-z]+\/callback(\?|$)/;
/** Public waitlist pages; each product has to switch its own on (routes/waitlist.ts). */
const WAITLIST_PAGE = /^\/w\/[a-z0-9-]+(\?|$)/;

export async function buildServer(ctx: AppContext): Promise<FastifyInstance> {
  const app = Fastify({ logger: process.env.NODE_ENV !== 'test' });

  // Uploads arrive as the raw request body (see routes/files.ts): anything
  // that is not JSON or text is handed to the route as a Buffer.
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, body, done) => done(null, body));

  app.get('/health', async () => ({ ok: true }));

  // Single-user auth (v1): static bearer token, compared in constant time.
  const expectedAuth = createHash('sha256').update(`Bearer ${ctx.env.API_TOKEN}`).digest();
  app.addHook('onRequest', async (request, reply) => {
    if (request.url === '/health') return;
    // The callback authenticates itself through its encrypted state parameter.
    if (request.method === 'GET' && OAUTH_CALLBACK.test(request.url)) return;
    if (['GET', 'POST'].includes(request.method) && WAITLIST_PAGE.test(request.url)) return;
    const provided = createHash('sha256')
      .update(request.headers.authorization ?? '')
      .digest();
    if (!timingSafeEqual(provided, expectedAuth)) {
      return reply.code(401).send({ error: 'Unauthorized' });
    }
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) {
      return reply.code(400).send({ error: 'Validation failed', issues: error.issues });
    }
    if (error instanceof HttpError) {
      return reply.code(error.status).send({ error: error.message });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2025') {
        return reply.code(404).send({ error: 'Not found' });
      }
      if (error.code === 'P2002') {
        const target = (error.meta as { target?: string[] | string } | undefined)?.target;
        const fields = Array.isArray(target) ? target.join(', ') : (target ?? 'these values');
        // Names become URL slugs, so a duplicate name is the usual cause.
        return reply.code(409).send({
          error: `Something with the same ${fields.includes('slug') ? 'name' : fields} already exists. Choose a different one.`,
        });
      }
      return reply.code(400).send({ error: error.message });
    }
    // An upstream (platform API or the pipeline service) failed, not this API.
    if (error instanceof PublishError || error instanceof PipelineError) {
      app.log.error(error);
      return reply.code(502).send({ error: error.message });
    }
    const message = error instanceof Error ? error.message : 'Internal error';
    const status = (error as { statusCode?: number }).statusCode;
    // Fastify's own request errors (body too large, bad JSON) keep their 4xx.
    if (status && status >= 400 && status < 500) {
      return reply.code(status).send({ error: message });
    }
    // Domain-rule violations from services read as 409s, not 500s.
    const conflict =
      /cannot be approved|only PENDING_APPROVAL|only APPROVED\/SCHEDULED|cannot reject|cannot edit|cannot regenerate|is (PAUSED|ARCHIVED)|guardrail blockers|Coordination guardrail|requires claimToDebunk|cannot optimize for/i.test(
        message,
      );
    app.log.error(error);
    return reply.code(conflict ? 409 : 500).send({ error: message });
  });

  await app.register(personaRoutes(ctx));
  await app.register(campaignRoutes(ctx));
  await app.register(contentRoutes(ctx));
  await app.register(approvalRoutes(ctx));
  await app.register(publishingRoutes(ctx));
  await app.register(settingsRoutes(ctx));
  await app.register(accountRoutes(ctx));
  await app.register(fileRoutes(ctx));
  await app.register(insightRoutes(ctx));
  await app.register(productRoutes(ctx));
  await app.register(waitlistRoutes(ctx));

  return app;
}
