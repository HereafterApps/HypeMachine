// Copyright (c) 2026 Raahil Kulshreshtha
//
// Caption timing helpers: speech length estimate, script-to-cue splitting,
// SRT output, and storyboard timestamp parsing.

import type { CaptionCue } from './types.js';

const WORDS_PER_SECOND = 2.6;
const MIN_SPEECH_SECONDS = 3;

function splitWords(text: string): string[] {
  return text.split(/\s+/).filter((word) => word.length > 0);
}

/** Rough spoken length of a text: about 2.6 words per second, never under 3 seconds. */
export function estimateSpeechSeconds(text: string, speed = 1): number {
  const pace = WORDS_PER_SECOND * (Number.isFinite(speed) && speed > 0 ? speed : 1);
  const seconds = splitWords(text).length / pace;
  return Math.max(MIN_SPEECH_SECONDS, Math.round(seconds * 100) / 100);
}

export interface CaptionOptions {
  /** A cue only ends at punctuation once it has this many words. Default 3. */
  minWords?: number;
  /** Hard cap on words per cue. Default 6. */
  maxWords?: number;
}

const roundMs = (seconds: number): number => Math.round(seconds * 1000) / 1000;

/**
 * Splits a script into short on-screen cues and spreads them over the audio.
 * Cues break at punctuation where possible and are timed by their share of
 * the script's characters, which tracks speech better than word counts.
 */
export function buildCaptionCues(script: string, durationSec: number, options: CaptionOptions = {}): CaptionCue[] {
  const minWords = Math.max(1, Math.floor(options.minWords ?? 3));
  const maxWords = Math.max(minWords, Math.floor(options.maxWords ?? 6));
  const words = splitWords(script);
  if (words.length === 0 || !(durationSec > 0)) return [];

  const groups: string[][] = [];
  let current: string[] = [];
  for (const word of words) {
    current.push(word);
    const endsClause = /[.!?,;:]["')\]]*$/.test(word);
    if (current.length >= maxWords || (endsClause && current.length >= minWords)) {
      groups.push(current);
      current = [];
    }
  }
  if (current.length > 0) groups.push(current);

  // A one or two word leftover flashes by too fast: fold it into the previous
  // cue, or split the pair evenly when together they would be too long.
  const last = groups[groups.length - 1];
  const previous = groups[groups.length - 2];
  if (last && previous && last.length < minWords) {
    const merged = [...previous, ...last];
    if (merged.length <= maxWords) {
      groups.splice(groups.length - 2, 2, merged);
    } else {
      const cut = Math.ceil(merged.length / 2);
      groups.splice(groups.length - 2, 2, merged.slice(0, cut), merged.slice(cut));
    }
  }

  // +1 per word stands in for the gap between words.
  const weights = groups.map((group) => group.reduce((sum, word) => sum + word.length + 1, 0));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let elapsed = 0;
  return groups.map((group, position) => {
    const startSec = roundMs((durationSec * elapsed) / total);
    elapsed += weights[position] ?? 0;
    const isLast = position === groups.length - 1;
    const endSec = isLast ? roundMs(durationSec) : roundMs((durationSec * elapsed) / total);
    return { index: position + 1, startSec, endSec, text: group.join(' ') };
  });
}

function srtTime(seconds: number): string {
  const totalMs = Math.max(0, Math.round(seconds * 1000));
  const pad = (value: number, width: number) => String(value).padStart(width, '0');
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
  const secs = Math.floor((totalMs % 60_000) / 1000);
  return `${pad(hours, 2)}:${pad(minutes, 2)}:${pad(secs, 2)},${pad(totalMs % 1000, 3)}`;
}

/** SubRip text for the cues, numbered by position. A change of speaker is named. */
export function toSrt(cues: readonly CaptionCue[]): string {
  return cues
    .map((cue, position) => {
      const newSpeaker = cue.speaker && cue.speaker !== cues[position - 1]?.speaker;
      const text = newSpeaker ? `${cue.speaker}: ${cue.text}` : cue.text;
      return `${position + 1}\n${srtTime(cue.startSec)} --> ${srtTime(cue.endSec)}\n${text}\n`;
    })
    .join('\n');
}

const CLOCK = String.raw`(?:\d+:){0,2}\d+(?:\.\d+)?`;
// Accepts "0:05-0:12", "00:05 - 00:12", "5s-12s", "0:05 to 0:12", and the en
// and em dashes that language models like to emit.
const RANGE = new RegExp(String.raw`^\s*(${CLOCK})\s*s?\s*(?:-|\u2013|\u2014|to)\s*(${CLOCK})\s*s?\s*$`, 'i');

function clockToSeconds(clock: string): number {
  return clock.split(':').reduce((total, part) => total * 60 + Number.parseFloat(part), 0);
}

/** Parses a storyboard range such as "0:05-0:12". Null when it is not a forward range. */
export function parseTimestampRange(value: string): { startSec: number; endSec: number } | null {
  const match = RANGE.exec(value);
  const start = match?.[1];
  const end = match?.[2];
  if (start === undefined || end === undefined) return null;
  const startSec = clockToSeconds(start);
  const endSec = clockToSeconds(end);
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) return null;
  return { startSec, endSec };
}
