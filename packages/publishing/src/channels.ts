// Copyright (c) 2026 Raahil Kulshreshtha
//
// The operator's own chat channels: a Telegram channel the bot administers and
// a Discord channel reached through a webhook. Neither uses OAuth: the stored
// "access token" is the bot token or the webhook URL. Written against the
// documented API shapes; the live APIs have not been exercised from this code.

import type { AnalyticsMetrics, Platform, PublishResult } from '@hype/core';
import { MetricsUnavailableError, ProviderNotConfiguredError, PublishError } from './errors.js';
import { asRecord, asString, expectOk, readJson, resolveFetch } from './http.js';
import type { AccountProfile } from './oauth.js';
import { containsHashtag, containsText, firstNonEmpty, normalizeHashtags } from './text.js';
import type { MediaFile, ProviderOptions, PublishInput, PublishingProvider } from './types.js';

export type ChannelPlatform = 'TELEGRAM' | 'DISCORD';
export const CHANNEL_PLATFORMS: readonly ChannelPlatform[] = ['TELEGRAM', 'DISCORD'];

export function isChannelPlatform(value: string): value is ChannelPlatform {
  return (CHANNEL_PLATFORMS as readonly string[]).includes(value);
}

export const TELEGRAM_MAX_TEXT = 4096;
export const TELEGRAM_MAX_CAPTION = 1024;
export const TELEGRAM_MAX_VIDEO_BYTES = 50 * 1024 * 1024;
export const DISCORD_MAX_TEXT = 2000;
export const DISCORD_MAX_FILE_BYTES = 20 * 1024 * 1024;

const TEXT_CONTENT_TYPES = ['TEXT_POST', 'THREAD'];
const TELEGRAM_TOKEN = /^\d+:[A-Za-z0-9_-]{20,}$/;
// Only Discord's own webhook URLs: this address is called with post content.
const DISCORD_WEBHOOK = /^https:\/\/(?:discord|discordapp)\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[A-Za-z0-9_-]+$/;

/** Post text with CTA, hashtags and the AI disclosure, each only when missing. */
export function buildChannelText(input: PublishInput): string {
  const body =
    input.contentType === 'SHORT_VIDEO'
      ? firstNonEmpty(input.caption, input.title, input.hook)
      : firstNonEmpty(input.bodyText, input.caption, input.hook);
  if (!body) return '';
  const parts = [body];
  const cta = firstNonEmpty(input.cta);
  if (cta && !containsText(body, cta)) parts.push(cta);
  const tags = normalizeHashtags(input.hashtags).filter((tag) => !containsHashtag(body, tag));
  if (tags.length > 0) parts.push(tags.join(' '));
  const disclosure = firstNonEmpty(input.disclosureText);
  if (disclosure && !containsText(body, disclosure)) parts.push(disclosure);
  return parts.join('\n\n');
}

function canSend(input: PublishInput): boolean {
  if (!input.accessToken || !buildChannelText(input)) return false;
  return input.contentType === 'SHORT_VIDEO'
    ? Boolean(input.video)
    : TEXT_CONTENT_TYPES.includes(input.contentType);
}

/** A request this code refuses to send; retrying unchanged cannot help. */
function rejected(platform: Platform, message: string): PublishError {
  return new PublishError({ platform, status: 0, retryable: false, message });
}

/**
 * Over-long text is an error, never a silent cut: a cut would remove the end
 * of the post, which is where the AI disclosure sits.
 */
function assertFits(platform: Platform, text: string, video: MediaFile | null, maxText: number, maxBytes: number) {
  if (text.length > maxText) {
    throw rejected(
      platform,
      `${platform} allows ${maxText} characters here and this post has ${text.length} (including hashtags and the AI disclosure). Shorten it, or use manual export.`,
    );
  }
  if (video && video.data.byteLength > maxBytes) {
    const mb = (bytes: number) => Math.round(bytes / (1024 * 1024));
    throw rejected(
      platform,
      `${platform} allows files up to ${mb(maxBytes)} MB and this video is ${mb(video.data.byteLength)} MB. Use manual export.`,
    );
  }
}

/** Both APIs carry the credential in the URL, so transport errors never echo it. */
async function call(
  platform: Platform,
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  action: string,
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetchImpl(url, init);
  } catch {
    throw new PublishError({
      platform,
      status: 0,
      retryable: true,
      message: `${platform} ${action} failed: the network request did not complete.`,
    });
  }
  return readJson(platform, await expectOk(platform, response, action), action);
}

const toBlob = (file: MediaFile) => new Blob([new Uint8Array(file.data)], { type: file.contentType });

abstract class ChannelProvider implements PublishingProvider {
  abstract readonly platform: ChannelPlatform;
  protected readonly fetchImpl: typeof fetch;

  constructor(options: ProviderOptions = {}) {
    this.fetchImpl = resolveFetch(options.fetchImpl);
  }

  isConfigured(input: PublishInput): boolean {
    return canSend(input);
  }

  abstract publish(input: PublishInput): Promise<PublishResult>;

  async fetchMetrics(): Promise<AnalyticsMetrics> {
    throw new MetricsUnavailableError(this.platform, 'the channel API does not report post views to bots.');
  }

  protected assertConfigured(input: PublishInput): string {
    if (!input.accessToken || !canSend(input)) {
      throw new ProviderNotConfiguredError(this.platform, 'it needs a connected channel and text or a finished video.');
    }
    return input.accessToken;
  }
}

export class TelegramProvider extends ChannelProvider {
  readonly platform = 'TELEGRAM' as const;

  override isConfigured(input: PublishInput): boolean {
    return canSend(input) && Boolean(input.accountExternalId);
  }

  async publish(input: PublishInput): Promise<PublishResult> {
    const token = this.assertConfigured(input);
    const chatId = input.accountExternalId;
    if (!chatId) throw new ProviderNotConfiguredError(this.platform, 'the channel id is missing.');
    if (!TELEGRAM_TOKEN.test(token)) throw rejected(this.platform, 'The stored Telegram bot token is not valid.');

    const text = buildChannelText(input);
    const video = input.contentType === 'SHORT_VIDEO' ? (input.video ?? null) : null;
    assertFits(this.platform, text, video, video ? TELEGRAM_MAX_CAPTION : TELEGRAM_MAX_TEXT, TELEGRAM_MAX_VIDEO_BYTES);

    let init: RequestInit;
    if (video) {
      const form = new FormData();
      form.set('chat_id', chatId);
      form.set('caption', text);
      form.set('supports_streaming', 'true');
      form.set('video', toBlob(video), video.filename);
      init = { method: 'POST', body: form };
    } else {
      init = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text }),
      };
    }
    const method = video ? 'sendVideo' : 'sendMessage';
    const data = await call(this.platform, this.fetchImpl, `https://api.telegram.org/bot${token}/${method}`, init, method);
    const message = asRecord(data.result);
    const messageId = message?.message_id;
    if (typeof messageId !== 'number') {
      throw rejected(
        this.platform,
        'TELEGRAM accepted the post but returned no message id; check the channel before retrying to avoid a duplicate.',
      );
    }
    const username = asString(asRecord(message?.chat)?.username);
    return {
      platformPostId: String(messageId),
      platformUrl: username ? `https://t.me/${username}/${messageId}` : undefined,
      rawResponse: { messageId, chatId },
    };
  }
}

export class DiscordChannelProvider extends ChannelProvider {
  readonly platform = 'DISCORD' as const;

  async publish(input: PublishInput): Promise<PublishResult> {
    const webhook = this.assertConfigured(input);
    if (!DISCORD_WEBHOOK.test(webhook)) throw rejected(this.platform, 'The stored Discord webhook URL is not valid.');

    const content = buildChannelText(input);
    const video = input.contentType === 'SHORT_VIDEO' ? (input.video ?? null) : null;
    assertFits(this.platform, content, video, DISCORD_MAX_TEXT, DISCORD_MAX_FILE_BYTES);

    // parse: [] means generated text can never ping @everyone or a role.
    const payload = JSON.stringify({ content, allowed_mentions: { parse: [] } });
    let init: RequestInit;
    if (video) {
      const form = new FormData();
      form.set('payload_json', payload);
      form.set('files[0]', toBlob(video), video.filename);
      init = { method: 'POST', body: form };
    } else {
      init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload };
    }
    // wait=true makes Discord confirm the message and return its id.
    const data = await call(this.platform, this.fetchImpl, `${webhook}?wait=true`, init, 'post');
    const id = asString(data.id);
    if (!id) {
      throw rejected(
        this.platform,
        'DISCORD accepted the post but returned no message id; check the channel before retrying to avoid a duplicate.',
      );
    }
    return { platformPostId: id, rawResponse: { id, channelId: asString(data.channel_id) ?? null } };
  }
}

/**
 * Checks a bot token or webhook against the platform when an account is
 * linked, so a typo shows up then and not on the first approved post.
 */
export async function verifyChannel(
  platform: ChannelPlatform,
  options: { credential: string; channelId?: string; fetchImpl?: typeof fetch },
): Promise<AccountProfile> {
  const fetchImpl = resolveFetch(options.fetchImpl);
  if (platform === 'TELEGRAM') {
    if (!TELEGRAM_TOKEN.test(options.credential)) {
      throw rejected(platform, 'That does not look like a Telegram bot token (from @BotFather, like 123456:ABC...).');
    }
    if (!options.channelId) throw rejected(platform, 'Telegram needs the channel, for example @mychannel.');
    const data = await call(
      platform,
      fetchImpl,
      `https://api.telegram.org/bot${options.credential}/getChat`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: options.channelId }),
      },
      'channel check',
    );
    const chat = asRecord(data.result);
    if (chat?.type !== 'channel') {
      // A bot in somebody's group would be posting into a third-party community.
      throw rejected(platform, 'That chat is not a Telegram channel. Use a channel you own, with the bot as an admin.');
    }
    const username = asString(chat.username);
    return {
      externalId: String(chat.id),
      handle: username ?? asString(chat.title) ?? String(chat.id),
      displayName: asString(chat.title),
      profileUrl: username ? `https://t.me/${username}` : undefined,
    };
  }
  if (!DISCORD_WEBHOOK.test(options.credential)) {
    throw rejected(platform, 'That is not a Discord webhook URL (https://discord.com/api/webhooks/...).');
  }
  const hook = await call(platform, fetchImpl, options.credential, { method: 'GET' }, 'webhook check');
  const channelId = asString(hook.channel_id);
  if (!channelId) throw rejected(platform, 'Discord did not return a channel for that webhook.');
  return { externalId: channelId, handle: asString(hook.name) ?? channelId, displayName: asString(hook.name) };
}
