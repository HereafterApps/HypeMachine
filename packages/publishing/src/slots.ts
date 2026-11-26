// Copyright (c) 2026 Raahil Kulshreshtha

import type { AnalyticsMetrics, Platform, PublishResult } from '@hype/core';
import { MetricsUnavailableError, ProviderNotConfiguredError } from './errors.js';
import type { PublishingProvider } from './types.js';

/**
 * Platforms with no API transport, on purpose. isConfigured is always false,
 * so the registry resolves them to manual export and the operator uploads
 * the bundle by hand. Automated posting is out of scope for these platforms
 * because of the account-ban risk (and, for WhatsApp, the opted-in-only
 * rule).
 */
abstract class ManualOnlyProvider implements PublishingProvider {
  abstract readonly platform: Platform;

  isConfigured(): boolean {
    return false;
  }

  async publish(): Promise<PublishResult> {
    throw new ProviderNotConfiguredError(
      this.platform,
      'automated posting is deliberately not supported for this platform - use manual export.',
    );
  }

  async fetchMetrics(): Promise<AnalyticsMetrics> {
    throw new MetricsUnavailableError(this.platform);
  }
}

/** Manual export only: unofficial automation risks an account ban. */
export class TikTokProvider extends ManualOnlyProvider {
  readonly platform = 'TIKTOK' as const;
}
/** Manual export only: automated posting risks an account ban. */
export class InstagramProvider extends ManualOnlyProvider {
  readonly platform = 'INSTAGRAM' as const;
}
/** Manual export only: automated posting risks an account ban. */
export class FacebookProvider extends ManualOnlyProvider {
  readonly platform = 'FACEBOOK' as const;
}
/** Manual export only: automated posting risks an account ban. */
export class ThreadsProvider extends ManualOnlyProvider {
  readonly platform = 'THREADS' as const;
}
/** Manual export only: opted-in broadcasts / inbound replies only (product-plan 0.1). */
export class WhatsAppProvider extends ManualOnlyProvider {
  readonly platform = 'WHATSAPP' as const;
}
