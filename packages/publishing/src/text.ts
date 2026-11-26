// Copyright (c) 2026 Raahil Kulshreshtha
//
// Small text helpers shared by the providers. Internal to this package.

/** The first value that still has content after trimming. */
export function firstNonEmpty(...values: Array<string | null | undefined>): string | undefined {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

/** Hashtags as "#word": trimmed, exactly one leading "#", no duplicates (case-insensitive). */
export function normalizeHashtags(hashtags: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of hashtags) {
    const word = raw.trim().replace(/^#+/, '').replace(/\s+/g, '');
    if (!word) continue;
    const key = word.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(`#${word}`);
  }
  return result;
}

/** Case-insensitive "is this phrase already in the text". */
export function containsText(haystack: string, needle: string): boolean {
  return haystack.toLowerCase().includes(needle.trim().toLowerCase());
}

/** Whole-tag match: "#ed" is not considered contained in "#edtech". */
export function containsHashtag(text: string, tag: string): boolean {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`${escaped}(?![\\p{L}\\p{N}_])`, 'iu').test(text);
}

/** Cuts to at most `max` UTF-16 units without splitting a surrogate pair. */
export function truncateToLength(text: string, max: number): string {
  if (text.length <= max) return text;
  let result = '';
  for (const char of text) {
    if (result.length + char.length > max) break;
    result += char;
  }
  return result.trimEnd();
}

/** Cuts to at most `maxBytes` of UTF-8 without splitting a character. */
export function truncateToBytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let result = '';
  let bytes = 0;
  for (const char of text) {
    const size = Buffer.byteLength(char, 'utf8');
    if (bytes + size > maxBytes) break;
    result += char;
    bytes += size;
  }
  return result.trimEnd();
}
