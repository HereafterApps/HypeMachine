// Copyright (c) 2026 Raahil Kulshreshtha
//
// Two-character videos: the script format, and the disclosure that names both
// characters as AI. A script is one spoken turn per line, "Name: words", so
// the reviewer can read and edit it like any other script.

import { DUO_FORMATS, type ContentFormat } from './enums.js';

export interface DialogueLine {
  /** 0 is the campaign's own character, 1 is the guest. */
  speaker: 0 | 1;
  text: string;
}

export function isDuoFormat(format: string | null | undefined): format is ContentFormat {
  return (DUO_FORMATS as readonly string[]).includes(format ?? '');
}

/** Each turn is a separate voice file and picture change, so runaway scripts are refused. */
const MAX_LINES = 40;

/**
 * Splits a script into turns. Every line must start with one of the two names:
 * guessing who says an unlabelled line could put words in the wrong mouth.
 * Throws an Error whose message tells the reviewer what to fix.
 */
export function parseDialogue(script: string, names: readonly [string, string]): DialogueLine[] {
  const labels = names.map((name) => name.trim().toLowerCase());
  const lines: DialogueLine[] = [];
  for (const raw of script.split(/\r?\n/)) {
    // Models like to bold the label: "**Steve:** hello".
    const line = raw.replace(/\*\*/g, '').trim();
    if (!line) continue;
    const speaker = labels.findIndex((label) => line.toLowerCase().startsWith(`${label}:`));
    if (speaker === -1) {
      throw new Error(
        `Every line of a two-character script must start with "${names[0]}:" or "${names[1]}:". This one does not: "${line.slice(0, 60)}"`,
      );
    }
    const text = line.slice(line.indexOf(':', labels[speaker]!.length) + 1).trim();
    if (text) lines.push({ speaker: speaker as 0 | 1, text });
  }
  for (const speaker of [0, 1] as const) {
    if (!lines.some((line) => line.speaker === speaker)) {
      throw new Error(`${names[speaker]} has no lines in this two-character script.`);
    }
  }
  if (lines.length > MAX_LINES) {
    throw new Error(`This two-character script has ${lines.length} lines; the most a video can have is ${MAX_LINES}.`);
  }
  return lines;
}

/** The AI disclosure for a piece of content, covering every character in it. */
export function disclosureFor(
  host: { name: string; disclosureText: string },
  guest?: { name: string; disclosureText: string } | null,
): string {
  if (!guest) return host.disclosureText;
  const own = [host.disclosureText.trim()];
  if (guest.disclosureText.trim().toLowerCase() !== own[0]!.toLowerCase()) own.push(guest.disclosureText.trim());
  return [`${host.name} and ${guest.name} are both AI characters.`, ...own].join(' ');
}

/**
 * The label for a stored item. A guest deleted after the video was made is
 * still in the video, so the text keeps covering both characters.
 */
export function contentDisclosure(content: {
  format: string | null;
  persona: { name: string; disclosureText: string };
  guestPersona?: { name: string; disclosureText: string } | null;
}): string {
  if (isDuoFormat(content.format) && !content.guestPersona) {
    return `Both characters in this video are AI. ${content.persona.disclosureText.trim()}`;
  }
  return disclosureFor(content.persona, content.guestPersona);
}
