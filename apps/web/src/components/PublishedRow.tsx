// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type CampaignAnalytics } from '../api';
import { formatDateTime, formatNumber, formatPercent, isHttpUrl, label } from '../lib/format';
import { ExportBundle } from './ExportBundle';
import { ErrorBox, PlatformBadge, useAction } from './util';

type Post = CampaignAnalytics['posts'][number];

const METRIC_KEYS = ['views', 'likes', 'comments', 'shares', 'saves', 'clicks'] as const;

/** One published post of a campaign, with the manual metric entry form. */
export function PublishedRow({ post, onSaved }: { post: Post; onSaved: () => void }) {
  const snapshot = post.snapshots[0];
  const action = useAction();
  const [showForm, setShowForm] = useState(false);
  // Start from the latest numbers so an update does not have to retype them.
  const [metrics, setMetrics] = useState<Record<(typeof METRIC_KEYS)[number], string>>({
    views: String(snapshot?.views ?? 0),
    likes: String(snapshot?.likes ?? 0),
    comments: String(snapshot?.comments ?? 0),
    shares: String(snapshot?.shares ?? 0),
    saves: String(snapshot?.saves ?? 0),
    clicks: String(snapshot?.clicks ?? 0),
  });
  const [missionMetric, setMissionMetric] = useState('');

  const numbers = METRIC_KEYS.map((key) => Number(metrics[key]));
  const invalid = numbers.some((value) => !Number.isInteger(value) || value < 0);

  const save = async () => {
    const body: Record<string, number> = {};
    METRIC_KEYS.forEach((key, index) => {
      body[key] = numbers[index] ?? 0;
    });
    if (missionMetric.trim() !== '') body.missionMetric = Number(missionMetric);
    const result = await action.run(() => api.post(`/published/${post.id}/metrics`, body));
    if (result.ok) {
      setShowForm(false);
      onSaved();
    }
  };

  return (
    <div className="card">
      <div className="row">
        <PlatformBadge platform={post.platform} />
        <span className="badge">{label(post.generatedContent.contentType)}</span>
        <Link className="grow" to={`/approvals/${post.generatedContentId}`}>
          {post.generatedContent.hook ?? post.generatedContent.title ?? post.platformPostId}
        </Link>
        <span className="muted small">{formatDateTime(post.publishedAt)}</span>
      </div>
      <div className="row small" style={{ marginTop: 6 }}>
        {snapshot ? (
          <>
            <span>{formatNumber(snapshot.views)} views</span>
            <span>{formatPercent(snapshot.engagementRate)} engagement</span>
            <span className="muted">
              {formatNumber(snapshot.likes)} likes, {formatNumber(snapshot.comments)} comments,{' '}
              {formatNumber(snapshot.shares)} shares
            </span>
            {snapshot.missionMetric != null && <span>mission metric {snapshot.missionMetric}</span>}
            <span className="muted">as of {formatDateTime(snapshot.capturedAt)}</span>
          </>
        ) : (
          <span className="muted">No metrics yet</span>
        )}
        <span className="grow" />
        {isHttpUrl(post.platformUrl) && (
          <a href={post.platformUrl ?? undefined} target="_blank" rel="noreferrer">
            Open post
          </a>
        )}
        <button type="button" className="secondary" onClick={() => setShowForm((v) => !v)}>
          {showForm ? 'Cancel' : 'Enter metrics'}
        </button>
      </div>
      {post.platform === 'MANUAL_EXPORT' && post.platformUrl && <ExportBundle manifestUrl={post.platformUrl} />}
      {showForm && (
        <div className="row metric-form">
          {METRIC_KEYS.map((key) => (
            <label className="field" key={key} style={{ width: 92 }}>
              <span>{label(key)}</span>
              <input
                type="number"
                min={0}
                step={1}
                value={metrics[key]}
                onChange={(e) => setMetrics((m) => ({ ...m, [key]: e.target.value }))}
              />
            </label>
          ))}
          <label className="field" style={{ width: 150 }}>
            <span title="For example completion rate, for clarity / completion campaigns">Mission metric</span>
            <input
              type="number"
              min={0}
              step="0.01"
              value={missionMetric}
              placeholder="optional"
              onChange={(e) => setMissionMetric(e.target.value)}
            />
          </label>
          <button type="button" disabled={action.busy || invalid} onClick={save}>
            {action.busy ? 'Saving...' : 'Save metrics'}
          </button>
          {invalid && <span className="note">Metrics must be whole numbers, zero or more.</span>}
        </div>
      )}
      <ErrorBox message={action.error} />
    </div>
  );
}
