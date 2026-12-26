// Copyright (c) 2026 Raahil Kulshreshtha

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FfmpegRenderer,
  VideoPipeline,
  resolveFfmpegPath,
  type VoiceProvider,
  type VoiceRequest,
} from '../src/index.js';

const FFMPEG = resolveFfmpegPath();
const hasFfmpeg = spawnSync(FFMPEG, ['-version'], { windowsHide: true }).status === 0;
const run = (args: string[]) => execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { windowsHide: true });

/** Speaks a tone: low for the host, high for the guest, two seconds a turn. */
class ToneVoice implements VoiceProvider {
  readonly name = 'tone';
  calls: VoiceRequest[] = [];
  async isAvailable() {
    return true;
  }
  async generate(input: VoiceRequest) {
    this.calls.push(input);
    const audioPath = join(input.outDir, 'voice.wav');
    run(['-f', 'lavfi', '-i', `sine=f=${input.alternate ? 3000 : 300}:d=2`, audioPath]);
    return { audioPath, durationSec: 2, provider: this.name, costUsd: 0.01 };
  }
}

const LINES = [
  { speaker: 0 as const, text: 'Paper is best.' },
  { speaker: 1 as const, text: 'It is not.' },
  { speaker: 0 as const, text: 'It is so.' },
];

describe.skipIf(!hasFfmpeg)('two-character videos (real ffmpeg)', () => {
  const colourAt = (video: string, at: number) => [
    ...run(['-ss', String(at), '-i', video, '-frames:v', '1', '-vf', 'crop=iw/4:ih/8:iw*3/8:ih/4,scale=1:1:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']),
  ];
  /** Loudness of one second of audio after keeping only high or low tones. */
  const level = (video: string, at: number, filter: string) => {
    const { stderr } = spawnSync(FFMPEG, ['-hide_banner', '-ss', String(at), '-t', '1', '-i', video, '-vn', '-af', `${filter},volumedetect`, '-f', 'null', '-'], { encoding: 'utf8' });
    return Number(/mean_volume:\s*(-?[\d.]+)/.exec(stderr)?.[1]);
  };

  it('voices each turn, cuts the picture to the speaker and names them in the captions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hype-duo-'));
    const [red, blue] = ['red', 'blue'].map((colour) => {
      const path = join(dir, `${colour}.png`);
      run(['-f', 'lavfi', '-i', `color=${colour}:s=540x960`, '-frames:v', '1', path]);
      return path;
    });
    const voice = new ToneVoice();
    const result = await new VideoPipeline({ voice, renderer: new FfmpegRenderer({ preset: 'ultrafast' }) }).produce({
      workDir: dir,
      script: 'ignored',
      dialogue: {
        speakers: [
          { name: 'Steve', voiceId: 'v1', imagePath: red },
          { name: 'Mia', voiceId: 'v2', imagePath: blue },
        ],
        lines: LINES,
      },
      disclosureText: 'Steve and Mia are both AI characters.',
    });

    expect(voice.calls.map((c) => c.voiceId)).toEqual(['v1', 'v2', 'v1']);
    expect(new Set(voice.calls.map((c) => c.outDir)).size).toBe(3);
    expect(result.durationSec).toBeCloseTo(6.7, 0);
    expect(result.costs.totalUsd).toBeCloseTo(0.03);
    expect(result.warnings).toEqual([]);

    // Turns start at 0, 2.2 and 4.4 seconds.
    for (const [at, talking, silent] of [[1, 0, 2], [3.2, 2, 0], [5.4, 0, 2]] as const) {
      const rgb = colourAt(result.videoPath, at);
      expect(rgb[talking]! - rgb[silent]!, `picture at ${at}s`).toBeGreaterThan(80);
    }
    const [low, high] = ['lowpass=f=500,lowpass=f=500', 'highpass=f=2000,highpass=f=2000'];
    expect(level(result.videoPath, 0.5, low!)).toBeGreaterThan(level(result.videoPath, 0.5, high!) + 10);
    expect(level(result.videoPath, 2.7, high!)).toBeGreaterThan(level(result.videoPath, 2.7, low!) + 10);

    const srt = readFileSync(result.subtitlesPath, 'utf8');
    expect(srt).toContain('Steve: Paper is best.');
    expect(srt).toContain('Mia: It is not.');
  }, 180_000);

  it('shows neither face when one is missing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hype-duo-'));
    const result = await new VideoPipeline({ voice: new ToneVoice(), renderer: new FfmpegRenderer({ preset: 'ultrafast' }) }).produce({
      workDir: dir,
      script: 'x',
      dialogue: { speakers: [{ name: 'Steve' }, { name: 'Mia' }], lines: LINES },
      disclosureText: 'Both are AI.',
    });
    expect(result.warnings.join(' ')).toMatch(/Both characters need a face picture/);
  }, 180_000);
});
