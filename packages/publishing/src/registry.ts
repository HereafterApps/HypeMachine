// Copyright (c) 2026 Raahil Kulshreshtha

import { PLATFORMS, type Platform } from '@hype/core';
import type { StorageAdapter } from '@hype/storage';
import { DiscordChannelProvider, TelegramProvider } from './channels.js';
import { InstagramProvider } from './instagram.js';
import { LinkedInProvider } from './linkedin.js';
import { ManualExportProvider } from './manual-export.js';
import {
  FacebookProvider,
  ThreadsProvider,
  TikTokProvider,
  WhatsAppProvider,
} from './slots.js';
import type { PublishInput, PublishingProvider } from './types.js';
import { XProvider } from './x.js';
import { YouTubeProvider } from './youtube.js';

export interface PublishingRegistryOptions {
  /** Transport handed to every API provider. Defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** Overrides the LinkedIn-Version header (see LINKEDIN_API_VERSION). */
  linkedInApiVersion?: string;
  /** Wait between Instagram processing checks; tests shorten it. */
  instagramPollIntervalMs?: number;
}

export class PublishingRegistry {
  private readonly providers = new Map<Platform, PublishingProvider>();
  private readonly apiPlatforms = new Set<Platform>();
  readonly manualExport: ManualExportProvider;

  constructor(storage: StorageAdapter, options: PublishingRegistryOptions = {}) {
    const { fetchImpl } = options;
    this.manualExport = new ManualExportProvider(storage);

    // Providers with a real API transport.
    const apiProviders: PublishingProvider[] = [
      new YouTubeProvider({ fetchImpl }),
      new XProvider({ fetchImpl }),
      new LinkedInProvider({ fetchImpl, apiVersion: options.linkedInApiVersion }),
      new InstagramProvider({ fetchImpl, pollIntervalMs: options.instagramPollIntervalMs }),
      new TelegramProvider({ fetchImpl }),
      new DiscordChannelProvider({ fetchImpl }),
    ];
    // Deliberately manual-only platforms (see slots.ts).
    const manualOnlyProviders: PublishingProvider[] = [
      new TikTokProvider(),
      new FacebookProvider(),
      new ThreadsProvider(),
      new WhatsAppProvider(),
    ];

    for (const provider of [this.manualExport, ...apiProviders, ...manualOnlyProviders]) {
      this.providers.set(provider.platform, provider);
    }
    for (const provider of apiProviders) this.apiPlatforms.add(provider.platform);
  }

  get(platform: Platform): PublishingProvider | undefined {
    return this.providers.get(platform);
  }

  /**
   * The provider that will actually be used: the platform's own provider if
   * configured, otherwise manual export (product-plan 2 fallback).
   */
  resolve(platform: Platform, input: PublishInput): PublishingProvider {
    const provider = this.providers.get(platform);
    if (provider && provider.isConfigured(input)) return provider;
    return this.manualExport;
  }

  /** Platforms that can publish through their API once an account is connected. */
  implementedPlatforms(): Platform[] {
    return PLATFORMS.filter((platform) => this.apiPlatforms.has(platform));
  }

  /**
   * Platforms that always resolve to manual export: every platform without
   * an API transport, including ones with no provider class at all.
   */
  manualOnlyPlatforms(): Platform[] {
    return PLATFORMS.filter(
      (platform) => platform !== 'MANUAL_EXPORT' && !this.apiPlatforms.has(platform),
    );
  }
}
