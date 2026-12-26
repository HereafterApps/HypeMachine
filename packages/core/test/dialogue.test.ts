// Copyright (c) 2026 Raahil Kulshreshtha

import { describe, expect, it } from 'vitest';
import { contentDisclosure, disclosureFor, isDuoFormat, parseDialogue } from '../src/index.js';

const NAMES = ['Steve', 'Dr. Mia'] as const;

describe('parseDialogue', () => {
  it('splits turns, tolerating bold labels, case, blank lines and colons in the words', () => {
    expect(parseDialogue('**Steve:** Two things: paper, pencil.\r\n\r\ndr. mia: No.\n', NAMES)).toEqual([
      { speaker: 0, text: 'Two things: paper, pencil.' },
      { speaker: 1, text: 'No.' },
    ]);
  });

  it('refuses unlabelled lines, a silent character and endless scripts', () => {
    expect(() => parseDialogue('Steve: Hi\nand more\nDr. Mia: Hey', NAMES)).toThrow(/must start with/);
    expect(() => parseDialogue('Stevenson: Hi', NAMES)).toThrow(/must start with/);
    expect(() => parseDialogue('Steve: Hi\nDr. Mia:', NAMES)).toThrow(/Dr. Mia has no lines/);
    expect(() => parseDialogue('Steve: a\nDr. Mia: b\n'.repeat(21), NAMES)).toThrow(/42 lines/);
  });

  it('keeps names apart when one starts with the other', () => {
    expect(parseDialogue('Ann: a\nAnn Lee: b', ['Ann', 'Ann Lee']).map((l) => l.speaker)).toEqual([0, 1]);
  });
});

describe('disclosureFor', () => {
  const host = { name: 'Steve', disclosureText: 'AI character.' };
  it('names both characters as AI, without repeating the same label', () => {
    expect(disclosureFor(host)).toBe('AI character.');
    expect(disclosureFor(host, { name: 'Mia', disclosureText: 'ai character.' })).toBe(
      'Steve and Mia are both AI characters. AI character.',
    );
    expect(contentDisclosure({ format: 'SKIT', persona: host, guestPersona: null })).toBe(
      'Both characters in this video are AI. AI character.',
    );
    expect(contentDisclosure({ format: null, persona: host })).toBe('AI character.');
    expect(isDuoFormat('SKIT')).toBe(true);
    expect(isDuoFormat(null)).toBe(false);
  });
});
