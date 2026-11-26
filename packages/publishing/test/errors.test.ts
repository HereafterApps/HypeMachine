// Copyright (c) 2026 Raahil Kulshreshtha

import { describe, expect, it } from 'vitest';
import {
  LinkedInProvider,
  MetricsUnavailableError,
  ProviderNotConfiguredError,
  PublishError,
  XProvider,
  YouTubeProvider,
  isRetryableStatus,
  type PublishInput,
  type PublishingProvider,
} from '../src/index.js';
import { baseInput, jsonResponse, mediaFile, mockFetch, rejection } from './helpers.js';

const connectedInput: PublishInput = {
  ...baseInput,
  title: 'A title',
  accessToken: 'token',
  accountExternalId: 'abc123',
  video: mediaFile('final.mp4', 'video/mp4', 'fake-video-bytes'),
};

const providers: Array<[string, (fetchImpl: typeof fetch) => PublishingProvider]> = [
  ['YOUTUBE', (fetchImpl) => new YouTubeProvider({ fetchImpl })],
  ['X', (fetchImpl) => new XProvider({ fetchImpl })],
  ['LINKEDIN', (fetchImpl) => new LinkedInProvider({ fetchImpl })],
];

async function publishError(
  create: (fetchImpl: typeof fetch) => PublishingProvider,
  response: Response,
): Promise<PublishError> {
  const { fetchImpl } = mockFetch([response]);
  const error = await rejection(() => create(fetchImpl).publish(connectedInput));
  expect(error).toBeInstanceOf(PublishError);
  return error as PublishError;
}

describe.each(providers)('%s publish error mapping', (platform, create) => {
  it('flags a 401 as an expired authorization', async () => {
    const error = await publishError(create, jsonResponse({ message: 'Invalid access token' }, 401));

    expect(error.name).toBe('PublishError');
    expect(error.platform).toBe(platform);
    expect(error.status).toBe(401);
    expect(error.authExpired).toBe(true);
    expect(error.retryable).toBe(false);
    expect(error.message).toContain('HTTP 401');
    expect(error.message).toContain('Invalid access token');
    expect(error.partialPostIds).toBeUndefined();
  });

  it.each([429, 500, 503])('flags a %i as retryable', async (status) => {
    const error = await publishError(create, jsonResponse({ message: 'try later' }, status));

    expect(error.status).toBe(status);
    expect(error.retryable).toBe(true);
    expect(error.authExpired).toBe(false);
  });

  it('flags other client errors as neither retryable nor expired', async () => {
    const error = await publishError(create, jsonResponse({ message: 'Forbidden' }, 403));

    expect(error.status).toBe(403);
    expect(error.retryable).toBe(false);
    expect(error.authExpired).toBe(false);
  });

  it('trims a long or noisy response body in the message', async () => {
    const body = `<html>\n\n   ${'x'.repeat(2000)}</html>`;
    const error = await publishError(create, new Response(body, { status: 502 }));

    expect(error.message).toContain('<html> xxx');
    expect(error.message.endsWith('...')).toBe(true);
    expect(error.message.length).toBeLessThan(400);
  });
});

describe('metrics error mapping', () => {
  it('flags a 401 on a metrics fetch as an expired authorization', async () => {
    for (const create of [
      (fetchImpl: typeof fetch) => new YouTubeProvider({ fetchImpl }),
      (fetchImpl: typeof fetch) => new XProvider({ fetchImpl }),
    ]) {
      const { fetchImpl } = mockFetch([jsonResponse({ message: 'Unauthorized' }, 401)]);
      const error = await rejection(() => create(fetchImpl).fetchMetrics('post-1', { accessToken: 'old' }));

      expect(error).toBeInstanceOf(PublishError);
      expect((error as PublishError).authExpired).toBe(true);
    }
  });
});

describe('error classes', () => {
  it('treats only 429 and 5xx as retryable', () => {
    expect([429, 500, 502, 599].every(isRetryableStatus)).toBe(true);
    expect([0, 200, 400, 401, 403, 404, 600].some(isRetryableStatus)).toBe(false);
  });

  it('lets a caller override the defaults and attach partial ids and a cause', () => {
    const cause = new Error('boom');
    const error = new PublishError({
      platform: 'X',
      status: 500,
      message: 'thread failed',
      retryable: false,
      partialPostIds: ['1'],
      cause,
    });

    expect(error).toBeInstanceOf(Error);
    expect(error.retryable).toBe(false);
    expect(error.partialPostIds).toEqual(['1']);
    expect(error.cause).toBe(cause);
  });

  it('keeps the existing error messages', () => {
    expect(new ProviderNotConfiguredError('X', 'no token.').message).toBe(
      'X publishing is not configured: no token.',
    );
    expect(new MetricsUnavailableError('MANUAL_EXPORT').message).toBe(
      'MANUAL_EXPORT metrics are not available for this provider.',
    );
    expect(new MetricsUnavailableError('X', 'no token.').message).toBe(
      'X metrics are not available: no token.',
    );
  });
});
