// Copyright (c) 2026 Raahil Kulshreshtha

import { describe, expect, it } from 'vitest';
import { buildCaptionCues, estimateSpeechSeconds, parseTimestampRange, toSrt } from '../src/index.js';

const words = (count: number) => Array.from({ length: count }, (_, i) => `word${i}`).join(' ');

describe('estimateSpeechSeconds', () => {
  it('assumes about 2.6 words per second', () => {
    expect(estimateSpeechSeconds(words(26))).toBe(10);
    expect(estimateSpeechSeconds(words(130))).toBe(50);
  });

  it('never goes below three seconds', () => {
    expect(estimateSpeechSeconds('')).toBe(3);
    expect(estimateSpeechSeconds('Just four short words')).toBe(3);
  });

  it('scales with the speaking speed and ignores a nonsense speed', () => {
    expect(estimateSpeechSeconds(words(52), 2)).toBe(10);
    expect(estimateSpeechSeconds(words(26), 0)).toBe(10);
  });
});

describe('buildCaptionCues', () => {
  it('breaks at punctuation into short cues that keep every word in order', () => {
    const script = 'Stop scrolling right now. This app saves you hours, every single week.';
    const cues = buildCaptionCues(script, 9);
    expect(cues.map((cue) => cue.text)).toEqual([
      'Stop scrolling right now.',
      'This app saves you hours,',
      'every single week.',
    ]);
    expect(cues.map((cue) => cue.index)).toEqual([1, 2, 3]);
    expect(cues.map((cue) => cue.text).join(' ')).toBe(script);
  });

  it('caps a cue at six words when there is no punctuation', () => {
    const cues = buildCaptionCues(words(20), 10);
    for (const cue of cues) {
      const count = cue.text.split(' ').length;
      expect(count).toBeGreaterThanOrEqual(3);
      expect(count).toBeLessThanOrEqual(6);
    }
    expect(cues.map((cue) => cue.text).join(' ')).toBe(words(20));
  });

  it('rebalances a short leftover instead of flashing one word', () => {
    expect(buildCaptionCues('one two three four five six seven', 7).map((cue) => cue.text)).toEqual([
      'one two three four',
      'five six seven',
    ]);
    expect(buildCaptionCues('one two three. four', 4).map((cue) => cue.text)).toEqual(['one two three. four']);
  });

  it('covers the whole duration with back-to-back cues', () => {
    const cues = buildCaptionCues(words(40), 17.5);
    expect(cues[0]?.startSec).toBe(0);
    expect(cues[cues.length - 1]?.endSec).toBe(17.5);
    for (let i = 1; i < cues.length; i += 1) {
      expect(cues[i]?.startSec).toBe(cues[i - 1]?.endSec);
      expect(cues[i]?.endSec).toBeGreaterThan(cues[i]?.startSec ?? Infinity);
    }
  });

  it('times cues in proportion to their length', () => {
    const even = buildCaptionCues('aa bb cc dd ee ff gg hh ii jj kk ll', 6);
    expect(even.map((cue) => [cue.startSec, cue.endSec])).toEqual([
      [0, 3],
      [3, 6],
    ]);

    // 28 and 35 weight units out of 63: the longer cue gets the longer slot.
    const uneven = buildCaptionCues('one two three four five six seven eight nine ten eleven twelve', 12);
    expect(uneven).toHaveLength(2);
    expect(uneven[0]?.endSec).toBeCloseTo((12 * 28) / 63, 3);
    expect(uneven[1]?.endSec).toBe(12);
  });

  it('returns nothing for an empty script or a zero duration', () => {
    expect(buildCaptionCues('   ', 10)).toEqual([]);
    expect(buildCaptionCues('some words here', 0)).toEqual([]);
  });

  it('honours custom cue sizes', () => {
    const cues = buildCaptionCues(words(8), 8, { minWords: 2, maxWords: 4 });
    expect(cues.map((cue) => cue.text.split(' ').length)).toEqual([4, 4]);
  });
});

describe('toSrt', () => {
  it('writes numbered SubRip blocks with comma milliseconds', () => {
    const srt = toSrt([
      { index: 1, startSec: 0, endSec: 1.5, text: 'Hello there' },
      { index: 2, startSec: 1.5, endSec: 3723.004, text: 'Bye' },
    ]);
    expect(srt).toBe(
      ['1', '00:00:00,000 --> 00:00:01,500', 'Hello there', '', '2', '00:00:01,500 --> 01:02:03,004', 'Bye', ''].join(
        '\n',
      ),
    );
  });

  it('is empty for no cues', () => {
    expect(toSrt([])).toBe('');
  });
});

describe('parseTimestampRange', () => {
  it('parses the common range spellings', () => {
    expect(parseTimestampRange('0:05-0:12')).toEqual({ startSec: 5, endSec: 12 });
    expect(parseTimestampRange(' 00:05 - 00:12 ')).toEqual({ startSec: 5, endSec: 12 });
    expect(parseTimestampRange('0:05 to 0:12')).toEqual({ startSec: 5, endSec: 12 });
    expect(parseTimestampRange('5s-12s')).toEqual({ startSec: 5, endSec: 12 });
    expect(parseTimestampRange('0-3.5')).toEqual({ startSec: 0, endSec: 3.5 });
    expect(parseTimestampRange('1:02:03-1:02:10.5')).toEqual({ startSec: 3723, endSec: 3730.5 });
    expect(parseTimestampRange('0:05\u20130:12')).toEqual({ startSec: 5, endSec: 12 });
  });

  it('rejects anything that is not a forward range', () => {
    for (const bad of ['', 'intro', '0:05', '0:12-0:05', '0:05-0:05', 'around 0:05', '0:05-0:12 (cutaway)']) {
      expect(parseTimestampRange(bad)).toBeNull();
    }
  });
});
