// Copyright (c) 2026 Raahil Kulshreshtha
//
// Real renders through ffmpeg, verified with ffprobe. Skipped on machines
// without both tools.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FfmpegRenderer,
  SilentVoiceProvider,
  VideoPipeline,
  VideoPipelineError,
  buildVideoTimeline,
  estimateSpeechSeconds,
  resolveFfmpegPath,
  resolveFfprobePath,
  type VideoStage,
} from '../src/index.js';

const FFMPEG = resolveFfmpegPath();
const FFPROBE = resolveFfprobePath();
const hasFfmpeg =
  spawnSync(FFMPEG, ['-version'], { windowsHide: true }).status === 0 &&
  spawnSync(FFPROBE, ['-version'], { windowsHide: true }).status === 0;

const RENDER_TIMEOUT_MS = 180_000;
const DISCLOSURE = 'AI-generated persona. Not a real person.';
const tempDir = () => mkdtempSync(join(tmpdir(), 'hype-video-test-'));

interface ProbedStream {
  codec_type: string;
  codec_name: string;
  width?: number;
  height?: number;
  pix_fmt?: string;
  color_range?: string;
  r_frame_rate?: string;
}

function ffprobe(path: string): { duration: number; video: ProbedStream[]; audio: ProbedStream[] } {
  const raw = execFileSync(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path], {
    encoding: 'utf8',
    windowsHide: true,
  });
  const parsed = JSON.parse(raw) as { format: { duration: string }; streams: ProbedStream[] };
  return {
    duration: Number.parseFloat(parsed.format.duration),
    video: parsed.streams.filter((stream) => stream.codec_type === 'video'),
    audio: parsed.streams.filter((stream) => stream.codec_type === 'audio'),
  };
}

function ffmpeg(args: string[]): Buffer {
  return execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { windowsHide: true });
}

// A patch above the captions and clear of the logo.
const CENTRE = 'crop=iw/4:ih/8:iw*3/8:ih/4';

/** Average colour of a region of the frame at a point in time, as [r, g, b]. */
function regionColour(video: string, atSec: number, crop: string = CENTRE): [number, number, number] {
  const pixel = ffmpeg([
    '-ss', String(atSec), '-i', video, '-frames:v', '1',
    '-vf', `${crop},scale=1:1:flags=area`,
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
  ]);
  return [pixel[0] ?? -1, pixel[1] ?? -1, pixel[2] ?? -1];
}

/** Mean loudness of the audio track in dBFS (digital silence is about -91). */
function meanVolumeDb(video: string): number {
  const result = spawnSync(FFMPEG, ['-hide_banner', '-i', video, '-vn', '-af', 'volumedetect', '-f', 'null', '-'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  const match = /mean_volume:\s*(-?[\d.]+) dB/.exec(result.stderr);
  if (!match?.[1]) throw new Error(`volumedetect gave no reading:\n${result.stderr.slice(-500)}`);
  return Number.parseFloat(match[1]);
}

function expectFinishedVideo(path: string, width: number, height: number, expectedSec: number): void {
  const probed = ffprobe(path);
  expect(probed.video).toHaveLength(1);
  expect(probed.audio).toHaveLength(1);
  expect(probed.video[0]).toMatchObject({ codec_name: 'h264', width, height, pix_fmt: 'yuv420p', r_frame_rate: '30/1' });
  // Full-range output plays with wrong contrast on many platforms.
  expect(probed.video[0]?.color_range).not.toBe('pc');
  expect(probed.audio[0]?.codec_name).toBe('aac');
  expect(Math.abs(probed.duration - expectedSec)).toBeLessThan(1);
}

describe.skipIf(!hasFfmpeg)('FfmpegRenderer (real ffmpeg)', () => {
  it(
    'produces a vertical MP4 with audio, a thumbnail and subtitles from a script alone',
    async () => {
      const workDir = tempDir();
      const script = 'Stop scrolling. This tiny habit quietly fixes your mornings forever.';
      const stages: VideoStage[] = [];
      const pipeline = new VideoPipeline({ voice: new SilentVoiceProvider(), renderer: new FfmpegRenderer() });
      expect(await pipeline.isAvailable()).toBe(true);

      const result = await pipeline.produce({
        workDir,
        title: 'Fix your mornings',
        script,
        disclosureText: DISCLOSURE,
        onStage: (stage) => {
          stages.push(stage);
        },
      });

      const expected = estimateSpeechSeconds(script);
      expect(stages).toEqual(['VOICE', 'BROLL', 'RENDERING']);
      expect(result.videoPath).toBe(join(workDir, 'video.mp4'));
      expectFinishedVideo(result.videoPath, 1080, 1920, expected);
      expect([result.width, result.height]).toEqual([1080, 1920]);
      expect(Math.abs(result.durationSec - expected)).toBeLessThan(1);
      expect(result.providers).toEqual({ voice: 'silent', avatar: null, renderer: 'ffmpeg' });
      expect(result.costs.totalUsd).toBe(0);
      expect(result.warnings).toEqual([]);
      expect(result.voicePath).toBeNull();

      expect(result.thumbnailPath).toBe(join(workDir, 'thumbnail.jpg'));
      expect(statSync(result.thumbnailPath).size).toBeGreaterThan(1000);
      const thumbnail = ffprobe(result.thumbnailPath);
      expect(thumbnail.video[0]).toMatchObject({ codec_name: 'mjpeg', width: 1080, height: 1920 });

      const srt = readFileSync(result.subtitlesPath, 'utf8');
      expect(srt.length).toBeGreaterThan(0);
      expect(srt).toContain('Stop scrolling.');
      // With no voice the track is generated silence, but it must exist.
      expect(meanVolumeDb(result.videoPath)).toBeLessThan(-80);
    },
    RENDER_TIMEOUT_MS,
  );

  it(
    'renders a face image base with b-roll overlays shown only in their time ranges',
    async () => {
      const workDir = tempDir();
      const face = join(workDir, 'face.png');
      // JPEG on purpose: its full-range colour must not leak into the output.
      const redStill = join(workDir, 'broll-0.jpg');
      const blueClip = join(workDir, 'broll-1.mp4');
      const logo = join(workDir, 'logo.png');
      // A green face image, a red still, a short blue clip and a white logo
      // make each layer easy to tell apart.
      ffmpeg(['-f', 'lavfi', '-i', 'color=c=0x00b000:s=800x600', '-frames:v', '1', face]);
      ffmpeg(['-f', 'lavfi', '-i', 'color=c=red:s=640x360', '-frames:v', '1', redStill]);
      ffmpeg(['-f', 'lavfi', '-i', 'color=c=blue:s=320x240:r=25:d=1', '-pix_fmt', 'yuv420p', blueClip]);
      ffmpeg(['-f', 'lavfi', '-i', 'color=c=white:s=200x100', '-frames:v', '1', logo]);

      const script = 'Here is the app. Watch what happens when you tap this button right here now.';
      const expected = estimateSpeechSeconds(script);
      expect(expected).toBeGreaterThan(5);

      const result = await new VideoPipeline({ voice: new SilentVoiceProvider(), renderer: new FfmpegRenderer() }).produce({
        workDir,
        hook: 'Watch this',
        script,
        disclosureText: DISCLOSURE,
        storyboard: {
          brollPlan: [
            { timestamp: '0:01-0:02', description: 'Red still', source: 'screenshot' },
            { timestamp: 'later', description: 'Unplaceable', source: 'stock' },
            { timestamp: '0:03-0:04.5', description: 'Blue clip, looped past its one second', source: 'screen recording' },
          ],
        },
        assets: { faceImagePath: face, brollPaths: [redStill, blueClip], logoPath: logo },
      });

      expectFinishedVideo(result.videoPath, 1080, 1920, expected);
      expect(result.brollUsed).toEqual([redStill, blueClip]);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toContain('shot 2 skipped');
      expect(statSync(result.thumbnailPath).size).toBeGreaterThan(1000);
      expect(statSync(result.subtitlesPath).size).toBeGreaterThan(0);

      const isGreen = ([r, g, b]: number[]) => (g ?? 0) > 120 && (r ?? 255) < 80 && (b ?? 255) < 80;
      const isRed = ([r, g, b]: number[]) => (r ?? 0) > 180 && (g ?? 255) < 80 && (b ?? 255) < 80;
      const isBlue = ([r, g, b]: number[]) => (b ?? 0) > 180 && (r ?? 255) < 80 && (g ?? 255) < 80;
      expect(regionColour(result.videoPath, 0.5)).toSatisfy(isGreen);
      expect(regionColour(result.videoPath, 1.5)).toSatisfy(isRed);
      expect(regionColour(result.videoPath, 2.5)).toSatisfy(isGreen);
      expect(regionColour(result.videoPath, 3.5)).toSatisfy(isBlue);
      // 4.2s is past the clip's own one second length, so this also proves it loops.
      expect(regionColour(result.videoPath, 4.2)).toSatisfy(isBlue);
      expect(regionColour(result.videoPath, 5.0)).toSatisfy(isGreen);

      // The logo sits in the top-right corner, above the base and the b-roll.
      const logoPatch = 'crop=100:50:900:60';
      const isWhite = (rgb: number[]) => rgb.every((channel) => channel > 200);
      expect(regionColour(result.videoPath, 0.5, logoPatch)).toSatisfy(isWhite);
      expect(regionColour(result.videoPath, 1.5, logoPatch)).toSatisfy(isWhite);
    },
    RENDER_TIMEOUT_MS,
  );

  it(
    'uses an avatar clip as the base with its own audio, mixes music, and supports other canvases',
    async () => {
      const outDir = tempDir();
      const avatar = join(outDir, 'avatar.mp4');
      const music = join(outDir, 'music.wav');
      // A 3 second landscape clip with a loud tone stands in for a talking avatar.
      ffmpeg([
        '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=25:d=3',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', avatar,
      ]);
      ffmpeg(['-f', 'lavfi', '-i', 'sine=frequency=220:duration=1', music]);

      const renderer = new FfmpegRenderer();
      const withAvatar = await renderer.render({
        timeline: buildVideoTimeline({
          aspectRatio: '1:1',
          durationSec: 3,
          script: 'Three seconds of avatar speech for the test.',
          disclosureText: DISCLOSURE,
          base: { kind: 'video', path: avatar, loop: false },
          useBaseAudio: true,
          musicPath: music,
        }),
        outDir,
        thumbnailTitle: 'Square cut',
      });
      expectFinishedVideo(withAvatar.videoPath, 1080, 1080, 3);
      expect([withAvatar.width, withAvatar.height]).toEqual([1080, 1080]);
      expect(withAvatar.costUsd).toBe(0);
      expect(withAvatar.warnings).toEqual([]);
      expect(meanVolumeDb(withAvatar.videoPath)).toBeGreaterThan(-40);

      // Music alone (no voice) over a looped silent clip, on a landscape canvas.
      const landscapeDir = tempDir();
      const musicOnly = await renderer.render({
        timeline: buildVideoTimeline({
          aspectRatio: '16:9',
          durationSec: 4.5,
          script: 'Longer than the clip so it has to loop.',
          disclosureText: DISCLOSURE,
          base: { kind: 'video', path: avatar, loop: true },
          musicPath: music,
        }),
        outDir: landscapeDir,
      });
      expectFinishedVideo(musicOnly.videoPath, 1920, 1080, 4.5);
      const level = meanVolumeDb(musicOnly.videoPath);
      expect(level).toBeGreaterThan(-60);
      expect(level).toBeLessThan(-20);
    },
    RENDER_TIMEOUT_MS,
  );

  it(
    'still labels the video when the build has no subtitles filter, and refuses when it cannot',
    async () => {
      const outDir = tempDir();
      const timeline = buildVideoTimeline({
        aspectRatio: '9:16',
        durationSec: 3,
        script: 'Captions cannot be burned in on this build.',
        disclosureText: DISCLOSURE,
        base: { kind: 'background' },
      });
      const limited = new FfmpegRenderer({ availableFilters: ['drawtext'] });
      const result = await limited.render({ timeline, outDir, thumbnailTitle: 'A fairly long thumbnail title to wrap' });
      expectFinishedVideo(result.videoPath, 1080, 1920, 3);
      expect(statSync(result.thumbnailPath).size).toBeGreaterThan(1000);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toContain('no subtitles filter');

      const bare = new FfmpegRenderer({ availableFilters: [] });
      await expect(bare.render({ timeline, outDir: tempDir() })).rejects.toThrow(/disclosure label cannot be burned in/);
    },
    RENDER_TIMEOUT_MS,
  );

  it(
    'reports ffmpeg failures with its stderr and a timeout as retryable',
    async () => {
      const timeline = buildVideoTimeline({
        aspectRatio: '9:16',
        durationSec: 3,
        script: 'This render is meant to fail.',
        disclosureText: DISCLOSURE,
        base: { kind: 'image', path: join(tempDir(), 'no-such-face.png') },
      });
      const failed = await new FfmpegRenderer().render({ timeline, outDir: tempDir() }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failed).toBeInstanceOf(VideoPipelineError);
      expect((failed as VideoPipelineError).stage).toBe('RENDERING');
      expect((failed as VideoPipelineError).retryable).toBe(false);
      expect((failed as VideoPipelineError).message).toMatch(/ffmpeg exited with code \d+/);
      expect((failed as VideoPipelineError).message).toContain('no-such-face.png');

      const slow = buildVideoTimeline({
        aspectRatio: '9:16',
        durationSec: 30,
        script: 'This render is cut off by the timeout.',
        disclosureText: DISCLOSURE,
        base: { kind: 'background' },
      });
      const timedOut = await new FfmpegRenderer({ timeoutMs: 50 }).render({ timeline: slow, outDir: tempDir() }).then(
        () => null,
        (error: unknown) => error,
      );
      expect(timedOut).toBeInstanceOf(VideoPipelineError);
      expect((timedOut as VideoPipelineError).stage).toBe('RENDERING');
      expect((timedOut as VideoPipelineError).retryable).toBe(true);
    },
    RENDER_TIMEOUT_MS,
  );

  it('reports a missing binary as unavailable', async () => {
    const missing = new FfmpegRenderer({ ffmpegPath: join(tempDir(), 'no-ffmpeg-here') });
    expect(await missing.isAvailable()).toBe(false);
    const pipeline = new VideoPipeline({ voice: new SilentVoiceProvider(), renderer: missing });
    await expect(
      pipeline.produce({ workDir: tempDir(), script: 'Hello there world', disclosureText: DISCLOSURE }),
    ).rejects.toMatchObject({ stage: 'SETUP' });
  });
});
