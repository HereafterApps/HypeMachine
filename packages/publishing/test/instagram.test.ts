// Copyright (c) 2026 Raahil Kulshreshtha

import { describe, expect, it } from 'vitest';
import {
  InstagramProvider,
  MetricsUnavailableError,
  PublishError,
  buildInstagramCaption,
  exchangeCode,
  fetchAccountProfile,
  refreshAccessToken,
  type PublishInput,
} from '../src/index.js';
import { baseInput, jsonResponse, mediaFile, mockFetch } from './helpers.js';

const UPLOAD = 'https://rupload.facebook.com/ig-api-upload/v27.0/box';
const input: PublishInput = {
  ...baseInput,
  contentType: 'SHORT_VIDEO',
  accessToken: 'tok',
  accountExternalId: 'ig1',
  disclosureText: 'AI character.',
  video: mediaFile('final.mp4', 'video/mp4', 'video-bytes'),
};
const setup = () => jsonResponse({ id: 'box', uri: UPLOAD });
const uploaded = () => jsonResponse({ success: true });
const state = (status_code: string) => jsonResponse({ status_code });
const graphError = (code: number, status = 400) => jsonResponse({ error: { message: 'nope', code } }, status);

function provider(responses: Response[], pollTimeoutMs = 1000) {
  const { fetchImpl, requests } = mockFetch(responses);
  return { requests, instagram: new InstagramProvider({ fetchImpl, pollIntervalMs: 1, pollTimeoutMs }) };
}
async function failure(promise: Promise<unknown>): Promise<PublishError> {
  const error = await promise.then(() => null, (reason: unknown) => reason);
  expect(error).toBeInstanceOf(PublishError);
  return error as PublishError;
}

describe('InstagramProvider', () => {
  it('uploads the bytes, waits for processing, publishes, and labels the video as AI', async () => {
    const { instagram, requests } = provider([
      setup(), uploaded(), state('IN_PROGRESS'), state('FINISHED'),
      jsonResponse({ id: 'm1' }), jsonResponse({ permalink: 'https://www.instagram.com/reel/x/' }),
    ]);
    const result = await instagram.publish(input);
    expect(result).toMatchObject({ platformPostId: 'm1', platformUrl: 'https://www.instagram.com/reel/x/' });
    const form = new URLSearchParams(String(requests[0]?.body));
    expect(Object.fromEntries(form)).toMatchObject({ media_type: 'REELS', upload_type: 'resumable', is_ai_generated: 'true' });
    expect(form.get('caption')).toContain('AI character.');
    expect(requests[1]?.url).toBe(UPLOAD);
    expect(requests[1]?.headers.get('authorization')).toBe('OAuth tok');
    expect(requests[1]?.headers.get('file_size')).toBe('11');
    // The token never travels in a URL.
    expect(requests.some((r) => r.url.includes('tok'))).toBe(false);
  });

  it('never sends the token to an upload address outside Meta', async () => {
    const { instagram, requests } = provider([jsonResponse({ id: 'box', uri: 'https://rupload.facebook.com.evil.example/x' })]);
    expect((await failure(instagram.publish(input))).message).toMatch(/unexpected upload address/);
    expect(requests).toHaveLength(1);
  });

  it('does not allow an automatic retry when the post may already be live', async () => {
    const unclear = await failure(provider([setup(), uploaded(), state('FINISHED'), graphError(2, 500)]).instagram.publish(input));
    expect(unclear.retryable).toBe(false);
    expect(unclear.message).toMatch(/check the account/);
    const noId = await failure(provider([setup(), uploaded(), state('FINISHED'), jsonResponse({})]).instagram.publish(input));
    expect(noId.retryable).toBe(false);
  });

  it('reports processing failures, timeouts, expired tokens and rate limits', async () => {
    const bad = await failure(provider([setup(), uploaded(), state('ERROR')]).instagram.publish(input));
    expect(bad.retryable).toBe(false);
    const slow = await failure(provider([setup(), uploaded(), state('IN_PROGRESS')], 0).instagram.publish(input));
    expect(slow).toMatchObject({ retryable: true });
    expect(await failure(provider([graphError(190)]).instagram.publish(input))).toMatchObject({ authExpired: true, retryable: false });
    expect(await failure(provider([graphError(4)]).instagram.publish(input))).toMatchObject({ authExpired: false, retryable: true });
  });

  it('still succeeds when only the link lookup fails', async () => {
    const { instagram } = provider([setup(), uploaded(), state('FINISHED'), jsonResponse({ id: 'm1' }), graphError(1, 500)]);
    expect((await instagram.publish(input)).platformPostId).toBe('m1');
  });

  it('posts only finished videos', () => {
    const { instagram } = provider([]);
    expect(instagram.isConfigured(input)).toBe(true);
    for (const change of [{ contentType: 'TEXT_POST' as const }, { video: null }, { accountExternalId: null }, { accessToken: null }]) {
      expect(instagram.isConfigured({ ...input, ...change })).toBe(false);
    }
  });

  it('shortens a long caption but never the disclosure, and keeps at most 30 hashtags', () => {
    const caption = buildInstagramCaption({
      ...input, caption: 'word '.repeat(800), hashtags: Array.from({ length: 40 }, (_, i) => `tag${i}`),
    });
    expect(caption.length).toBeLessThanOrEqual(2200);
    expect(caption.endsWith('AI character.')).toBe(true);
    expect(caption.match(/#/g)).toHaveLength(30);
  });

  it('reads metrics, and treats an empty answer as not ready instead of zero', async () => {
    const entry = (name: string, value: number) => ({ name, values: [{ value }] });
    const ready = provider([jsonResponse({ data: [entry('views', 100), entry('likes', 9), entry('saved', 1)] })]);
    expect(await ready.instagram.fetchMetrics('m1', { accessToken: 't' })).toMatchObject({ views: 100, likes: 9, saves: 1 });
    const empty = provider([jsonResponse({ data: [] })]);
    await expect(empty.instagram.fetchMetrics('m1', { accessToken: 't' })).rejects.toBeInstanceOf(MetricsUnavailableError);
  });
});

describe('Instagram login', () => {
  const page = (id: string) => ({ id, name: id, access_token: `${id}-token` });
  const linked = (id: string) => jsonResponse({ instagram_business_account: { id } });

  it('trades the code for a long-lived token', async () => {
    const { fetchImpl, requests } = mockFetch([
      jsonResponse({ access_token: 'short', expires_in: 3600 }),
      jsonResponse({ access_token: 'long', expires_in: 5183944 }),
    ]);
    const tokens = await exchangeCode('INSTAGRAM', {
      client: { clientId: 'i', clientSecret: 's' }, code: 'c', redirectUri: 'https://a.example/cb', fetchImpl,
    });
    expect(tokens.accessToken).toBe('long');
    expect(new URL(requests[1]!.url).searchParams.get('fb_exchange_token')).toBe('short');
    await expect(refreshAccessToken('INSTAGRAM', { client: { clientId: 'i', clientSecret: 's' }, refreshToken: 'r', fetchImpl }))
      .rejects.toMatchObject({ authExpired: true });
  });

  it('finds the account behind a Page and refuses to guess between two', async () => {
    const one = mockFetch([
      jsonResponse({ data: [page('p0'), page('p1')] }), jsonResponse({ id: 'p0' }), linked('ig1'), jsonResponse({ username: 'steve' }),
    ]);
    expect(await fetchAccountProfile('INSTAGRAM', { accessToken: 'long', fetchImpl: one.fetchImpl })).toMatchObject({
      externalId: 'ig1', handle: 'steve', accessToken: 'p1-token',
    });
    const two = mockFetch([
      jsonResponse({ data: [page('p0'), page('p1')] }),
      linked('ig0'), jsonResponse({ username: 'a' }), linked('ig1'), jsonResponse({ username: 'b' }),
    ]);
    await expect(fetchAccountProfile('INSTAGRAM', { accessToken: 'long', fetchImpl: two.fetchImpl })).rejects.toThrow(/@a, @b/);
    const none = mockFetch([jsonResponse({ data: [] })]);
    await expect(fetchAccountProfile('INSTAGRAM', { accessToken: 'long', fetchImpl: none.fetchImpl })).rejects.toThrow(/linked to a Facebook Page/);
  });
});
