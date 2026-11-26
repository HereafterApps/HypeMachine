// Copyright (c) 2026 Raahil Kulshreshtha

import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  VideoPipeline,
  VideoPipelineError,
  buildRenderPlan,
  buildVideoTimeline,
  planBrollOverlays,
  type AvatarJobStatus,
  type AvatarProvider,
  type AvatarVideoRequest,
  type MediaInfo,
  type RenderProvider,
  type RenderResult,
  type VideoStage,
  type VideoTimeline,
  type VoiceProvider,
  type VoiceResult,
} from '../src/index.js';

const tempDir = () => mkdtempSync(join(tmpdir(), 'hype-video-test-'));
const SCRIPT = 'Stop scrolling for a second. This tiny habit quietly fixes your mornings.';
const DISCLOSURE = 'AI-generated persona';

class FakeVoice implements VoiceProvider {
  readonly name = 'fake-voice';
  calls: Array<{ text: string; voiceId?: string; outDir: string }> = [];
  constructor(
    private readonly result: Partial<VoiceResult> = {},
    private readonly options: { available?: boolean; fail?: Error } = {},
  ) {}
  async isAvailable() {
    return this.options.available ?? true;
  }
  async generate(input: { text: string; voiceId?: string; outDir: string }): Promise<VoiceResult> {
    this.calls.push(input);
    if (this.options.fail) throw this.options.fail;
    return { audioPath: null, durationSec: 12, provider: this.name, costUsd: 0.25, ...this.result };
  }
}

class FakeRenderer implements RenderProvider {
  readonly name = 'fake-renderer';
  timelines: VideoTimeline[] = [];
  titles: Array<string | undefined> = [];
  constructor(private readonly options: { available?: boolean; fail?: Error; durationSec?: number } = {}) {}
  async isAvailable() {
    return this.options.available ?? true;
  }
  async render(input: { timeline: VideoTimeline; outDir: string; thumbnailTitle?: string }): Promise<RenderResult> {
    if (this.options.fail) throw this.options.fail;
    this.timelines.push(input.timeline);
    this.titles.push(input.thumbnailTitle);
    return {
      videoPath: join(input.outDir, 'video.mp4'),
      thumbnailPath: join(input.outDir, 'thumbnail.jpg'),
      durationSec: this.options.durationSec ?? input.timeline.durationSec,
      width: input.timeline.width,
      height: input.timeline.height,
      costUsd: 0.05,
      warnings: ['renderer note'],
    };
  }
}

class FakeAvatar implements AvatarProvider {
  readonly name = 'fake-avatar';
  readonly costPerMinuteUsd = 2;
  readonly defaultAvatarId: string | undefined;
  created: AvatarVideoRequest[] = [];
  polls = 0;
  constructor(
    private readonly states: Array<{ status: AvatarJobStatus; videoUrl?: string; error?: string } | Error>,
    private readonly options: { available?: boolean; defaultAvatarId?: string; createFails?: Error } = {},
  ) {
    this.defaultAvatarId = options.defaultAvatarId;
  }
  async isAvailable() {
    return this.options.available ?? true;
  }
  async createVideo(input: AvatarVideoRequest) {
    if (this.options.createFails) throw this.options.createFails;
    this.created.push(input);
    return { jobId: 'job-1', status: 'queued' as const };
  }
  async getVideo() {
    // The last state repeats, which models a job that never finishes.
    const state = this.states[Math.min(this.polls, this.states.length - 1)];
    this.polls += 1;
    if (!state) throw new Error('FakeAvatar: no state configured');
    if (state instanceof Error) throw state;
    return state;
  }
}

const AVATAR_URL = 'https://cdn.example/avatar.mp4';
const downloadOk = (async () => new Response(new Uint8Array([9, 9, 9, 9]), { status: 200 })) as unknown as typeof fetch;
const avatarInfo = (overrides: Partial<MediaInfo> = {}): MediaInfo => ({
  durationSec: 30,
  width: 720,
  height: 1280,
  hasVideo: true,
  hasAudio: true,
  ...overrides,
});
/** Probe stand-in for tests whose asset files are placeholders, not real media. */
const anyMedia = async () => avatarInfo();

async function rejection(promise: Promise<unknown>): Promise<VideoPipelineError> {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(VideoPipelineError);
  return error as VideoPipelineError;
}

describe('VideoPipeline.produce', () => {
  it('runs voice, avatar, b-roll and rendering in order and adds up the costs', async () => {
    const workDir = tempDir();
    const voice = new FakeVoice();
    const renderer = new FakeRenderer();
    const avatar = new FakeAvatar([
      { status: 'queued' },
      { status: 'processing' },
      { status: 'complete', videoUrl: AVATAR_URL },
    ]);
    const stages: VideoStage[] = [];
    const pipeline = new VideoPipeline({
      voice,
      avatar,
      renderer,
      avatarPollIntervalMs: 1,
      fetchImpl: downloadOk,
      probe: async () => avatarInfo(),
    });

    const result = await pipeline.produce({
      workDir,
      title: 'Fix your mornings',
      script: SCRIPT,
      disclosureText: DISCLOSURE,
      voiceId: 'voice-9',
      avatarId: 'avatar-7',
      onStage: async (stage) => {
        stages.push(stage);
      },
    });

    expect(stages).toEqual(['VOICE', 'AVATAR', 'BROLL', 'RENDERING']);
    expect(voice.calls[0]).toMatchObject({ text: SCRIPT, voiceId: 'voice-9', outDir: workDir });
    // The voice id belongs to the voice provider and is not passed to the avatar.
    expect(avatar.created[0]).toEqual({ avatarId: 'avatar-7', script: SCRIPT, aspectRatio: '9:16' });
    expect(avatar.polls).toBe(3);

    expect(result.avatarVideoPath).toBe(join(workDir, 'avatar.mp4'));
    expect([...readFileSync(join(workDir, 'avatar.mp4'))]).toEqual([9, 9, 9, 9]);
    expect(result.providers).toEqual({ voice: 'fake-voice', avatar: 'fake-avatar', renderer: 'fake-renderer' });

    // The avatar clip brings its own lip-synced audio and sets the length.
    const timeline = renderer.timelines[0];
    expect(timeline?.base).toEqual({ kind: 'video', path: join(workDir, 'avatar.mp4'), loop: false });
    expect(timeline?.audio.useBaseAudio).toBe(true);
    expect(timeline?.durationSec).toBe(30);
    expect(timeline?.disclosureText).toBe(DISCLOSURE);
    expect(timeline?.captions.at(-1)?.endSec).toBe(30);
    expect(renderer.titles[0]).toBe('Fix your mornings');

    expect(result.costs.voiceUsd).toBe(0.25);
    expect(result.costs.avatarUsd).toBeCloseTo(1.0, 10); // 30 seconds at 2 USD per minute
    expect(result.costs.renderUsd).toBe(0.05);
    expect(result.costs.totalUsd).toBeCloseTo(1.3, 10);
    expect(result.durationSec).toBe(30);
    expect(result.width).toBe(1080);
    expect(result.height).toBe(1920);
    expect(result.warnings).toEqual(['renderer note']);

    expect(result.subtitlesPath).toBe(join(workDir, 'subtitles.srt'));
    const srt = readFileSync(result.subtitlesPath, 'utf8');
    expect(srt.startsWith('1\n00:00:00,000 --> ')).toBe(true);
    expect(srt).toContain('Stop scrolling for a second.');
  });

  it('skips the avatar stage without a provider and falls back to the hook for the thumbnail', async () => {
    const renderer = new FakeRenderer();
    const stages: VideoStage[] = [];
    const result = await new VideoPipeline({ voice: new FakeVoice(), renderer }).produce({
      workDir: tempDir(),
      title: '  ',
      hook: 'You are doing mornings wrong',
      script: SCRIPT,
      disclosureText: DISCLOSURE,
      aspectRatio: '16:9',
      onStage: (stage) => {
        stages.push(stage);
      },
    });
    expect(stages).toEqual(['VOICE', 'BROLL', 'RENDERING']);
    expect(result.providers.avatar).toBeNull();
    expect(result.avatarVideoPath).toBeNull();
    expect(result.costs).toMatchObject({ voiceUsd: 0.25, avatarUsd: 0, renderUsd: 0.05 });
    expect(result.costs.totalUsd).toBeCloseTo(0.3, 10);
    expect(renderer.timelines[0]?.base).toEqual({ kind: 'background' });
    expect(renderer.timelines[0]?.durationSec).toBe(12);
    expect([renderer.timelines[0]?.width, renderer.timelines[0]?.height]).toEqual([1920, 1080]);
    expect(renderer.titles[0]).toBe('You are doing mornings wrong');
  });

  it('degrades to a still image with a warning when the avatar job fails', async () => {
    const workDir = tempDir();
    const face = join(workDir, 'face.png');
    writeFileSync(face, 'not really a png');
    const renderer = new FakeRenderer();
    const avatar = new FakeAvatar([{ status: 'processing' }, { status: 'failed', error: 'avatar is busy' }], {
      defaultAvatarId: 'default-avatar',
    });
    const stages: VideoStage[] = [];
    const result = await new VideoPipeline({
      voice: new FakeVoice(),
      avatar,
      renderer,
      avatarPollIntervalMs: 1,
      probe: anyMedia,
    }).produce({
      workDir,
      script: SCRIPT,
      disclosureText: DISCLOSURE,
      assets: { faceImagePath: face, backgroundImagePath: join(workDir, 'missing-room.jpg') },
      onStage: (stage) => {
        stages.push(stage);
      },
    });

    expect(stages).toEqual(['VOICE', 'AVATAR', 'BROLL', 'RENDERING']);
    expect(avatar.created[0]?.avatarId).toBe('default-avatar');
    expect(result.avatarVideoPath).toBeNull();
    expect(result.providers.avatar).toBeNull();
    expect(result.costs.avatarUsd).toBe(0);
    expect(result.costs.totalUsd).toBeCloseTo(0.3, 10);
    expect(renderer.timelines[0]?.base).toEqual({ kind: 'image', path: face });
    expect(result.warnings.some((w) => w.includes('fake-avatar') && w.includes('avatar is busy'))).toBe(true);
    expect(result.warnings.some((w) => w.startsWith('Background image not found'))).toBe(true);
  });

  it('gives up on an avatar job that never finishes, errors out, or cannot be downloaded', async () => {
    const run = async (avatar: FakeAvatar, extra: Record<string, unknown> = {}) => {
      const renderer = new FakeRenderer();
      const result = await new VideoPipeline({
        voice: new FakeVoice(),
        avatar,
        renderer,
        avatarPollIntervalMs: 2,
        avatarTimeoutMs: 40,
        fetchImpl: downloadOk,
        probe: async () => avatarInfo(),
        ...extra,
      }).produce({ workDir: tempDir(), script: SCRIPT, disclosureText: DISCLOSURE, avatarId: 'a' });
      expect(renderer.timelines[0]?.base).toEqual({ kind: 'background' });
      expect(result.avatarVideoPath).toBeNull();
      return result;
    };

    const stuck = new FakeAvatar([{ status: 'processing' }]);
    const timedOut = await run(stuck);
    expect(stuck.polls).toBeGreaterThan(1);
    expect(timedOut.warnings.some((w) => w.includes('did not finish within 40 ms'))).toBe(true);
    expect(timedOut.costs.avatarUsd).toBe(0);

    const refused = await run(new FakeAvatar([], { createFails: new VideoPipelineError('HTTP 401', 'AVATAR') }));
    expect(refused.warnings.some((w) => w.includes('could not be created (HTTP 401)'))).toBe(true);

    // A transient status error is polled through; a permanent one stops the job.
    const flaky = new FakeAvatar([new VideoPipelineError('HTTP 503', 'AVATAR', true), { status: 'complete', videoUrl: AVATAR_URL }]);
    const recovered = await new VideoPipeline({
      voice: new FakeVoice(),
      avatar: flaky,
      renderer: new FakeRenderer(),
      avatarPollIntervalMs: 1,
      fetchImpl: downloadOk,
      probe: async () => avatarInfo(),
    }).produce({ workDir: tempDir(), script: SCRIPT, disclosureText: DISCLOSURE, avatarId: 'a' });
    expect(recovered.avatarVideoPath).not.toBeNull();
    const broken = await run(new FakeAvatar([new VideoPipelineError('HTTP 401', 'AVATAR')]));
    expect(broken.warnings.some((w) => w.includes('status could not be read'))).toBe(true);

    // The job finished, so it is billed even though the file never arrived.
    const gone = await run(new FakeAvatar([{ status: 'complete', videoUrl: AVATAR_URL }]), {
      fetchImpl: (async () => new Response('gone', { status: 404 })) as unknown as typeof fetch,
    });
    expect(gone.warnings.some((w) => w.includes('HTTP 404'))).toBe(true);
    expect(gone.costs.avatarUsd).toBeGreaterThan(0);

    const corrupt = await run(new FakeAvatar([{ status: 'complete', videoUrl: AVATAR_URL }]), {
      probe: async () => {
        throw new Error('moov atom not found');
      },
    });
    expect(corrupt.warnings.some((w) => w.includes('moov atom not found'))).toBe(true);
  });

  it('keeps the generated voice when the avatar clip has no audio', async () => {
    const renderer = new FakeRenderer();
    const result = await new VideoPipeline({
      voice: new FakeVoice(),
      avatar: new FakeAvatar([{ status: 'complete', videoUrl: AVATAR_URL }]),
      renderer,
      avatarPollIntervalMs: 1,
      fetchImpl: downloadOk,
      probe: async () => avatarInfo({ hasAudio: false, durationSec: 5 }),
    }).produce({ workDir: tempDir(), script: SCRIPT, disclosureText: DISCLOSURE, avatarId: 'a' });
    expect(renderer.timelines[0]?.base).toMatchObject({ kind: 'video', loop: true });
    expect(renderer.timelines[0]?.audio.useBaseAudio).toBe(false);
    expect(renderer.timelines[0]?.durationSec).toBe(12);
    expect(result.warnings.some((w) => w.includes('lip sync is not guaranteed'))).toBe(true);
    expect(result.costs.avatarUsd).toBeCloseTo((5 / 60) * 2, 10);
  });

  it('notes an avatar provider that is configured but unusable', async () => {
    const stages: VideoStage[] = [];
    const onStage = (stage: VideoStage) => {
      stages.push(stage);
    };
    const offline = await new VideoPipeline({
      voice: new FakeVoice(),
      avatar: new FakeAvatar([], { available: false }),
      renderer: new FakeRenderer(),
    }).produce({ workDir: tempDir(), script: SCRIPT, disclosureText: DISCLOSURE, avatarId: 'a', onStage });
    expect(offline.warnings.some((w) => w.includes('"fake-avatar" is not available'))).toBe(true);

    const noId = await new VideoPipeline({
      voice: new FakeVoice(),
      avatar: new FakeAvatar([]),
      renderer: new FakeRenderer(),
    }).produce({ workDir: tempDir(), script: SCRIPT, disclosureText: DISCLOSURE, onStage });
    expect(noId.warnings.some((w) => w.includes('no avatar id'))).toBe(true);
    expect(stages).not.toContain('AVATAR');
  });

  it('falls back to a silent video when the voice provider is unavailable', async () => {
    const voice = new FakeVoice({}, { available: false });
    const renderer = new FakeRenderer();
    const result = await new VideoPipeline({ voice, renderer }).produce({
      workDir: tempDir(),
      script: Array.from({ length: 26 }, () => 'word').join(' '),
      disclosureText: DISCLOSURE,
    });
    expect(voice.calls).toHaveLength(0);
    expect(result.providers.voice).toBe('silent');
    expect(result.voicePath).toBeNull();
    expect(result.costs.voiceUsd).toBe(0);
    expect(result.durationSec).toBe(10);
    expect(result.warnings[0]).toContain('"fake-voice" is not available');
  });

  it('rethrows voice failures, keeping the retryable flag', async () => {
    const transient = new VideoPipelineError('ElevenLabs returned HTTP 429', 'VOICE', true);
    const renderer = new FakeRenderer();
    await expect(
      new VideoPipeline({ voice: new FakeVoice({}, { fail: transient }), renderer }).produce({
        workDir: tempDir(),
        script: SCRIPT,
        disclosureText: DISCLOSURE,
      }),
    ).rejects.toBe(transient);
    expect(renderer.timelines).toHaveLength(0);

    const wrapped = await rejection(
      new VideoPipeline({ voice: new FakeVoice({}, { fail: new Error('disk full') }), renderer }).produce({
        workDir: tempDir(),
        script: SCRIPT,
        disclosureText: DISCLOSURE,
      }),
    );
    expect(wrapped.stage).toBe('VOICE');
    expect(wrapped.retryable).toBe(false);
    expect(wrapped.message).toBe('disk full');
  });

  it('adds a tail after a real voice file and passes voice warnings through', async () => {
    const workDir = tempDir();
    const audioPath = join(workDir, 'voice.mp3');
    writeFileSync(audioPath, 'fake audio');
    const renderer = new FakeRenderer();
    const result = await new VideoPipeline({
      voice: new FakeVoice({ audioPath, durationSec: 8, warnings: ['Voice fell back to "system-tts".'] }),
      renderer,
    }).produce({ workDir, script: SCRIPT, disclosureText: DISCLOSURE });
    expect(result.voicePath).toBe(audioPath);
    expect(renderer.timelines[0]?.durationSec).toBeCloseTo(8.3, 10);
    expect(renderer.timelines[0]?.audio.voicePath).toBe(audioPath);
    // Captions track the speech, not the padded tail.
    expect(renderer.timelines[0]?.captions.at(-1)?.endSec).toBe(8);
    expect(result.warnings).toContain('Voice fell back to "system-tts".');

    const missing = await rejection(
      new VideoPipeline({ voice: new FakeVoice({ audioPath: join(workDir, 'nope.mp3') }), renderer }).produce({
        workDir,
        script: SCRIPT,
        disclosureText: DISCLOSURE,
      }),
    );
    expect(missing.stage).toBe('VOICE');
  });

  it('places b-roll from the storyboard and reports what it could not place', async () => {
    const workDir = tempDir();
    const clip = join(workDir, 'broll-0.mp4');
    const still = join(workDir, 'broll-1.png');
    writeFileSync(clip, 'x');
    writeFileSync(still, 'x');
    const renderer = new FakeRenderer();
    const result = await new VideoPipeline({ voice: new FakeVoice(), renderer, probe: anyMedia }).produce({
      workDir,
      script: SCRIPT,
      disclosureText: DISCLOSURE,
      storyboard: {
        brollPlan: [
          { timestamp: '0:01-0:04', description: 'App home screen', source: 'screen recording' },
          { timestamp: 'somewhere in the middle', description: 'Coffee', source: 'stock' },
          { timestamp: '0:10-0:20', description: 'Checklist', source: 'stock' },
          { timestamp: '0:30-0:40', description: 'Too late', source: 'stock' },
        ],
      },
      assets: { brollPaths: [clip, join(workDir, 'lost.mp4'), still] },
    });

    expect(result.brollUsed).toEqual([clip, still]);
    expect(renderer.timelines[0]?.overlays).toEqual([
      { path: clip, media: 'video', startSec: 1, endSec: 4, description: 'App home screen' },
      // Clamped to the 12 second video.
      { path: still, media: 'image', startSec: 10, endSec: 12, description: 'Checklist' },
    ]);
    expect(result.warnings.some((w) => w.startsWith('B-roll file not found'))).toBe(true);
    expect(result.warnings.some((w) => w.includes('shot 2 skipped') && w.includes('somewhere in the middle'))).toBe(true);
    expect(result.warnings.some((w) => w.includes('shot 4 skipped') && w.includes('after the video ends'))).toBe(true);
  });

  it('drops unreadable assets with a warning instead of failing the render', async () => {
    const workDir = tempDir();
    const file = (name: string) => {
      const path = join(workDir, name);
      writeFileSync(path, 'x');
      return path;
    };
    const look = file('look.mp4');
    const renderer = new FakeRenderer();
    const result = await new VideoPipeline({
      voice: new FakeVoice(),
      renderer,
      probe: async (path) => {
        if (path.endsWith('corrupt.png')) throw new Error(`ffprobe could not read ${path}: invalid data`);
        if (path.endsWith('notes.mp3')) return avatarInfo({ hasVideo: false });
        if (path.endsWith('silent.mp4')) return avatarInfo({ hasAudio: false });
        if (path.endsWith('look.mp4')) return avatarInfo({ hasAudio: false });
        // Everything else: pretend ffprobe is not installed, which lets the file through.
        return null;
      },
    }).produce({
      workDir,
      script: SCRIPT,
      disclosureText: DISCLOSURE,
      storyboard: { brollPlan: [{ timestamp: '0:01-0:03', description: 'Demo', source: 'stock' }] },
      assets: {
        faceImagePath: file('corrupt.png'),
        backgroundImagePath: look,
        musicPath: file('silent.mp4'),
        logoPath: file('logo.png'),
        brollPaths: [file('notes.mp3'), file('demo.mov')],
      },
    });

    const timeline = renderer.timelines[0];
    // The corrupt face image falls through to the background, which is a clip and so loops.
    expect(timeline?.base).toEqual({ kind: 'video', path: look, loop: true });
    expect(timeline?.audio.musicPath).toBeNull();
    expect(timeline?.logoPath).toBe(join(workDir, 'logo.png'));
    expect(timeline?.overlays.map((overlay) => overlay.path)).toEqual([join(workDir, 'demo.mov')]);
    expect(result.brollUsed).toEqual([join(workDir, 'demo.mov')]);
    // Three asset warnings, then the fake renderer's own note.
    expect(result.warnings).toHaveLength(4);
    expect(result.warnings[0]).toMatch(/^Face image is not readable media and was ignored: .*invalid data/);
    expect(result.warnings[1]).toMatch(/^Music track has no sound in it/);
    expect(result.warnings[2]).toMatch(/^B-roll file has no picture in it/);
  });

  it('warns when the video is too long for YouTube Shorts', async () => {
    const long = await new VideoPipeline({ voice: new FakeVoice({ durationSec: 200 }), renderer: new FakeRenderer() }).produce({
      workDir: tempDir(),
      script: SCRIPT,
      disclosureText: DISCLOSURE,
    });
    expect(long.warnings.some((w) => w.includes('YouTube Shorts') && w.includes('180'))).toBe(true);

    const short = await new VideoPipeline({ voice: new FakeVoice({ durationSec: 180 }), renderer: new FakeRenderer() }).produce({
      workDir: tempDir(),
      script: SCRIPT,
      disclosureText: DISCLOSURE,
    });
    expect(short.warnings.some((w) => w.includes('YouTube Shorts'))).toBe(false);
  });

  it('refuses bad input and an unavailable renderer before spending anything', async () => {
    const voice = new FakeVoice();
    const ok = { workDir: tempDir(), script: SCRIPT, disclosureText: DISCLOSURE };
    const pipeline = new VideoPipeline({ voice, renderer: new FakeRenderer() });

    for (const input of [
      { ...ok, script: '   ' },
      { ...ok, disclosureText: '' },
      { ...ok, workDir: join(ok.workDir, 'does-not-exist') },
      { ...ok, aspectRatio: '4:3' as never },
    ]) {
      const error = await rejection(pipeline.produce(input));
      expect(error.stage).toBe('SETUP');
      expect(error.retryable).toBe(false);
    }

    const offline = new VideoPipeline({ voice, renderer: new FakeRenderer({ available: false }) });
    expect(await offline.isAvailable()).toBe(false);
    const error = await rejection(offline.produce(ok));
    expect(error.stage).toBe('SETUP');
    expect(error.message).toContain('fake-renderer');
    expect(voice.calls).toHaveLength(0);
  });

  it('tags a renderer crash with the RENDERING stage', async () => {
    const workDir = tempDir();
    const error = await rejection(
      new VideoPipeline({ voice: new FakeVoice(), renderer: new FakeRenderer({ fail: new Error('codec exploded') }) }).produce({
        workDir,
        script: SCRIPT,
        disclosureText: DISCLOSURE,
      }),
    );
    expect(error.stage).toBe('RENDERING');
    expect(error.message).toBe('codec exploded');
    expect(error.cause).toBeInstanceOf(Error);
    // Subtitles are written before rendering starts.
    expect(existsSync(join(workDir, 'subtitles.srt'))).toBe(true);
  });
});

describe('planBrollOverlays', () => {
  const shot = (timestamp: string) => ({ timestamp, description: 'd', source: 's' });

  it('warns once when shots exist but there are no files', () => {
    const plan = planBrollOverlays([shot('0:01-0:02'), shot('0:03-0:04')], [], 10);
    expect(plan.overlays).toEqual([]);
    expect(plan.warnings).toHaveLength(1);
    expect(plan.warnings[0]).toContain('2 b-roll shot(s)');
  });

  it('is quiet with nothing planned, and flags unused files', () => {
    expect(planBrollOverlays(undefined, [], 10)).toEqual({ overlays: [], used: [], warnings: [] });
    expect(planBrollOverlays([], ['a.mp4'], 10).warnings[0]).toContain('not used');
  });

  it('gives each placeable shot the next file and reports shots left without one', () => {
    const plan = planBrollOverlays([shot('bad'), shot('0:01-0:02'), shot('0:03-0:04'), shot('0:05-0:06')], ['a.JPG', 'b.mov'], 10);
    expect(plan.used).toEqual(['a.JPG', 'b.mov']);
    expect(plan.overlays.map((o) => [o.path, o.media, o.startSec])).toEqual([
      ['a.JPG', 'image', 1],
      ['b.mov', 'video', 3],
    ]);
    expect(plan.warnings).toHaveLength(2);
    expect(plan.warnings[1]).toContain('1 b-roll shot(s) had no file left');
  });

  it('survives a storyboard that is not shaped as promised', () => {
    const malformed = [null, { description: 'no timestamp' }, { timestamp: 5 }] as never;
    const plan = planBrollOverlays(malformed, ['a.png'], 10);
    expect(plan.overlays).toEqual([]);
    expect(plan.warnings).toHaveLength(3);
    expect(planBrollOverlays('0:01-0:02' as never, ['a.png'], 10).overlays).toEqual([]);
  });
});

describe('buildRenderPlan', () => {
  const timeline = (overrides: Partial<Parameters<typeof buildVideoTimeline>[0]> = {}) =>
    buildVideoTimeline({
      aspectRatio: '9:16',
      durationSec: 6,
      script: SCRIPT,
      disclosureText: DISCLOSURE,
      base: { kind: 'background' },
      ...overrides,
    });
  const graphOf = (args: string[]) => args[args.indexOf('-filter_complex') + 1] ?? '';
  const full = new Set(['subtitles', 'drawtext', 'gradients']);

  it('encodes H.264 and AAC at 30 fps with faststart and always maps an audio track', () => {
    const plan = buildRenderPlan(timeline(), { filters: full, preset: 'veryfast' });
    const args = plan.args.join(' ');
    expect(args).toContain('-c:v libx264 -preset veryfast');
    expect(args).toContain('-pix_fmt yuv420p');
    expect(args).toContain('-c:a aac');
    expect(args).toContain('-movflags +faststart');
    expect(args).toContain('-map [vout] -map [aout] -t 6.000 -r 30');
    expect(args).toContain('anullsrc');
    expect(plan.args).toContain('video.mp4');
    expect(plan.args.at(-1)).toBe('thumbnail.jpg');
    expect(args).toContain('-f lavfi -i gradients=s=1080x1920:r=30');
    expect(graphOf(plan.args)).toContain('subtitles=filename=captions.ass');
    expect(plan.warnings).toEqual([]);

    const ass = plan.files.find((file) => file.name === 'captions.ass')?.content ?? '';
    expect(ass).toContain('PlayResX: 1080');
    expect(ass).toContain(`,Disclosure,,0,0,0,,${DISCLOSURE}`);
    expect(ass).toContain(',Caption,,0,0,0,,Stop scrolling for a second.');
  });

  it('keeps captions out of the thumbnail and puts the title in', () => {
    const plan = buildRenderPlan(timeline(), { filters: full, preset: 'fast', thumbnailTitle: 'Fix {your} mornings' });
    const thumb = plan.files.find((file) => file.name === 'thumbnail.ass')?.content ?? '';
    // Braces would start an ASS override tag, so they are neutralised.
    expect(thumb).toContain(',Title,,0,0,0,,Fix (your) mornings');
    expect(thumb).toContain(DISCLOSURE);
    expect(thumb).not.toContain('Stop scrolling');
    expect(graphOf(plan.args)).toContain('trim=start=1.000');
  });

  it('wires voice, music, b-roll and logo inputs into the graph', () => {
    const plan = buildRenderPlan(
      timeline({
        base: { kind: 'image', path: 'face.png' },
        voicePath: 'voice.mp3',
        musicPath: 'music.mp3',
        logoPath: 'logo.png',
        overlays: [
          { path: 'clip.mp4', media: 'video', startSec: 1, endSec: 3, description: '' },
          { path: 'still.png', media: 'image', startSec: 4, endSec: 5.5, description: '' },
        ],
      }),
      { filters: full, preset: 'veryfast' },
    );
    const graph = graphOf(plan.args);
    expect(graph).toContain('zoompan=');
    // Each visual input is normalised to limited range as it enters the graph.
    expect(graph.match(/out_range=tv/g)).toHaveLength(4);
    expect(graph).toContain("enable='between(t,1.000,3.000)'");
    expect(graph).toContain("enable='between(t,4.000,5.500)'");
    expect(graph).toContain('amix=inputs=2');
    expect(graph).toContain('volume=0.120');
    expect(graph).toContain('[logo]overlay=');
    expect(plan.args.join(' ')).not.toContain('anullsrc');
    // Six file inputs: face, clip, still, logo, voice, music.
    expect(plan.args.filter((arg) => arg === '-i')).toHaveLength(6);
  });

  it('takes the voice from the avatar clip when asked to', () => {
    const plan = buildRenderPlan(
      timeline({ base: { kind: 'video', path: 'avatar.mp4', loop: false }, useBaseAudio: true, voicePath: 'voice.mp3' }),
      { filters: full, preset: 'veryfast' },
    );
    expect(graphOf(plan.args)).toContain('[0:a]aresample');
    expect(graphOf(plan.args)).toContain('tpad=stop_mode=clone');
    expect(plan.args.filter((arg) => arg === '-i')).toHaveLength(1);
    expect(plan.args).not.toContain('-stream_loop');
  });

  it('falls back to drawtext for the disclosure when libass is missing, with a warning', () => {
    const plan = buildRenderPlan(timeline(), {
      filters: new Set(['drawtext']),
      preset: 'veryfast',
      thumbnailTitle: 'Five habits that quietly fix your mornings',
      fontFile: 'font.ttf',
    });
    const graph = graphOf(plan.args);
    expect(graph).not.toContain('subtitles=');
    expect(graph).toContain('drawtext=textfile=disclosure-1.txt:expansion=none:fontfile=font.ttf');
    expect(graph).toContain('drawtext=textfile=thumbnail-title-3.txt');
    // No gradients source on this build either: a flat colour stands in.
    expect(plan.args.join(' ')).toContain('-f lavfi -i color=c=0x0f172a:s=1080x1920');
    // drawtext cannot wrap, so the title is split by hand: one file and one filter per line.
    expect(plan.files).toEqual([
      { name: 'disclosure-1.txt', content: DISCLOSURE },
      { name: 'thumbnail-title-1.txt', content: 'Five habits that' },
      { name: 'thumbnail-title-2.txt', content: 'quietly fix your' },
      { name: 'thumbnail-title-3.txt', content: 'mornings' },
    ]);
    expect(plan.warnings).toHaveLength(1);
    expect(plan.warnings[0]).toContain('captions were not burned');
  });

  it('refuses to render when the disclosure label cannot be drawn at all', () => {
    expect(() => buildRenderPlan(timeline(), { filters: new Set(), preset: 'veryfast' })).toThrow(/disclosure/);
    expect(() => buildRenderPlan({ ...timeline(), durationSec: 0 }, { filters: full, preset: 'veryfast' })).toThrow(
      VideoPipelineError,
    );
  });
});
