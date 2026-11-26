// Copyright (c) 2026 Raahil Kulshreshtha

import type { AnalyticsMetrics, Platform, PublishResult } from '@hype/core';

/** A binary file handed to a provider, already loaded from storage by the caller. */
export interface MediaFile {
  data: Uint8Array;
  contentType: string;
  filename: string;
}

/** Content payload handed to a provider - plain data, no DB coupling. */
export interface PublishInput {
  contentId: string;
  personaSlug: string;
  campaignSlug: string;
  contentType: string;
  title?: string | null;
  hook?: string | null;
  script?: string | null;
  caption?: string | null;
  bodyText?: string | null;
  hashtags: string[];
  cta?: string | null;
  videoUrl?: string | null;
  thumbnailUrl?: string | null;
  imageUrls?: string[];
  accountHandle?: string | null;
  /** Decrypted access token when the account is API-connected. */
  accessToken?: string | null;
  /** Bytes of the finished video, when one exists. */
  video?: MediaFile | null;
  thumbnail?: MediaFile | null;
  subtitles?: MediaFile | null;
  /** The persona's AI disclosure line. */
  disclosureText?: string | null;
  /** Platform user/channel id (the LinkedIn author urn is built from it). */
  accountExternalId?: string | null;
  /** Per-platform switches, e.g. { privacyStatus: 'private' } for YouTube. */
  platformOptions?: Record<string, unknown>;
}

/** Credentials for reading metrics; providers never store tokens themselves. */
export interface MetricsAuth {
  accessToken?: string | null;
}

/** Provider interface from product-plan 16.5 / 7.6. */
export interface PublishingProvider {
  readonly platform: Platform;
  /** True when this provider can actually publish with the given input. */
  isConfigured(input: PublishInput): boolean;
  publish(input: PublishInput): Promise<PublishResult>;
  fetchMetrics(platformPostId: string, auth?: MetricsAuth): Promise<AnalyticsMetrics>;
}

/** Constructor options shared by every API-backed provider. */
export interface ProviderOptions {
  /** Injectable transport so tests never hit the network. Defaults to global fetch. */
  fetchImpl?: typeof fetch;
}
