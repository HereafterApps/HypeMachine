// Copyright (c) 2026 Raahil Kulshreshtha
//
// Media inspection: ffmpeg/ffprobe binary discovery, an ffprobe wrapper, and
// a WAV header reader for machines without ffprobe.

import { open } from 'node:fs/promises';
import { runProcess, tailLines } from './process.js';
import { isMissingBinary } from './util.js';

export interface MediaInfo {
  durationSec: number | null;
  width: number | null;
  height: number | null;
  hasVideo: boolean;
  hasAudio: boolean;
}

/**
 * Inspects a media file. Resolves null when no probe tool is installed and
 * rejects when the tool ran but could not read the file.
 */
export type MediaProbe = (path: string) => Promise<MediaInfo | null>;

export function resolveFfmpegPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.FFMPEG_PATH?.trim() || 'ffmpeg';
}

export function resolveFfprobePath(env: NodeJS.ProcessEnv = process.env): string {
  return env.FFPROBE_PATH?.trim() || 'ffprobe';
}

interface FfprobeOutput {
  format?: { duration?: string };
  streams?: Array<{ codec_type?: string; width?: number; height?: number; duration?: string }>;
}

function positiveNumber(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number.parseFloat(String(value));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export async function probeMedia(path: string, ffprobePath: string): Promise<MediaInfo | null> {
  let result;
  try {
    result = await runProcess(
      ffprobePath,
      [
        '-v', 'error',
        '-print_format', 'json',
        '-show_entries', 'format=duration:stream=codec_type,width,height,duration',
        path,
      ],
      { timeoutMs: 30_000 },
    );
  } catch (error) {
    if (isMissingBinary(error)) return null;
    throw error;
  }
  if (result.timedOut) throw new Error(`ffprobe timed out reading ${path}`);
  if (result.code !== 0) {
    throw new Error(`ffprobe could not read ${path}: ${tailLines(result.stderr, 3) || `exit code ${result.code}`}`);
  }

  const parsed = JSON.parse(result.stdout) as FfprobeOutput;
  const streams = parsed.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === 'video');
  const streamDurations = streams
    .map((stream) => positiveNumber(stream.duration))
    .filter((value): value is number => value !== null);
  return {
    durationSec:
      positiveNumber(parsed.format?.duration) ??
      (streamDurations.length > 0 ? Math.max(...streamDurations) : null),
    width: positiveNumber(video?.width),
    height: positiveNumber(video?.height),
    hasVideo: video !== undefined,
    hasAudio: streams.some((stream) => stream.codec_type === 'audio'),
  };
}

export function createMediaProbe(ffprobePath: string = resolveFfprobePath()): MediaProbe {
  return (path) => probeMedia(path, ffprobePath);
}

/**
 * Duration of a PCM WAV file from its header, or null when the file is not
 * a WAV this reader understands.
 */
export async function wavDurationSec(path: string): Promise<number | null> {
  const handle = await open(path, 'r');
  try {
    const { size } = await handle.stat();
    const header = Buffer.alloc(Math.min(size, 4096));
    await handle.read(header, 0, header.length, 0);
    if (header.length < 12 || header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WAVE') {
      return null;
    }
    let offset = 12;
    let byteRate = 0;
    while (offset + 8 <= header.length) {
      const id = header.toString('ascii', offset, offset + 4);
      const chunkSize = header.readUInt32LE(offset + 4);
      if (id === 'fmt ' && offset + 20 <= header.length) byteRate = header.readUInt32LE(offset + 16);
      if (id === 'data') {
        if (byteRate <= 0) return null;
        // Streaming writers can leave a placeholder size; never trust it past the file end.
        const dataBytes = Math.min(chunkSize, size - (offset + 8));
        return dataBytes / byteRate;
      }
      // Chunks are padded to an even length.
      offset += 8 + chunkSize + (chunkSize % 2);
    }
    return null;
  } finally {
    await handle.close();
  }
}
