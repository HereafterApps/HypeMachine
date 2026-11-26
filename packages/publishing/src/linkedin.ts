// Copyright (c) 2026 Raahil Kulshreshtha
//
// LinkedIn member text posts through the versioned Posts API. Written
// against the documented API shapes; the live API has not been exercised
// from this code yet.

import type { AnalyticsMetrics, PublishResult } from '@hype/core';
import { MetricsUnavailableError, ProviderNotConfiguredError, PublishError } from './errors.js';
import { expectOk, readBodyText, resolveFetch, trimBody } from './http.js';
import { containsHashtag, containsText, firstNonEmpty, normalizeHashtags } from './text.js';
import type { ProviderOptions, PublishInput, PublishingProvider } from './types.js';

const POSTS_URL = 'https://api.linkedin.com/rest/posts';

/**
 * Value of the LinkedIn-Version header (YYYYMM). LinkedIn retires each
 * monthly version about a year after release and rejects retired ones, so
 * this needs a bump roughly once a year. Override per provider with the
 * apiVersion constructor option.
 */
export const LINKEDIN_API_VERSION = '202611';

const TEXT_CONTENT_TYPES = ['TEXT_POST', 'THREAD'];

export interface LinkedInProviderOptions extends ProviderOptions {
  /** Overrides LINKEDIN_API_VERSION. */
  apiVersion?: string;
}

/**
 * The commentary field is parsed as LinkedIn's "little" text format, where
 * | { } @ [ ] ( ) < > # \ * _ ~ are markup. Left unescaped they can cut the
 * post short or get it rejected, so each is backslash-escaped - except the
 * "#" (and word characters) of a real hashtag, which must stay intact to
 * render as a hashtag.
 */
export function escapeLinkedInText(text: string): string {
  return text.replace(/#[\p{L}\p{N}_]+|[\\|{}@[\]()<>#*_~]/gu, (match) =>
    match.length > 1 ? match : `\\${match}`,
  );
}

/**
 * Post text: body (or caption, or hook), then the CTA, hashtags and AI
 * disclosure, each added only when the text does not already contain it.
 * Returned unescaped; publish() escapes it.
 */
export function buildLinkedInCommentary(input: PublishInput): string {
  const body = firstNonEmpty(input.bodyText, input.caption, input.hook) ?? '';
  if (!body) return '';
  const parts = [body];

  const cta = firstNonEmpty(input.cta);
  if (cta && !containsText(body, cta)) parts.push(cta);

  const missingTags = normalizeHashtags(input.hashtags).filter((tag) => !containsHashtag(body, tag));
  if (missingTags.length > 0) parts.push(missingTags.join(' '));

  const disclosure = firstNonEmpty(input.disclosureText);
  if (disclosure && !containsText(body, disclosure)) parts.push(disclosure);

  return parts.join('\n\n');
}

export class LinkedInProvider implements PublishingProvider {
  readonly platform = 'LINKEDIN' as const;
  private readonly fetchImpl: typeof fetch;
  private readonly apiVersion: string;

  constructor(options: LinkedInProviderOptions = {}) {
    this.fetchImpl = resolveFetch(options.fetchImpl);
    this.apiVersion = options.apiVersion ?? LINKEDIN_API_VERSION;
  }

  /** Text only: a connected account, its member id and something to say. */
  isConfigured(input: PublishInput): boolean {
    return (
      Boolean(input.accessToken) &&
      Boolean(input.accountExternalId) &&
      TEXT_CONTENT_TYPES.includes(input.contentType) &&
      Boolean(buildLinkedInCommentary(input))
    );
  }

  async publish(input: PublishInput): Promise<PublishResult> {
    const { accessToken, accountExternalId } = input;
    if (!accessToken) {
      throw new ProviderNotConfiguredError(this.platform, 'no connected account/token.');
    }
    if (!accountExternalId) {
      throw new ProviderNotConfiguredError(
        this.platform,
        'the connected account has no member id for the author urn.',
      );
    }
    if (!TEXT_CONTENT_TYPES.includes(input.contentType)) {
      throw new ProviderNotConfiguredError(
        this.platform,
        `content type ${input.contentType} is not supported; only TEXT_POST and THREAD are.`,
      );
    }
    const commentary = buildLinkedInCommentary(input);
    if (!commentary) {
      throw new ProviderNotConfiguredError(this.platform, 'there is no text to post.');
    }

    const payload = {
      author: accountExternalId.startsWith('urn:')
        ? accountExternalId
        : `urn:li:person:${accountExternalId}`,
      commentary: escapeLinkedInText(commentary),
      visibility: 'PUBLIC',
      distribution: {
        feedDistribution: 'MAIN_FEED',
        targetEntities: [],
        thirdPartyDistributionChannels: [],
      },
      lifecycleState: 'PUBLISHED',
      isReshareDisabledByAuthor: false,
    };

    const response = await this.fetchImpl(POSTS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        'LinkedIn-Version': this.apiVersion,
        'X-Restli-Protocol-Version': '2.0.0',
      },
      body: JSON.stringify(payload),
    });
    await expectOk(this.platform, response, 'post');

    // A created post answers 201 with an empty body; the id (a share or
    // ugcPost urn) is only in this header.
    const postId = response.headers.get('x-restli-id');
    if (!postId) {
      throw new PublishError({
        platform: this.platform,
        status: response.status,
        retryable: false,
        message:
          'LINKEDIN post succeeded but the response had no x-restli-id header; check the profile before retrying to avoid a duplicate.',
      });
    }

    return {
      platformPostId: postId,
      platformUrl: `https://www.linkedin.com/feed/update/${postId}`,
      rawResponse: {
        id: postId,
        status: response.status,
        body: trimBody(await readBodyText(response)) || null,
      },
    };
  }

  async fetchMetrics(): Promise<AnalyticsMetrics> {
    // Member post analytics need the r_member_postAnalytics scope, which
    // LinkedIn grants to approved partner apps only. Operators enter these
    // metrics by hand, the same way as for manual exports.
    throw new MetricsUnavailableError(
      this.platform,
      'member post analytics require a partner-only LinkedIn scope.',
    );
  }
}
