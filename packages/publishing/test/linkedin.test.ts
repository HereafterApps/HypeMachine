// Copyright (c) 2026 Raahil Kulshreshtha

import { describe, expect, it } from 'vitest';
import {
  LINKEDIN_API_VERSION,
  LinkedInProvider,
  MetricsUnavailableError,
  ProviderNotConfiguredError,
  PublishError,
  buildLinkedInCommentary,
  escapeLinkedInText,
  type PublishInput,
} from '../src/index.js';
import { baseInput, jsonBody, mockFetch, rejection, requestAt } from './helpers.js';

const POST_ID = 'urn:li:share:6844785523593134080';

const textInput: PublishInput = {
  ...baseInput,
  accessToken: 'li-token',
  accountExternalId: 'abc123',
  disclosureText: 'Professor Steve is an AI persona.',
};

function created(): Response {
  return new Response(null, { status: 201, headers: { 'x-restli-id': POST_ID } });
}

describe('LinkedInProvider.isConfigured', () => {
  const provider = new LinkedInProvider();

  it('needs a token, the member id and text content', () => {
    expect(provider.isConfigured(textInput)).toBe(true);
    expect(provider.isConfigured({ ...textInput, contentType: 'THREAD' })).toBe(true);

    expect(provider.isConfigured({ ...textInput, accessToken: null })).toBe(false);
    expect(provider.isConfigured({ ...textInput, accountExternalId: null })).toBe(false);
    expect(provider.isConfigured({ ...textInput, contentType: 'SHORT_VIDEO' })).toBe(false);
    expect(provider.isConfigured({ ...textInput, bodyText: null })).toBe(false);
  });
});

describe('LinkedIn text helpers', () => {
  it('appends the CTA, hashtags and disclosure that the body does not already contain', () => {
    expect(buildLinkedInCommentary(textInput)).toBe(
      ['Learning should talk back.', 'Try it.', '#edtech', 'Professor Steve is an AI persona.'].join(
        '\n\n',
      ),
    );
    expect(
      buildLinkedInCommentary({
        ...textInput,
        bodyText: 'Learning should talk back. Try it. #edtech Professor Steve is an AI persona.',
      }),
    ).toBe('Learning should talk back. Try it. #edtech Professor Steve is an AI persona.');
  });

  it('escapes reserved characters but leaves hashtags intact', () => {
    expect(escapeLinkedInText('Try (it) now_ [free] #edtech #my_tag')).toBe(
      'Try \\(it\\) now\\_ \\[free\\] #edtech #my_tag',
    );
    expect(escapeLinkedInText('a|b {c} @d <e> *f* ~g~ back\\slash # alone')).toBe(
      'a\\|b \\{c\\} \\@d \\<e\\> \\*f\\* \\~g\\~ back\\\\slash \\# alone',
    );
  });
});

describe('LinkedInProvider.publish', () => {
  it('creates a member post and reads the id from the x-restli-id header', async () => {
    const { fetchImpl, requests } = mockFetch([created()]);

    const result = await new LinkedInProvider({ fetchImpl }).publish(textInput);

    expect(requests).toHaveLength(1);
    const request = requestAt(requests, 0);
    expect(request.url).toBe('https://api.linkedin.com/rest/posts');
    expect(request.method).toBe('POST');
    expect(request.headers.get('authorization')).toBe('Bearer li-token');
    expect(request.headers.get('content-type')).toBe('application/json');
    expect(request.headers.get('linkedin-version')).toBe(LINKEDIN_API_VERSION);
    expect(request.headers.get('x-restli-protocol-version')).toBe('2.0.0');
    expect(jsonBody(request)).toEqual({
      author: 'urn:li:person:abc123',
      commentary:
        'Learning should talk back.\n\nTry it.\n\n#edtech\n\nProfessor Steve is an AI persona.',
      visibility: 'PUBLIC',
      distribution: {
        feedDistribution: 'MAIN_FEED',
        targetEntities: [],
        thirdPartyDistributionChannels: [],
      },
      lifecycleState: 'PUBLISHED',
      isReshareDisabledByAuthor: false,
    });

    expect(result.platformPostId).toBe(POST_ID);
    expect(result.platformUrl).toBe(`https://www.linkedin.com/feed/update/${POST_ID}`);
    expect(result.rawResponse).toEqual({ id: POST_ID, status: 201, body: null });
  });

  it('uses an author urn as-is and escapes the commentary', async () => {
    const { fetchImpl, requests } = mockFetch([created()]);

    await new LinkedInProvider({ fetchImpl }).publish({
      ...textInput,
      accountExternalId: 'urn:li:organization:5515715',
      bodyText: 'Tutors (the good ones) talk back.',
      cta: null,
      hashtags: [],
      disclosureText: null,
    });

    const body = jsonBody(requestAt(requests, 0));
    expect(body.author).toBe('urn:li:organization:5515715');
    expect(body.commentary).toBe('Tutors \\(the good ones\\) talk back.');
  });

  it('sends the API version given to the constructor', async () => {
    const { fetchImpl, requests } = mockFetch([created()]);

    await new LinkedInProvider({ fetchImpl, apiVersion: '202701' }).publish(textInput);

    expect(requestAt(requests, 0).headers.get('linkedin-version')).toBe('202701');
  });

  it('pins a YYYYMM version by default', () => {
    expect(LINKEDIN_API_VERSION).toMatch(/^\d{6}$/);
  });

  it('fails when the created post has no id header', async () => {
    const { fetchImpl } = mockFetch([new Response(null, { status: 201 })]);

    const error = await rejection(() => new LinkedInProvider({ fetchImpl }).publish(textInput));

    expect(error).toBeInstanceOf(PublishError);
    expect((error as PublishError).message).toContain('x-restli-id');
  });

  it('refuses unsupported content without a request', async () => {
    const { fetchImpl, requests } = mockFetch([]);
    const provider = new LinkedInProvider({ fetchImpl });

    for (const input of [
      { ...textInput, accessToken: null },
      { ...textInput, accountExternalId: null },
      { ...textInput, contentType: 'IMAGE_CAROUSEL' },
      { ...textInput, bodyText: null },
    ]) {
      expect(await rejection(() => provider.publish(input))).toBeInstanceOf(ProviderNotConfiguredError);
    }
    expect(requests).toHaveLength(0);
  });
});

describe('LinkedInProvider.fetchMetrics', () => {
  it('is unavailable: member analytics need a partner-only scope', async () => {
    const { fetchImpl, requests } = mockFetch([]);

    const error = await rejection(() => new LinkedInProvider({ fetchImpl }).fetchMetrics());

    expect(error).toBeInstanceOf(MetricsUnavailableError);
    expect((error as Error).message).toContain('partner-only');
    expect(requests).toHaveLength(0);
  });
});
