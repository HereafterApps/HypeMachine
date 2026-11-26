// Copyright (c) 2026 Raahil Kulshreshtha
//
// Shared HTTP plumbing for the API providers and OAuth helpers. Internal to
// this package (not re-exported from index.ts).

import type { Platform } from '@hype/core';
import { PublishError } from './errors.js';

/** Longest response-body excerpt copied into an error message. */
const MAX_ERROR_BODY_LENGTH = 300;

/**
 * The transport to use. The default is a late-bound wrapper rather than the
 * fetch function itself, so a stored reference never changes fetch's `this`.
 */
export function resolveFetch(fetchImpl?: typeof fetch): typeof fetch {
  return fetchImpl ?? ((input, init) => fetch(input, init));
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Collapses whitespace and caps the length so error messages stay readable. */
export function trimBody(text: string, max = MAX_ERROR_BODY_LENGTH): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  return collapsed.length > max ? `${collapsed.slice(0, max)}...` : collapsed;
}

/**
 * Reads a response body as text. A body that cannot be read is reported in
 * the returned text instead of hiding the HTTP status the caller is about to
 * surface.
 */
export async function readBodyText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch (error) {
    return `(response body unreadable: ${messageOf(error)})`;
  }
}

/** Throws a PublishError for any non-2xx response. */
export async function expectOk(
  platform: Platform,
  response: Response,
  action: string,
): Promise<Response> {
  if (response.ok) return response;
  const body = trimBody(await readBodyText(response));
  throw new PublishError({
    platform,
    status: response.status,
    message: `${platform} ${action} failed with HTTP ${response.status}${body ? `: ${body}` : ''}`,
  });
}

/** Parses a successful response as a JSON object; anything else is an error. */
export async function readJson(
  platform: Platform,
  response: Response,
  action: string,
): Promise<Record<string, unknown>> {
  const text = await readBodyText(response);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new PublishError({
      platform,
      status: response.status,
      retryable: false,
      message: `${platform} ${action} returned a non-JSON response (HTTP ${response.status}): ${trimBody(text)}`,
      cause: error,
    });
  }
  const record = asRecord(parsed);
  if (!record) {
    throw new PublishError({
      platform,
      status: response.status,
      retryable: false,
      message: `${platform} ${action} returned unexpected JSON (HTTP ${response.status}): ${trimBody(text)}`,
    });
  }
  return record;
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** A non-empty string, or undefined. */
export function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Platform counters arrive as numbers or numeric strings; anything else counts as 0. */
export function toCount(value: unknown): number {
  const count = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(count) && count > 0 ? count : 0;
}
