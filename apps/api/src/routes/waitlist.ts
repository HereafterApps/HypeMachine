// Copyright (c) 2026 Raahil Kulshreshtha
//
// The only pages meant for the public: one sign-up page per product, off until
// the product switches it on. Everything rendered here is escaped, and the
// answer never reveals whether an address was already on the list.

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AppContext } from '../context.js';
import { escapeHtml } from '../lib/html.js';

const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 10;
const MAX_TRACKED = 10_000;

export function waitlistRoutes(ctx: AppContext) {
  // In memory on purpose: enough for one API process, resets on restart.
  const hits = new Map<string, { count: number; resetAt: number }>();
  const limited = (ip: string): boolean => {
    const now = Date.now();
    if (hits.size > MAX_TRACKED) hits.clear();
    const entry = hits.get(ip);
    if (!entry || entry.resetAt < now) {
      hits.set(ip, { count: 1, resetAt: now + WINDOW_MS });
      return false;
    }
    entry.count++;
    return entry.count > MAX_PER_WINDOW;
  };

  const consentFor = (name: string) =>
    `I agree that ${name} may email me about its launch. I can ask to be removed at any time.`;

  const page = (reply: FastifyReply, status: number, title: string, body: string) =>
    reply
      .code(status)
      .type('text/html; charset=utf-8')
      .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'")
      .header('referrer-policy', 'no-referrer')
      .send(
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>` +
          `<style>body{font:17px/1.5 system-ui,sans-serif;background:#0d1017;color:#e6e9f0;margin:0;padding:12vh 20px}main{max-width:460px;margin:auto}h1{font-size:30px;line-height:1.2}input[type=email]{width:100%;box-sizing:border-box;padding:14px;font:inherit;border-radius:8px;border:1px solid #3a4560;background:#151a24;color:inherit}label{display:block;margin:14px 0}button{font:inherit;font-weight:600;padding:14px 20px;border:0;border-radius:8px;background:#4f8cff;color:#fff;width:100%}.hp{position:absolute;left:-9999px}.err{color:#f87171}small{color:#8b93a7}</style></head><body><main>${body}</main></body></html>`,
      );

  const find = (slug: string) =>
    ctx.prisma.product.findFirst({ where: { slug, waitlistEnabled: true, status: 'ACTIVE' } });

  const form = (product: { name: string; description: string; waitlistHeadline: string | null }, error = '') =>
    `<h1>${escapeHtml(product.waitlistHeadline ?? `${product.name} is coming`)}</h1><p>${escapeHtml(product.description)}</p>` +
    (error ? `<p class="err" role="alert">${escapeHtml(error)}</p>` : '') +
    `<form method="post"><label>Your email<input type="email" name="email" required maxlength="254" autocomplete="email"></label>` +
    `<label class="hp" aria-hidden="true">Leave this empty<input name="website" tabindex="-1" autocomplete="off"></label>` +
    `<label><input type="checkbox" name="consent" value="yes" required> <small>${escapeHtml(consentFor(product.name))}</small></label>` +
    `<button>Join the waitlist</button></form>`;

  return async function routes(app: FastifyInstance) {
    app.get('/w/:slug', async (request, reply) => {
      const product = await find((request.params as { slug: string }).slug);
      if (!product) return page(reply, 404, 'Not found', '<h1>This page is not available</h1>');
      return page(reply, 200, product.name, form(product));
    });

    app.post('/w/:slug', { bodyLimit: 4096 }, async (request, reply) => {
      const product = await find((request.params as { slug: string }).slug);
      if (!product) return page(reply, 404, 'Not found', '<h1>This page is not available</h1>');
      if (limited(request.ip)) {
        return page(reply, 429, product.name, form(product, 'Too many tries. Wait a minute and try again.'));
      }
      const fields = new URLSearchParams(Buffer.isBuffer(request.body) ? request.body.toString('utf8') : '');
      const email = z.email().max(254).safeParse((fields.get('email') ?? '').trim().toLowerCase());
      if (!email.success) return page(reply, 400, product.name, form(product, 'That email address does not look right.'));
      if (fields.get('consent') !== 'yes') {
        return page(reply, 400, product.name, form(product, 'Tick the box so we are allowed to email you.'));
      }
      // Bots fill the hidden field: thank them and store nothing.
      if (!fields.get('website')) {
        await ctx.prisma.waitlistSignup.upsert({
          where: { productId_email: { productId: product.id, email: email.data } },
          update: {},
          create: { productId: product.id, email: email.data, consentText: consentFor(product.name) },
        });
      }
      return page(reply, 200, product.name, `<h1>You are on the list</h1><p>${escapeHtml(product.name)} will email you when there is news.</p>`);
    });
  };
}
