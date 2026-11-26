// Copyright (c) 2026 Raahil Kulshreshtha
//
// YouTube Shorts publishing through the Data API v3 resumable upload
// protocol. Written against the documented API shapes; the live API has not
// been exercised from this code yet.

import { engagementRate, type AnalyticsMetrics, type PublishResult } from '@hype/core';
import { MetricsUnavailableError, ProviderNotConfiguredError, PublishError } from './errors.js';
import { asRecord, asString, expectOk, messageOf, readJson, resolveFetch, toCount } from './http.js';
import { firstNonEmpty, normalizeHashtags, truncateToBytes, truncateToLength } from './text.js';
import type { MetricsAuth, ProviderOptions, PublishInput, PublishingProvider } from './types.js';

const UPLOAD_URL =
  'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status';
const THUMBNAIL_URL = 'https://www.googleapis.com/upload/youtube/v3/thumbnails/set';
const VIDEOS_URL = 'https://www.googleapis.com/youtube/v3/videos';

// Documented YouTube limits.
const TITLE_MAX_LENGTH = 100;
const DESCRIPTION_MAX_BYTES = 5000;
const TAGS_MAX_LENGTH = 500;

/** "People & Blogs", the generic default category. */
const CATEGORY_ID = '22';

const PRIVACY_STATUSES = ['public', 'unlisted', 'private'] as const;
export type YouTubePrivacyStatus = (typeof PRIVACY_STATUSES)[number];

/** YouTube rejects angle brackets in titles, descriptions and tags. */
function stripAngleBrackets(text: string): string {
  return text.replace(/[<>]/g, '');
}

/** Video title: explicit title, else the hook, else the first line of the post text. */
export function buildYouTubeTitle(input: PublishInput): string | undefined {
  const source =
    firstNonEmpty(input.title, input.hook) ??
    firstNonEmpty(input.caption, input.bodyText)?.split('\n')[0];
  if (!source) return undefined;
  const cleaned = stripAngleBrackets(source).replace(/\s+/g, ' ').trim();
  return truncateToLength(cleaned, TITLE_MAX_LENGTH) || undefined;
}

/**
 * Description layout: caption (or body), CTA, hashtags (always including
 * #Shorts), then the AI disclosure on its own line. When the result would
 * exceed YouTube's limit only the leading text is shortened - the
 * disclosure is never cut.
 */
export function buildYouTubeDescription(input: PublishInput): string {
  const hashtags = normalizeHashtags(input.hashtags);
  if (!hashtags.some((tag) => tag.toLowerCase() === '#shorts')) hashtags.push('#Shorts');

  const tail = [firstNonEmpty(input.cta), hashtags.join(' '), firstNonEmpty(input.disclosureText)]
    .filter((part): part is string => Boolean(part))
    .map(stripAngleBrackets)
    .join('\n\n');

  const lead = stripAngleBrackets(firstNonEmpty(input.caption, input.bodyText) ?? '');
  if (!lead) return tail;

  const separator = '\n\n';
  const budget = DESCRIPTION_MAX_BYTES - Buffer.byteLength(tail + separator, 'utf8');
  const fittedLead = truncateToBytes(lead, Math.max(budget, 0));
  return fittedLead ? `${fittedLead}${separator}${tail}` : tail;
}

/** Hashtags without "#", capped to YouTube's combined tag length. */
function buildTags(hashtags: readonly string[]): string[] {
  const tags: string[] = [];
  let used = 0;
  for (const hashtag of normalizeHashtags(hashtags)) {
    const tag = stripAngleBrackets(hashtag.slice(1));
    if (!tag) continue;
    // Each tag after the first also costs one separator character.
    const cost = tag.length + (tags.length > 0 ? 1 : 0);
    if (used + cost > TAGS_MAX_LENGTH) break;
    tags.push(tag);
    used += cost;
  }
  return tags;
}

function resolvePrivacyStatus(input: PublishInput): YouTubePrivacyStatus {
  const requested = input.platformOptions?.privacyStatus;
  if (requested === undefined || requested === null) return 'public';
  if (PRIVACY_STATUSES.includes(requested as YouTubePrivacyStatus)) {
    return requested as YouTubePrivacyStatus;
  }
  // Never guess here: falling back to "public" could expose a video the
  // operator meant to keep private.
  throw new ProviderNotConfiguredError(
    'YOUTUBE',
    `platformOptions.privacyStatus must be one of ${PRIVACY_STATUSES.join(', ')}.`,
  );
}

/**
 * The upload session URL comes from a response header and receives the
 * bearer token, so it must point back at Google over HTTPS.
 */
function assertGoogleUploadUrl(sessionUrl: string, status: number): void {
  let host = '';
  let protocol = '';
  try {
    ({ hostname: host, protocol } = new URL(sessionUrl));
  } catch {
    // Reported below as an unexpected URL.
  }
  const isGoogleHost = host === 'googleapis.com' || host.endsWith('.googleapis.com');
  if (protocol !== 'https:' || !isGoogleHost) {
    throw new PublishError({
      platform: 'YOUTUBE',
      status,
      retryable: false,
      message: `YOUTUBE upload session returned an unexpected upload URL (host "${host || 'unparseable'}"); refusing to send the video and token there.`,
    });
  }
}

export class YouTubeProvider implements PublishingProvider {
  readonly platform = 'YOUTUBE' as const;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ProviderOptions = {}) {
    this.fetchImpl = resolveFetch(options.fetchImpl);
  }

  /** Needs a connected account and the finished video bytes. */
  isConfigured(input: PublishInput): boolean {
    return Boolean(input.accessToken) && Boolean(input.video);
  }

  async publish(input: PublishInput): Promise<PublishResult> {
    const { accessToken, video } = input;
    if (!accessToken) {
      throw new ProviderNotConfiguredError(this.platform, 'no connected account/token.');
    }
    if (!video) {
      throw new ProviderNotConfiguredError(this.platform, 'no video file to upload.');
    }
    const title = buildYouTubeTitle(input);
    if (!title) {
      throw new ProviderNotConfiguredError(
        this.platform,
        'a title, hook or caption is required for the video title.',
      );
    }

    const resource = {
      snippet: {
        title,
        description: buildYouTubeDescription(input),
        tags: buildTags(input.hashtags),
        categoryId: CATEGORY_ID,
      },
      status: {
        privacyStatus: resolvePrivacyStatus(input),
        selfDeclaredMadeForKids: false,
        // Deliberate and unconditional: every persona video is AI-generated
        // and disclosing that is a hard product rule.
        containsSyntheticMedia: true,
      },
    };

    // Step 1: open a resumable session; YouTube answers with the upload URL.
    const sessionResponse = await this.fetchImpl(UPLOAD_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': video.contentType,
        'X-Upload-Content-Length': String(video.data.byteLength),
      },
      body: JSON.stringify(resource),
    });
    await expectOk(this.platform, sessionResponse, 'upload session start');
    const sessionUrl = sessionResponse.headers.get('location');
    if (!sessionUrl) {
      throw new PublishError({
        platform: this.platform,
        status: sessionResponse.status,
        retryable: false,
        message: 'YOUTUBE upload session start did not return a Location header.',
      });
    }
    assertGoogleUploadUrl(sessionUrl, sessionResponse.status);

    // Step 2: send the bytes in a single request. Content-Length is set by
    // fetch from the body, so it is not repeated here.
    const uploadResponse = await this.fetchImpl(sessionUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': video.contentType,
      },
      body: video.data,
    });
    await expectOk(this.platform, uploadResponse, 'video upload');
    const uploaded = await readJson(this.platform, uploadResponse, 'video upload');
    const videoId = asString(uploaded.id);
    if (!videoId) {
      throw new PublishError({
        platform: this.platform,
        status: uploadResponse.status,
        retryable: false,
        message:
          'YOUTUBE video upload succeeded but the response had no video id; check the channel before retrying to avoid a duplicate.',
      });
    }

    const rawResponse: Record<string, unknown> = { video: uploaded };
    if (input.thumbnail) {
      // The video is already live, so a thumbnail problem (for example a
      // channel that is not verified for custom thumbnails) must not fail
      // the publish. It is recorded for the operator instead.
      try {
        rawResponse.thumbnail = await this.setThumbnail(accessToken, videoId, input.thumbnail);
      } catch (error) {
        rawResponse.thumbnailError = messageOf(error);
      }
    }
    // input.subtitles is not uploaded: the captions endpoint needs the
    // youtube.force-ssl scope, which the OAuth helper does not request.

    return {
      platformPostId: videoId,
      platformUrl: `https://www.youtube.com/shorts/${videoId}`,
      rawResponse,
    };
  }

  private async setThumbnail(
    accessToken: string,
    videoId: string,
    thumbnail: NonNullable<PublishInput['thumbnail']>,
  ): Promise<Record<string, unknown>> {
    const url = `${THUMBNAIL_URL}?videoId=${encodeURIComponent(videoId)}&uploadType=media`;
    const response = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': thumbnail.contentType,
      },
      body: thumbnail.data,
    });
    await expectOk(this.platform, response, 'thumbnail upload');
    return readJson(this.platform, response, 'thumbnail upload');
  }

  async fetchMetrics(platformPostId: string, auth?: MetricsAuth): Promise<AnalyticsMetrics> {
    const accessToken = auth?.accessToken;
    if (!accessToken) {
      throw new MetricsUnavailableError(this.platform, 'no access token for the connected account.');
    }
    const url = `${VIDEOS_URL}?part=statistics&id=${encodeURIComponent(platformPostId)}`;
    const response = await this.fetchImpl(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    await expectOk(this.platform, response, 'metrics fetch');
    const json = await readJson(this.platform, response, 'metrics fetch');

    const items: unknown[] = Array.isArray(json.items) ? json.items : [];
    const item = asRecord(items[0]);
    if (!item) {
      // YouTube answers 200 with an empty list for unknown ids; surface it
      // as a 404 so callers can tell "gone" from "temporarily failing".
      throw new PublishError({
        platform: this.platform,
        status: 404,
        retryable: false,
        message: `YOUTUBE video ${platformPostId} was not found (deleted, or not visible to this account).`,
      });
    }

    // Statistics arrive as numeric strings; likeCount is absent when the
    // owner hides likes.
    const statistics = asRecord(item.statistics) ?? {};
    const counts = {
      views: toCount(statistics.viewCount),
      likes: toCount(statistics.likeCount),
      comments: toCount(statistics.commentCount),
      shares: 0,
      saves: 0,
      clicks: 0,
    };
    return { ...counts, engagementRate: engagementRate(counts), raw: statistics };
  }
}
