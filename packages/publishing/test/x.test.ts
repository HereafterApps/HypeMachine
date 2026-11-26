// Copyright (c) 2026 Raahil Kulshreshtha

import { describe, expect, it } from 'vitest';
import {
  MetricsUnavailableError,
  ProviderNotConfiguredError,
  PublishError,
  XProvider,
  buildXPostText,
  buildXPostUrl,
  buildXThread,
  splitXThread,
  xWeightedLength,
  type PublishInput,
} from '../src/index.js';
import { baseInput, jsonBody, jsonResponse, mockFetch, rejection, requestAt } from './helpers.js';

const POSTS_URL = 'https://api.x.com/2/tweets';

const textInput: PublishInput = { ...baseInput, accessToken: 'x-token', accountHandle: '@profsteve' };

/** Answers each create-post request with the next id: "1", "2", ... */
function numberedPosts() {
  return mockFetch((request, index) =>
    jsonResponse({ data: { id: String(index + 1), text: jsonBody(request).text } }, 201),
  );
}

describe('XProvider.isConfigured', () => {
  const provider = new XProvider();

  it('accepts connected text posts and threads only', () => {
    expect(provider.isConfigured(textInput)).toBe(true);
    expect(provider.isConfigured({ ...textInput, contentType: 'THREAD' })).toBe(true);
    expect(provider.isConfigured({ ...textInput, bodyText: null, hook: 'Just a hook' })).toBe(true);

    expect(provider.isConfigured({ ...textInput, accessToken: null })).toBe(false);
    expect(provider.isConfigured({ ...textInput, contentType: 'SHORT_VIDEO' })).toBe(false);
    expect(provider.isConfigured({ ...textInput, bodyText: '  ', hook: null })).toBe(false);
  });
});

describe('X text assembly', () => {
  it('weights links as 23 characters and wide characters as 2', () => {
    expect(xWeightedLength('hello')).toBe(5);
    const link = 'https://example.com/a/very/long/path/that/goes/on/and/on?with=query&and=more';
    expect(xWeightedLength(`Read ${link} now`)).toBe(5 + 23 + 4);
    // Punctuation after a link is not part of the link.
    expect(xWeightedLength(`Read ${link}.`)).toBe(5 + 23 + 1);
    expect(xWeightedLength('\u{1F600}')).toBe(2);
  });

  it('appends the CTA and hashtags to the body', () => {
    expect(buildXPostText(textInput)).toBe('Learning should talk back.\n\nTry it.\n\n#edtech');
  });

  it('does not repeat a CTA or hashtag the body already contains', () => {
    const text = buildXPostText({
      ...textInput,
      bodyText: 'Learning should talk back. Try it. #EdTech',
      hashtags: ['#edtech', '#ai'],
    });
    expect(text).toBe('Learning should talk back. Try it. #EdTech\n\n#ai');
  });

  it('treats a hashtag as missing when the body only has a longer one', () => {
    const text = buildXPostText({ ...textInput, bodyText: 'All about #edtech', hashtags: ['#ed'], cta: null });
    expect(text).toBe('All about #edtech\n\n#ed');
  });

  it('drops whatever would push the post over 280 characters', () => {
    // 275 + "\n\nTry it." = 284 (too long); 275 + "\n\n#ed" = 280 (fits).
    const body = 'a'.repeat(275);
    const text = buildXPostText({ ...textInput, bodyText: body, hashtags: ['#ed', '#tech'] });

    expect(text).toBe(`${body}\n\n#ed`);
    expect(xWeightedLength(text)).toBe(280);
  });

  it('uses the hook when there is no body', () => {
    expect(buildXPostText({ ...textInput, bodyText: null, hook: 'Hook line', cta: null, hashtags: [] })).toBe(
      'Hook line',
    );
  });

  it('splits a thread on blank lines and breaks long paragraphs at sentences', () => {
    const sentence = 'This sentence is short enough to pack.';
    const longParagraph = Array.from({ length: 12 }, () => sentence).join(' ');
    const posts = splitXThread(`Intro post.\n\n${longParagraph}\n\n\nOutro post.`);

    expect(posts[0]).toBe('Intro post.');
    expect(posts[posts.length - 1]).toBe('Outro post.');
    expect(posts.length).toBeGreaterThan(3);
    for (const post of posts) {
      expect(xWeightedLength(post)).toBeLessThanOrEqual(280);
      // Sentence boundaries: every post ends with a full stop.
      expect(post.endsWith('.')).toBe(true);
    }
    // Nothing is lost or reordered.
    expect(posts.slice(1, -1).join(' ')).toBe(longParagraph);
  });

  it('falls back to word boundaries, then a hard split, for text without sentences', () => {
    const words = Array.from({ length: 100 }, (_, i) => `word${i}`).join(' ');
    const wordPosts = splitXThread(words);
    expect(wordPosts.length).toBeGreaterThan(1);
    expect(wordPosts.join(' ')).toBe(words);
    for (const post of wordPosts) expect(xWeightedLength(post)).toBeLessThanOrEqual(280);

    const solid = 'x'.repeat(600);
    const solidPosts = splitXThread(solid);
    expect(solidPosts.map((post) => post.length)).toEqual([280, 280, 40]);
    expect(solidPosts.join('')).toBe(solid);
  });

  it('puts the CTA and hashtags on the last post of a thread', () => {
    const posts = buildXThread({ ...textInput, contentType: 'THREAD', bodyText: 'One.\n\nTwo.' });
    expect(posts).toEqual(['One.', 'Two.\n\nTry it.\n\n#edtech']);
  });

  it('builds the post URL from the handle, without the leading @', () => {
    expect(buildXPostUrl('@profsteve', '1')).toBe('https://x.com/profsteve/status/1');
    expect(buildXPostUrl('profsteve', '1')).toBe('https://x.com/profsteve/status/1');
    expect(buildXPostUrl(null, '1')).toBe('https://x.com/i/status/1');
    expect(buildXPostUrl('not a handle', '1')).toBe('https://x.com/i/status/1');
  });
});

describe('XProvider.publish', () => {
  it('creates a single post', async () => {
    const { fetchImpl, requests } = numberedPosts();

    const result = await new XProvider({ fetchImpl }).publish(textInput);

    expect(requests).toHaveLength(1);
    const request = requestAt(requests, 0);
    expect(request.url).toBe(POSTS_URL);
    expect(request.method).toBe('POST');
    expect(request.headers.get('authorization')).toBe('Bearer x-token');
    expect(request.headers.get('content-type')).toBe('application/json');
    expect(jsonBody(request)).toEqual({ text: 'Learning should talk back.\n\nTry it.\n\n#edtech' });

    expect(result.platformPostId).toBe('1');
    expect(result.platformUrl).toBe('https://x.com/profsteve/status/1');
    expect((result.rawResponse as { ids: string[] }).ids).toEqual(['1']);
  });

  it('chains a thread with replies and reports every id', async () => {
    const { fetchImpl, requests } = numberedPosts();

    const result = await new XProvider({ fetchImpl }).publish({
      ...textInput,
      contentType: 'THREAD',
      bodyText: 'One.\n\nTwo.\n\nThree.',
      accountHandle: null,
    });

    expect(requests).toHaveLength(3);
    expect(jsonBody(requestAt(requests, 0))).toEqual({ text: 'One.' });
    expect(jsonBody(requestAt(requests, 1))).toEqual({
      text: 'Two.',
      reply: { in_reply_to_tweet_id: '1' },
    });
    expect(jsonBody(requestAt(requests, 2))).toEqual({
      text: 'Three.\n\nTry it.\n\n#edtech',
      reply: { in_reply_to_tweet_id: '2' },
    });

    expect(result.platformPostId).toBe('1');
    expect(result.platformUrl).toBe('https://x.com/i/status/1');
    expect((result.rawResponse as { ids: string[] }).ids).toEqual(['1', '2', '3']);
  });

  it('names the posts that already went out when a thread fails part-way', async () => {
    const { fetchImpl, requests } = mockFetch([
      jsonResponse({ data: { id: '1' } }, 201),
      jsonResponse({ data: { id: '2' } }, 201),
      jsonResponse({ title: 'Too Many Requests', detail: 'Too Many Requests' }, 429),
    ]);

    const error = await rejection(() =>
      new XProvider({ fetchImpl }).publish({
        ...textInput,
        contentType: 'THREAD',
        bodyText: 'One.\n\nTwo.\n\nThree.\n\nFour.',
      }),
    );

    // It stops at the failure instead of posting the rest out of order.
    expect(requests).toHaveLength(3);
    expect(error).toBeInstanceOf(PublishError);
    const publishError = error as PublishError;
    expect(publishError.partialPostIds).toEqual(['1', '2']);
    expect(publishError.message).toContain('post 3 of 4');
    expect(publishError.message).toContain('Already posted ids: 1, 2');
    expect(publishError.status).toBe(429);
    // Retrying the whole thread would duplicate posts 1 and 2.
    expect(publishError.retryable).toBe(false);
    expect(publishError.authExpired).toBe(false);
  });

  it('keeps partial ids when the transport itself fails mid-thread', async () => {
    const { fetchImpl } = mockFetch((_request, index) => {
      if (index === 1) throw new TypeError('fetch failed');
      return jsonResponse({ data: { id: '1' } }, 201);
    });

    const error = await rejection(() =>
      new XProvider({ fetchImpl }).publish({ ...textInput, contentType: 'THREAD', bodyText: 'One.\n\nTwo.' }),
    );

    expect(error).toBeInstanceOf(PublishError);
    expect((error as PublishError).partialPostIds).toEqual(['1']);
    expect((error as PublishError).status).toBe(0);
    expect((error as PublishError).message).toContain('fetch failed');
    expect((error as PublishError).cause).toBeInstanceOf(TypeError);
  });

  it('has no partial ids when the very first post fails', async () => {
    const { fetchImpl } = mockFetch([jsonResponse({ detail: 'Forbidden' }, 403)]);

    const error = await rejection(() =>
      new XProvider({ fetchImpl }).publish({ ...textInput, contentType: 'THREAD', bodyText: 'One.\n\nTwo.' }),
    );

    expect(error).toBeInstanceOf(PublishError);
    expect((error as PublishError).partialPostIds).toBeUndefined();
    expect((error as PublishError).status).toBe(403);
  });

  it('fails when a created post comes back without an id', async () => {
    const { fetchImpl } = mockFetch([jsonResponse({ data: {} }, 201)]);

    const error = await rejection(() => new XProvider({ fetchImpl }).publish(textInput));

    expect(error).toBeInstanceOf(PublishError);
    expect((error as PublishError).message).toContain('no post id');
  });

  it('refuses unsupported content without a request', async () => {
    const { fetchImpl, requests } = mockFetch([]);
    const provider = new XProvider({ fetchImpl });

    for (const input of [
      { ...textInput, accessToken: null },
      { ...textInput, contentType: 'SHORT_VIDEO' },
      { ...textInput, bodyText: null, hook: null },
    ]) {
      expect(await rejection(() => provider.publish(input))).toBeInstanceOf(ProviderNotConfiguredError);
    }
    expect(requests).toHaveLength(0);
  });
});

describe('XProvider.fetchMetrics', () => {
  it('maps public_metrics to normalized metrics', async () => {
    const publicMetrics = {
      impression_count: 2000,
      like_count: 40,
      reply_count: 6,
      retweet_count: 10,
      quote_count: 4,
      bookmark_count: 20,
    };
    const { fetchImpl, requests } = mockFetch([
      jsonResponse({ data: { id: '111', public_metrics: publicMetrics } }),
    ]);

    const metrics = await new XProvider({ fetchImpl }).fetchMetrics('111', { accessToken: 'x-token' });

    const request = requestAt(requests, 0);
    expect(request.url).toBe('https://api.x.com/2/tweets/111?tweet.fields=public_metrics');
    expect(request.method).toBe('GET');
    expect(request.headers.get('authorization')).toBe('Bearer x-token');
    expect(metrics).toEqual({
      views: 2000,
      likes: 40,
      comments: 6,
      shares: 14,
      saves: 20,
      clicks: 0,
      // (40 + 6 + 14 + 20) / 2000
      engagementRate: 4,
      raw: publicMetrics,
    });
  });

  it('reports a deleted post as not found', async () => {
    const { fetchImpl } = mockFetch([
      jsonResponse({ errors: [{ title: 'Not Found Error', detail: 'Could not find tweet.' }] }),
    ]);

    const error = await rejection(() =>
      new XProvider({ fetchImpl }).fetchMetrics('999', { accessToken: 'x-token' }),
    );

    expect(error).toBeInstanceOf(PublishError);
    expect((error as PublishError).status).toBe(404);
    expect((error as PublishError).message).toContain('999 was not found');
  });

  it('is unavailable without an access token', async () => {
    const { fetchImpl, requests } = mockFetch([]);

    await expect(new XProvider({ fetchImpl }).fetchMetrics('111')).rejects.toBeInstanceOf(
      MetricsUnavailableError,
    );
    expect(requests).toHaveLength(0);
  });
});
