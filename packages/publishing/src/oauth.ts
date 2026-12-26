// Copyright (c) 2026 Raahil Kulshreshtha
//
// OAuth 2.0 authorization-code helpers for the platforms with a real API
// transport. Pure functions: the caller owns state, PKCE verifier and token
// storage. Written against the documented endpoints; live calls are
// unverified.

import { createHash, randomBytes } from 'node:crypto';
import { PublishError } from './errors.js';
import { asRecord, asString, expectOk, readBodyText, readJson, resolveFetch, trimBody } from './http.js';
import { GRAPH_URL, GRAPH_VERSION, graphFetch } from './meta.js';

export type OAuthPlatform = 'YOUTUBE' | 'X' | 'LINKEDIN' | 'INSTAGRAM';

export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

export interface OAuthTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: Date;
  scope?: string;
}

export interface AccountProfile {
  externalId: string;
  handle: string;
  displayName?: string;
  profileUrl?: string;
  /**
   * Set when posting needs a different, non-expiring token than the one from
   * the login (Instagram: the token of the linked Facebook Page).
   */
  accessToken?: string;
}

export const OAUTH_PLATFORMS: readonly OAuthPlatform[] = ['YOUTUBE', 'X', 'LINKEDIN', 'INSTAGRAM'];

export function isOAuthPlatform(value: string): value is OAuthPlatform {
  return (OAUTH_PLATFORMS as readonly string[]).includes(value);
}

interface PlatformOAuthConfig {
  authorizeUrl: string;
  tokenUrl: string;
  scopes: readonly string[];
  /** Where the client secret travels at the token endpoint. */
  clientAuth: 'body' | 'basic';
  /** X mandates PKCE; Google accepts it; LinkedIn and Meta's web flows do not use it. */
  pkce: 'required' | 'optional' | 'unsupported';
  authorizeParams: Readonly<Record<string, string>>;
}

const CONFIG: Record<OAuthPlatform, PlatformOAuthConfig> = {
  YOUTUBE: {
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scopes: [
      'https://www.googleapis.com/auth/youtube.upload',
      'https://www.googleapis.com/auth/youtube.readonly',
    ],
    clientAuth: 'body',
    pkce: 'optional',
    // offline + consent make Google issue a refresh token on every connect.
    authorizeParams: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' },
  },
  X: {
    authorizeUrl: 'https://x.com/i/oauth2/authorize',
    tokenUrl: 'https://api.x.com/2/oauth2/token',
    // offline.access is what makes X issue a refresh token.
    scopes: ['tweet.read', 'tweet.write', 'users.read', 'offline.access'],
    clientAuth: 'basic',
    pkce: 'required',
    authorizeParams: {},
  },
  LINKEDIN: {
    authorizeUrl: 'https://www.linkedin.com/oauth/v2/authorization',
    tokenUrl: 'https://www.linkedin.com/oauth/v2/accessToken',
    scopes: ['openid', 'profile', 'w_member_social'],
    clientAuth: 'body',
    pkce: 'unsupported',
    authorizeParams: {},
  },
  // Facebook Login rather than Instagram Login: only this route may upload the
  // video directly instead of from a public web address.
  INSTAGRAM: {
    authorizeUrl: `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`,
    tokenUrl: `${GRAPH_URL}/oauth/access_token`,
    scopes: [
      'instagram_basic',
      'instagram_content_publish',
      'instagram_manage_insights',
      'pages_show_list',
      'pages_read_engagement',
    ],
    clientAuth: 'body',
    pkce: 'unsupported',
    authorizeParams: {},
  },
};

export function oauthScopes(platform: OAuthPlatform): string[] {
  return [...CONFIG[platform].scopes];
}

/** PKCE pair (RFC 7636, S256): challenge = base64url(sha256(verifier)). */
export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

/**
 * URL to send the operator to. `state` is required (CSRF protection) and X
 * also requires `codeChallenge`. LinkedIn ignores `codeChallenge`: its
 * standard web flow has no PKCE.
 */
export function buildAuthorizeUrl(
  platform: OAuthPlatform,
  args: {
    clientId: string;
    redirectUri: string;
    state: string;
    codeChallenge?: string;
    /** Facebook Login for Business: a saved permission set that replaces the scope list. */
    configId?: string;
  },
): string {
  const config = CONFIG[platform];
  if (!args.state) {
    throw new Error(`${platform} OAuth needs a non-empty state value (CSRF protection).`);
  }
  if (config.pkce === 'required' && !args.codeChallenge) {
    throw new Error(`${platform} OAuth requires PKCE: pass codeChallenge from createPkcePair().`);
  }

  const params: Array<[string, string]> = [
    ['response_type', 'code'],
    ['client_id', args.clientId],
    ['redirect_uri', args.redirectUri],
    args.configId ? ['config_id', args.configId] : ['scope', config.scopes.join(' ')],
    ['state', args.state],
    ...Object.entries(config.authorizeParams),
  ];
  if (config.pkce !== 'unsupported' && args.codeChallenge) {
    params.push(['code_challenge', args.codeChallenge], ['code_challenge_method', 'S256']);
  }

  // encodeURIComponent (spaces as %20) rather than URLSearchParams (spaces
  // as "+"): every provider accepts %20 in the scope list.
  const query = params
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join('&');
  return `${config.authorizeUrl}?${query}`;
}

/** Best human-readable text from a token endpoint error body. */
function describeTokenError(body: string): { code?: string; text: string } {
  let parsed: Record<string, unknown> | undefined;
  try {
    parsed = asRecord(JSON.parse(body));
  } catch {
    // Not JSON (for example an HTML error page): fall back to the raw body.
    parsed = undefined;
  }
  const code = asString(parsed?.error);
  const description = asString(parsed?.error_description);
  const text = [code, description].filter(Boolean).join(': ');
  return { code, text: text || trimBody(body) || '(empty response body)' };
}

async function requestTokens(
  platform: OAuthPlatform,
  action: 'code exchange' | 'refresh',
  client: OAuthClient,
  form: URLSearchParams,
  fetchImpl: typeof fetch | undefined,
): Promise<OAuthTokens> {
  const config = CONFIG[platform];
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
    Accept: 'application/json',
  };
  form.set('client_id', client.clientId);
  if (config.clientAuth === 'basic') {
    const credentials = Buffer.from(`${client.clientId}:${client.clientSecret}`).toString('base64');
    headers.Authorization = `Basic ${credentials}`;
  } else {
    form.set('client_secret', client.clientSecret);
  }

  const response = await resolveFetch(fetchImpl)(config.tokenUrl, {
    method: 'POST',
    headers,
    body: form.toString(),
  });

  if (!response.ok) {
    const { code, text } = describeTokenError(await readBodyText(response));
    throw new PublishError({
      platform,
      status: response.status,
      // invalid_grant on a refresh means the refresh token itself is dead
      // (revoked, expired or already rotated): the account must reconnect.
      authExpired: response.status === 401 || (action === 'refresh' && code === 'invalid_grant'),
      message: `${platform} token ${action} failed with HTTP ${response.status}: ${text}`,
    });
  }

  const json = await readJson(platform, response, `token ${action}`);
  const accessToken = asString(json.access_token);
  if (!accessToken) {
    throw new PublishError({
      platform,
      status: response.status,
      retryable: false,
      message: `${platform} token ${action} response had no access_token.`,
    });
  }
  const expiresIn = Number(json.expires_in);
  return {
    accessToken,
    refreshToken: asString(json.refresh_token),
    expiresAt:
      Number.isFinite(expiresIn) && expiresIn > 0
        ? new Date(Date.now() + expiresIn * 1000)
        : undefined,
    scope: asString(json.scope),
  };
}

/**
 * Meta has no refresh tokens. The login token lasts an hour or two, so it is
 * traded for a 60-day one, and the Page token read with that does not expire
 * (see fetchAccountProfile). Both calls are documented as GET requests.
 */
async function exchangeMetaCode(args: {
  client: OAuthClient;
  code: string;
  redirectUri: string;
  fetchImpl?: typeof fetch;
}): Promise<OAuthTokens> {
  const request = async (action: string, params: Record<string, string>) => {
    const query = new URLSearchParams({
      client_id: args.client.clientId,
      client_secret: args.client.clientSecret,
      ...params,
    });
    const url = `${CONFIG.INSTAGRAM.tokenUrl}?${query}`;
    const json = await graphFetch('INSTAGRAM', resolveFetch(args.fetchImpl), url, null, action);
    const token = asString(json.access_token);
    if (!token) {
      throw new PublishError({
        platform: 'INSTAGRAM',
        status: 200,
        retryable: false,
        message: `INSTAGRAM ${action} response had no access_token.`,
      });
    }
    return { token, expiresIn: Number(json.expires_in) };
  };
  const login = await request('token code exchange', { redirect_uri: args.redirectUri, code: args.code });
  const long = await request('long-lived token exchange', {
    grant_type: 'fb_exchange_token',
    fb_exchange_token: login.token,
  });
  return {
    accessToken: long.token,
    expiresAt: long.expiresIn > 0 ? new Date(Date.now() + long.expiresIn * 1000) : undefined,
  };
}

/** The one Instagram professional account behind the Pages the operator shared. */
async function fetchInstagramProfile(accessToken: string, fetchImpl?: typeof fetch): Promise<AccountProfile> {
  const get = (path: string, token: string) =>
    graphFetch('INSTAGRAM', resolveFetch(fetchImpl), `${GRAPH_URL}/${path}`, token, 'profile fetch');
  const pages = await get('me/accounts?limit=100', accessToken);
  const found: AccountProfile[] = [];
  for (const entry of Array.isArray(pages.data) ? pages.data : []) {
    const page = asRecord(entry);
    const pageId = asString(page?.id);
    const pageToken = asString(page?.access_token);
    if (!pageId || !pageToken) continue;
    const linked = await get(`${pageId}?fields=instagram_business_account`, pageToken);
    const id = asString(asRecord(linked.instagram_business_account)?.id);
    if (!id) continue;
    const user = await get(`${id}?fields=username,name`, pageToken);
    const username = asString(user.username);
    found.push({
      externalId: id,
      handle: username ?? id,
      displayName: asString(user.name),
      profileUrl: username ? `https://www.instagram.com/${username}/` : undefined,
      accessToken: pageToken,
    });
  }
  if (found.length > 1) {
    // Picking one here could send a character's posts to the wrong account.
    throw profileMissing(
      'INSTAGRAM',
      `you shared several Instagram accounts (${found.map((a) => `@${a.handle}`).join(', ')}). Connect again and tick only the one for this character.`,
    );
  }
  if (!found[0]) {
    throw profileMissing(
      'INSTAGRAM',
      'no Instagram professional account was shared. It must be a business or creator account linked to a Facebook Page you manage, and both must be ticked while connecting.',
    );
  }
  return found[0];
}

/** Trades the authorization code from the redirect for tokens. */
export async function exchangeCode(
  platform: OAuthPlatform,
  args: {
    client: OAuthClient;
    code: string;
    redirectUri: string;
    codeVerifier?: string;
    fetchImpl?: typeof fetch;
  },
): Promise<OAuthTokens> {
  if (platform === 'INSTAGRAM') return exchangeMetaCode(args);
  const config = CONFIG[platform];
  if (config.pkce === 'required' && !args.codeVerifier) {
    throw new Error(`${platform} OAuth requires PKCE: pass the codeVerifier from createPkcePair().`);
  }
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code: args.code,
    redirect_uri: args.redirectUri,
  });
  if (config.pkce !== 'unsupported' && args.codeVerifier) {
    form.set('code_verifier', args.codeVerifier);
  }
  return requestTokens(platform, 'code exchange', args.client, form, args.fetchImpl);
}

/**
 * Gets a fresh access token. `refreshToken` in the result is only set when
 * the provider issued a NEW one:
 * - undefined (Google, usually LinkedIn): keep using the stored token;
 * - set (X rotates on every refresh): store it, the old one is now dead.
 */
export async function refreshAccessToken(
  platform: OAuthPlatform,
  args: { client: OAuthClient; refreshToken: string; fetchImpl?: typeof fetch },
): Promise<OAuthTokens> {
  if (platform === 'INSTAGRAM') {
    throw new PublishError({
      platform,
      status: 0,
      retryable: false,
      authExpired: true,
      message: 'INSTAGRAM connections cannot be refreshed; connect the account again.',
    });
  }
  const form = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: args.refreshToken,
  });
  return requestTokens(platform, 'refresh', args.client, form, args.fetchImpl);
}

async function getJson(
  platform: OAuthPlatform,
  url: string,
  accessToken: string,
  fetchImpl: typeof fetch | undefined,
): Promise<Record<string, unknown>> {
  const response = await resolveFetch(fetchImpl)(url, {
    method: 'GET',
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
  });
  await expectOk(platform, response, 'profile fetch');
  return readJson(platform, response, 'profile fetch');
}

function profileMissing(platform: OAuthPlatform, detail: string): PublishError {
  return new PublishError({ platform, status: 404, retryable: false, message: `${platform} profile fetch: ${detail}` });
}

/** Identity of the account behind an access token, for the PlatformAccount row. */
export async function fetchAccountProfile(
  platform: OAuthPlatform,
  args: { accessToken: string; fetchImpl?: typeof fetch },
): Promise<AccountProfile> {
  switch (platform) {
    case 'YOUTUBE': {
      const json = await getJson(
        platform,
        'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true',
        args.accessToken,
        args.fetchImpl,
      );
      const items: unknown[] = Array.isArray(json.items) ? json.items : [];
      const channel = asRecord(items[0]);
      const id = asString(channel?.id);
      if (!channel || !id) {
        throw profileMissing(platform, 'this Google account has no YouTube channel.');
      }
      const snippet = asRecord(channel.snippet) ?? {};
      const title = asString(snippet.title);
      return {
        externalId: id,
        handle: asString(snippet.customUrl) ?? title ?? id,
        displayName: title,
        profileUrl: `https://www.youtube.com/channel/${id}`,
      };
    }
    case 'X': {
      const json = await getJson(platform, 'https://api.x.com/2/users/me', args.accessToken, args.fetchImpl);
      const data = asRecord(json.data);
      const id = asString(data?.id);
      const username = asString(data?.username);
      if (!id || !username) {
        throw profileMissing(platform, 'the response had no user id or username.');
      }
      return {
        externalId: id,
        handle: username,
        displayName: asString(data?.name),
        profileUrl: `https://x.com/${username}`,
      };
    }
    case 'LINKEDIN': {
      // OpenID Connect userinfo: "sub" is the member id used in the author
      // urn. It carries no public profile URL, so profileUrl stays unset.
      const json = await getJson(platform, 'https://api.linkedin.com/v2/userinfo', args.accessToken, args.fetchImpl);
      const sub = asString(json.sub);
      if (!sub) {
        throw profileMissing(platform, 'the response had no member id (sub).');
      }
      const name = asString(json.name);
      return { externalId: sub, handle: name ?? sub, displayName: name };
    }
    case 'INSTAGRAM':
      return fetchInstagramProfile(args.accessToken, args.fetchImpl);
  }
}
