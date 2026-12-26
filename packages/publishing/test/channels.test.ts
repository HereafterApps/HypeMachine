// Copyright (c) 2026 Raahil Kulshreshtha

import { describe, expect, it } from 'vitest';
import {
  DISCORD_MAX_TEXT,
  DiscordChannelProvider,
  PublishError,
  TELEGRAM_MAX_VIDEO_BYTES,
  TelegramProvider,
  verifyChannel,
} from '../src/index.js';
import { baseInput, jsonBody, jsonResponse, mediaFile, mockFetch, rejection, requestAt } from './helpers.js';

const BOT = '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const HOOK = 'https://discord.com/api/webhooks/42/abc_DEF-1';
const disclosureText = 'Virtual AI-driven character.';
const telegram = { ...baseInput, disclosureText, accessToken: BOT, accountExternalId: '-1001' };
const discord = { ...baseInput, disclosureText, accessToken: HOOK };

describe('TelegramProvider', () => {
  it('posts text with the AI disclosure and links to the message', async () => {
    const { fetchImpl, requests } = mockFetch([
      jsonResponse({ ok: true, result: { message_id: 7, chat: { id: -1001, username: 'mychan' } } }),
    ]);
    const result = await new TelegramProvider({ fetchImpl }).publish(telegram);
    expect(result).toMatchObject({ platformPostId: '7', platformUrl: 'https://t.me/mychan/7' });
    const body = jsonBody(requestAt(requests, 0));
    expect(body.chat_id).toBe('-1001');
    expect(body.text).toContain(disclosureText);
    expect(body.text).toContain('#edtech');
    expect(JSON.stringify(result.rawResponse)).not.toContain(BOT);
  });

  it('uploads a finished video and refuses one over the limit', async () => {
    const { fetchImpl, requests } = mockFetch([
      jsonResponse({ ok: true, result: { message_id: 8, chat: { id: -1001 } } }),
    ]);
    const input = { ...telegram, contentType: 'SHORT_VIDEO', caption: 'Watch this' };
    const provider = new TelegramProvider({ fetchImpl });
    expect(provider.isConfigured(input)).toBe(false); // no finished video: manual export
    await provider.publish({ ...input, video: mediaFile('video.mp4', 'video/mp4', 'bytes') });
    const form = requestAt(requests, 0).body as FormData;
    expect(form.get('caption')).toContain(disclosureText);
    expect(form.get('video')).toBeInstanceOf(Blob);

    const huge = { data: { byteLength: TELEGRAM_MAX_VIDEO_BYTES + 1 } as Uint8Array, contentType: 'video/mp4', filename: 'v.mp4' };
    expect(await rejection(() => provider.publish({ ...input, video: huge }))).toMatchObject({ retryable: false });
    expect(requests).toHaveLength(1);
  });

  it('never leaks the bot token when the network fails', async () => {
    const fetchImpl = (async () => {
      throw new Error(`connect failed https://api.telegram.org/bot${BOT}/sendMessage`);
    }) as typeof fetch;
    const error = await rejection(() => new TelegramProvider({ fetchImpl }).publish(telegram));
    expect(error).toBeInstanceOf(PublishError);
    expect(String((error as Error).message)).not.toContain(BOT);
  });
});

describe('DiscordChannelProvider', () => {
  it('posts through the webhook without allowing mentions', async () => {
    const { fetchImpl, requests } = mockFetch([jsonResponse({ id: '99', channel_id: '5' })]);
    const result = await new DiscordChannelProvider({ fetchImpl }).publish(discord);
    expect(result.platformPostId).toBe('99');
    expect(requestAt(requests, 0).url).toBe(`${HOOK}?wait=true`);
    const body = jsonBody(requestAt(requests, 0));
    expect(body.allowed_mentions).toEqual({ parse: [] });
    expect(body.content).toContain(disclosureText);
  });

  it('refuses over-long text and foreign URLs without sending anything', async () => {
    const { fetchImpl, requests } = mockFetch([]);
    const provider = new DiscordChannelProvider({ fetchImpl });
    const long = 'x'.repeat(DISCORD_MAX_TEXT);
    expect(await rejection(() => provider.publish({ ...discord, bodyText: long }))).toBeInstanceOf(PublishError);
    for (const accessToken of ['https://evil.example/api/webhooks/1/a', 'https://discord.com.evil.example/api/webhooks/1/a']) {
      expect(await rejection(() => provider.publish({ ...discord, accessToken }))).toBeInstanceOf(PublishError);
    }
    expect(requests).toHaveLength(0);
  });
});

describe('verifyChannel', () => {
  it('accepts an owned Telegram channel and rejects groups', async () => {
    const ok = mockFetch([jsonResponse({ ok: true, result: { id: -1001, type: 'channel', title: 'My Chan', username: 'mychan' } })]);
    expect(await verifyChannel('TELEGRAM', { credential: BOT, channelId: '@mychan', fetchImpl: ok.fetchImpl })).toMatchObject({
      externalId: '-1001', handle: 'mychan',
    });
    const group = mockFetch([jsonResponse({ ok: true, result: { id: -5, type: 'supergroup', title: 'Someone' } })]);
    expect(
      await rejection(() => verifyChannel('TELEGRAM', { credential: BOT, channelId: '@grp', fetchImpl: group.fetchImpl })),
    ).toBeInstanceOf(PublishError);
  });

  it('reads the channel behind a Discord webhook', async () => {
    const { fetchImpl } = mockFetch([jsonResponse({ id: '42', name: 'News', channel_id: '5' })]);
    expect(await verifyChannel('DISCORD', { credential: HOOK, fetchImpl })).toMatchObject({ externalId: '5', handle: 'News' });
  });
});
