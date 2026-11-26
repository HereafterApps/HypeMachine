// Copyright (c) 2026 Raahil Kulshreshtha
//
// X (Twitter) text publishing through API v2. Written against the
// documented API shapes; the live API has not been exercised from this code
// yet.

import { engagementRate, type AnalyticsMetrics, type PublishResult } from '@hype/core';
import { MetricsUnavailableError, ProviderNotConfiguredError, PublishError } from './errors.js';
import { asRecord, asString, expectOk, messageOf, readJson, resolveFetch, toCount } from './http.js';
import { containsHashtag, containsText, firstNonEmpty, normalizeHashtags } from './text.js';
import type { MetricsAuth, ProviderOptions, PublishInput, PublishingProvider } from './types.js';

const POSTS_URL = 'https://api.x.com/2/tweets';

export const X_MAX_POST_LENGTH = 280;
/** Every link is rewritten to a t.co URL, so it always costs this much. */
export const X_URL_WEIGHT = 23;

const TEXT_CONTENT_TYPES = ['TEXT_POST', 'THREAD'];

// A link ends before any trailing sentence punctuation.
const URL_PATTERN = /https?:\/\/\S+?(?=[.,;:!?)\]'"]*(?:\s|$))/gi;

/** Code point ranges X counts as one character; everything else counts as two. */
const SINGLE_WEIGHT_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0, 4351],
  [8192, 8205],
  [8208, 8223],
  [8242, 8247],
];

/**
 * Length of a post the way X counts it, simplified:
 * - each http(s) link counts as 23 characters, whatever its real length;
 * - Latin-range characters count 1, everything else (CJK, emoji) counts 2.
 * Known gaps, both rare for our copy: bare domains without a scheme are
 * counted literally (X counts them as links), and multi-code-point emoji
 * are over-counted, which only ever leaves spare room.
 */
export function xWeightedLength(text: string): number {
  let length = 0;
  const withoutLinks = text.normalize('NFC').replace(URL_PATTERN, () => {
    length += X_URL_WEIGHT;
    return '';
  });
  for (const char of withoutLinks) {
    const codePoint = char.codePointAt(0) ?? 0;
    const single = SINGLE_WEIGHT_RANGES.some(([start, end]) => codePoint >= start && codePoint <= end);
    length += single ? 1 : 2;
  }
  return length;
}

function fits(text: string): boolean {
  return xWeightedLength(text) <= X_MAX_POST_LENGTH;
}

/**
 * Adds the CTA and hashtags to a post, each only when it is not already in
 * the body and the post still fits. The CTA is all-or-nothing; hashtags are
 * added in order until the next one would not fit.
 */
function appendExtras(post: string, body: string, input: PublishInput): string {
  let result = post;
  let context = body;

  const cta = firstNonEmpty(input.cta);
  if (cta && !containsText(context, cta) && fits(`${result}\n\n${cta}`)) {
    result = `${result}\n\n${cta}`;
    context = `${context}\n${cta}`;
  }

  let tagLine = '';
  for (const tag of normalizeHashtags(input.hashtags)) {
    if (containsHashtag(context, tag)) continue;
    const nextLine = tagLine ? `${tagLine} ${tag}` : tag;
    if (!fits(`${result}\n\n${nextLine}`)) break;
    tagLine = nextLine;
  }
  return tagLine ? `${result}\n\n${tagLine}` : result;
}

/** Text of a single post: body (or hook) plus CTA and hashtags when they fit. */
export function buildXPostText(input: PublishInput): string {
  const body = firstNonEmpty(input.bodyText, input.hook) ?? '';
  return body ? appendExtras(body, body, input) : '';
}

/** Hard split for a single "word" that is itself over the limit. */
function splitOversizedWord(word: string): string[] {
  const pieces: string[] = [];
  let current = '';
  for (const char of word) {
    if (current && !fits(current + char)) {
      pieces.push(current);
      current = char;
    } else {
      current += char;
    }
  }
  if (current) pieces.push(current);
  return pieces;
}

/** Greedily packs units (sentences or words) into posts that fit. */
function packUnits(units: string[]): string[] {
  const posts: string[] = [];
  let current = '';
  for (const unit of units) {
    const candidate = current ? `${current} ${unit}` : unit;
    if (fits(candidate)) {
      current = candidate;
    } else {
      if (current) posts.push(current);
      current = unit;
    }
  }
  if (current) posts.push(current);
  return posts;
}

/** Splits one over-long paragraph at sentence boundaries, then at words. */
function splitParagraph(paragraph: string): string[] {
  const units = paragraph
    .split(/(?<=[.!?])\s+/)
    .flatMap((sentence) => {
      if (fits(sentence)) return [sentence];
      const words = sentence.split(/\s+/).flatMap((word) => (fits(word) ? [word] : splitOversizedWord(word)));
      return packUnits(words);
    })
    .filter((unit) => unit.length > 0);
  return packUnits(units);
}

/**
 * Splits a thread body into posts: one per blank-line-separated paragraph,
 * with paragraphs over 280 characters split further.
 */
export function splitXThread(body: string): string[] {
  return body
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0)
    .flatMap((paragraph) => (fits(paragraph) ? [paragraph] : splitParagraph(paragraph)));
}

/** Posts of a thread; the CTA and hashtags go on the last post when they fit. */
export function buildXThread(input: PublishInput): string[] {
  const body = firstNonEmpty(input.bodyText, input.hook) ?? '';
  const posts = splitXThread(body);
  const last = posts[posts.length - 1];
  if (last === undefined) return [];
  posts[posts.length - 1] = appendExtras(last, body, input);
  return posts;
}

export class XProvider implements PublishingProvider {
  readonly platform = 'X' as const;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ProviderOptions = {}) {
    this.fetchImpl = resolveFetch(options.fetchImpl);
  }

  /** Text only: a connected account, a text content type and something to say. */
  isConfigured(input: PublishInput): boolean {
    return (
      Boolean(input.accessToken) &&
      TEXT_CONTENT_TYPES.includes(input.contentType) &&
      Boolean(firstNonEmpty(input.bodyText, input.hook))
    );
  }

  async publish(input: PublishInput): Promise<PublishResult> {
    const { accessToken } = input;
    if (!accessToken) {
      throw new ProviderNotConfiguredError(this.platform, 'no connected account/token.');
    }
    if (!TEXT_CONTENT_TYPES.includes(input.contentType)) {
      throw new ProviderNotConfiguredError(
        this.platform,
        `content type ${input.contentType} is not supported; only TEXT_POST and THREAD are.`,
      );
    }
    // A single post over the limit is sent as-is and left for X to accept
    // or reject (long posts are allowed on paid accounts); it is never
    // silently truncated.
    const posts = input.contentType === 'THREAD' ? buildXThread(input) : [buildXPostText(input)];
    if (posts.length === 0 || !posts[0]) {
      throw new ProviderNotConfiguredError(this.platform, 'there is no text to post.');
    }

    const ids: string[] = [];
    const responses: unknown[] = [];
    for (const [index, text] of posts.entries()) {
      try {
        const created = await this.createPost(accessToken, text, ids[ids.length - 1]);
        ids.push(created.id);
        responses.push(created.response);
      } catch (error) {
        if (ids.length === 0) throw error;
        // Part of the thread is already public. Retrying the whole thread
        // would post the first part twice, so this is never retryable: the
        // operator has to remove the posted part first.
        const cause = error instanceof PublishError ? error : undefined;
        throw new PublishError({
          platform: this.platform,
          status: cause?.status ?? 0,
          retryable: false,
          authExpired: cause?.authExpired ?? false,
          partialPostIds: ids,
          message: `X thread failed at post ${index + 1} of ${posts.length} (${messageOf(error)}). Already posted ids: ${ids.join(', ')} - delete these before retrying.`,
          cause: error,
        });
      }
    }

    const firstId = ids[0];
    if (firstId === undefined) {
      // Unreachable: the loop either pushed an id or threw.
      throw new PublishError({ platform: this.platform, status: 0, message: 'X publish produced no post id.' });
    }
    return {
      platformPostId: firstId,
      platformUrl: buildXPostUrl(input.accountHandle, firstId),
      rawResponse: { ids, responses },
    };
  }

  private async createPost(
    accessToken: string,
    text: string,
    replyToId: string | undefined,
  ): Promise<{ id: string; response: Record<string, unknown> }> {
    const payload: Record<string, unknown> = { text };
    if (replyToId) payload.reply = { in_reply_to_tweet_id: replyToId };

    const response = await this.fetchImpl(POSTS_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    await expectOk(this.platform, response, 'post');
    const json = await readJson(this.platform, response, 'post');
    const id = asString(asRecord(json.data)?.id);
    if (!id) {
      throw new PublishError({
        platform: this.platform,
        status: response.status,
        retryable: false,
        message:
          'X post succeeded but the response had no post id; check the account before retrying to avoid a duplicate.',
      });
    }
    return { id, response: json };
  }

  /** Metrics of one post; for a thread that is the first post. */
  async fetchMetrics(platformPostId: string, auth?: MetricsAuth): Promise<AnalyticsMetrics> {
    const accessToken = auth?.accessToken;
    if (!accessToken) {
      throw new MetricsUnavailableError(this.platform, 'no access token for the connected account.');
    }
    const url = `${POSTS_URL}/${encodeURIComponent(platformPostId)}?tweet.fields=public_metrics`;
    const response = await this.fetchImpl(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    await expectOk(this.platform, response, 'metrics fetch');
    const json = await readJson(this.platform, response, 'metrics fetch');

    const data = asRecord(json.data);
    if (!data) {
      // X answers 200 with an "errors" list (and no data) for deleted or
      // hidden posts; surface it as a 404 like a missing YouTube video.
      throw new PublishError({
        platform: this.platform,
        status: 404,
        retryable: false,
        message: `X post ${platformPostId} was not found (deleted, or not visible to this account).`,
      });
    }

    const metrics = asRecord(data.public_metrics) ?? {};
    const counts = {
      views: toCount(metrics.impression_count),
      likes: toCount(metrics.like_count),
      comments: toCount(metrics.reply_count),
      shares: toCount(metrics.retweet_count) + toCount(metrics.quote_count),
      saves: toCount(metrics.bookmark_count),
      clicks: 0,
    };
    return { ...counts, engagementRate: engagementRate(counts), raw: metrics };
  }
}

/** Public URL of a post; "i" is X's handle-less path when the handle is unknown. */
export function buildXPostUrl(handle: string | null | undefined, postId: string): string {
  const cleaned = handle?.trim().replace(/^@+/, '') ?? '';
  const owner = /^[A-Za-z0-9_]+$/.test(cleaned) ? cleaned : 'i';
  return `https://x.com/${owner}/status/${postId}`;
}
