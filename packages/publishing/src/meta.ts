// Copyright (c) 2026 Raahil Kulshreshtha
//
// Shared pieces of Meta's Graph API, used by the Instagram provider and its
// OAuth helpers. Internal to this package.

import type { Platform } from '@hype/core';
import { PublishError, isRetryableStatus } from './errors.js';
import { asRecord, asString, messageOf, readBodyText, readJson, trimBody } from './http.js';

export const GRAPH_VERSION = 'v27.0';
export const GRAPH_URL = `https://graph.facebook.com/${GRAPH_VERSION}`;

/** Graph error code for a token that expired or was revoked. */
const TOKEN_REJECTED = 190;
/** Temporary failures and the documented rate-limit codes. */
const RETRYABLE_CODES = [1, 2, 4, 17, 32, 613, 80002];

/**
 * Graph reports expired tokens and rate limits as HTTP 400 with a code in the
 * body, so the status alone (see expectOk) would misread both.
 */
export async function readGraph(
  platform: Platform,
  response: Response,
  action: string,
): Promise<Record<string, unknown>> {
  if (response.ok) return readJson(platform, response, action);
  const body = await readBodyText(response);
  let error: Record<string, unknown> | undefined;
  try {
    error = asRecord(asRecord(JSON.parse(body))?.error);
  } catch {
    // Not JSON: the raw body is reported below.
    error = undefined;
  }
  const code = Number(error?.code);
  // The user-facing text explains Instagram's own rules better than "message".
  const text = asString(error?.error_user_msg) ?? asString(error?.message) ?? trimBody(body);
  throw new PublishError({
    platform,
    status: response.status,
    authExpired: code === TOKEN_REJECTED || response.status === 401,
    retryable: isRetryableStatus(response.status) || error?.is_transient === true || RETRYABLE_CODES.includes(code),
    message: `${platform} ${action} failed with HTTP ${response.status}${text ? `: ${text}` : ''}`,
  });
}

/** Sends a request; a dropped connection becomes a retryable PublishError. */
export async function graphFetch(
  platform: Platform,
  fetchImpl: typeof fetch,
  url: string,
  accessToken: string | null,
  action: string,
  init: Omit<RequestInit, 'headers'> & { headers?: Record<string, string> } = {},
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      ...init,
      headers: {
        Accept: 'application/json',
        // In a header, not the query string, so tokens stay out of URLs.
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        ...init.headers,
      },
    });
  } catch (cause) {
    throw new PublishError({
      platform,
      status: 0,
      retryable: true,
      message: `${platform} ${action} failed: ${messageOf(cause)}`,
      cause,
    });
  }
  return readGraph(platform, response, action);
}
