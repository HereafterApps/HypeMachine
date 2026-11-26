// Copyright (c) 2026 Raahil Kulshreshtha

import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DisabledRenderer,
  ElevenLabsVoiceProvider,
  FallbackVoiceProvider,
  FfmpegRenderer,
  HeyGenAvatarProvider,
  SilentVoiceProvider,
  SystemTtsVoiceProvider,
  VideoPipelineError,
  createVideoPipeline,
  describeVideoProviders,
  mapHeyGenStatus,
  selectVideoProviders,
  type MediaInfo,
  type VoiceProvider,
  type VoiceResult,
} from '../src/index.js';

const tempDir = () => mkdtempSync(join(tmpdir(), 'hype-video-test-'));

interface RecordedCall {
  url: string;
  init: RequestInit;
}

/** A fetch stand-in that records each call and answers from a queue of responses. */
function mockFetch(...responses: Array<Response | Error>) {
  const calls: RecordedCall[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses.shift();
    if (!next) throw new Error('mockFetch: no response queued');
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const headersOf = (call: RecordedCall | undefined) => (call?.init.headers ?? {}) as Record<string, string>;
const bodyOf = (call: RecordedCall | undefined) => JSON.parse(String(call?.init.body)) as Record<string, any>;

const audioInfo = (durationSec: number): MediaInfo => ({
  durationSec,
  width: null,
  height: null,
  hasVideo: false,
  hasAudio: true,
});

async function rejection(promise: Promise<unknown>): Promise<VideoPipelineError> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(VideoPipelineError);
  return error as VideoPipelineError;
}

describe('SilentVoiceProvider', () => {
  it('returns timing only', async () => {
    const provider = new SilentVoiceProvider();
    expect(await provider.isAvailable()).toBe(true);
    const text = Array.from({ length: 26 }, () => 'word').join(' ');
    expect(await provider.generate({ text, outDir: tempDir() })).toEqual({
      audioPath: null,
      durationSec: 10,
      provider: 'silent',
      costUsd: 0,
    });
  });
});

describe('ElevenLabsVoiceProvider', () => {
  const mp3 = new Uint8Array([0xff, 0xfb, 0x90, 0x00, 1, 2, 3, 4]);
  const audioResponse = () => new Response(mp3, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });

  it('posts the documented request and writes the mp3', async () => {
    const { fetchImpl, calls } = mockFetch(audioResponse());
    const outDir = tempDir();
    const provider = new ElevenLabsVoiceProvider({
      apiKey: 'test-key',
      defaultVoiceId: 'default-voice',
      fetchImpl,
      probe: async () => audioInfo(4.2),
    });
    const text = 'Hello from the persona.';
    const result = await provider.generate({ text, voiceId: 'voice 123', outDir });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://api.elevenlabs.io/v1/text-to-speech/voice%20123');
    expect(calls[0]?.init.method).toBe('POST');
    expect(headersOf(calls[0])).toMatchObject({
      'xi-api-key': 'test-key',
      'Content-Type': 'application/json',
      Accept: 'audio/mpeg',
    });
    expect(bodyOf(calls[0])).toEqual({ text, model_id: 'eleven_multilingual_v2' });
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);

    expect(result.audioPath).toBe(join(outDir, 'voice.mp3'));
    expect([...readFileSync(join(outDir, 'voice.mp3'))]).toEqual([...mp3]);
    expect(result.durationSec).toBe(4.2);
    expect(result.provider).toBe('elevenlabs');
    expect(result.costUsd).toBeCloseTo(text.length * 0.00003, 10);
  });

  it('uses the default voice, a custom model, and sends speed as a voice setting', async () => {
    const { fetchImpl, calls } = mockFetch(audioResponse());
    const provider = new ElevenLabsVoiceProvider({
      apiKey: 'k',
      defaultVoiceId: 'default-voice',
      modelId: 'eleven_turbo_v2_5',
      fetchImpl,
      probe: async () => audioInfo(2),
    });
    await provider.generate({ text: 'Hi there', speed: 5, outDir: tempDir() });
    expect(calls[0]?.url).toBe('https://api.elevenlabs.io/v1/text-to-speech/default-voice');
    expect(bodyOf(calls[0])).toEqual({
      text: 'Hi there',
      model_id: 'eleven_turbo_v2_5',
      voice_settings: { speed: 1.2 },
    });
  });

  it('estimates the duration when ffprobe is not installed', async () => {
    const { fetchImpl } = mockFetch(audioResponse());
    const provider = new ElevenLabsVoiceProvider({ apiKey: 'k', defaultVoiceId: 'v', fetchImpl, probe: async () => null });
    const text = Array.from({ length: 52 }, () => 'word').join(' ');
    expect((await provider.generate({ text, outDir: tempDir() })).durationSec).toBe(20);
  });

  it('maps HTTP failures to VOICE errors, retryable only for 429 and 5xx', async () => {
    const cases: Array<[number, boolean]> = [
      [429, true],
      [500, true],
      [503, true],
      [401, false],
      [422, false],
    ];
    for (const [status, retryable] of cases) {
      const { fetchImpl } = mockFetch(json({ detail: { status: 'quota_exceeded', message: 'x'.repeat(900) } }, status));
      const provider = new ElevenLabsVoiceProvider({ apiKey: 'k', defaultVoiceId: 'v', fetchImpl });
      const error = await rejection(provider.generate({ text: 'Hi', outDir: tempDir() }));
      expect(error.stage).toBe('VOICE');
      expect(error.retryable).toBe(retryable);
      expect(error.message).toContain(`HTTP ${status}`);
      expect(error.message).toContain('quota_exceeded');
      // The body is trimmed, not dumped.
      expect(error.message.length).toBeLessThan(400);
    }
  });

  it('treats network failures and unreadable audio as retryable VOICE errors', async () => {
    const offline = mockFetch(new TypeError('fetch failed'));
    const network = await rejection(
      new ElevenLabsVoiceProvider({ apiKey: 'k', defaultVoiceId: 'v', fetchImpl: offline.fetchImpl }).generate({
        text: 'Hi',
        outDir: tempDir(),
      }),
    );
    expect(network.stage).toBe('VOICE');
    expect(network.retryable).toBe(true);
    expect(network.message).toContain('fetch failed');

    const garbage = mockFetch(audioResponse());
    const unreadable = await rejection(
      new ElevenLabsVoiceProvider({
        apiKey: 'k',
        defaultVoiceId: 'v',
        fetchImpl: garbage.fetchImpl,
        probe: async () => {
          throw new Error('Invalid data found when processing input');
        },
      }).generate({ text: 'Hi', outDir: tempDir() }),
    );
    expect(unreadable.stage).toBe('VOICE');
    expect(unreadable.message).toContain('Invalid data found');

    const empty = mockFetch(new Response(new Uint8Array(), { status: 200 }));
    const none = await rejection(
      new ElevenLabsVoiceProvider({ apiKey: 'k', defaultVoiceId: 'v', fetchImpl: empty.fetchImpl }).generate({
        text: 'Hi',
        outDir: tempDir(),
      }),
    );
    expect(none.message).toContain('empty');
  });

  it('is unavailable without a key and refuses to run without a voice id', async () => {
    const { fetchImpl, calls } = mockFetch();
    expect(await new ElevenLabsVoiceProvider({ fetchImpl }).isAvailable()).toBe(false);
    const provider = new ElevenLabsVoiceProvider({ apiKey: 'k', fetchImpl });
    expect(await provider.isAvailable()).toBe(true);
    const error = await rejection(provider.generate({ text: 'Hi', outDir: tempDir() }));
    expect(error.stage).toBe('VOICE');
    expect(error.retryable).toBe(false);
    expect(error.message).toContain('ELEVENLABS_VOICE_ID');
    expect(calls).toHaveLength(0);
  });
});

describe('HeyGenAvatarProvider', () => {
  const provider = (fetchImpl: typeof fetch, extra: Record<string, unknown> = {}) =>
    new HeyGenAvatarProvider({
      apiKey: 'hg-key',
      defaultAvatarId: 'default-avatar',
      defaultVoiceId: 'hg-voice',
      fetchImpl,
      ...extra,
    });

  it('creates a text-driven video with the documented body', async () => {
    const { fetchImpl, calls } = mockFetch(json({ error: null, data: { video_id: 'vid_1' } }));
    const job = await provider(fetchImpl).createVideo({
      avatarId: 'avatar_42',
      script: 'Hello world',
      aspectRatio: '9:16',
      background: '#0F172A',
      callbackUrl: 'https://example.com/hook',
    });
    expect(job).toEqual({ jobId: 'vid_1', status: 'queued' });
    expect(calls[0]?.url).toBe('https://api.heygen.com/v2/video/generate');
    expect(calls[0]?.init.method).toBe('POST');
    expect(headersOf(calls[0])).toMatchObject({ 'X-Api-Key': 'hg-key', 'Content-Type': 'application/json' });
    expect(bodyOf(calls[0])).toEqual({
      video_inputs: [
        {
          character: { type: 'avatar', avatar_id: 'avatar_42', avatar_style: 'normal' },
          voice: { type: 'text', input_text: 'Hello world', voice_id: 'hg-voice' },
          background: { type: 'color', value: '#0F172A' },
        },
      ],
      dimension: { width: 720, height: 1280 },
      callback_url: 'https://example.com/hook',
    });
  });

  it('prefers an audio URL and sizes the video to the aspect ratio', async () => {
    const { fetchImpl, calls } = mockFetch(
      json({ error: null, data: { video_id: 'a' } }),
      json({ error: null, data: { video_id: 'b' } }),
      json({ error: null, data: { video_id: 'c' } }),
    );
    const hd = provider(fetchImpl, { resolution: 1080 });
    await hd.createVideo({ avatarId: '', script: 'ignored', audioUrl: 'https://cdn.example/voice.mp3', aspectRatio: '16:9' });
    await hd.createVideo({ avatarId: 'x', script: 'Hi', voiceId: 'other-voice', aspectRatio: '1:1' });
    await hd.createVideo({ avatarId: 'x', script: 'Hi', aspectRatio: '9:16' });

    const first = bodyOf(calls[0]);
    expect(first.video_inputs[0].voice).toEqual({ type: 'audio', audio_url: 'https://cdn.example/voice.mp3' });
    expect(first.video_inputs[0].character.avatar_id).toBe('default-avatar');
    expect(first.dimension).toEqual({ width: 1920, height: 1080 });
    expect(first.callback_url).toBeUndefined();
    expect(bodyOf(calls[1]).video_inputs[0].voice.voice_id).toBe('other-voice');
    expect(bodyOf(calls[1]).dimension).toEqual({ width: 1080, height: 1080 });
    expect(bodyOf(calls[2]).dimension).toEqual({ width: 1080, height: 1920 });
  });

  it('maps HeyGen statuses onto job states', async () => {
    expect(mapHeyGenStatus('pending')).toBe('queued');
    expect(mapHeyGenStatus('waiting')).toBe('queued');
    expect(mapHeyGenStatus('processing')).toBe('processing');
    expect(mapHeyGenStatus('completed')).toBe('complete');
    expect(mapHeyGenStatus('failed')).toBe('failed');
    expect(mapHeyGenStatus('something-new')).toBe('processing');

    const { fetchImpl, calls } = mockFetch(
      json({ code: 100, data: { id: 'vid 1', status: 'waiting', video_url: null }, message: 'Success' }),
      json({ code: 100, data: { id: 'vid 1', status: 'processing' }, message: 'Success' }),
      json({ code: 100, data: { id: 'vid 1', status: 'completed', video_url: 'https://cdn.example/v.mp4' } }),
      json({
        code: 100,
        data: { id: 'vid 1', status: 'failed', error: { code: 40119, message: 'Video is too long', detail: 'Max 5 min' } },
      }),
    );
    const heygen = provider(fetchImpl);
    expect(await heygen.getVideo('vid 1')).toEqual({ status: 'queued' });
    expect(await heygen.getVideo('vid 1')).toEqual({ status: 'processing' });
    expect(await heygen.getVideo('vid 1')).toEqual({ status: 'complete', videoUrl: 'https://cdn.example/v.mp4' });
    expect(await heygen.getVideo('vid 1')).toEqual({ status: 'failed', error: 'Video is too long - Max 5 min' });

    expect(calls[0]?.url).toBe('https://api.heygen.com/v1/video_status.get?video_id=vid%201');
    expect(calls[0]?.init.method).toBe('GET');
    expect(headersOf(calls[0])['X-Api-Key']).toBe('hg-key');
    expect(calls[0]?.init.body).toBeUndefined();
  });

  it('raises AVATAR errors for HTTP failures, API errors and bad responses', async () => {
    const limited = await rejection(
      provider(mockFetch(json({ message: 'Too many requests' }, 429)).fetchImpl).createVideo({
        avatarId: 'a',
        script: 'Hi',
        aspectRatio: '9:16',
      }),
    );
    expect(limited.stage).toBe('AVATAR');
    expect(limited.retryable).toBe(true);
    expect(limited.message).toContain('HTTP 429');

    const unauthorized = await rejection(provider(mockFetch(json({ message: 'Unauthorized' }, 401)).fetchImpl).getVideo('v'));
    expect(unauthorized.retryable).toBe(false);
    expect(unauthorized.message).toContain('Unauthorized');

    const rejected = await rejection(
      provider(
        mockFetch(json({ error: { code: 'invalid_parameter', message: 'avatar not found' }, data: null })).fetchImpl,
      ).createVideo({ avatarId: 'missing', script: 'Hi', aspectRatio: '9:16' }),
    );
    expect(rejected.message).toContain('avatar not found');
    expect(rejected.retryable).toBe(false);

    const noId = await rejection(
      provider(mockFetch(json({ error: null, data: {} })).fetchImpl).createVideo({
        avatarId: 'a',
        script: 'Hi',
        aspectRatio: '9:16',
      }),
    );
    expect(noId.message).toContain('video id');

    const noData = await rejection(provider(mockFetch(json({ code: 100, message: 'Success' })).fetchImpl).getVideo('v'));
    expect(noData.stage).toBe('AVATAR');

    const offline = await rejection(provider(mockFetch(new TypeError('fetch failed')).fetchImpl).getVideo('v'));
    expect(offline.retryable).toBe(true);
  });

  it('needs a key, an avatar id, and a voice id for text scripts', async () => {
    const { fetchImpl, calls } = mockFetch();
    expect(await new HeyGenAvatarProvider({ fetchImpl }).isAvailable()).toBe(false);
    const bare = new HeyGenAvatarProvider({ apiKey: 'k', fetchImpl });
    expect(await bare.isAvailable()).toBe(true);
    expect(bare.defaultAvatarId).toBeUndefined();
    expect((await rejection(bare.createVideo({ avatarId: '', script: 'Hi', aspectRatio: '9:16' }))).message).toContain(
      'HEYGEN_AVATAR_ID',
    );
    expect((await rejection(bare.createVideo({ avatarId: 'a', script: 'Hi', aspectRatio: '9:16' }))).message).toContain(
      'HEYGEN_VOICE_ID',
    );
    expect((await rejection(bare.createVideo({ avatarId: 'a', aspectRatio: '9:16' }))).message).toContain('script');
    expect(calls).toHaveLength(0);
    expect(bare.costPerMinuteUsd).toBeGreaterThan(0);
  });
});

describe('FallbackVoiceProvider', () => {
  const fake = (name: string, behaviour: { available?: boolean; fail?: Error; result?: Partial<VoiceResult> }): VoiceProvider => ({
    name,
    isAvailable: async () => behaviour.available ?? true,
    generate: async () => {
      if (behaviour.fail) throw behaviour.fail;
      return { audioPath: null, durationSec: 5, provider: name, costUsd: 0, ...behaviour.result };
    },
  });
  const request = { text: 'Hello there friend', outDir: '.' };

  it('uses the first available provider without comment', async () => {
    const chain = new FallbackVoiceProvider([fake('first', {}), fake('second', {})]);
    expect((await chain.firstAvailable())?.name).toBe('first');
    const result = await chain.generate(request);
    expect(result.provider).toBe('first');
    expect(result.warnings).toBeUndefined();
  });

  it('explains why it fell back', async () => {
    const chain = new FallbackVoiceProvider([
      fake('offline', { available: false }),
      fake('broken', { fail: new Error('no voices installed') }),
      fake('last', {}),
    ]);
    const result = await chain.generate(request);
    expect(result.provider).toBe('last');
    expect(result.warnings).toEqual([
      'Voice fell back to "last": offline is not available; broken failed (no voices installed).',
    ]);
  });

  it('does not hide a retryable failure or the last failure', async () => {
    const transient = new VideoPipelineError('rate limited', 'VOICE', true);
    await expect(new FallbackVoiceProvider([fake('a', { fail: transient }), fake('b', {})]).generate(request)).rejects.toBe(
      transient,
    );
    const final = new Error('boom');
    await expect(new FallbackVoiceProvider([fake('a', { fail: final })]).generate(request)).rejects.toBe(final);
  });

  it('reports when nothing is available', async () => {
    const chain = new FallbackVoiceProvider([fake('a', { available: false })]);
    expect(await chain.isAvailable()).toBe(false);
    expect((await rejection(chain.generate(request))).stage).toBe('VOICE');
  });
});

// Probed once up front so the real synthesis test can be skipped where no engine exists.
const systemTts = new SystemTtsVoiceProvider();
const systemTtsAvailable = await systemTts.isAvailable();

describe('SystemTtsVoiceProvider', () => {
  it('is unavailable on a platform without a speech engine', async () => {
    const other = new SystemTtsVoiceProvider({ platform: 'aix' });
    expect(await other.isAvailable()).toBe(false);
    expect((await rejection(other.generate({ text: 'Hi', outDir: tempDir() }))).stage).toBe('VOICE');
  });

  it.skipIf(!systemTtsAvailable)(
    'speaks a short line to an audio file',
    async () => {
      const outDir = tempDir();
      // The quote and dollar sign must reach the engine as text, never as shell syntax.
      const result = await systemTts.generate({ text: 'Testing "one" two $three; and done.', outDir });
      expect(result.provider).toBe('system-tts');
      expect(result.costUsd).toBe(0);
      expect(result.audioPath).not.toBeNull();
      expect(statSync(result.audioPath as string).size).toBeGreaterThan(1000);
      expect(result.durationSec).toBeGreaterThan(0.5);
      expect(result.durationSec).toBeLessThan(30);
    },
    60_000,
  );
});

describe('provider selection from env', () => {
  it('defaults to ffmpeg, the system-then-silent voice chain, and no avatar', () => {
    const { voice, avatar, renderer } = selectVideoProviders({});
    expect(renderer).toBeInstanceOf(FfmpegRenderer);
    expect(voice).toBeInstanceOf(FallbackVoiceProvider);
    expect(avatar).toBeNull();
  });

  it('picks ElevenLabs and HeyGen automatically when their keys are set', async () => {
    const { voice, avatar } = selectVideoProviders({
      ELEVENLABS_API_KEY: 'el-key',
      HEYGEN_API_KEY: 'hg-key',
      HEYGEN_AVATAR_ID: 'avatar_7',
    });
    expect(voice).toBeInstanceOf(ElevenLabsVoiceProvider);
    expect(await voice.isAvailable()).toBe(true);
    expect(avatar).toBeInstanceOf(HeyGenAvatarProvider);
    expect(avatar?.defaultAvatarId).toBe('avatar_7');
  });

  it('honours explicit choices, case-insensitively', async () => {
    expect(selectVideoProviders({ VOICE_PROVIDER: 'silent' }).voice).toBeInstanceOf(SilentVoiceProvider);
    expect(selectVideoProviders({ VOICE_PROVIDER: ' System ' }).voice).toBeInstanceOf(SystemTtsVoiceProvider);
    expect(selectVideoProviders({ VIDEO_RENDERER: 'FFMPEG' }).renderer).toBeInstanceOf(FfmpegRenderer);
    expect(selectVideoProviders({ AVATAR_PROVIDER: 'none', HEYGEN_API_KEY: 'k' }).avatar).toBeNull();

    // Explicit providers are built even without a key; they just report unavailable.
    const explicit = selectVideoProviders({ VOICE_PROVIDER: 'elevenlabs', AVATAR_PROVIDER: 'heygen' });
    expect(explicit.voice).toBeInstanceOf(ElevenLabsVoiceProvider);
    expect(await explicit.voice.isAvailable()).toBe(false);
    expect(explicit.avatar).toBeInstanceOf(HeyGenAvatarProvider);
    expect(await explicit.avatar?.isAvailable()).toBe(false);
  });

  it('rejects unknown settings with a SETUP error', () => {
    for (const env of [{ VIDEO_RENDERER: 'remotion' }, { VOICE_PROVIDER: 'polly' }, { AVATAR_PROVIDER: 'synthesia' }]) {
      try {
        selectVideoProviders(env);
        expect.unreachable('selectVideoProviders should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(VideoPipelineError);
        expect((error as VideoPipelineError).stage).toBe('SETUP');
      }
    }
  });

  it('VIDEO_RENDERER=none yields an unavailable pipeline that refuses to produce', async () => {
    expect(selectVideoProviders({ VIDEO_RENDERER: 'none' }).renderer).toBeInstanceOf(DisabledRenderer);
    const pipeline = createVideoPipeline({ VIDEO_RENDERER: 'none', VOICE_PROVIDER: 'silent' });
    expect(await pipeline.isAvailable()).toBe(false);
    const error = await rejection(
      pipeline.produce({ workDir: tempDir(), script: 'Hello there world', disclosureText: 'AI persona' }),
    );
    expect(error.stage).toBe('SETUP');
    expect(error.retryable).toBe(false);
  });

  it('describes the selected providers', async () => {
    const described = await describeVideoProviders({
      VIDEO_RENDERER: 'none',
      VOICE_PROVIDER: 'silent',
      AVATAR_PROVIDER: 'heygen',
    });
    expect(described).toEqual({
      renderer: { name: 'none', available: false },
      voice: { name: 'silent', available: true },
      avatar: { name: 'heygen', available: false },
    });

    const keyed = await describeVideoProviders({ VIDEO_RENDERER: 'none', ELEVENLABS_API_KEY: 'k' });
    expect(keyed.voice).toEqual({ name: 'elevenlabs', available: true });
    expect(keyed.avatar).toBeNull();
  });
});
