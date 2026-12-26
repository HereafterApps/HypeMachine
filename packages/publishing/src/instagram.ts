// Copyright (c) 2026 Raahil Kulshreshtha
//
// Instagram Reels through Meta's official content publishing API, for a
// professional account linked to a Facebook Page. The video bytes are uploaded
// directly (resumable upload), so nothing has to be hosted publicly. Written
// against the documented API shapes; the live API has not been exercised yet.

import { engagementRate, type AnalyticsMetrics, type PublishResult } from '@hype/core';
import { MetricsUnavailableError, ProviderNotConfiguredError, PublishError } from './errors.js';
import { asRecord, asString, messageOf, resolveFetch, toCount } from './http.js';
import { GRAPH_URL, graphFetch } from './meta.js';
import { containsHashtag, containsText, firstNonEmpty, normalizeHashtags, truncateToLength } from './text.js';
import type { MetricsAuth, ProviderOptions, PublishInput, PublishingProvider } from './types.js';

// Documented Instagram limits.
export const INSTAGRAM_MAX_CAPTION = 2200;
export const INSTAGRAM_MAX_HASHTAGS = 30;
export const INSTAGRAM_MAX_VIDEO_BYTES = 300 * 1024 * 1024;

const METRICS = ['views', 'likes', 'comments', 'shares', 'saved'] as const;

export interface InstagramProviderOptions extends ProviderOptions {
  /** Wait between checks while Instagram processes the video. Default 30 seconds. */
  pollIntervalMs?: number;
  /** Give up waiting after this long. Meta advises no more than 5 minutes. */
  pollTimeoutMs?: number;
}

/**
 * Caption, CTA, hashtags, then the AI disclosure. When it is too long only the
 * leading text is shortened: the disclosure is never cut.
 */
export function buildInstagramCaption(input: PublishInput): string {
  const lead = firstNonEmpty(input.caption, input.title, input.hook) ?? '';
  const written = lead.match(/#[\p{L}\p{N}_]+/gu)?.length ?? 0;
  const tags = normalizeHashtags(input.hashtags)
    .filter((tag) => !containsHashtag(lead, tag))
    .slice(0, Math.max(0, INSTAGRAM_MAX_HASHTAGS - written));
  const cta = firstNonEmpty(input.cta);
  const tail = [cta && !containsText(lead, cta) ? cta : undefined, tags.join(' '), firstNonEmpty(input.disclosureText)]
    .filter((part): part is string => Boolean(part))
    .join('\n\n');
  if (!tail) return truncateToLength(lead, INSTAGRAM_MAX_CAPTION);
  const fitted = truncateToLength(lead, Math.max(0, INSTAGRAM_MAX_CAPTION - tail.length - 2));
  return fitted ? `${fitted}\n\n${tail}` : tail;
}

export class InstagramProvider implements PublishingProvider {
  readonly platform = 'INSTAGRAM' as const;
  private readonly fetchImpl: typeof fetch;
  private readonly pollIntervalMs: number;
  private readonly pollTimeoutMs: number;

  constructor(options: InstagramProviderOptions = {}) {
    this.fetchImpl = resolveFetch(options.fetchImpl);
    this.pollIntervalMs = options.pollIntervalMs ?? 30_000;
    this.pollTimeoutMs = options.pollTimeoutMs ?? 5 * 60_000;
  }

  /** Finished videos only; everything else is exported for a hand upload. */
  isConfigured(input: PublishInput): boolean {
    return (
      Boolean(input.accessToken) &&
      Boolean(input.accountExternalId) &&
      input.contentType === 'SHORT_VIDEO' &&
      Boolean(input.video)
    );
  }

  async publish(input: PublishInput): Promise<PublishResult> {
    const { accessToken, accountExternalId, video } = input;
    if (!accessToken || !accountExternalId) {
      throw new ProviderNotConfiguredError(this.platform, 'no connected account.');
    }
    if (input.contentType !== 'SHORT_VIDEO' || !video) {
      throw new ProviderNotConfiguredError(this.platform, 'only finished short videos can be posted.');
    }
    if (video.data.byteLength > INSTAGRAM_MAX_VIDEO_BYTES) {
      throw this.failure(0, 'The video is larger than the 300 MB Instagram accepts.');
    }
    const account = encodeURIComponent(accountExternalId);

    // Step 1: a container that holds the post until its video is processed.
    const container = await this.post(accessToken, `${account}/media`, 'post setup', {
      media_type: 'REELS',
      upload_type: 'resumable',
      caption: buildInstagramCaption(input),
      // Deliberate and unconditional: every persona video is AI-generated and
      // disclosing that is a hard product rule.
      is_ai_generated: 'true',
      // Same frame our own thumbnail is taken from; a custom cover image would
      // have to be on a public URL.
      thumb_offset: '1000',
    });
    const containerId = asString(container.id);
    const uploadUrl = asString(container.uri);
    if (!containerId || !uploadUrl) {
      throw this.failure(200, 'INSTAGRAM post setup returned no container id or upload address.');
    }
    this.assertMetaUploadUrl(uploadUrl);

    // Step 2: the video bytes, in one request.
    const upload = await graphFetch(this.platform, this.fetchImpl, uploadUrl, null, 'video upload', {
      method: 'POST',
      headers: {
        Authorization: `OAuth ${accessToken}`,
        offset: '0',
        file_size: String(video.data.byteLength),
        'Content-Type': 'application/octet-stream',
      },
      body: video.data,
    });
    if (upload.success !== true) {
      const detail = asString(asRecord(upload.debug_info)?.message) ?? 'no reason given';
      throw this.failure(200, `INSTAGRAM video upload was not accepted: ${detail}`);
    }

    // Step 3: nothing is public until this wait is over and step 4 runs.
    await this.waitUntilReady(containerId, accessToken);

    // Step 4: go live.
    const mediaId = await this.goLive(account, containerId, accessToken);

    let platformUrl: string | undefined;
    const rawResponse: Record<string, unknown> = { containerId, mediaId };
    try {
      platformUrl = asString((await this.get(accessToken, `${mediaId}?fields=permalink`, 'link lookup')).permalink);
    } catch (error) {
      // The post is live, so a missing link must not fail the publish.
      rawResponse.permalinkError = messageOf(error);
    }
    return { platformPostId: mediaId, platformUrl, rawResponse };
  }

  private async waitUntilReady(containerId: string, accessToken: string): Promise<void> {
    const deadline = Date.now() + this.pollTimeoutMs;
    for (;;) {
      const state = await this.get(accessToken, `${containerId}?fields=status_code,status`, 'processing check');
      const code = asString(state.status_code);
      if (code === 'FINISHED') return;
      if (code === 'ERROR' || code === 'EXPIRED') {
        throw this.failure(200, `INSTAGRAM could not process the video (${asString(state.status) ?? code}).`);
      }
      if (Date.now() + this.pollIntervalMs > deadline) {
        // Not published yet, so trying again later cannot create a duplicate.
        throw new PublishError({
          platform: this.platform,
          status: 0,
          retryable: true,
          message: 'INSTAGRAM is still processing the video. Nothing was posted; try again in a few minutes.',
        });
      }
      await new Promise((done) => setTimeout(done, this.pollIntervalMs));
    }
  }

  private async goLive(account: string, containerId: string, accessToken: string): Promise<string> {
    const unsure = (status: number, detail: string) =>
      this.failure(
        status,
        `INSTAGRAM did not confirm the post (${detail}). It may be live: check the account before retrying, to avoid a duplicate.`,
      );
    let published: Record<string, unknown>;
    try {
      published = await this.post(accessToken, `${account}/media_publish`, 'publish', { creation_id: containerId });
    } catch (error) {
      // A clear 4xx refusal means nothing went live. A dropped connection or a
      // server error does not say, so it must never be retried automatically.
      if (error instanceof PublishError && error.status >= 400 && error.status < 500) throw error;
      throw unsure(error instanceof PublishError ? error.status : 0, messageOf(error));
    }
    const mediaId = asString(published.id);
    if (!mediaId) throw unsure(200, 'no post id came back');
    return mediaId;
  }

  async fetchMetrics(platformPostId: string, auth?: MetricsAuth): Promise<AnalyticsMetrics> {
    const accessToken = auth?.accessToken;
    if (!accessToken) {
      throw new MetricsUnavailableError(this.platform, 'no access token for the connected account.');
    }
    const json = await this.get(
      accessToken,
      `${encodeURIComponent(platformPostId)}/insights?metric=${METRICS.join(',')}`,
      'metrics fetch',
    );
    const values = new Map<string, number>();
    for (const entry of Array.isArray(json.data) ? json.data : []) {
      const metric = asRecord(entry);
      const name = asString(metric?.name);
      const first = Array.isArray(metric?.values) ? asRecord(metric.values[0]) : undefined;
      if (name) values.set(name, toCount(first?.value));
    }
    if (values.size === 0) {
      // Documented: numbers can take up to 48 hours, and until then the list is
      // empty. Recording zeros would teach the learning loop something false.
      throw new MetricsUnavailableError(this.platform, 'Instagram has no numbers for this post yet.');
    }
    const counts = {
      views: values.get('views') ?? 0,
      likes: values.get('likes') ?? 0,
      comments: values.get('comments') ?? 0,
      shares: values.get('shares') ?? 0,
      saves: values.get('saved') ?? 0,
      clicks: 0,
    };
    return { ...counts, engagementRate: engagementRate(counts), raw: json };
  }

  private get(accessToken: string, path: string, action: string): Promise<Record<string, unknown>> {
    return graphFetch(this.platform, this.fetchImpl, `${GRAPH_URL}/${path}`, accessToken, action);
  }

  private post(
    accessToken: string,
    path: string,
    action: string,
    form: Record<string, string>,
  ): Promise<Record<string, unknown>> {
    return graphFetch(this.platform, this.fetchImpl, `${GRAPH_URL}/${path}`, accessToken, action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
    });
  }

  /** The upload address comes from a response and receives the token, so it must be Meta's. */
  private assertMetaUploadUrl(uploadUrl: string): void {
    let url: URL | undefined;
    try {
      url = new URL(uploadUrl);
    } catch {
      // Reported below as an unexpected address.
      url = undefined;
    }
    if (url?.protocol !== 'https:' || url.hostname !== 'rupload.facebook.com') {
      throw this.failure(
        200,
        `INSTAGRAM post setup returned an unexpected upload address (host "${url?.hostname ?? 'unparseable'}"); refusing to send the video and token there.`,
      );
    }
  }

  private failure(status: number, message: string): PublishError {
    return new PublishError({ platform: this.platform, status, retryable: false, message });
  }
}
