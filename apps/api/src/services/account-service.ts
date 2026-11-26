// Copyright (c) 2026 Raahil Kulshreshtha

import type { Platform, PlatformAccount } from '@hype/db';
import {
  PublishError,
  buildAuthorizeUrl,
  createPkcePair,
  exchangeCode,
  fetchAccountProfile,
  isOAuthPlatform,
  refreshAccessToken,
  type OAuthClient,
  type OAuthPlatform,
} from '@hype/publishing';
import type { AppContext } from '../context.js';
import { badRequest, conflict } from '../lib/errors.js';

/** Refresh a token this long before it actually expires. */
const REFRESH_MARGIN_MS = 2 * 60 * 1000;
const OAUTH_STATE_TTL_MS = 15 * 60 * 1000;

interface OAuthState {
  personaId: string;
  platform: OAuthPlatform;
  verifier?: string;
  expiresAt: number;
}

/** A platform account as the API returns it: never the token material. */
export interface PublicAccount {
  id: string;
  personaId: string;
  platform: Platform;
  handle: string;
  displayName: string | null;
  profileUrl: string | null;
  authStatus: string;
  externalId: string | null;
  tokenExpiresAt: Date | null;
  lastError: string | null;
  hasToken: boolean;
  canRefresh: boolean;
  createdAt: Date;
}

/**
 * Platform accounts: OAuth connect, manual token entry, and token refresh.
 * Tokens are stored AES-256-GCM encrypted and never leave this service in
 * API responses.
 */
export class AccountService {
  constructor(private readonly ctx: AppContext) {}

  sanitize(account: PlatformAccount): PublicAccount {
    return {
      id: account.id,
      personaId: account.personaId,
      platform: account.platform,
      handle: account.handle,
      displayName: account.displayName,
      profileUrl: account.profileUrl,
      authStatus: account.authStatus,
      externalId: account.externalId,
      tokenExpiresAt: account.tokenExpiresAt,
      lastError: account.lastError,
      hasToken: Boolean(account.accessTokenEncrypted),
      canRefresh: Boolean(account.refreshTokenEncrypted),
      createdAt: account.createdAt,
    };
  }

  async list(personaId: string): Promise<PublicAccount[]> {
    const accounts = await this.ctx.prisma.platformAccount.findMany({
      where: { personaId },
      orderBy: { createdAt: 'asc' },
    });
    return accounts.map((a) => this.sanitize(a));
  }

  /** OAuth app credentials for a platform, or null when not configured. */
  oauthClient(platform: OAuthPlatform): OAuthClient | null {
    const env = this.ctx.env;
    const pairs: Record<OAuthPlatform, [string | undefined, string | undefined]> = {
      YOUTUBE: [env.YOUTUBE_CLIENT_ID, env.YOUTUBE_CLIENT_SECRET],
      X: [env.X_CLIENT_ID, env.X_CLIENT_SECRET],
      LINKEDIN: [env.LINKEDIN_CLIENT_ID, env.LINKEDIN_CLIENT_SECRET],
    };
    const [clientId, clientSecret] = pairs[platform];
    return clientId && clientSecret ? { clientId, clientSecret } : null;
  }

  redirectUri(platform: OAuthPlatform): string {
    return `${this.ctx.env.API_PUBLIC_URL.replace(/\/+$/, '')}/oauth/${platform.toLowerCase()}/callback`;
  }

  /**
   * Starts an OAuth connect. The state parameter is an encrypted, expiring
   * blob that carries the persona and the PKCE verifier, so the callback
   * needs no server-side session and cannot be forged.
   */
  async oauthStart(personaId: string, platform: string): Promise<{ url: string; redirectUri: string }> {
    if (!isOAuthPlatform(platform)) {
      throw badRequest(
        `${platform} has no automatic connection. Add it as a manual-export account instead.`,
      );
    }
    const client = this.oauthClient(platform);
    if (!client) {
      throw conflict(
        `${platform} OAuth is not configured. Set ${platform}_CLIENT_ID and ${platform}_CLIENT_SECRET in .env, or paste an access token manually.`,
      );
    }
    await this.ctx.prisma.persona.findUniqueOrThrow({ where: { id: personaId } });

    const pkce = platform === 'X' ? createPkcePair() : undefined;
    const state: OAuthState = {
      personaId,
      platform,
      verifier: pkce?.verifier,
      expiresAt: Date.now() + OAUTH_STATE_TTL_MS,
    };
    const redirectUri = this.redirectUri(platform);
    const url = buildAuthorizeUrl(platform, {
      clientId: client.clientId,
      redirectUri,
      state: this.ctx.crypto.encrypt(JSON.stringify(state)),
      codeChallenge: pkce?.challenge,
    });
    return { url, redirectUri };
  }

  async oauthCallback(platform: string, code: string, rawState: string): Promise<PublicAccount> {
    if (!isOAuthPlatform(platform)) throw badRequest(`Unknown OAuth platform: ${platform}`);
    let state: OAuthState;
    try {
      state = JSON.parse(this.ctx.crypto.decrypt(rawState)) as OAuthState;
    } catch {
      throw badRequest('Invalid OAuth state. Start the connection again from the persona page.');
    }
    if (state.platform !== platform || state.expiresAt < Date.now()) {
      throw badRequest('Expired or mismatched OAuth state. Start the connection again.');
    }
    const client = this.oauthClient(platform);
    if (!client) throw conflict(`${platform} OAuth is not configured.`);

    const tokens = await exchangeCode(platform, {
      client,
      code,
      redirectUri: this.redirectUri(platform),
      codeVerifier: state.verifier,
      fetchImpl: this.ctx.fetchImpl,
    });
    const profile = await fetchAccountProfile(platform, {
      accessToken: tokens.accessToken,
      fetchImpl: this.ctx.fetchImpl,
    });

    const data = {
      displayName: profile.displayName ?? null,
      profileUrl: profile.profileUrl ?? null,
      externalId: profile.externalId,
      authStatus: 'CONNECTED' as const,
      accessTokenEncrypted: this.ctx.crypto.encrypt(tokens.accessToken),
      tokenExpiresAt: tokens.expiresAt ?? null,
      scope: tokens.scope ?? null,
      lastError: null,
    };
    const account = await this.ctx.prisma.platformAccount.upsert({
      where: {
        personaId_platform_handle: {
          personaId: state.personaId,
          platform,
          handle: profile.handle,
        },
      },
      update: {
        ...data,
        // Providers may omit the refresh token on re-consent: keep the stored one.
        ...(tokens.refreshToken
          ? { refreshTokenEncrypted: this.ctx.crypto.encrypt(tokens.refreshToken) }
          : {}),
      },
      create: {
        personaId: state.personaId,
        platform,
        handle: profile.handle,
        ...data,
        refreshTokenEncrypted: tokens.refreshToken
          ? this.ctx.crypto.encrypt(tokens.refreshToken)
          : null,
      },
    });
    return this.sanitize(account);
  }

  /**
   * Manual account entry: a handle alone marks a manual-export destination;
   * supplying an access token connects the account for API publishing.
   */
  async upsertManual(
    personaId: string,
    input: {
      platform: Platform;
      handle: string;
      displayName?: string;
      profileUrl?: string;
      externalId?: string;
      accessToken?: string;
      refreshToken?: string;
      tokenExpiresAt?: Date;
    },
  ): Promise<PublicAccount> {
    const handle = input.handle.trim().replace(/^@/, '');
    if (!handle) throw badRequest('Account handle is required.');
    const tokenFields = input.accessToken
      ? {
          authStatus: 'CONNECTED' as const,
          accessTokenEncrypted: this.ctx.crypto.encrypt(input.accessToken),
          refreshTokenEncrypted: input.refreshToken
            ? this.ctx.crypto.encrypt(input.refreshToken)
            : null,
          tokenExpiresAt: input.tokenExpiresAt ?? null,
          lastError: null,
        }
      : {};
    const shared = {
      displayName: input.displayName,
      profileUrl: input.profileUrl,
      externalId: input.externalId,
      ...tokenFields,
    };
    const account = await this.ctx.prisma.platformAccount.upsert({
      where: { personaId_platform_handle: { personaId, platform: input.platform, handle } },
      update: shared,
      create: { personaId, platform: input.platform, handle, authStatus: 'MANUAL', ...shared },
    });
    return this.sanitize(account);
  }

  async disconnect(personaId: string, accountId: string): Promise<void> {
    const removed = await this.ctx.prisma.platformAccount.deleteMany({
      where: { id: accountId, personaId },
    });
    if (removed.count === 0) throw badRequest('Account not found for this persona.');
  }

  /** The account a persona publishes to on a platform (connected ones first). */
  async findForPublishing(personaId: string, platform: Platform): Promise<PlatformAccount | null> {
    const accounts = await this.ctx.prisma.platformAccount.findMany({
      where: { personaId, platform },
      orderBy: { updatedAt: 'desc' },
    });
    return accounts.find((a) => a.authStatus === 'CONNECTED') ?? accounts[0] ?? null;
  }

  /**
   * A usable access token for the account, refreshing it first when it is
   * about to expire. Returns null when the account is not API-connected or
   * the refresh failed (the account is then marked EXPIRED so the UI shows
   * a reconnect prompt and publishing falls back to manual export).
   */
  async getAccessToken(account: PlatformAccount): Promise<string | null> {
    if (account.authStatus !== 'CONNECTED' || !account.accessTokenEncrypted) return null;
    const expiresSoon =
      account.tokenExpiresAt != null &&
      account.tokenExpiresAt.getTime() - Date.now() < REFRESH_MARGIN_MS;
    if (!expiresSoon) return this.ctx.crypto.decrypt(account.accessTokenEncrypted);

    if (!account.refreshTokenEncrypted || !isOAuthPlatform(account.platform)) {
      await this.markExpired(account.id, 'Access token expired and no refresh token is stored.');
      return null;
    }
    const client = this.oauthClient(account.platform);
    if (!client) {
      await this.markExpired(
        account.id,
        `Access token expired and ${account.platform} OAuth client credentials are not configured.`,
      );
      return null;
    }
    try {
      const tokens = await refreshAccessToken(account.platform, {
        client,
        refreshToken: this.ctx.crypto.decrypt(account.refreshTokenEncrypted),
        fetchImpl: this.ctx.fetchImpl,
      });
      await this.ctx.prisma.platformAccount.update({
        where: { id: account.id },
        data: {
          accessTokenEncrypted: this.ctx.crypto.encrypt(tokens.accessToken),
          tokenExpiresAt: tokens.expiresAt ?? null,
          lastError: null,
          // X rotates refresh tokens; Google keeps the old one.
          ...(tokens.refreshToken
            ? { refreshTokenEncrypted: this.ctx.crypto.encrypt(tokens.refreshToken) }
            : {}),
        },
      });
      return tokens.accessToken;
    } catch (error) {
      // A rate limit or platform outage says nothing about the token: let the
      // caller fail and retry instead of forcing the operator to reconnect.
      if (error instanceof PublishError && error.retryable) throw error;
      await this.markExpired(
        account.id,
        `Token refresh failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  async markExpired(accountId: string, reason: string): Promise<void> {
    await this.ctx.prisma.platformAccount.update({
      where: { id: accountId },
      data: { authStatus: 'EXPIRED', lastError: reason.slice(0, 500) },
    });
  }
}
