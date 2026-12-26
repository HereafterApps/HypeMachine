// Copyright (c) 2026 Raahil Kulshreshtha

import { mkdtempSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LocalStorageAdapter } from '@hype/storage';
import {
  ManualExportProvider,
  MetricsUnavailableError,
  ProviderNotConfiguredError,
  PublishingRegistry,
} from '../src/index.js';
import { jsonResponse, mediaFile, mockFetch } from './helpers.js';

const baseInput = {
  contentId: 'content-1',
  personaSlug: 'professor-steve',
  campaignSlug: 'guidedgenius',
  contentType: 'TEXT_POST',
  bodyText: 'Learning should talk back.',
  hashtags: ['#edtech'],
  cta: 'Try it.',
};

const EXPORT_DIR = 'exports/professor-steve/guidedgenius/content-1';

function tempStorage(): { dir: string; storage: LocalStorageAdapter } {
  const dir = mkdtempSync(join(tmpdir(), 'hype-storage-'));
  return { dir, storage: new LocalStorageAdapter(dir) };
}

describe('ManualExportProvider', () => {
  it('writes a complete export bundle and returns its location', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hype-storage-'));
    const storage = new LocalStorageAdapter(dir);
    const provider = new ManualExportProvider(storage);

    const result = await provider.publish(baseInput);
    expect(result.platformPostId).toBe('export-content-1');
    expect(result.platformUrl).toMatch(/^file:\/\//);

    const post = await readFile(
      join(dir, 'exports/professor-steve/guidedgenius/content-1/post.txt'),
      'utf8',
    );
    expect(post).toContain('Learning should talk back.');
    expect(post).toContain('#edtech');

    const metadata = JSON.parse(
      await readFile(
        join(dir, 'exports/professor-steve/guidedgenius/content-1/metadata.json'),
        'utf8',
      ),
    );
    expect(metadata.campaign).toBe('guidedgenius');
    expect(metadata.files).toEqual(['post.txt', 'metadata.json']);
    expect(metadata.disclosureText).toBeNull();
  });

  it('writes the video, thumbnail and subtitles next to the post text', async () => {
    const { dir, storage } = tempStorage();
    const provider = new ManualExportProvider(storage);

    const result = await provider.publish({
      ...baseInput,
      contentType: 'SHORT_VIDEO',
      video: mediaFile('final-cut.mp4', 'video/mp4', 'video-bytes'),
      thumbnail: mediaFile('cover.PNG', 'image/png', 'thumbnail-bytes'),
      subtitles: mediaFile('captions.srt', 'application/x-subrip', '1\n00:00:00,000 --> 00:00:01,000\nHi'),
      disclosureText: 'Professor Steve is an AI persona.',
    });

    expect(await readFile(join(dir, EXPORT_DIR, 'video.mp4'), 'utf8')).toBe('video-bytes');
    // The thumbnail keeps its own extension (lower-cased).
    expect(await readFile(join(dir, EXPORT_DIR, 'thumbnail.png'), 'utf8')).toBe('thumbnail-bytes');
    expect(await readFile(join(dir, EXPORT_DIR, 'subtitles.srt'), 'utf8')).toContain('Hi');

    const post = await readFile(join(dir, EXPORT_DIR, 'post.txt'), 'utf8');
    expect(post).toContain('Professor Steve is an AI persona.');

    const metadata = JSON.parse(await readFile(join(dir, EXPORT_DIR, 'metadata.json'), 'utf8'));
    expect(metadata.files).toEqual([
      'post.txt',
      'video.mp4',
      'thumbnail.png',
      'subtitles.srt',
      'metadata.json',
    ]);
    expect(metadata.disclosureText).toBe('Professor Steve is an AI persona.');
    expect(result.rawResponse).toEqual(metadata);
  });

  it('names the thumbnail from its content type when the filename has no extension', async () => {
    const { dir, storage } = tempStorage();
    const provider = new ManualExportProvider(storage);

    await provider.publish({ ...baseInput, thumbnail: mediaFile('cover', 'image/webp', 'webp-bytes') });

    expect(await readFile(join(dir, EXPORT_DIR, 'thumbnail.webp'), 'utf8')).toBe('webp-bytes');
  });

  it('has no API metrics', async () => {
    const provider = new ManualExportProvider(tempStorage().storage);
    await expect(provider.fetchMetrics()).rejects.toBeInstanceOf(MetricsUnavailableError);
  });
});

describe('PublishingRegistry', () => {
  it('falls back to manual export for unconfigured API platforms', () => {
    const storage = new LocalStorageAdapter(mkdtempSync(join(tmpdir(), 'hype-storage-')));
    const registry = new PublishingRegistry(storage);

    const resolved = registry.resolve('YOUTUBE', { ...baseInput, accessToken: null });
    expect(resolved.platform).toBe('MANUAL_EXPORT');

    // A token alone is not enough for YouTube: without the video bytes there
    // is nothing to upload, so the registry still resolves to manual export.
    const tokenOnly = registry.resolve('YOUTUBE', { ...baseInput, accessToken: 'tok' });
    expect(tokenOnly.platform).toBe('MANUAL_EXPORT');

    const withVideo = registry.resolve('YOUTUBE', {
      ...baseInput,
      accessToken: 'tok',
      video: mediaFile('final.mp4', 'video/mp4', 'video-bytes'),
    });
    expect(withVideo.platform).toBe('YOUTUBE');
  });

  it('resolves X and LinkedIn only when their own requirements are met', () => {
    const registry = new PublishingRegistry(tempStorage().storage);
    const connected = { ...baseInput, accessToken: 'tok' };

    expect(registry.resolve('X', connected).platform).toBe('X');
    expect(registry.resolve('X', { ...connected, contentType: 'SHORT_VIDEO' }).platform).toBe(
      'MANUAL_EXPORT',
    );

    // LinkedIn also needs the member id for the author urn.
    expect(registry.resolve('LINKEDIN', connected).platform).toBe('MANUAL_EXPORT');
    expect(
      registry.resolve('LINKEDIN', { ...connected, accountExternalId: 'abc123' }).platform,
    ).toBe('LINKEDIN');
  });

  it('always resolves manual-only platforms to manual export, even with a token', async () => {
    const registry = new PublishingRegistry(tempStorage().storage);
    const connected = { ...baseInput, accessToken: 'tok', accountExternalId: 'abc123' };

    for (const platform of ['TIKTOK', 'INSTAGRAM', 'FACEBOOK', 'THREADS', 'WHATSAPP'] as const) {
      const slot = registry.get(platform);
      expect(slot?.platform).toBe(platform);
      expect(slot?.isConfigured(connected)).toBe(false);
      expect(registry.resolve(platform, connected).platform).toBe('MANUAL_EXPORT');
      await expect(slot?.publish(connected)).rejects.toBeInstanceOf(ProviderNotConfiguredError);
      await expect(slot?.fetchMetrics('post-1')).rejects.toBeInstanceOf(MetricsUnavailableError);
    }

    // The operator's own channels publish once connected, and export until then.
    expect(registry.resolve('DISCORD', connected).platform).toBe('DISCORD');
    expect(registry.resolve('TELEGRAM', baseInput).platform).toBe('MANUAL_EXPORT');
  });

  it('lists which platforms have a real API transport', () => {
    const registry = new PublishingRegistry(tempStorage().storage);

    expect(registry.implementedPlatforms()).toEqual(['YOUTUBE', 'X', 'LINKEDIN', 'DISCORD', 'TELEGRAM']);
    expect(registry.manualOnlyPlatforms()).toEqual([
      'TIKTOK',
      'INSTAGRAM',
      'FACEBOOK',
      'THREADS',
      'WHATSAPP',
    ]);
    expect(registry.manualExport.platform).toBe('MANUAL_EXPORT');
  });

  it('hands its fetchImpl to the API providers', async () => {
    const { fetchImpl, requests } = mockFetch([jsonResponse({ data: { id: '42', text: 'hi' } }, 201)]);
    const registry = new PublishingRegistry(tempStorage().storage, { fetchImpl });
    const input = { ...baseInput, accessToken: 'tok' };

    const result = await registry.resolve('X', input).publish(input);

    expect(result.platformPostId).toBe('42');
    expect(requests).toHaveLength(1);
  });
});
