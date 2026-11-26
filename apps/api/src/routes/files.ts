// Copyright (c) 2026 Raahil Kulshreshtha

import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { contentTypeForKey } from '@hype/storage';
import type { AppContext } from '../context.js';
import { badRequest, notFound } from '../lib/errors.js';

/** Upload folders, mirroring the asset library sections (product-plan section 6.11). */
const UPLOAD_FOLDERS = [
  'persona-assets',
  'campaign-assets',
  'broll',
  'screen-recordings',
  'music',
  'thumbnails',
  'logos',
  'misc',
] as const;

/** Keeps a client-supplied filename safe to use as a storage key segment. */
function safeFilename(name: string): string {
  const cleaned = name
    .normalize('NFKD')
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+/, '')
    .slice(-80);
  return cleaned || 'file';
}

export function fileRoutes(ctx: AppContext) {
  return async function routes(app: FastifyInstance) {
    // Raw-body upload: the request body IS the file. The control panel sends
    // File objects straight through fetch(); no multipart parsing needed.
    app.post(
      '/uploads',
      { bodyLimit: ctx.env.UPLOAD_MAX_MB * 1024 * 1024 },
      async (request, reply) => {
        const query = z
          .object({
            filename: z.string().min(1),
            folder: z.enum(UPLOAD_FOLDERS).default('misc'),
          })
          .parse(request.query);
        const raw = request.body;
        const body = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : raw;
        if (!Buffer.isBuffer(body) || body.length === 0) {
          throw badRequest(
            'Upload body is empty or not binary. Send the file as the raw request body (use content-type application/octet-stream for JSON files).',
          );
        }
        const month = new Date().toISOString().slice(0, 7);
        const key = `uploads/${query.folder}/${month}/${randomBytes(6).toString('hex')}-${safeFilename(query.filename)}`;
        const stored = await ctx.storage.put(key, body, contentTypeForKey(key));
        return reply.code(201).send({
          key: stored.key,
          url: stored.url,
          size: body.length,
          contentType: contentTypeForKey(key),
        });
      },
    );

    // Serves a stored file (video previews, thumbnails, export bundles) to
    // the authenticated control panel. keyFromUrl() refuses any URL that does
    // not point inside our storage, so this cannot read arbitrary paths.
    app.get('/files', async (request, reply) => {
      const { url } = z.object({ url: z.string().min(1) }).parse(request.query);
      const key = ctx.storage.keyFromUrl(url);
      if (!key || !(await ctx.storage.exists(key))) throw notFound('File not found in storage.');
      const data = await ctx.storage.get(key);
      return reply
        .header('content-type', contentTypeForKey(key))
        .header('content-length', data.length)
        .header('cache-control', 'private, max-age=300')
        .send(data);
    });

    // Asset library: everything uploaded or generated, grouped by folder.
    app.get('/assets', async () => {
      const [personaAssets, sources, videos] = await Promise.all([
        ctx.prisma.personaAsset.findMany({
          include: { persona: { select: { id: true, name: true } } },
          orderBy: { createdAt: 'desc' },
          take: 500,
        }),
        ctx.prisma.campaignSource.findMany({
          where: { fileUrl: { not: null } },
          include: { campaign: { select: { id: true, name: true } } },
          orderBy: { createdAt: 'desc' },
          take: 500,
        }),
        ctx.prisma.videoAsset.findMany({
          where: { status: 'COMPLETE', finalVideoUrl: { not: null } },
          include: {
            generatedContent: {
              select: {
                id: true,
                title: true,
                hook: true,
                persona: { select: { name: true } },
                campaign: { select: { name: true } },
              },
            },
          },
          orderBy: { updatedAt: 'desc' },
          take: 200,
        }),
      ]);

      const folderForType: Record<string, string> = {
        BROLL: 'B-roll',
        SCREEN_RECORDING: 'Screen Recordings',
        MUSIC: 'Music',
        THUMBNAIL_STYLE: 'Thumbnails',
        CAPTION_STYLE: 'Captions',
        LOGO: 'Logos',
      };
      const inStorage = (url: string) => ctx.storage.keyFromUrl(url) != null;

      return [
        ...personaAssets.map((asset) => ({
          id: asset.id,
          kind: 'PERSONA_ASSET' as const,
          folder: folderForType[asset.type] ?? 'Persona Assets',
          type: asset.type,
          name: asset.name,
          url: asset.url,
          owner: asset.persona.name,
          ownerId: asset.persona.id,
          isDefault: asset.isDefault,
          previewable: inStorage(asset.url),
          createdAt: asset.createdAt,
        })),
        ...sources.map((source) => ({
          id: source.id,
          kind: 'CAMPAIGN_SOURCE' as const,
          folder: 'Campaign Assets',
          type: source.type,
          name: source.title,
          url: source.fileUrl!,
          owner: source.campaign.name,
          ownerId: source.campaign.id,
          isDefault: false,
          previewable: inStorage(source.fileUrl!),
          createdAt: source.createdAt,
        })),
        ...videos.map((video) => ({
          id: video.id,
          kind: 'GENERATED_VIDEO' as const,
          folder: 'Generated Videos',
          type: 'VIDEO',
          name:
            video.generatedContent.title ?? video.generatedContent.hook ?? video.generatedContentId,
          url: video.finalVideoUrl!,
          thumbnailUrl: video.thumbnailUrl,
          owner: `${video.generatedContent.persona.name} / ${video.generatedContent.campaign.name}`,
          ownerId: video.generatedContent.id,
          isDefault: false,
          previewable: inStorage(video.finalVideoUrl!),
          createdAt: video.updatedAt,
        })),
      ];
    });
  };
}
