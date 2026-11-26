// Copyright (c) 2026 Raahil Kulshreshtha

import type { Platform } from '@hype/core';

export class ProviderNotConfiguredError extends Error {
  constructor(platform: Platform, detail: string) {
    super(`${platform} publishing is not configured: ${detail}`);
    this.name = 'ProviderNotConfiguredError';
  }
}

export class MetricsUnavailableError extends Error {
  constructor(platform: Platform, detail?: string) {
    super(
      detail
        ? `${platform} metrics are not available: ${detail}`
        : `${platform} metrics are not available for this provider.`,
    );
    this.name = 'MetricsUnavailableError';
  }
}

export interface PublishErrorOptions {
  platform: Platform;
  /** HTTP status of the failed response; 0 when no response was received. */
  status: number;
  message: string;
  /** Defaults to true for 429 and 5xx. */
  retryable?: boolean;
  /** Defaults to true for 401. */
  authExpired?: boolean;
  partialPostIds?: string[];
  cause?: unknown;
}

/** True for the statuses worth retrying unchanged: rate limits and server errors. */
export function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

/**
 * A platform API rejected a request (or returned something unusable).
 * Callers branch on the flags rather than parsing the message:
 * - authExpired: the token is no longer accepted - mark the account EXPIRED.
 * - retryable: the same request may succeed later (429 / 5xx).
 * - partialPostIds: posts that DID go live before a multi-post publish
 *   failed; the operator must delete them before any retry.
 */
export class PublishError extends Error {
  readonly platform: Platform;
  readonly status: number;
  readonly retryable: boolean;
  readonly authExpired: boolean;
  readonly partialPostIds?: string[];

  constructor(options: PublishErrorOptions) {
    super(options.message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'PublishError';
    this.platform = options.platform;
    this.status = options.status;
    this.retryable = options.retryable ?? isRetryableStatus(options.status);
    this.authExpired = options.authExpired ?? options.status === 401;
    if (options.partialPostIds) this.partialPostIds = [...options.partialPostIds];
  }
}
