// Copyright (c) 2026 Raahil Kulshreshtha

import type { AnalyticsMetrics, PublishResult } from '@hype/core';
import type { StorageAdapter } from '@hype/storage';
import { MetricsUnavailableError } from './errors.js';
import type { MediaFile, PublishInput, PublishingProvider } from './types.js';

const EXTENSION_BY_CONTENT_TYPE: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

/**
 * File extension for an exported media file: taken from its own filename,
 * then from its content type. Restricted to short alphanumerics because it
 * becomes part of a storage key.
 */
function extensionOf(file: MediaFile, fallback: string): string {
  const fromName = /\.([A-Za-z0-9]{1,5})$/.exec(file.filename)?.[1];
  if (fromName) return fromName.toLowerCase();
  const baseType = file.contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  return EXTENSION_BY_CONTENT_TYPE[baseType] ?? fallback;
}

/**
 * Fully working v1 provider (product-plan 2): writes a download bundle -
 * post text, caption, hashtags, media files, metadata - that the operator
 * uploads by hand to any platform without API access.
 */
export class ManualExportProvider implements PublishingProvider {
  readonly platform = 'MANUAL_EXPORT' as const;

  constructor(private readonly storage: StorageAdapter) {}

  isConfigured(): boolean {
    return true;
  }

  async publish(input: PublishInput): Promise<PublishResult> {
    const exportId = `export-${input.contentId}`;
    const baseKey = `exports/${input.personaSlug}/${input.campaignSlug}/${input.contentId}`;

    const postText = [
      input.title && `# ${input.title}`,
      input.hook && `Hook: ${input.hook}`,
      input.bodyText,
      input.script && `--- script ---\n${input.script}`,
      input.caption && `--- caption ---\n${input.caption}`,
      input.cta && `CTA: ${input.cta}`,
      input.hashtags.length ? input.hashtags.join(' ') : null,
      // The operator must paste the disclosure with the post: AI disclosure
      // is a hard product rule on every platform.
      input.disclosureText && `--- disclosure ---\n${input.disclosureText}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    // metadata.json doubles as the bundle manifest, so it is written last
    // and lists only files that were actually stored.
    const files: string[] = [];
    const write = async (name: string, body: string | Uint8Array, contentType: string) => {
      const stored = await this.storage.put(`${baseKey}/${name}`, body, contentType);
      files.push(name);
      return stored;
    };

    await write('post.txt', postText, 'text/plain');
    if (input.video) {
      await write('video.mp4', input.video.data, input.video.contentType);
    }
    if (input.thumbnail) {
      await write(
        `thumbnail.${extensionOf(input.thumbnail, 'jpg')}`,
        input.thumbnail.data,
        input.thumbnail.contentType,
      );
    }
    if (input.subtitles) {
      await write('subtitles.srt', input.subtitles.data, input.subtitles.contentType);
    }

    const metadata = {
      exportId,
      contentId: input.contentId,
      contentType: input.contentType,
      persona: input.personaSlug,
      campaign: input.campaignSlug,
      videoUrl: input.videoUrl ?? null,
      thumbnailUrl: input.thumbnailUrl ?? null,
      imageUrls: input.imageUrls ?? [],
      hashtags: input.hashtags,
      disclosureText: input.disclosureText ?? null,
      files: [...files, 'metadata.json'],
    };

    const { url } = await write(
      'metadata.json',
      JSON.stringify(metadata, null, 2),
      'application/json',
    );

    return {
      platformPostId: exportId,
      platformUrl: url,
      rawResponse: metadata,
    };
  }

  async fetchMetrics(): Promise<AnalyticsMetrics> {
    // Manual exports have no API metrics; operators enter them by hand
    // via POST /published/:id/metrics.
    throw new MetricsUnavailableError(this.platform);
  }
}
