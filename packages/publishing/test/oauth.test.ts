// Copyright (c) 2026 Raahil Kulshreshtha

import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  OAUTH_PLATFORMS,
  PublishError,
  buildAuthorizeUrl,
  createPkcePair,
  exchangeCode,
  fetchAccountProfile,
  isOAuthPlatform,
  oauthScopes,
  refreshAccessToken,
} from '../src/index.js';
import { formBody, jsonResponse, mockFetch, rejection, requestAt } from './helpers.js';

const client = { clientId: 'client-id', clientSecret: 'client-secret' };
const redirectUri = 'https://hype.example/api/oauth/callback';
const NOW = new Date('2026-11-26T12:00:00.000Z');

afterEach(() => {
  vi.useRealTimers();
});

describe('OAuth platform metadata', () => {
  it('lists the platforms with OAuth support', () => {
    expect(OAUTH_PLATFORMS).toEqual(['YOUTUBE', 'X', 'LINKEDIN', 'INSTAGRAM']);
    expect(isOAuthPlatform('YOUTUBE')).toBe(true);
    expect(isOAuthPlatform('X')).toBe(true);
    expect(isOAuthPlatform('LINKEDIN')).toBe(true);
    expect(isOAuthPlatform('TIKTOK')).toBe(false);
    expect(isOAuthPlatform('youtube')).toBe(false);
  });

  it('requests the scopes each platform needs', () => {
    expect(oauthScopes('YOUTUBE')).toEqual([
      'https://www.googleapis.com/auth/youtube.upload',
      'https://www.googleapis.com/auth/youtube.readonly',
    ]);
    expect(oauthScopes('X')).toEqual(['tweet.read', 'tweet.write', 'users.read', 'offline.access']);
    expect(oauthScopes('LINKEDIN')).toEqual(['openid', 'profile', 'w_member_social']);
  });

  it('returns a copy of the scopes, not the shared list', () => {
    oauthScopes('X').push('dm.write');
    expect(oauthScopes('X')).toHaveLength(4);
  });
});

describe('createPkcePair', () => {
  it('derives the challenge as base64url(sha256(verifier))', () => {
    const { verifier, challenge } = createPkcePair();

    // RFC 7636: 43-128 characters from the unreserved set.
    expect(verifier).toMatch(/^[A-Za-z0-9\-._~]{43,128}$/);
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'));
    expect(challenge).toMatch(/^[A-Za-z0-9\-_]{43}$/);
  });

  it('generates a fresh verifier every time', () => {
    expect(createPkcePair().verifier).not.toBe(createPkcePair().verifier);
  });
});

describe('buildAuthorizeUrl', () => {
  it('builds the Google consent URL with offline access', () => {
    const url = new URL(buildAuthorizeUrl('YOUTUBE', { clientId: 'client-id', redirectUri, state: 'state-1' }));

    expect(`${url.origin}${url.pathname}`).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code',
      client_id: 'client-id',
      redirect_uri: redirectUri,
      scope:
        'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly',
      state: 'state-1',
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
    });
  });

  it('adds PKCE to the Google URL when a challenge is given', () => {
    const url = new URL(
      buildAuthorizeUrl('YOUTUBE', { clientId: 'client-id', redirectUri, state: 's', codeChallenge: 'chal' }),
    );
    expect(url.searchParams.get('code_challenge')).toBe('chal');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  });

  it('builds the X URL with PKCE and %20-separated scopes', () => {
    const raw = buildAuthorizeUrl('X', {
      clientId: 'client-id',
      redirectUri,
      state: 'state-1',
      codeChallenge: 'challenge-1',
    });
    const url = new URL(raw);

    expect(`${url.origin}${url.pathname}`).toBe('https://x.com/i/oauth2/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code',
      client_id: 'client-id',
      redirect_uri: redirectUri,
      scope: 'tweet.read tweet.write users.read offline.access',
      state: 'state-1',
      code_challenge: 'challenge-1',
      code_challenge_method: 'S256',
    });
    expect(raw).toContain('scope=tweet.read%20tweet.write%20users.read%20offline.access');
  });

  it('refuses to build an X URL without a PKCE challenge', () => {
    expect(() => buildAuthorizeUrl('X', { clientId: 'client-id', redirectUri, state: 's' })).toThrow(/PKCE/);
  });

  it('builds the LinkedIn URL without PKCE parameters', () => {
    const url = new URL(
      buildAuthorizeUrl('LINKEDIN', {
        clientId: 'client-id',
        redirectUri,
        state: 'state-1',
        codeChallenge: 'ignored',
      }),
    );

    expect(`${url.origin}${url.pathname}`).toBe('https://www.linkedin.com/oauth/v2/authorization');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code',
      client_id: 'client-id',
      redirect_uri: redirectUri,
      scope: 'openid profile w_member_social',
      state: 'state-1',
    });
  });

  it('requires a state value on every platform', () => {
    for (const platform of OAUTH_PLATFORMS) {
      expect(() =>
        buildAuthorizeUrl(platform, { clientId: 'client-id', redirectUri, state: '', codeChallenge: 'c' }),
      ).toThrow(/state/);
    }
  });
});

describe('exchangeCode', () => {
  it('posts the Google exchange with the secret in the body', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const { fetchImpl, requests } = mockFetch([
      jsonResponse({
        access_token: 'access-1',
        refresh_token: 'refresh-1',
        expires_in: 3599,
        scope: 'https://www.googleapis.com/auth/youtube.upload',
        token_type: 'Bearer',
      }),
    ]);

    const tokens = await exchangeCode('YOUTUBE', {
      client,
      code: 'code-1',
      redirectUri,
      codeVerifier: 'verifier-1',
      fetchImpl,
    });

    const request = requestAt(requests, 0);
    expect(request.url).toBe('https://oauth2.googleapis.com/token');
    expect(request.method).toBe('POST');
    expect(request.headers.get('content-type')).toBe('application/x-www-form-urlencoded');
    expect(request.headers.get('authorization')).toBeNull();
    expect(Object.fromEntries(formBody(request))).toEqual({
      grant_type: 'authorization_code',
      code: 'code-1',
      redirect_uri: redirectUri,
      code_verifier: 'verifier-1',
      client_id: 'client-id',
      client_secret: 'client-secret',
    });

    expect(tokens).toEqual({
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      expiresAt: new Date(NOW.getTime() + 3599 * 1000),
      scope: 'https://www.googleapis.com/auth/youtube.upload',
    });
  });

  it('posts the X exchange with HTTP Basic auth and the PKCE verifier', async () => {
    const { fetchImpl, requests } = mockFetch([
      jsonResponse({ access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 7200, scope: 'tweet.read' }),
    ]);

    const tokens = await exchangeCode('X', {
      client,
      code: 'code-1',
      redirectUri,
      codeVerifier: 'verifier-1',
      fetchImpl,
    });

    const request = requestAt(requests, 0);
    expect(request.url).toBe('https://api.x.com/2/oauth2/token');
    expect(request.method).toBe('POST');
    expect(request.headers.get('content-type')).toBe('application/x-www-form-urlencoded');
    expect(request.headers.get('authorization')).toBe(
      `Basic ${Buffer.from('client-id:client-secret').toString('base64')}`,
    );
    // The client id is repeated in the body; the secret only travels in the header.
    expect(Object.fromEntries(formBody(request))).toEqual({
      grant_type: 'authorization_code',
      code: 'code-1',
      redirect_uri: redirectUri,
      code_verifier: 'verifier-1',
      client_id: 'client-id',
    });
    expect(tokens.accessToken).toBe('access-1');
    expect(tokens.refreshToken).toBe('refresh-1');
  });

  it('refuses an X exchange without the PKCE verifier', async () => {
    const { fetchImpl, requests } = mockFetch([]);

    const error = await rejection(() => exchangeCode('X', { client, code: 'code-1', redirectUri, fetchImpl }));

    expect((error as Error).message).toMatch(/PKCE/);
    expect(requests).toHaveLength(0);
  });

  it('posts the LinkedIn exchange with the secret in the body and no PKCE', async () => {
    const { fetchImpl, requests } = mockFetch([
      jsonResponse({ access_token: 'access-1', expires_in: 5184000, scope: 'openid,profile,w_member_social' }),
    ]);

    const tokens = await exchangeCode('LINKEDIN', {
      client,
      code: 'code-1',
      redirectUri,
      codeVerifier: 'ignored',
      fetchImpl,
    });

    const request = requestAt(requests, 0);
    expect(request.url).toBe('https://www.linkedin.com/oauth/v2/accessToken');
    expect(request.method).toBe('POST');
    expect(request.headers.get('content-type')).toBe('application/x-www-form-urlencoded');
    expect(request.headers.get('authorization')).toBeNull();
    expect(Object.fromEntries(formBody(request))).toEqual({
      grant_type: 'authorization_code',
      code: 'code-1',
      redirect_uri: redirectUri,
      client_id: 'client-id',
      client_secret: 'client-secret',
    });
    // LinkedIn issues no refresh token to standard apps.
    expect(tokens.refreshToken).toBeUndefined();
    expect(tokens.accessToken).toBe('access-1');
  });

  it('leaves expiresAt unset when the provider sends no expires_in', async () => {
    const { fetchImpl } = mockFetch([jsonResponse({ access_token: 'access-1' })]);

    const tokens = await exchangeCode('LINKEDIN', { client, code: 'code-1', redirectUri, fetchImpl });

    expect(tokens).toEqual({
      accessToken: 'access-1',
      refreshToken: undefined,
      expiresAt: undefined,
      scope: undefined,
    });
  });

  it('throws the provider error text when the exchange is rejected', async () => {
    const { fetchImpl } = mockFetch([
      jsonResponse({ error: 'invalid_grant', error_description: 'Malformed auth code.' }, 400),
    ]);

    const error = await rejection(() =>
      exchangeCode('YOUTUBE', { client, code: 'bad', redirectUri, fetchImpl }),
    );

    expect(error).toBeInstanceOf(PublishError);
    const publishError = error as PublishError;
    expect(publishError.platform).toBe('YOUTUBE');
    expect(publishError.status).toBe(400);
    expect(publishError.message).toContain('invalid_grant: Malformed auth code.');
    expect(publishError.retryable).toBe(false);
    // No account exists yet, so there is nothing to mark as expired.
    expect(publishError.authExpired).toBe(false);
    // The secret must never leak into an error message.
    expect(publishError.message).not.toContain('client-secret');
  });

  it('fails when a successful response has no access token', async () => {
    const { fetchImpl } = mockFetch([jsonResponse({ token_type: 'Bearer' })]);

    const error = await rejection(() => exchangeCode('LINKEDIN', { client, code: 'c', redirectUri, fetchImpl }));

    expect(error).toBeInstanceOf(PublishError);
    expect((error as PublishError).message).toContain('no access_token');
  });
});

describe('refreshAccessToken', () => {
  it('refreshes a Google token and keeps the stored refresh token', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const { fetchImpl, requests } = mockFetch([jsonResponse({ access_token: 'access-2', expires_in: 3600 })]);

    const tokens = await refreshAccessToken('YOUTUBE', { client, refreshToken: 'refresh-1', fetchImpl });

    const request = requestAt(requests, 0);
    expect(request.url).toBe('https://oauth2.googleapis.com/token');
    expect(request.method).toBe('POST');
    expect(Object.fromEntries(formBody(request))).toEqual({
      grant_type: 'refresh_token',
      refresh_token: 'refresh-1',
      client_id: 'client-id',
      client_secret: 'client-secret',
    });
    // Google sends no new refresh token: undefined tells the caller to keep its own.
    expect(tokens.refreshToken).toBeUndefined();
    expect(tokens.accessToken).toBe('access-2');
    expect(tokens.expiresAt).toEqual(new Date(NOW.getTime() + 3600 * 1000));
  });

  it('refreshes an X token with Basic auth and returns the rotated refresh token', async () => {
    const { fetchImpl, requests } = mockFetch([
      jsonResponse({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 7200 }),
    ]);

    const tokens = await refreshAccessToken('X', { client, refreshToken: 'refresh-1', fetchImpl });

    const request = requestAt(requests, 0);
    expect(request.url).toBe('https://api.x.com/2/oauth2/token');
    expect(request.headers.get('authorization')).toBe(
      `Basic ${Buffer.from('client-id:client-secret').toString('base64')}`,
    );
    expect(Object.fromEntries(formBody(request))).toEqual({
      grant_type: 'refresh_token',
      refresh_token: 'refresh-1',
      client_id: 'client-id',
    });
    expect(tokens.refreshToken).toBe('refresh-2');
  });

  it('refreshes a LinkedIn token with the secret in the body', async () => {
    const { fetchImpl, requests } = mockFetch([jsonResponse({ access_token: 'access-2', expires_in: 5184000 })]);

    await refreshAccessToken('LINKEDIN', { client, refreshToken: 'refresh-1', fetchImpl });

    const request = requestAt(requests, 0);
    expect(request.url).toBe('https://www.linkedin.com/oauth/v2/accessToken');
    expect(Object.fromEntries(formBody(request))).toEqual({
      grant_type: 'refresh_token',
      refresh_token: 'refresh-1',
      client_id: 'client-id',
      client_secret: 'client-secret',
    });
  });

  it('flags a revoked refresh token so the account can be marked expired', async () => {
    const { fetchImpl } = mockFetch([
      jsonResponse({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400),
    ]);

    const error = await rejection(() =>
      refreshAccessToken('YOUTUBE', { client, refreshToken: 'dead', fetchImpl }),
    );

    expect(error).toBeInstanceOf(PublishError);
    expect((error as PublishError).authExpired).toBe(true);
    expect((error as PublishError).message).toContain('Token has been expired or revoked.');
  });

  it('keeps a rate-limited refresh retryable and falls back to the raw body', async () => {
    const { fetchImpl } = mockFetch([new Response('Slow down', { status: 429 })]);

    const error = await rejection(() => refreshAccessToken('X', { client, refreshToken: 'r', fetchImpl }));

    expect(error).toBeInstanceOf(PublishError);
    expect((error as PublishError).retryable).toBe(true);
    expect((error as PublishError).authExpired).toBe(false);
    expect((error as PublishError).message).toContain('HTTP 429: Slow down');
  });
});

describe('fetchAccountProfile', () => {
  it('maps the YouTube channel', async () => {
    const { fetchImpl, requests } = mockFetch([
      jsonResponse({
        items: [{ id: 'UC123', snippet: { title: 'Professor Steve', customUrl: '@professorsteve' } }],
      }),
    ]);

    const profile = await fetchAccountProfile('YOUTUBE', { accessToken: 'access-1', fetchImpl });

    const request = requestAt(requests, 0);
    expect(request.url).toBe('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true');
    expect(request.method).toBe('GET');
    expect(request.headers.get('authorization')).toBe('Bearer access-1');
    expect(profile).toEqual({
      externalId: 'UC123',
      handle: '@professorsteve',
      displayName: 'Professor Steve',
      profileUrl: 'https://www.youtube.com/channel/UC123',
    });
  });

  it('uses the channel title as the handle when there is no custom URL', async () => {
    const { fetchImpl } = mockFetch([jsonResponse({ items: [{ id: 'UC123', snippet: { title: 'Professor Steve' } }] })]);

    const profile = await fetchAccountProfile('YOUTUBE', { accessToken: 'access-1', fetchImpl });

    expect(profile.handle).toBe('Professor Steve');
  });

  it('fails clearly when the Google account has no channel', async () => {
    const { fetchImpl } = mockFetch([jsonResponse({ items: [] })]);

    const error = await rejection(() => fetchAccountProfile('YOUTUBE', { accessToken: 'access-1', fetchImpl }));

    expect(error).toBeInstanceOf(PublishError);
    expect((error as PublishError).message).toContain('no YouTube channel');
  });

  it('maps the X user', async () => {
    const { fetchImpl, requests } = mockFetch([
      jsonResponse({ data: { id: '2244994945', name: 'Professor Steve', username: 'profsteve' } }),
    ]);

    const profile = await fetchAccountProfile('X', { accessToken: 'access-1', fetchImpl });

    const request = requestAt(requests, 0);
    expect(request.url).toBe('https://api.x.com/2/users/me');
    expect(request.headers.get('authorization')).toBe('Bearer access-1');
    expect(profile).toEqual({
      externalId: '2244994945',
      handle: 'profsteve',
      displayName: 'Professor Steve',
      profileUrl: 'https://x.com/profsteve',
    });
  });

  it('maps the LinkedIn member', async () => {
    const { fetchImpl, requests } = mockFetch([
      jsonResponse({ sub: 'abc123', name: 'Professor Steve', given_name: 'Professor', family_name: 'Steve' }),
    ]);

    const profile = await fetchAccountProfile('LINKEDIN', { accessToken: 'access-1', fetchImpl });

    const request = requestAt(requests, 0);
    expect(request.url).toBe('https://api.linkedin.com/v2/userinfo');
    expect(request.headers.get('authorization')).toBe('Bearer access-1');
    expect(profile).toEqual({ externalId: 'abc123', handle: 'Professor Steve', displayName: 'Professor Steve' });
  });

  it('uses the LinkedIn member id as the handle when there is no name', async () => {
    const { fetchImpl } = mockFetch([jsonResponse({ sub: 'abc123' })]);

    const profile = await fetchAccountProfile('LINKEDIN', { accessToken: 'access-1', fetchImpl });

    expect(profile.handle).toBe('abc123');
  });

  it('flags a rejected token as an expired authorization', async () => {
    for (const platform of OAUTH_PLATFORMS) {
      const { fetchImpl } = mockFetch([jsonResponse({ message: 'Unauthorized' }, 401)]);

      const error = await rejection(() => fetchAccountProfile(platform, { accessToken: 'old', fetchImpl }));

      expect(error).toBeInstanceOf(PublishError);
      expect((error as PublishError).platform).toBe(platform);
      expect((error as PublishError).authExpired).toBe(true);
    }
  });
});
