// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, apiConfig, type JobLog, type ProviderHealth, type VideoProviderStatus } from '../api';
import { Field } from '../components/Field';
import { EmptyState, ErrorBox, KeyValues, Loading, OkBox, useAction, useLoad } from '../components/util';
import { formatDateTime, formatDurationMs, formatUsd, label, platformLabel } from '../lib/format';

/** One video provider: its name and whether it can run right now. */
function ProviderStatus({ status, missing }: { status: VideoProviderStatus | null; missing: string }) {
  if (!status) return <span className="muted">{missing}</span>;
  return (
    <>
      <strong>{status.name}</strong>{' '}
      {status.available ? (
        <span className="badge low">Available</span>
      ) : (
        <span className="badge high">Not available</span>
      )}
    </>
  );
}

function ProviderHealthCard({ health }: { health: ProviderHealth }) {
  const video = health.video;
  const queueCounts = health.queue.counts ? Object.entries(health.queue.counts) : [];
  return (
    <>
      <div className="grid-2">
        <div className="card">
          <div className="card-title">Core services</div>
          <KeyValues
            rows={[
              {
                label: 'Generation pipeline',
                value: health.pipeline.reachable ? (
                  <>
                    <span className="badge low">Reachable</span>{' '}
                    <span className="small">
                      provider {health.pipeline.provider} at <span className="mono">{health.pipeline.url}</span>
                    </span>
                  </>
                ) : (
                  <>
                    <span className="badge high">Unreachable</span>{' '}
                    <span className="small">
                      at <span className="mono">{health.pipeline.url}</span>. Start it with{' '}
                      <span className="mono">pnpm dev:pipeline</span>; nothing can be generated without it.
                    </span>
                  </>
                ),
              },
              { label: 'Storage', value: <span className="badge">{health.storage.driver}</span> },
              {
                label: 'Notifications',
                value:
                  health.notifications.channels.filter(Boolean).length > 0
                    ? health.notifications.channels.filter(Boolean).map((channel) => (
                        <span key={channel} className="badge" style={{ marginRight: 4 }}>
                          {channel}
                        </span>
                      ))
                    : 'No channel configured',
              },
              {
                label: 'Queue driver',
                value: (
                  <>
                    <span className="badge">{health.queue.driver}</span>{' '}
                    <span className="small muted">
                      {queueCounts.length > 0
                        ? queueCounts
                            .map(([name, counts]) => `${name} ${counts.waiting}/${counts.active}/${counts.failed}`)
                            .join(', ') + ' (waiting/active/failed)'
                        : 'counts unavailable (the job system is not running in this process)'}
                    </span>
                  </>
                ),
              },
            ]}
          />
        </div>

        <div className="card">
          <div className="card-title">Video pipeline</div>
          {video ? (
            <>
              <KeyValues
                rows={[
                  { label: 'Renderer', value: <ProviderStatus status={video.renderer} missing="None" /> },
                  { label: 'Voice', value: <ProviderStatus status={video.voice} missing="None" /> },
                  {
                    label: 'Avatar',
                    value: (
                      <ProviderStatus
                        status={video.avatar}
                        missing="No avatar provider configured: videos use the face reference image with a voice-over"
                      />
                    ),
                  },
                ]}
              />
              {!video.renderer.available && (
                <div className="warnbox">
                  No video renderer is available, so short-video drafts stay storyboards and are exported for
                  manual production. Install ffmpeg on the API host (or set FFMPEG_PATH) and restart the API.
                </div>
              )}
            </>
          ) : (
            <p className="muted small" style={{ margin: 0 }}>
              The API could not report the video renderer, voice and avatar providers. Short-video drafts stay
              storyboards until a renderer is available (install ffmpeg on the API host).
            </p>
          )}
        </div>
      </div>

      <div className="card">
        <div className="card-title">Publishing</div>
        <KeyValues
          rows={[
            {
              label: 'Publishes through an API',
              value:
                health.publishing.implemented.length > 0
                  ? health.publishing.implemented.map((platform) => (
                      <span key={platform} className="badge low" style={{ marginRight: 4 }}>
                        {platformLabel(platform)}
                      </span>
                    ))
                  : 'None',
            },
            {
              label: 'Manual export only',
              value: (
                <>
                  {health.publishing.manualOnly.map((platform) => (
                    <span key={platform} className="badge" style={{ marginRight: 4 }}>
                      {platformLabel(platform)}
                    </span>
                  ))}
                  <div className="small muted">
                    Content for these is exported for you to upload by hand; automated posting is deliberately
                    not supported.
                  </div>
                </>
              ),
            },
          ]}
        />
        <div className="table-wrap" style={{ marginTop: 10 }}>
          <table className="table">
            <thead>
              <tr>
                <th>OAuth app</th>
                <th>Status</th>
                <th>Redirect URI to register</th>
                <th>Environment variables</th>
              </tr>
            </thead>
            <tbody>
              {health.publishing.oauth.map((entry) => (
                <tr key={entry.platform}>
                  <td>{platformLabel(entry.platform)}</td>
                  <td>
                    {entry.configured ? (
                      <span className="badge low">Configured</span>
                    ) : (
                      <span className="badge medium">Not configured</span>
                    )}
                  </td>
                  <td className="mono small">{entry.redirectUri}</td>
                  <td className="mono small">
                    {entry.platform}_CLIENT_ID, {entry.platform}_CLIENT_SECRET
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="note">
          Accounts are connected per persona, on the persona's Accounts tab. A platform that is not configured
          can still be used by pasting an access token there.
        </p>
      </div>
    </>
  );
}

function JobRow({ job, onRetried }: { job: JobLog; onRetried: () => void }) {
  const retry = useAction();
  const [retriedContent, setRetriedContent] = useState<string | null>(null);

  const run = async () => {
    const result = await retry.run(
      () => api.post<{ retried: string; contentId: string }>(`/settings/jobs/${job.id}/retry`),
      'Retried.',
    );
    if (result.ok) {
      setRetriedContent(result.value.contentId);
      onRetried();
    }
  };

  return (
    <tr>
      <td className="nowrap small">{formatDateTime(job.createdAt)}</td>
      <td>
        {job.jobName}
        {job.provider && <div className="muted small">{job.provider}</div>}
      </td>
      <td>
        <span className={`badge status-${job.status}`}>{label(job.status)}</span>
      </td>
      <td className="num nowrap">{formatDurationMs(job.durationMs)}</td>
      <td className="num nowrap">{job.costUsd != null ? formatUsd(job.costUsd) : '-'}</td>
      <td className="small">
        {job.contentId && (
          <div>
            <Link to={`/approvals/${job.contentId}`}>Item</Link>
          </div>
        )}
        {job.campaignId && (
          <div>
            <Link to={`/campaigns/${job.campaignId}`}>Campaign</Link>
          </div>
        )}
      </td>
      <td className="small job-error">
        {job.error ?? <span className="muted">-</span>}
        {retry.error && (
          <div className="inline-error" role="alert">
            Retry not possible: {retry.error}
          </div>
        )}
        {retry.ok && (
          <div className="inline-ok">
            Retried as a new job.{' '}
            {retriedContent && <Link to={`/approvals/${retriedContent}`}>Open the item</Link>}
          </div>
        )}
      </td>
      <td>
        {job.status === 'FAILED' && (
          <button type="button" className="secondary" disabled={retry.busy} onClick={run}>
            {retry.busy ? 'Retrying...' : 'Retry'}
          </button>
        )}
      </td>
    </tr>
  );
}

function JobsTable() {
  const [params, setParams] = useSearchParams();
  const requested = params.get('jobStatus');
  const status = requested === 'FAILED' || requested === 'SUCCEEDED' ? requested : '';
  const take = ['50', '100', '200', '500'].includes(params.get('jobTake') ?? '') ? (params.get('jobTake') ?? '100') : '100';
  const { data, error, loading, reload, refresh } = useLoad(
    () => api.get<JobLog[]>(`/settings/jobs?take=${take}${status ? `&status=${status}` : ''}`),
    [status, take],
  );

  const update = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  return (
    <>
      <div className="row" style={{ marginBottom: 10 }}>
        <Field label="Status" style={{ width: 180 }}>
          <select value={status} onChange={(e) => update('jobStatus', e.target.value)}>
            <option value="">All jobs</option>
            <option value="FAILED">Failed</option>
            <option value="SUCCEEDED">Succeeded</option>
          </select>
        </Field>
        <Field label="Show newest" style={{ width: 140 }}>
          <select value={take} onChange={(e) => update('jobTake', e.target.value === '100' ? '' : e.target.value)}>
            {['50', '100', '200', '500'].map((option) => (
              <option key={option} value={option}>
                {option} jobs
              </option>
            ))}
          </select>
        </Field>
        <span className="grow" />
        <button type="button" className="secondary" onClick={reload} disabled={loading}>
          Refresh
        </button>
      </div>
      <ErrorBox message={error} />
      {loading && !data && <Loading />}
      {data && data.length === 0 && (
        <EmptyState title={status === 'FAILED' ? 'No failed jobs' : 'No jobs recorded yet'}>
          {status
            ? 'Change the status filter to see other jobs.'
            : 'Jobs are logged when content is generated, a video is rendered, something is published or metrics are fetched.'}
        </EmptyState>
      )}
      {data && data.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>When</th>
                <th>Job</th>
                <th>Status</th>
                <th className="num">Duration</th>
                <th className="num">Cost</th>
                <th>Links</th>
                <th>Error</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.map((job) => (
                <JobRow key={job.id} job={job} onRetried={refresh} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="note">
        Retrying runs the same work again with the same inputs; guardrails and the approval gate still apply.
        Jobs that run on their own schedule cannot be retried by hand.
      </p>
    </>
  );
}

export function SettingsPage() {
  const config = apiConfig();
  const [apiUrl, setApiUrl] = useState(config.baseUrl);
  const [token, setToken] = useState(config.token);
  const [showToken, setShowToken] = useState(false);
  const [saved, setSaved] = useState(false);
  const providers = useLoad(() => api.get<ProviderHealth>('/settings/providers'));
  const test = useAction();

  const save = () => {
    localStorage.setItem('hype.apiUrl', apiUrl.trim() || '/api');
    localStorage.setItem('hype.apiToken', token.trim());
    setSaved(true);
    // Re-check the connection straight away with the new values.
    providers.reload();
    window.setTimeout(() => setSaved(false), 2500);
  };

  const sendTest = () =>
    test.run(
      () => api.post<{ sent: boolean; channels: string[] }>('/settings/test-discord'),
      (result) =>
        `Test notification sent through: ${result.channels.filter(Boolean).join(', ') || 'no channel'}. A channel that fails is logged on the API without blocking the others.`,
    );

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p className="page-sub">Connection to the API, provider health, notifications and the job log.</p>
        </div>
      </div>

      <h2>API connection</h2>
      <div className="card stack" style={{ maxWidth: 560 }}>
        <Field label="API base URL" hint="Default: /api, which the dev server forwards to the API on port 3001.">
          <input value={apiUrl} onChange={(e) => setApiUrl(e.target.value)} />
        </Field>
        <Field label="API token" hint="Must match API_TOKEN in the API's .env file. Stored only in this browser.">
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            <input
              type={showToken ? 'text' : 'password'}
              autoComplete="off"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
            <button type="button" className="secondary" onClick={() => setShowToken((v) => !v)}>
              {showToken ? 'Hide' : 'Show'}
            </button>
          </div>
        </Field>
        <div className="row">
          <button type="button" onClick={save}>
            Save and test connection
          </button>
          {saved && <span className="inline-ok">Saved</span>}
        </div>
      </div>

      <div className="row-between">
        <h2>Provider health</h2>
        <button type="button" className="secondary" onClick={providers.reload} disabled={providers.loading}>
          Refresh
        </button>
      </div>
      <ErrorBox message={providers.error} />
      {providers.loading && !providers.data && <Loading />}
      {providers.data && !providers.error && <ProviderHealthCard health={providers.data} />}

      <h2>Notifications</h2>
      <div className="card">
        <div className="row">
          <button type="button" className="secondary" disabled={test.busy} onClick={sendTest}>
            {test.busy ? 'Sending...' : 'Send test notification'}
          </button>
          <span className="note">Sends one message through every configured notification channel.</span>
        </div>
        <ErrorBox message={test.error} />
        <OkBox message={test.ok} />
      </div>

      <h2>Jobs</h2>
      <JobsTable />
    </>
  );
}
