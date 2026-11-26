// Copyright (c) 2026 Raahil Kulshreshtha

import { VideoPipelineError, type VideoStage } from './types.js';
import { errorMessage } from './util.js';

/** Rate limits and server faults clear up on their own; other statuses do not. */
export function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

/**
 * fetch with a deadline. Network failures and timeouts are reported as
 * retryable pipeline errors for the given stage.
 */
export async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  options: { timeoutMs: number; stage: VideoStage; label: string },
): Promise<Response> {
  try {
    return await fetchImpl(url, { ...init, signal: AbortSignal.timeout(options.timeoutMs) });
  } catch (error) {
    throw new VideoPipelineError(
      `${options.label} request failed: ${errorMessage(error)}`,
      options.stage,
      true,
      { cause: error },
    );
  }
}

/** A short, single-line excerpt of an error response for messages and logs. */
export async function readErrorBody(response: Response): Promise<string> {
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    return `(response body unreadable: ${errorMessage(error)})`;
  }
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length === 0) return '(empty response body)';
  return flat.length > 300 ? `${flat.slice(0, 300)}...` : flat;
}
