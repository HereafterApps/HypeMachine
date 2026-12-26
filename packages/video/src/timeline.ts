// Copyright (c) 2026 Raahil Kulshreshtha
//
// Timeline assembly: canvas sizes, b-roll placement from the storyboard, and
// the VideoTimeline handed to a renderer.

import { extname } from 'node:path';
import { buildCaptionCues, parseTimestampRange } from './captions.js';
import {
  VideoPipelineError,
  type AspectRatio,
  type BrollShot,
  type CaptionCue,
  type TimelineBase,
  type TimelineOverlay,
  type VideoTimeline,
} from './types.js';

export const VIDEO_FPS = 30;
const MUSIC_VOLUME = 0.12;

const CANVAS: Record<AspectRatio, { width: number; height: number }> = {
  '9:16': { width: 1080, height: 1920 },
  '16:9': { width: 1920, height: 1080 },
  '1:1': { width: 1080, height: 1080 },
};

export function canvasFor(aspectRatio: AspectRatio): { width: number; height: number } {
  const canvas = CANVAS[aspectRatio];
  if (!canvas) {
    throw new VideoPipelineError(
      `Unsupported aspect ratio "${String(aspectRatio)}" (use 9:16, 16:9 or 1:1).`,
      'SETUP',
    );
  }
  return canvas;
}

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff']);

/** Still images are held on screen; everything else is played as a clip. */
export function isImagePath(path: string): boolean {
  return IMAGE_EXTENSIONS.has(extname(path).toLowerCase());
}

export interface BrollPlan {
  overlays: TimelineOverlay[];
  used: string[];
  warnings: string[];
}

/**
 * Places b-roll: each storyboard shot with a usable time range takes the
 * next file in the list. Shots that cannot be placed are reported, never
 * silently dropped.
 */
export function planBrollOverlays(
  shots: readonly BrollShot[] | undefined,
  files: readonly string[],
  durationSec: number,
): BrollPlan {
  const plan: BrollPlan = { overlays: [], used: [], warnings: [] };
  // Storyboards are model-written JSON, so the shape is checked rather than trusted.
  const list: ReadonlyArray<Partial<BrollShot> | null | undefined> = Array.isArray(shots) ? shots : [];
  if (list.length === 0) {
    if (files.length > 0) {
      plan.warnings.push(
        `${files.length} b-roll file(s) were provided but the storyboard has no b-roll plan; they were not used.`,
      );
    }
    return plan;
  }
  if (files.length === 0) {
    plan.warnings.push(
      `The storyboard plans ${list.length} b-roll shot(s) but no b-roll files are available; rendered without b-roll overlays.`,
    );
    return plan;
  }

  let nextFile = 0;
  let withoutFile = 0;
  list.forEach((shot, position) => {
    const label = `B-roll shot ${position + 1}`;
    const timestamp = typeof shot?.timestamp === 'string' ? shot.timestamp : '';
    const range = parseTimestampRange(timestamp);
    if (!range) {
      plan.warnings.push(`${label} skipped: timestamp "${timestamp}" is not a range like 0:05-0:12.`);
      return;
    }
    if (range.startSec >= durationSec) {
      plan.warnings.push(
        `${label} skipped: it starts at ${range.startSec}s, after the video ends (${durationSec.toFixed(1)}s).`,
      );
      return;
    }
    const file = files[nextFile];
    if (file === undefined) {
      withoutFile += 1;
      return;
    }
    nextFile += 1;
    plan.overlays.push({
      path: file,
      media: isImagePath(file) ? 'image' : 'video',
      startSec: range.startSec,
      endSec: Math.min(range.endSec, durationSec),
      description: typeof shot?.description === 'string' ? shot.description : '',
    });
    plan.used.push(file);
  });
  if (withoutFile > 0) {
    plan.warnings.push(`${withoutFile} b-roll shot(s) had no file left to show; provide more b-roll files to cover them.`);
  }
  return plan;
}

/** One spoken turn of a two-character video, already placed on the timeline. */
export interface DialogueTurn {
  speaker: 0 | 1;
  name: string;
  text: string;
  startSec: number;
  endSec: number;
  audioPath: string | null;
}

/** Captions for each turn, timed inside that turn so they never drift from the voice. */
function dialogueCues(turns: readonly DialogueTurn[]): CaptionCue[] {
  return turns
    .flatMap((turn) =>
      buildCaptionCues(turn.text, turn.endSec - turn.startSec).map((cue) => ({
        ...cue,
        startSec: turn.startSec + cue.startSec,
        endSec: turn.startSec + cue.endSec,
        speaker: turn.name,
      })),
    )
    .map((cue, position) => ({ ...cue, index: position + 1 }));
}

/** Full-screen cuts to the second character while they talk; the first one is the base layer. */
export function speakerCuts(turns: readonly DialogueTurn[], guestPath: string, durationSec: number): TimelineOverlay[] {
  return turns.flatMap((turn, position) =>
    turn.speaker === 1
      ? [
          {
            path: guestPath,
            media: isImagePath(guestPath) ? ('image' as const) : ('video' as const),
            startSec: turn.startSec,
            // Holds through the short pause before the next turn.
            endSec: turns[position + 1]?.startSec ?? durationSec,
            description: `${turn.name} talking`,
          },
        ]
      : [],
  );
}

export interface TimelineInput {
  aspectRatio: AspectRatio;
  /** Full length of the video. */
  durationSec: number;
  /** Length of the spoken audio the captions are spread over; defaults to the full length. */
  speechDurationSec?: number;
  script: string;
  /** Set for a two-character video; replaces `script` and `voicePath`. */
  turns?: readonly DialogueTurn[];
  disclosureText: string;
  base: TimelineBase;
  overlays?: TimelineOverlay[];
  voicePath?: string | null;
  useBaseAudio?: boolean;
  musicPath?: string | null;
  logoPath?: string | null;
}

export function buildVideoTimeline(input: TimelineInput): VideoTimeline {
  const canvas = canvasFor(input.aspectRatio);
  const speechSec = Math.min(input.speechDurationSec ?? input.durationSec, input.durationSec);
  return {
    aspectRatio: input.aspectRatio,
    width: canvas.width,
    height: canvas.height,
    fps: VIDEO_FPS,
    durationSec: input.durationSec,
    base: input.base,
    overlays: input.overlays ?? [],
    captions: input.turns ? dialogueCues(input.turns) : buildCaptionCues(input.script, speechSec),
    audio: {
      voicePath: input.voicePath ?? null,
      ...(input.turns
        ? {
            voiceParts: input.turns.flatMap((turn) =>
              turn.audioPath ? [{ path: turn.audioPath, startSec: turn.startSec }] : [],
            ),
          }
        : {}),
      useBaseAudio: input.useBaseAudio ?? false,
      musicPath: input.musicPath ?? null,
      musicVolume: MUSIC_VOLUME,
    },
    disclosureText: input.disclosureText,
    logoPath: input.logoPath ?? null,
  };
}
