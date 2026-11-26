// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import { api, type OAuthPlatformInfo, type PublicAccount } from '../api';
import { MANUAL_ONLY_PLATFORMS, OAUTH_PLATFORMS } from '../lib/enums';
import { formatDateTime, formatHandle, fromLocalInput, isHttpUrl, label, platformLabel } from '../lib/format';
import { ConfirmButton } from './ConfirmButton';
import { Field } from './Field';
import { ErrorBox, Loading, useAction, useLoad } from './util';

/** One saved account: status, expiry, last error, disconnect. Token values are never shown. */
function AccountRow({
  account,
  personaId,
  onChanged,
}: {
  account: PublicAccount;
  personaId: string;
  onChanged: () => void;
}) {
  const action = useAction();
  const expires = account.tokenExpiresAt ? new Date(account.tokenExpiresAt) : null;
  const expired = expires != null && expires.getTime() < Date.now();

  return (
    <div className="account-row">
      <div className="row">
        <strong>{formatHandle(account.handle)}</strong>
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
              api.del<{ deleted: boolean }>(`/personas/${personaId}/accounts/${account.id}`),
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
          hint="Optional: YouTube channel id, X user id or LinkedIn member id."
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

/** A platform with a real publishing API: OAuth connect or pasted token. */
function OAuthPlatformCard({
  platform,
  info,
  accounts,
  personaId,
  onChanged,
}: {
  platform: string;
  /** Undefined while the OAuth status is loading or could not be read. */
  info: OAuthPlatformInfo | undefined;
  accounts: PublicAccount[];
  personaId: string;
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
          redirect URI in the {name} developer console, then restart the API:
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
          No {name} account yet. Until one is connected, approved {name} content is exported for manual upload.
        </p>
      ) : (
        accounts.map((account) => (
          <AccountRow key={account.id} account={account} personaId={personaId} onChanged={onChanged} />
        ))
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
  accounts,
  personaId,
  onChanged,
}: {
  platform: string;
  accounts: PublicAccount[];
  personaId: string;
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
      {accounts.map((account) => (
        <AccountRow key={account.id} account={account} personaId={personaId} onChanged={onChanged} />
      ))}
    </div>
  );
}

/**
 * Platform accounts of one persona (wizard step 5 and the Accounts tab):
 * OAuth connect for YouTube / X / LinkedIn, handle-only entries for the
 * manual-export platforms.
 */
export function AccountsPanel({ personaId, onChanged }: { personaId: string; onChanged?: () => void }) {
  const accounts = useLoad(() => api.get<PublicAccount[]>(`/personas/${personaId}/accounts`), [personaId]);
  const oauth = useLoad(() => api.get<OAuthPlatformInfo[]>('/oauth/platforms'));

  const refresh = () => {
    accounts.refresh();
    oauth.refresh();
    onChanged?.();
  };
  const forPlatform = (platform: string) => accounts.data?.filter((account) => account.platform === platform) ?? [];
  // Accounts on platforms outside both lists (for example saved through the API directly).
  const known: readonly string[] = [...OAUTH_PLATFORMS, ...MANUAL_ONLY_PLATFORMS];
  const others = accounts.data?.filter((account) => !known.includes(account.platform)) ?? [];

  return (
    <div className="stack">
      <div className="row-between">
        <h2 style={{ margin: 0 }}>Automatic publishing</h2>
        <button type="button" className="secondary" onClick={refresh} disabled={accounts.loading}>
          Refresh
        </button>
      </div>
      <ErrorBox message={accounts.error} />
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
            />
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
              accounts={forPlatform(platform)}
              personaId={personaId}
              onChanged={refresh}
            />
          ))}

          {others.length > 0 && (
            <>
              <h2>Other accounts</h2>
              <div className="card">
                {others.map((account) => (
                  <div key={account.id}>
                    <div className="small muted">{platformLabel(account.platform)}</div>
                    <AccountRow account={account} personaId={personaId} onChanged={refresh} />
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
