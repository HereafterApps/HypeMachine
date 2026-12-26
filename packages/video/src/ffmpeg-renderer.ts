// Copyright (c) 2026 Raahil Kulshreshtha
//
// Default renderer: composes the timeline into an H.264/AAC MP4 and a JPEG
// thumbnail with a single ffmpeg run. Works offline.

import { copyFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { buildThumbnailAss, buildVideoAss, textStyles } from './ass.js';
import { probeMedia, resolveFfmpegPath, resolveFfprobePath, type MediaInfo } from './media.js';
import { runProcess, tailLines } from './process.js';
import { VideoPipelineError, type RenderProvider, type RenderResult, type VideoTimeline } from './types.js';
import { clamp, collapseWhitespace, errorMessage, isFile, isMissingBinary } from './util.js';

export const VIDEO_FILE = 'video.mp4';
export const THUMBNAIL_FILE = 'thumbnail.jpg';
// Text files are referenced from filter strings by bare name: ffmpeg runs
// with the output directory as its cwd, which sidesteps the escaping that
// Windows drive letters need inside a filter graph.
const VIDEO_ASS_FILE = 'captions.ass';
const THUMBNAIL_ASS_FILE = 'thumbnail.ass';
const DISCLOSURE_TEXT_PREFIX = 'disclosure';
const TITLE_TEXT_PREFIX = 'thumbnail-title';
const FONT_FILE = 'font.ttf';

const DEFAULT_PRESET = 'veryfast';
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const AUDIO_FORMAT = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo';

export interface FfmpegRendererOptions {
  /** Defaults to FFMPEG_PATH, then `ffmpeg` on PATH. */
  ffmpegPath?: string;
  /** Defaults to FFPROBE_PATH, then `ffprobe` on PATH. */
  ffprobePath?: string;
  /** x264 preset. Defaults to VIDEO_FFMPEG_PRESET, then `veryfast`. */
  preset?: string;
  /** Defaults to VIDEO_RENDER_TIMEOUT_MS, then 10 minutes. */
  timeoutMs?: number;
  /** Skip the `ffmpeg -filters` check and assume exactly these filters exist. For tests. */
  availableFilters?: readonly string[];
  env?: NodeJS.ProcessEnv;
}

export interface RenderPlanOptions {
  /** Filter names the ffmpeg build provides. */
  filters: ReadonlySet<string>;
  preset: string;
  thumbnailTitle?: string | null;
  /** Font file name inside the output directory for the drawtext fallback. */
  fontFile?: string | null;
}

export interface RenderPlan {
  args: string[];
  /** Text files to write into the output directory before running ffmpeg. */
  files: Array<{ name: string; content: string }>;
  warnings: string[];
}

const sec = (value: number): string => value.toFixed(3);

function wrapText(text: string, maxChars: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of collapseWhitespace(text).split(' ')) {
    if (line.length > 0 && line.length + 1 + word.length > maxChars) {
      lines.push(line);
      line = word;
    } else {
      line = line.length > 0 ? `${line} ${word}` : word;
    }
  }
  if (line.length > 0) lines.push(line);
  return lines;
}

/**
 * Translates a timeline into ffmpeg arguments. Pure, so the graph can be
 * unit tested without running ffmpeg. Output and text file names are
 * relative to the directory ffmpeg will run in.
 */
export function buildRenderPlan(timeline: VideoTimeline, options: RenderPlanOptions): RenderPlan {
  const { width, height, fps, durationSec } = timeline;
  if (!(durationSec > 0) || !Number.isFinite(durationSec)) {
    throw new VideoPipelineError(`Timeline duration must be positive, got ${durationSec}.`, 'RENDERING');
  }
  const plan: RenderPlan = { args: [], files: [], warnings: [] };
  const inputs: string[] = [];
  let inputCount = 0;
  const addInput = (...args: string[]): number => {
    inputs.push(...args);
    return inputCount++;
  };
  const chains: string[] = [];
  // Every visual input is brought to limited-range YUV as it enters the
  // graph. JPEGs and some screen recordings are full range, and one such
  // input would otherwise flip the whole output to full range (yuvj420p),
  // which many players and platforms show with wrong contrast.
  const cover = (w: number, h: number, format: string): string =>
    `scale=${w}:${h}:force_original_aspect_ratio=increase:out_range=tv,format=${format},crop=${w}:${h},setsar=1`;
  const fill = cover(width, height, 'yuv420p');

  // ---- base layer
  let baseIndex: number;
  if (timeline.base.kind === 'video') {
    const source = resolve(timeline.base.path);
    if (timeline.base.loop) {
      baseIndex = addInput('-stream_loop', '-1', '-i', source);
      chains.push(`[${baseIndex}:v]${fill},fps=${fps}[base]`);
    } else {
      baseIndex = addInput('-i', source);
      // Hold the last frame if the clip is a little shorter than the timeline.
      chains.push(`[${baseIndex}:v]${fill},fps=${fps},tpad=stop_mode=clone:stop_duration=${sec(durationSec)}[base]`);
    }
  } else if (timeline.base.kind === 'image') {
    baseIndex = addInput('-i', resolve(timeline.base.path));
    const frames = Math.ceil(durationSec * fps) + fps;
    const zoom = clamp(0.012 * durationSec, 0.05, 0.15).toFixed(4);
    // zoompan rounds its crop window to whole (chroma) pixels, which shows
    // up as jitter on a slow zoom. Working at twice the canvas size without
    // chroma subsampling hides it.
    chains.push(
      `[${baseIndex}:v]${cover(width * 2, height * 2, 'yuv444p')},` +
        `zoompan=z='1+${zoom}*on/${frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${width}x${height}:fps=${fps},` +
        'format=yuv420p,setsar=1[base]',
    );
  } else {
    const length = sec(durationSec + 1);
    const source = options.filters.has('gradients')
      ? `gradients=s=${width}x${height}:r=${fps}:d=${length}:c0=0x0b1220:c1=0x1e293b:x0=0:y0=0:x1=0:y1=${height}:nb_colors=2:speed=0`
      : `color=c=0x0f172a:s=${width}x${height}:r=${fps}:d=${length}`;
    baseIndex = addInput('-f', 'lavfi', '-i', source);
    chains.push(`[${baseIndex}:v]scale=out_range=tv,format=yuv420p,setsar=1[base]`);
  }

  // ---- b-roll overlays
  let video = 'base';
  timeline.overlays.forEach((overlay, position) => {
    const start = sec(overlay.startSec);
    const end = sec(overlay.endSec);
    const source = resolve(overlay.path);
    // The overlay stream is shifted to its start time; before that the base
    // shows through. A still is one frame that the overlay filter keeps
    // repeating, so `enable` alone bounds its time on screen.
    if (overlay.media === 'image') {
      const index = addInput('-i', source);
      chains.push(`[${index}:v]${fill},setpts=PTS-STARTPTS+${start}/TB[ov${position}]`);
      chains.push(`[${video}][ov${position}]overlay=0:0:enable='between(t,${start},${end})'[v${position}]`);
    } else {
      const index = addInput('-stream_loop', '-1', '-t', sec(overlay.endSec - overlay.startSec), '-i', source);
      chains.push(`[${index}:v]${fill},fps=${fps},setpts=PTS-STARTPTS+${start}/TB[ov${position}]`);
      chains.push(
        `[${video}][ov${position}]overlay=0:0:eof_action=pass:enable='between(t,${start},${end})'[v${position}]`,
      );
    }
    video = `v${position}`;
  });

  // ---- logo
  if (timeline.logoPath) {
    const index = addInput('-i', resolve(timeline.logoPath));
    const margin = Math.round(width * 0.04);
    // yuva keeps the logo's transparency while matching the video's range.
    chains.push(`[${index}:v]scale=${Math.round(width * 0.16)}:-1:out_range=tv,format=yuva420p[logo]`);
    chains.push(`[${video}][logo]overlay=x=W-w-${margin}:y=${margin}[branded]`);
    video = 'branded';
  }

  // ---- burned-in text, on the video and on a clean frame for the thumbnail
  const thumbnailAt = durationSec >= 2 ? 1 : durationSec / 2;
  const title = options.thumbnailTitle ? collapseWhitespace(options.thumbnailTitle) : '';
  chains.push(`[${video}]split=2[main][thumbsrc]`);
  const thumbnailFrame = `[thumbsrc]trim=start=${sec(thumbnailAt)},setpts=PTS-STARTPTS`;
  if (options.filters.has('subtitles')) {
    plan.files.push({ name: VIDEO_ASS_FILE, content: buildVideoAss(timeline) });
    plan.files.push({ name: THUMBNAIL_ASS_FILE, content: buildThumbnailAss(timeline, title || null) });
    chains.push(`[main]subtitles=filename=${VIDEO_ASS_FILE},format=yuv420p[vout]`);
    chains.push(`${thumbnailFrame},subtitles=filename=${THUMBNAIL_ASS_FILE}[tout]`);
  } else if (options.filters.has('drawtext')) {
    plan.warnings.push(
      'This ffmpeg build has no subtitles filter (libass); captions were not burned into the video. The .srt file is still available.',
    );
    const style = textStyles(timeline);
    const font = options.fontFile ? `:fontfile=${options.fontFile}` : '';
    // One drawtext per line, each reading its own file: recent ffmpeg
    // releases draw a stray box glyph for a newline inside drawtext text,
    // and a file keeps the text clear of filter-string escaping.
    const drawLines = (
      prefix: string,
      lines: string[],
      fontSize: number,
      look: string,
      yOfLine: (line: number) => string,
    ): string =>
      lines
        .map((line, position) => {
          const name = `${prefix}-${position + 1}.txt`;
          plan.files.push({ name, content: line });
          return (
            `drawtext=textfile=${name}:expansion=none${font}:fontsize=${fontSize}:${look}` +
            `:x=(w-text_w)/2:y=${yOfLine(position)}`
          );
        })
        .join(',');

    const disclosureSize = style.disclosure.fontSize;
    const disclosureLines = wrapText(timeline.disclosureText, Math.floor((width * 0.88) / (disclosureSize * 0.5)));
    const disclosureStep = Math.round(disclosureSize * 1.5);
    const disclosure = drawLines(
      DISCLOSURE_TEXT_PREFIX,
      disclosureLines,
      disclosureSize,
      'fontcolor=white:box=1:boxcolor=black@0.5:boxborderw=8',
      (line) => `h-${style.disclosure.marginV + (disclosureLines.length - line) * disclosureStep}`,
    );
    chains.push(`[main]${disclosure},format=yuv420p[vout]`);
    let thumbnail = `${thumbnailFrame},${disclosure}`;
    if (title) {
      const titleSize = style.title.fontSize;
      const titleStep = Math.round(titleSize * 1.25);
      thumbnail += `,${drawLines(
        TITLE_TEXT_PREFIX,
        wrapText(title, Math.floor((width * 0.84) / (titleSize * 0.55))),
        titleSize,
        'fontcolor=white:borderw=6:bordercolor=black',
        (line) => String(style.title.marginV + line * titleStep),
      )}`;
    }
    chains.push(`${thumbnail}[tout]`);
  } else {
    // Shipping a persona video without its AI disclosure is not an option.
    throw new VideoPipelineError(
      'This ffmpeg build has neither the subtitles nor the drawtext filter, so the mandatory AI disclosure label cannot be burned in. Install an ffmpeg build with libass or libfreetype.',
      'RENDERING',
    );
  }

  // ---- audio: every output carries a stereo track, silent if need be
  if (timeline.audio.useBaseAudio && timeline.base.kind === 'video') {
    chains.push(`[${baseIndex}:a]${AUDIO_FORMAT},apad[voice]`);
  } else if (timeline.audio.voiceParts?.length) {
    const parts = timeline.audio.voiceParts.map((part, position) => {
      const index = addInput('-i', resolve(part.path));
      const delay = Math.round(part.startSec * 1000);
      chains.push(`[${index}:a]${AUDIO_FORMAT},adelay=${delay}:all=1[turn${position}]`);
      return `[turn${position}]`;
    });
    // normalize=0: turns do not overlap, so none may be turned down for the others.
    const mix = `amix=inputs=${parts.length}:duration=longest:dropout_transition=0:normalize=0,`;
    chains.push(`${parts.join('')}${parts.length > 1 ? mix : ''}apad[voice]`);
  } else if (timeline.audio.voicePath) {
    const index = addInput('-i', resolve(timeline.audio.voicePath));
    chains.push(`[${index}:a]${AUDIO_FORMAT},apad[voice]`);
  } else {
    const index = addInput('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
    chains.push(`[${index}:a]${AUDIO_FORMAT}[voice]`);
  }
  if (timeline.audio.musicPath) {
    const index = addInput('-stream_loop', '-1', '-i', resolve(timeline.audio.musicPath));
    const volume = clamp(timeline.audio.musicVolume, 0, 1).toFixed(3);
    const fade = durationSec > 2 ? `,afade=t=out:st=${sec(durationSec - 1)}:d=1` : '';
    chains.push(`[${index}:a]${AUDIO_FORMAT},volume=${volume}${fade}[music]`);
    // normalize=0 keeps the voice at full level instead of halving both inputs.
    chains.push(
      `[voice][music]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,atrim=duration=${sec(durationSec)}[aout]`,
    );
  } else {
    chains.push(`[voice]atrim=duration=${sec(durationSec)}[aout]`);
  }

  plan.args = [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-y',
    ...inputs,
    '-filter_complex', chains.join(';'),
    '-map', '[vout]', '-map', '[aout]',
    '-t', sec(durationSec), '-r', String(fps),
    '-c:v', 'libx264', '-preset', options.preset, '-crf', '23', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2',
    '-movflags', '+faststart',
    VIDEO_FILE,
    // The JPEG encoder wants full-range YUV; yuvj420p asks for it on every ffmpeg version.
    '-map', '[tout]', '-frames:v', '1', '-q:v', '3', '-pix_fmt', 'yuvj420p', '-update', '1',
    THUMBNAIL_FILE,
  ];
  return plan;
}

const FALLBACK_FONTS: Partial<Record<NodeJS.Platform, string[]>> = {
  win32: [
    join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts', 'arial.ttf'),
    join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts', 'segoeui.ttf'),
  ],
  darwin: ['/System/Library/Fonts/Supplemental/Arial.ttf', '/Library/Fonts/Arial.ttf'],
  linux: [
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/TTF/DejaVuSans.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
  ],
};

function positiveInteger(value: string | undefined): number | undefined {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined;
}

export class FfmpegRenderer implements RenderProvider {
  readonly name = 'ffmpeg';
  private readonly ffmpegPath: string;
  private readonly ffprobePath: string;
  private readonly preset: string;
  private readonly timeoutMs: number;
  /** Filter names of this ffmpeg build, looked up once. */
  private filters: Promise<ReadonlySet<string>> | undefined;

  constructor(options: FfmpegRendererOptions = {}) {
    const env = options.env ?? process.env;
    this.ffmpegPath = options.ffmpegPath ?? resolveFfmpegPath(env);
    this.ffprobePath = options.ffprobePath ?? resolveFfprobePath(env);
    this.preset = options.preset ?? (env.VIDEO_FFMPEG_PRESET?.trim() || DEFAULT_PRESET);
    this.timeoutMs = options.timeoutMs ?? positiveInteger(env.VIDEO_RENDER_TIMEOUT_MS) ?? DEFAULT_TIMEOUT_MS;
    if (options.availableFilters) this.filters = Promise.resolve(new Set(options.availableFilters));
  }

  async isAvailable(): Promise<boolean> {
    try {
      const result = await runProcess(this.ffmpegPath, ['-version'], { timeoutMs: 15_000 });
      return result.code === 0;
    } catch {
      // Not startable (missing, not executable): that is what "unavailable" means.
      return false;
    }
  }

  private listFilters(): Promise<ReadonlySet<string>> {
    this.filters ??= (async () => {
      const result = await this.run(['-hide_banner', '-filters'], undefined, 30_000);
      if (result.code !== 0) {
        throw new VideoPipelineError(
          `ffmpeg could not list its filters (exit code ${result.code}):\n${tailLines(result.stderr, 15)}`,
          'RENDERING',
        );
      }
      const names = new Set<string>();
      for (const line of result.stdout.split(/\r?\n/)) {
        // Rows look like " T. overlay  VV->V  description"; the legend rows have no "->".
        const match = /^\s*[A-Z.]{2,3}\s+(\S+)\s+\S+->\S+/.exec(line);
        if (match?.[1]) names.add(match[1]);
      }
      return names;
    })();
    return this.filters;
  }

  private async run(args: string[], cwd: string | undefined, timeoutMs: number) {
    let result;
    try {
      result = await runProcess(this.ffmpegPath, args, { cwd, timeoutMs });
    } catch (error) {
      const reason = isMissingBinary(error)
        ? `ffmpeg was not found at "${this.ffmpegPath}"; install it or set FFMPEG_PATH`
        : `ffmpeg could not be started: ${errorMessage(error)}`;
      throw new VideoPipelineError(reason, 'RENDERING', false, { cause: error });
    }
    if (result.timedOut) {
      throw new VideoPipelineError(
        `ffmpeg did not finish within ${timeoutMs} ms and was stopped.`,
        'RENDERING',
        true,
      );
    }
    return result;
  }

  /** Copies a system font next to the outputs so drawtext can load it by bare name. */
  private async stageFallbackFont(outDir: string): Promise<string | null> {
    for (const candidate of FALLBACK_FONTS[process.platform] ?? []) {
      if (await isFile(candidate)) {
        await copyFile(candidate, join(outDir, FONT_FILE));
        return FONT_FILE;
      }
    }
    // No known font: drawtext then relies on its own default through fontconfig.
    return null;
  }

  async render(input: { timeline: VideoTimeline; outDir: string; thumbnailTitle?: string }): Promise<RenderResult> {
    const { timeline } = input;
    const outDir = resolve(input.outDir);
    const filters = await this.listFilters();
    const needsFont = !filters.has('subtitles') && filters.has('drawtext');
    const plan = buildRenderPlan(timeline, {
      filters,
      preset: this.preset,
      thumbnailTitle: input.thumbnailTitle,
      fontFile: needsFont ? await this.stageFallbackFont(outDir) : null,
    });
    for (const file of plan.files) {
      await writeFile(join(outDir, file.name), file.content, 'utf8');
    }

    const result = await this.run(plan.args, outDir, this.timeoutMs);
    if (result.code !== 0) {
      throw new VideoPipelineError(
        `ffmpeg exited with code ${result.code}:\n${tailLines(result.stderr, 15) || 'no error output'}`,
        'RENDERING',
      );
    }

    const videoPath = join(outDir, VIDEO_FILE);
    const thumbnailPath = join(outDir, THUMBNAIL_FILE);
    for (const output of [videoPath, thumbnailPath]) {
      if (!(await isFile(output)) || (await stat(output)).size === 0) {
        throw new VideoPipelineError(`ffmpeg reported success but ${output} is missing or empty.`, 'RENDERING');
      }
    }

    const warnings = [...plan.warnings];
    let info: MediaInfo | null;
    try {
      info = await probeMedia(videoPath, this.ffprobePath);
    } catch (error) {
      throw new VideoPipelineError(
        `The rendered video cannot be read back: ${errorMessage(error)}`,
        'RENDERING',
        false,
        { cause: error },
      );
    }
    if (info === null) {
      warnings.push('ffprobe was not found; the reported duration and size come from the timeline, not the file.');
    }
    return {
      videoPath,
      thumbnailPath,
      durationSec: info?.durationSec ?? timeline.durationSec,
      width: info?.width ?? timeline.width,
      height: info?.height ?? timeline.height,
      costUsd: 0,
      warnings,
    };
  }
}
