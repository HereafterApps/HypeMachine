// Copyright (c) 2026 Raahil Kulshreshtha
//
// ASS subtitle scripts for burned-in text. One libass pass draws the
// captions, the disclosure label and the thumbnail title, which keeps font
// lookup, wrapping and escaping in one place on every platform.

import type { VideoTimeline } from './types.js';
import { collapseWhitespace } from './util.js';

export interface AssStyle {
  name: string;
  fontSize: number;
  bold: boolean;
  /** 1 draws an outline and shadow, 3 draws an opaque box behind the text. */
  borderStyle: 1 | 3;
  outline: number;
  shadow: number;
  /** ASS colour (&HAABBGGRR) of the outline, or of the box for border style 3. */
  outlineColour: string;
  /** Numpad layout: 2 is bottom centre, 8 is top centre. */
  alignment: number;
  marginH: number;
  marginV: number;
}

const STYLE_FORMAT =
  'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, ' +
  'Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, ' +
  'MarginR, MarginV, Encoding';

function styleLine(style: AssStyle): string {
  return [
    `Style: ${style.name}`,
    'Arial',
    style.fontSize,
    '&H00FFFFFF',
    '&H000000FF',
    style.outlineColour,
    '&H80000000',
    style.bold ? -1 : 0,
    0,
    0,
    0,
    100,
    100,
    0,
    0,
    style.borderStyle,
    style.outline,
    style.shadow,
    style.alignment,
    style.marginH,
    style.marginH,
    style.marginV,
    1,
  ].join(',');
}

function assTime(seconds: number): string {
  const totalCs = Math.max(0, Math.round(seconds * 100));
  const pad = (value: number) => String(value).padStart(2, '0');
  const hours = Math.floor(totalCs / 360_000);
  const minutes = Math.floor((totalCs % 360_000) / 6000);
  const secs = Math.floor((totalCs % 6000) / 100);
  return `${hours}:${pad(minutes)}:${pad(secs)}.${pad(totalCs % 100)}`;
}

/**
 * Makes text safe for a Dialogue line. Braces open override tags and a
 * backslash starts an escape, so both are swapped for harmless look-alikes.
 */
export function assText(text: string): string {
  return collapseWhitespace(text).replace(/\{/g, '(').replace(/\}/g, ')').replace(/\\/g, '/');
}

function dialogue(
  layer: number,
  startSec: number,
  endSec: number,
  style: string,
  text: string,
  speaker?: { name: string; fontSize: number },
): string {
  // The name sits on its own smaller amber line; {\r} returns to the caption style.
  const name = speaker ? `{\\fs${speaker.fontSize}\\c&H33C4FF&}${assText(speaker.name)}{\\r}\\N` : '';
  return `Dialogue: ${layer},${assTime(startSec)},${assTime(endSec)},${style},,0,0,0,,${name}${assText(text)}`;
}

/** Text sizes and margins for a canvas; shared with the renderer's drawtext fallback. */
export function textStyles(timeline: VideoTimeline): Record<'caption' | 'disclosure' | 'title', AssStyle> {
  const { width, height } = timeline;
  const unit = Math.min(width, height);
  const vertical = height > width;
  return {
    caption: {
      name: 'Caption',
      fontSize: Math.round(unit * 0.066),
      bold: true,
      borderStyle: 1,
      outline: 5,
      shadow: 2,
      outlineColour: '&H00000000',
      alignment: 2,
      marginH: Math.round(width * 0.08),
      // Vertical feeds cover the bottom fifth with their own UI.
      marginV: Math.round(height * (vertical ? 0.22 : 0.14)),
    },
    disclosure: {
      name: 'Disclosure',
      fontSize: Math.round(unit * 0.028),
      bold: false,
      borderStyle: 3,
      outline: 8,
      shadow: 0,
      outlineColour: '&H80000000',
      alignment: 2,
      marginH: Math.round(width * 0.06),
      marginV: Math.round(height * 0.04),
    },
    title: {
      name: 'Title',
      fontSize: Math.round(unit * 0.085),
      bold: true,
      borderStyle: 1,
      outline: 6,
      shadow: 3,
      outlineColour: '&H00000000',
      alignment: 8,
      marginH: Math.round(width * 0.08),
      marginV: Math.round(height * 0.12),
    },
  };
}

function script(timeline: VideoTimeline, styleList: AssStyle[], events: string[]): string {
  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${timeline.width}`,
    `PlayResY: ${timeline.height}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    STYLE_FORMAT,
    ...styleList.map(styleLine),
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events,
    '',
  ].join('\n');
}

/** Captions plus the disclosure label for the main video. */
export function buildVideoAss(timeline: VideoTimeline): string {
  const style = textStyles(timeline);
  // The label outlasts the timeline by a second so the final frame is never bare.
  const events = [dialogue(0, 0, timeline.durationSec + 1, style.disclosure.name, timeline.disclosureText)];
  for (const cue of timeline.captions) {
    if (cue.endSec <= cue.startSec) continue;
    const speaker = cue.speaker
      ? { name: cue.speaker, fontSize: Math.round(style.caption.fontSize * 0.7) }
      : undefined;
    events.push(dialogue(1, cue.startSec, cue.endSec, style.caption.name, cue.text, speaker));
  }
  return script(timeline, [style.caption, style.disclosure], events);
}

/** Title plus the disclosure label for the single thumbnail frame (shown at time zero). */
export function buildThumbnailAss(timeline: VideoTimeline, title: string | null): string {
  const style = textStyles(timeline);
  const events = [dialogue(0, 0, 10, style.disclosure.name, timeline.disclosureText)];
  if (title) events.push(dialogue(1, 0, 10, style.title.name, title));
  return script(timeline, [style.title, style.disclosure], events);
}
