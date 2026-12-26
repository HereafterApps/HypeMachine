// Copyright (c) 2026 Raahil Kulshreshtha
//
// Display helpers. All dates render in the browser's local timezone via Intl.

import type { ContentItem, UploadFolder } from '../api';

const PLATFORM_LABELS: Record<string, string> = {
  YOUTUBE: 'YouTube',
  TIKTOK: 'TikTok',
  INSTAGRAM: 'Instagram',
  FACEBOOK: 'Facebook',
  X: 'X',
  THREADS: 'Threads',
  LINKEDIN: 'LinkedIn',
  WHATSAPP: 'WhatsApp',
  DISCORD: 'Discord',
  TELEGRAM: 'Telegram',
  MANUAL_EXPORT: 'Manual export',
};

const SPECIAL_LABELS: Record<string, string> = {
  DM_REPLY: 'DM reply',
  WHATSAPP_MESSAGE: 'WhatsApp message',
  HARD_CTA: 'Hard CTA',
  FAQ: 'FAQ',
  QA: 'Q and A',
  BROLL: 'B-roll',
  DRAFT_GENERATED: 'Draft',
  CTA: 'CTA',
};

/** "SHORT_VIDEO" to "Short video". */
export function label(value: string | null | undefined): string {
  if (!value) return '-';
  const special = SPECIAL_LABELS[value];
  if (special) return special;
  const text = value.replaceAll('_', ' ').toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function platformLabel(value: string | null | undefined): string {
  if (!value) return '-';
  return PLATFORM_LABELS[value] ?? label(value);
}

function toDate(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

const dateTimeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });
const relativeFormat = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const numberFormat = new Intl.NumberFormat();
const compactFormat = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });

export function formatDateTime(value: string | Date | null | undefined): string {
  const date = toDate(value);
  return date ? dateTimeFormat.format(date) : '-';
}

export function formatDate(value: string | Date | null | undefined): string {
  const date = toDate(value);
  return date ? dateFormat.format(date) : '-';
}

export function formatTime(value: string | Date | null | undefined): string {
  const date = toDate(value);
  return date ? timeFormat.format(date) : '-';
}

/** "in 3 hours", "2 days ago". */
export function formatRelative(value: string | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return '-';
  const seconds = Math.round((date.getTime() - Date.now()) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 60) return relativeFormat.format(seconds, 'second');
  if (abs < 3600) return relativeFormat.format(Math.round(seconds / 60), 'minute');
  if (abs < 86_400) return relativeFormat.format(Math.round(seconds / 3600), 'hour');
  return relativeFormat.format(Math.round(seconds / 86_400), 'day');
}

export function formatNumber(value: number | null | undefined): string {
  return value == null ? '-' : numberFormat.format(value);
}

export function formatCompact(value: number | null | undefined): string {
  return value == null ? '-' : compactFormat.format(value);
}

/** Engagement rates arrive as percentages already (6.4 means 6.4%). */
export function formatPercent(value: number | null | undefined): string {
  return value == null ? '-' : `${value.toFixed(value >= 100 ? 0 : 1)}%`;
}

export function formatUsd(value: number | null | undefined): string {
  if (value == null) return '-';
  // Per-item costs are often fractions of a cent, so small values keep 4 decimals.
  const digits = Math.abs(value) > 0 && Math.abs(value) < 1 ? 4 : 2;
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: digits,
  }).format(value);
}

export function formatDurationMs(value: number | null | undefined): string {
  if (value == null) return '-';
  if (value < 1000) return `${value} ms`;
  const seconds = value / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} min ${Math.round(seconds - minutes * 60)} s`;
}

export function formatSeconds(value: number | null | undefined): string {
  if (value == null) return '-';
  const minutes = Math.floor(value / 60);
  const seconds = Math.round(value - minutes * 60);
  return minutes > 0 ? `${minutes}:${String(seconds).padStart(2, '0')} min` : `${seconds} s`;
}

export function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** ISO timestamp to the value a datetime-local input expects (local time). */
export function toLocalInput(value: string | null | undefined): string {
  const date = toDate(value);
  if (!date) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** datetime-local value (local time) to an ISO timestamp; null when empty or invalid. */
export function fromLocalInput(value: string): string | null {
  const date = toDate(value);
  return date ? date.toISOString() : null;
}

/** ISO timestamp to a date input value (local calendar day). */
export function toDateInput(value: string | Date | null | undefined): string {
  const date = toDate(value);
  if (!date) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Date input value to the ISO instant of that local day's start (or end). */
export function fromDateInput(value: string, endOfDay = false): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const date = endOfDay
    ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 23, 59, 59, 999)
    : new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function localTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** One entry per non-empty line. */
export function splitLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

export function joinLines(values: readonly string[] | null | undefined): string {
  return (values ?? []).join('\n');
}

/** Hashtags typed with spaces, commas or new lines; a leading # is added when missing. */
export function parseHashtags(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((tag) => tag.trim())
    .filter(Boolean)
    .map((tag) => (tag.startsWith('#') ? tag : `#${tag}`));
}

/** "@name" for display, whether or not the stored handle already carries the at-sign. */
export function formatHandle(handle: string): string {
  return `@${handle.replace(/^@+/, '')}`;
}

/** True for URLs that live in HypeMachine storage and can be fetched through GET /files. */
export function isStoredUrl(url: string | null | undefined): boolean {
  return typeof url === 'string' && (url.startsWith('file:') || url.startsWith('s3:'));
}

export function isHttpUrl(url: string | null | undefined): boolean {
  return typeof url === 'string' && /^https?:\/\//i.test(url);
}

/** Last path segment of a stored URL, for download names. */
export function fileNameOf(url: string): string {
  const clean = url.split('?')[0] ?? url;
  return clean.split('/').pop() || 'file';
}

/** Same thresholds as the API (riskLevelFromScore in @hype/core). */
export function riskLevelOf(item: Pick<ContentItem, 'riskScore' | 'guardrailResult'>): string | null {
  if (item.guardrailResult?.riskLevel) return item.guardrailResult.riskLevel;
  if (item.riskScore == null) return null;
  if (item.riskScore < 30) return 'LOW';
  return item.riskScore < 60 ? 'MEDIUM' : 'HIGH';
}

/** The text a reviewer reads first for an item. */
export function contentHeadline(item: Pick<ContentItem, 'title' | 'hook' | 'contentType'>): string {
  return item.title ?? item.hook ?? label(item.contentType);
}

/** Upload folder that matches a persona asset type. */
export function folderForAssetType(type: string): UploadFolder {
  switch (type) {
    case 'BROLL':
      return 'broll';
    case 'SCREEN_RECORDING':
      return 'screen-recordings';
    case 'MUSIC':
      return 'music';
    case 'THUMBNAIL_STYLE':
      return 'thumbnails';
    case 'LOGO':
      return 'logos';
    default:
      return 'persona-assets';
  }
}

/** File picker filter that matches a persona asset type. */
export function acceptForAssetType(type: string): string | undefined {
  switch (type) {
    case 'FACE_REFERENCE':
    case 'AVATAR_LOOK':
    case 'ROOM_BACKGROUND':
    case 'OUTFIT':
    case 'LOGO':
    case 'THUMBNAIL_STYLE':
      return 'image/*';
    case 'VOICE_SAMPLE':
    case 'MUSIC':
      return 'audio/*';
    case 'INTRO':
    case 'OUTRO':
    case 'BROLL':
    case 'SCREEN_RECORDING':
      return 'video/*,image/*';
    default:
      return undefined;
  }
}

export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.charAt(0) ?? '?';
  const second = parts.length > 1 ? (parts[parts.length - 1]?.charAt(0) ?? '') : '';
  return (first + second).toUpperCase();
}
