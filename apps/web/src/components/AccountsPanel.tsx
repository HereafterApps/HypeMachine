// Copyright (c) 2026 Raahil Kulshreshtha

import { useState, type ReactNode } from 'react';
import { api, type OAuthPlatformInfo, type ProductListItem, type PublicAccount } from '../api';
import { CHANNEL_PLATFORMS, MANUAL_ONLY_PLATFORMS, OAUTH_PLATFORMS } from '../lib/enums';
import { formatDateTime, formatHandle, fromLocalInput, isHttpUrl, label, platformLabel } from '../lib/format';
import { ConfirmButton } from './ConfirmButton';
import { Check, Field } from './Field';
import { ErrorBox, Loading, useAction, useLoad } from './util';

/** One saved account: status, expiry, last error, disconnect. Token values are never shown. */
export function AccountRow({
  account,
  products,
  showOwner,
  onChanged,
}: {
  account: PublicAccount;
  products: ProductListItem[];
  /** Name the platform and persona too, for lists that mix them. */
  showOwner?: boolean;
  onChanged: () => void;
}) {
  const action = useAction();
  const allowed = account.products.map((product) => product.id);
  const setAllowed = async (productId: string, on: boolean) => {
    const productIds = on ? [...allowed, productId] : allowed.filter((id) => id !== productId);
    const result = await action.run(() => api.put<PublicAccount>(`/accounts/${account.id}/products`, { productIds }));
    if (result.ok) onChanged();
  };
  const expires = account.tokenExpiresAt ? new Date(account.tokenExpiresAt) : null;
  const expired = expires != null && expires.getTime() < Date.now();

  return (
    <div className="account-row">
      <div className="row">
        {showOwner && <span className="badge platform">{platformLabel(account.platform)}</span>}
        <strong>{formatHandle(account.handle)}</strong>
        {showOwner && <span className="small">{account.personaName}</span>}
        {account.displayName && <span className="muted small">{account.displayName}</span>}
        <span className={`badge auth-${account.authStatus}`}>{label(account.authStatus)}</span>
        {isHttpUrl(account.profileUrl) && (
          <a className="small" href={account.profileUrl ?? undefined} target="_blank" rel="noreferrer">
            Profile
          </a>
        )}
        <span className="grow" />
        <ConfirmButton
          label="Disconnect"
          confirmLabel="Yes, disconnect"
          message={`Disconnect ${formatHandle(account.handle)}? Its stored tokens are deleted.`}
          disabled={action.busy}
          onConfirm={async () => {
            const result = await action.run(() =>
              api.del<{ deleted: boolean }>(`/personas/${account.personaId}/accounts/${account.id}`),
            );
            if (result.ok) onChanged();
          }}
        />
      </div>
      <div className="small muted">
        {account.hasToken ? 'Access token stored (hidden).' : 'No access token: content is exported for manual upload.'}
        {expires && (
          <>
            {' '}
            Token {expired ? 'expired' : 'expires'} {formatDateTime(account.tokenExpiresAt)}
            {account.canRefresh
              ? '; it refreshes automatically.'
              : expired
                ? '.'
                : '; there is no refresh token, so reconnect before then.'}
          </>
        )}
      </div>
      {account.authStatus === 'EXPIRED' && (
        <div className="warnbox">
          This connection has expired. Reconnect the account to resume automatic publishing; until then,
          approved content for it is exported for manual upload.
        </div>
      )}
      {products.length > 0 && (
        <fieldset className="check-group">
          <legend>Products that may post here</legend>
          {products
            .filter((product) => product.status !== 'ARCHIVED' || allowed.includes(product.id))
            .map((product) => (
              <Check
                key={product.id}
                checked={allowed.includes(product.id)}
                disabled={action.busy}
                onChange={(on) => void setAllowed(product.id, on)}
              >
                {product.name}
              </Check>
            ))}
        </fieldset>
      )}
      {account.lastError && <div className="errbox">Last error: {account.lastError}</div>}
      <ErrorBox message={action.error} />
    </div>
  );
}

/** Manual connect: paste an access token obtained outside the OAuth flow. */
function TokenForm({
  platform,
  personaId,
  onSaved,
  onCancel,
}: {
  platform: string;
  personaId: string;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const action = useAction();
  const [handle, setHandle] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [refreshToken, setRefreshToken] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [externalId, setExternalId] = useState('');

  const save = async () => {
    const tokenExpiresAt = fromLocalInput(expiresAt);
    const result = await action.run(() =>
      api.post<PublicAccount>(`/personas/${personaId}/accounts`, {
        platform,
        handle: handle.trim(),
        accessToken: accessToken.trim(),
        ...(refreshToken.trim() ? { refreshToken: refreshToken.trim() } : {}),
        ...(tokenExpiresAt ? { tokenExpiresAt } : {}),
        ...(externalId.trim() ? { externalId: externalId.trim() } : {}),
      }),
    );
    if (result.ok) {
      // Never keep token text in the page once it is stored.
      setAccessToken('');
      setRefreshToken('');
      onSaved();
    }
  };

  return (
    <div className="stack inline-form">
      <div className="card-title">Paste an access token for {platformLabel(platform)}</div>
      <p className="note">
        For tokens you created yourself in the platform's developer console. Tokens are stored encrypted
        on the API and are never shown again.
      </p>
      <div className="form-row">
        <Field label="Account handle" required style={{ flex: 1 }}>
          <input value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="professorsteve" />
        </Field>
        <Field
          label="Platform account id"
          hint="Optional: YouTube channel id, Instagram account id, X user id or LinkedIn member id."
          style={{ flex: 1 }}
        >
          <input value={externalId} onChange={(e) => setExternalId(e.target.value)} />
        </Field>
      </div>
      <Field label="Access token" required>
        <input
          type="password"
          autoComplete="off"
          value={accessToken}
          onChange={(e) => setAccessToken(e.target.value)}
        />
      </Field>
      <div className="form-row">
        <Field label="Refresh token" hint="Optional. Lets the API renew the access token." style={{ flex: 1 }}>
          <input
            type="password"
            autoComplete="off"
            value={refreshToken}
            onChange={(e) => setRefreshToken(e.target.value)}
          />
        </Field>
        <Field label="Access token expires at" hint="Optional, your local time." style={{ flex: 1 }}>
          <input type="datetime-local" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />
        </Field>
      </div>
      <ErrorBox message={action.error} />
      <div className="row">
        <button type="button" disabled={action.busy || !handle.trim() || !accessToken.trim()} onClick={save}>
          {action.busy ? 'Saving...' : 'Save token'}
        </button>
        <button type="button" className="secondary" disabled={action.busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** Your own Telegram channel (bot token) or Discord channel (webhook). */
function ChannelPlatformCard({
  platform,
  personaId,
  children,
  onChanged,
}: {
  platform: (typeof CHANNEL_PLATFORMS)[number];
  personaId: string;
  children: ReactNode;
  onChanged: () => void;
}) {
  const action = useAction();
  const [handle, setHandle] = useState('');
  const [secret, setSecret] = useState('');
  const telegram = platform === 'TELEGRAM';
  const name = platformLabel(platform);

  const save = async () => {
    const result = await action.run(() =>
      api.post<PublicAccount>(`/personas/${personaId}/accounts`, {
        platform,
        // Discord names the webhook itself; the API replaces this placeholder with it.
        handle: telegram ? handle.trim() : 'discord',
        accessToken: secret.trim(),
      }),
    );
    if (result.ok) {
      setHandle('');
      setSecret('');
      onChanged();
    }
  };

  return (
    <div className="card stack">
      <div className="card-title" style={{ margin: 0 }}>
        {name} channel
      </div>
      <p className="note" style={{ margin: 0 }}>
        {telegram
          ? 'Make a bot with @BotFather, add it to your channel as an admin, then paste its token here.'
          : 'In your Discord channel settings, open Integrations, create a webhook and paste its address here.'}{' '}
        Only link a channel you own.
      </p>
      <div className="form-row">
        {telegram && (
          <Field label="Channel" required style={{ flex: 1 }}>
            <input value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="@mychannel" />
          </Field>
        )}
        <Field label={telegram ? 'Bot token' : 'Webhook address'} required style={{ flex: 2 }}>
          <input type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} />
        </Field>
      </div>
      <ErrorBox message={action.error} />
      <div>
        <button
          type="button"
          disabled={action.busy || !secret.trim() || (telegram && !handle.trim())}
          onClick={save}
        >
          {action.busy ? 'Checking...' : `Link ${name} channel`}
        </button>
      </div>
      {children}
    </div>
  );
}

/** A platform with a real publishing API: OAuth connect or pasted token. */
function OAuthPlatformCard({
  platform,
  info,
  accounts,
  personaId,
  children,
  onChanged,
}: {
  platform: string;
  /** Undefined while the OAuth status is loading or could not be read. */
  info: OAuthPlatformInfo | undefined;
  accounts: PublicAccount[];
  personaId: string;
  /** The rows of the accounts linked already. */
  children: ReactNode;
  onChanged: () => void;
}) {
  const action = useAction();
  const [showToken, setShowToken] = useState(false);
  const [authorizeUrl, setAuthorizeUrl] = useState<string | null>(null);
  const name = platformLabel(platform);
  const connected = accounts.some((account) => account.authStatus === 'CONNECTED');
  // An account that once held a token is being reconnected; a handle-only entry is a first connect.
  const reconnecting = accounts.some((account) => account.hasToken || account.authStatus === 'EXPIRED');

  const connect = async () => {
    setAuthorizeUrl(null);
    // Open the tab during the click itself; browsers block tabs opened after an await.
    const tab = window.open('', '_blank');
    const result = await action.run(() =>
      api.post<{ url: string; redirectUri: string }>(
        `/personas/${personaId}/accounts/oauth/${platform.toLowerCase()}/start`,
      ),
    );
    if (!result.ok || !isHttpUrl(result.value.url)) {
      tab?.close();
      if (result.ok) action.setError('The API returned an authorization link that is not a web address.');
      return;
    }
    setAuthorizeUrl(result.value.url);
    if (tab) {
      tab.opener = null;
      tab.location.href = result.value.url;
    }
  };

  return (
    <div className="card">
      <div className="row">
        <span className="card-title" style={{ margin: 0 }}>
          {name}
        </span>
        {connected ? (
          <span className="badge auth-CONNECTED">Publishes automatically</span>
        ) : (
          <span className="badge">Not connected: manual export</span>
        )}
        <span className="grow" />
        <button type="button" disabled={action.busy || info?.configured === false} onClick={connect}>
          {action.busy ? 'Starting...' : reconnecting ? `Reconnect ${name}` : `Connect ${name}`}
        </button>
        <button type="button" className="secondary" onClick={() => setShowToken((v) => !v)}>
          {showToken ? 'Hide token form' : 'Paste an access token'}
        </button>
      </div>

      {info?.configured === false && (
        <div className="warnbox">
          <div className="box-title">Connect is disabled: the {name} OAuth app is not configured on the API</div>
          Set <span className="mono">{platform}_CLIENT_ID</span> and{' '}
          <span className="mono">{platform}_CLIENT_SECRET</span> in the API's .env file, register this
          redirect URI in the {platform === 'INSTAGRAM' ? 'Meta' : name} developer console, then restart the API:
          <div className="mono redirect-uri">{info.redirectUri}</div>
          You can still paste an access token in the meantime.
        </div>
      )}
      {info?.configured && (
        <p className="small muted" style={{ marginBottom: 0 }}>
          Redirect URI registered for this app: <span className="mono">{info.redirectUri}</span>
        </p>
      )}

      {authorizeUrl && (
        <div className="infobox">
          The {name} authorization page should have opened in a new tab. Finish there, come back, and
          click Refresh. If no tab opened,{' '}
          <a href={authorizeUrl} target="_blank" rel="noreferrer">
            open the authorization page
          </a>
          .
          <div style={{ marginTop: 8 }}>
            <button type="button" className="secondary" onClick={onChanged}>
              Refresh accounts
            </button>
          </div>
        </div>
      )}
      <ErrorBox message={action.error} />

      {accounts.length === 0 ? (
        <p className="small muted" style={{ marginBottom: 0 }}>
          {platform === 'INSTAGRAM' &&
            'Needs a business or creator account linked to a Facebook Page. Only finished short videos (Reels) are posted. '}
          No {name} account yet. Until one is connected, approved {name} content is exported for manual upload.
        </p>
      ) : (
        children
      )}

      {showToken && (
        <TokenForm
          platform={platform}
          personaId={personaId}
          onCancel={() => setShowToken(false)}
          onSaved={() => {
            setShowToken(false);
            onChanged();
          }}
        />
      )}
    </div>
  );
}

/** A manual-export platform: only a handle can be saved. */
function ManualPlatformCard({
  platform,
  personaId,
  children,
  onChanged,
}: {
  platform: string;
  personaId: string;
  children: ReactNode;
  onChanged: () => void;
}) {
  const action = useAction();
  const [handle, setHandle] = useState('');
  const name = platformLabel(platform);

  const save = async () => {
    const result = await action.run(() =>
      api.post<PublicAccount>(`/personas/${personaId}/accounts`, { platform, handle: handle.trim() }),
    );
    if (result.ok) {
      setHandle('');
      onChanged();
    }
  };

  return (
    <div className="card">
      <div className="row">
        <span className="card-title" style={{ margin: 0 }}>
          {name}
        </span>
        <span className="badge">Manual export only</span>
        <span className="grow" />
        <input
          className="inline-input"
          value={handle}
          onChange={(e) => setHandle(e.target.value)}
          placeholder={`${name} handle`}
          aria-label={`${name} handle`}
        />
        <button type="button" className="secondary" disabled={action.busy || !handle.trim()} onClick={save}>
          Save handle
        </button>
      </div>
      <ErrorBox message={action.error} />
      {children}
    </div>
  );
}

/**
 * Platform accounts of one persona (wizard step 5 and the Accounts tab):
 * OAuth connect for YouTube / Instagram / X / LinkedIn, own Telegram / Discord channels, handle-only entries for the
 * manual-export platforms.
 */
export function AccountsPanel({
  personaId,
  linkOnly,
  onChanged,
}: {
  personaId: string;
  /** Only the linking forms, for a page that lists the accounts itself. */
  linkOnly?: boolean;
  onChanged?: () => void;
}) {
  const accounts = useLoad(() => api.get<PublicAccount[]>(`/personas/${personaId}/accounts`), [personaId]);
  const products = useLoad(() => api.get<ProductListItem[]>('/products'));
  const oauth = useLoad(() => api.get<OAuthPlatformInfo[]>('/oauth/platforms'));

  const refresh = () => {
    accounts.refresh();
    oauth.refresh();
    onChanged?.();
  };
  const forPlatform = (platform: string) => accounts.data?.filter((account) => account.platform === platform) ?? [];
  const rows = (platform: string) =>
    linkOnly
      ? null
      : forPlatform(platform).map((account) => (
          <AccountRow key={account.id} account={account} products={products.data ?? []} onChanged={refresh} />
        ));
  // Accounts on platforms outside both lists (for example saved through the API directly).
  const known: readonly string[] = [...OAUTH_PLATFORMS, ...CHANNEL_PLATFORMS, ...MANUAL_ONLY_PLATFORMS];
  const others = accounts.data?.filter((account) => !known.includes(account.platform)) ?? [];

  return (
    <div className="stack">
      <div className="row-between">
        <h2 style={{ margin: 0 }}>Automatic publishing</h2>
        <button type="button" className="secondary" onClick={refresh} disabled={accounts.loading}>
          Refresh
        </button>
      </div>
      <ErrorBox message={accounts.error ?? products.error} />
      <ErrorBox message={oauth.error ? `Could not read the OAuth setup: ${oauth.error}` : null} />
      {accounts.loading && !accounts.data && <Loading />}

      {accounts.data && (
        <>
          {OAUTH_PLATFORMS.map((platform) => (
            <OAuthPlatformCard
              key={platform}
              platform={platform}
              info={oauth.data?.find((entry) => entry.platform === platform)}
              accounts={forPlatform(platform)}
              personaId={personaId}
              onChanged={refresh}
            >
              {rows(platform)}
            </OAuthPlatformCard>
          ))}
          {CHANNEL_PLATFORMS.map((platform) => (
            <ChannelPlatformCard key={platform} platform={platform} personaId={personaId} onChanged={refresh}>
              {rows(platform)}
            </ChannelPlatformCard>
          ))}

          <h2>Manual-export platforms</h2>
          <p className="note" style={{ marginTop: 0 }}>
            Content for these platforms is exported for you to upload by hand. Automated posting there is
            deliberately not supported (it gets accounts banned), so only a handle is saved.
          </p>
          {MANUAL_ONLY_PLATFORMS.map((platform) => (
            <ManualPlatformCard
              key={platform}
              platform={platform}
              personaId={personaId}
              onChanged={refresh}
            >
              {rows(platform)}
            </ManualPlatformCard>
          ))}

          {!linkOnly && others.length > 0 && (
            <>
              <h2>Other accounts</h2>
              <div className="card">
                {others.map((account) => (
                  <div key={account.id}>
                    <div className="small muted">{platformLabel(account.platform)}</div>
                    <AccountRow account={account} products={products.data ?? []} onChanged={refresh} />
                  </div>
                ))}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
