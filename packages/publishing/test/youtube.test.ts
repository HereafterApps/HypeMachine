// Copyright (c) 2026 Raahil Kulshreshtha

import { describe, expect, it } from 'vitest';
import {
  MetricsUnavailableError,
  ProviderNotConfiguredError,
  PublishError,
  YouTubeProvider,
  buildYouTubeDescription,
  buildYouTubeTitle,
  type PublishInput,
} from '../src/index.js';
import { baseInput, jsonBody, jsonResponse, mediaFile, mockFetch, rejection, requestAt } from './helpers.js';

const START_URL =
  'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status';
const SESSION_URL =
  'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&upload_id=session-1';

const video = mediaFile('final.mp4', 'video/mp4', 'fake-video-bytes');

const videoInput: PublishInput = {
  ...baseInput,
  contentType: 'SHORT_VIDEO',
  title: 'Why <tutors> should talk back',
  bodyText: null,
  caption: 'Learning should talk back.',
  hashtags: ['#edtech', 'AI'],
  cta: 'Try it.',
  disclosureText: 'Professor Steve is an AI persona.',
  accessToken: 'yt-token',
  video,
};

function sessionStarted(): Response {
  return new Response(null, { status: 200, headers: { Location: SESSION_URL } });
}

describe('YouTubeProvider.isConfigured', () => {
  const provider = new YouTubeProvider();

  it('needs both a token and the video bytes', () => {
    expect(provider.isConfigured(videoInput)).toBe(true);
    expect(provider.isConfigured({ ...videoInput, video: null })).toBe(false);
    expect(provider.isConfigured({ ...videoInput, accessToken: null })).toBe(false);
  });
});

describe('YouTubeProvider.publish', () => {
  it('opens a resumable session, uploads the bytes and returns the Shorts URL', async () => {
    const { fetchImpl, requests } = mockFetch([
      sessionStarted(),
      jsonResponse({ id: 'vid123', status: { uploadStatus: 'uploaded' } }, 201),
    ]);

    const result = await new YouTubeProvider({ fetchImpl }).publish(videoInput);

    expect(requests).toHaveLength(2);

    const start = requestAt(requests, 0);
    expect(start.url).toBe(START_URL);
    expect(start.method).toBe('POST');
    expect(start.headers.get('authorization')).toBe('Bearer yt-token');
    expect(start.headers.get('content-type')).toContain('application/json');
    expect(start.headers.get('x-upload-content-type')).toBe('video/mp4');
    expect(start.headers.get('x-upload-content-length')).toBe(String(video.data.byteLength));

    const resource = jsonBody(start);
    expect(resource.snippet.title).toBe('Why tutors should talk back');
    expect(resource.snippet.tags).toEqual(['edtech', 'AI']);
    expect(resource.snippet.categoryId).toBe('22');
    expect(resource.snippet.description).toBe(
      [
        'Learning should talk back.',
        'Try it.',
        '#edtech #AI #Shorts',
        'Professor Steve is an AI persona.',
      ].join('\n\n'),
    );
    expect(resource.status).toEqual({
      privacyStatus: 'public',
      selfDeclaredMadeForKids: false,
      containsSyntheticMedia: true,
    });

    const upload = requestAt(requests, 1);
    expect(upload.url).toBe(SESSION_URL);
    expect(upload.method).toBe('PUT');
    expect(upload.headers.get('authorization')).toBe('Bearer yt-token');
    expect(upload.headers.get('content-type')).toBe('video/mp4');
    expect(upload.body).toBe(video.data);

    expect(result.platformPostId).toBe('vid123');
    expect(result.platformUrl).toBe('https://www.youtube.com/shorts/vid123');
    expect(result.rawResponse).toEqual({
      video: { id: 'vid123', status: { uploadStatus: 'uploaded' } },
    });
  });

  it('uses platformOptions.privacyStatus and rejects unknown values before any request', async () => {
    const privateRun = mockFetch([sessionStarted(), jsonResponse({ id: 'vid123' }, 201)]);
    await new YouTubeProvider({ fetchImpl: privateRun.fetchImpl }).publish({
      ...videoInput,
      platformOptions: { privacyStatus: 'private' },
    });
    const status = jsonBody(requestAt(privateRun.requests, 0)).status;
    expect(status.privacyStatus).toBe('private');
    // The AI disclosure flag does not depend on visibility.
    expect(status.containsSyntheticMedia).toBe(true);

    const badRun = mockFetch([]);
    const error = await rejection(() =>
      new YouTubeProvider({ fetchImpl: badRun.fetchImpl }).publish({
        ...videoInput,
        platformOptions: { privacyStatus: 'privte' },
      }),
    );
    expect(error).toBeInstanceOf(ProviderNotConfiguredError);
    expect(badRun.requests).toHaveLength(0);
  });

  it('sets the thumbnail after the upload when one is present', async () => {
    const thumbnail = mediaFile('cover.png', 'image/png', 'thumbnail-bytes');
    const { fetchImpl, requests } = mockFetch([
      sessionStarted(),
      jsonResponse({ id: 'vid123' }, 201),
      jsonResponse({ kind: 'youtube#thumbnailSetResponse' }),
    ]);

    const result = await new YouTubeProvider({ fetchImpl }).publish({ ...videoInput, thumbnail });

    const request = requestAt(requests, 2);
    expect(request.url).toBe(
      'https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=vid123&uploadType=media',
    );
    expect(request.method).toBe('POST');
    expect(request.headers.get('authorization')).toBe('Bearer yt-token');
    expect(request.headers.get('content-type')).toBe('image/png');
    expect(request.body).toBe(thumbnail.data);
    expect(result.rawResponse).toEqual({
      video: { id: 'vid123' },
      thumbnail: { kind: 'youtube#thumbnailSetResponse' },
    });
  });

  it('treats a thumbnail failure as non-fatal and records it', async () => {
    const { fetchImpl, requests } = mockFetch([
      sessionStarted(),
      jsonResponse({ id: 'vid123' }, 201),
      jsonResponse({ error: { message: 'Channel is not verified for custom thumbnails.' } }, 403),
    ]);

    const result = await new YouTubeProvider({ fetchImpl }).publish({
      ...videoInput,
      thumbnail: mediaFile('cover.png', 'image/png', 'thumbnail-bytes'),
    });

    expect(requests).toHaveLength(3);
    expect(result.platformPostId).toBe('vid123');
    expect(result.platformUrl).toBe('https://www.youtube.com/shorts/vid123');
    const raw = result.rawResponse as { thumbnailError?: string; thumbnail?: unknown };
    expect(raw.thumbnailError).toContain('HTTP 403');
    expect(raw.thumbnailError).toContain('not verified for custom thumbnails');
    expect(raw.thumbnail).toBeUndefined();
  });

  it('fails when the session response has no Location header', async () => {
    const { fetchImpl, requests } = mockFetch([new Response(null, { status: 200 })]);

    const error = await rejection(() => new YouTubeProvider({ fetchImpl }).publish(videoInput));

    expect(error).toBeInstanceOf(PublishError);
    expect((error as PublishError).message).toContain('Location');
    expect(requests).toHaveLength(1);
  });

  it('refuses to send the video and token to a non-Google upload URL', async () => {
    const { fetchImpl, requests } = mockFetch([
      new Response(null, { status: 200, headers: { Location: 'https://evil.example/upload' } }),
    ]);

    const error = await rejection(() => new YouTubeProvider({ fetchImpl }).publish(videoInput));

    expect(error).toBeInstanceOf(PublishError);
    expect((error as PublishError).message).toContain('evil.example');
    expect(requests).toHaveLength(1);
  });

  it('fails without a request when the token, video or title is missing', async () => {
    const { fetchImpl, requests } = mockFetch([]);
    const provider = new YouTubeProvider({ fetchImpl });

    for (const input of [
      { ...videoInput, accessToken: null },
      { ...videoInput, video: null },
      { ...videoInput, title: null, hook: null, caption: null, bodyText: null },
    ]) {
      expect(await rejection(() => provider.publish(input))).toBeInstanceOf(ProviderNotConfiguredError);
    }
    expect(requests).toHaveLength(0);
  });
});

describe('YouTube text helpers', () => {
  it('caps the title at 100 characters and falls back to the hook, then the caption', () => {
    const long = buildYouTubeTitle({ ...videoInput, title: 'T'.repeat(150) });
    expect(long).toHaveLength(100);

    expect(buildYouTubeTitle({ ...videoInput, title: null, hook: 'The hook' })).toBe('The hook');
    expect(
      buildYouTubeTitle({ ...videoInput, title: null, hook: null, caption: 'First line\nSecond line' }),
    ).toBe('First line');
  });

  it('does not repeat #Shorts and falls back to the body when there is no caption', () => {
    const description = buildYouTubeDescription({
      ...videoInput,
      caption: null,
      bodyText: 'Body text.',
      hashtags: ['#shorts', '#edtech'],
      cta: null,
      disclosureText: null,
    });
    expect(description).toBe('Body text.\n\n#shorts #edtech');
  });

  it('shortens the caption, never the disclosure, when the description is too long', () => {
    const description = buildYouTubeDescription({ ...videoInput, caption: 'word '.repeat(2000) });

    expect(Buffer.byteLength(description, 'utf8')).toBeLessThanOrEqual(5000);
    expect(description.endsWith('#edtech #AI #Shorts\n\nProfessor Steve is an AI persona.')).toBe(true);
    expect(description).toContain('Try it.');
  });
});

describe('YouTubeProvider.fetchMetrics', () => {
  it('maps the statistics strings to normalized metrics', async () => {
    const { fetchImpl, requests } = mockFetch([
      jsonResponse({
        items: [{ id: 'vid123', statistics: { viewCount: '1000', likeCount: '50', commentCount: '7' } }],
      }),
    ]);

    const metrics = await new YouTubeProvider({ fetchImpl }).fetchMetrics('vid123', {
      accessToken: 'yt-token',
    });

    const request = requestAt(requests, 0);
    expect(request.url).toBe('https://www.googleapis.com/youtube/v3/videos?part=statistics&id=vid123');
    expect(request.method).toBe('GET');
    expect(request.headers.get('authorization')).toBe('Bearer yt-token');
    expect(metrics).toEqual({
      views: 1000,
      likes: 50,
      comments: 7,
      shares: 0,
      saves: 0,
      clicks: 0,
      engagementRate: 5.7,
      raw: { viewCount: '1000', likeCount: '50', commentCount: '7' },
    });
  });

  it('reports a missing video as not found', async () => {
    const { fetchImpl } = mockFetch([jsonResponse({ items: [] })]);

    const error = await rejection(() =>
      new YouTubeProvider({ fetchImpl }).fetchMetrics('gone', { accessToken: 'yt-token' }),
    );

    expect(error).toBeInstanceOf(PublishError);
    expect((error as PublishError).message).toContain('gone was not found');
    expect((error as PublishError).status).toBe(404);
    expect((error as PublishError).retryable).toBe(false);
  });

  it('is unavailable without an access token', async () => {
    const { fetchImpl, requests } = mockFetch([]);
    const provider = new YouTubeProvider({ fetchImpl });

    await expect(provider.fetchMetrics('vid123')).rejects.toBeInstanceOf(MetricsUnavailableError);
    await expect(provider.fetchMetrics('vid123', { accessToken: null })).rejects.toBeInstanceOf(
      MetricsUnavailableError,
    );
    expect(requests).toHaveLength(0);
  });
});
