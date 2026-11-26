// Copyright (c) 2026 Raahil Kulshreshtha

import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { AnalyticsOverview, BreakdownRow, Insight, PostSummary, Totals } from '../api';
import {
  formatCompact,
  formatDate,
  formatNumber,
  formatPercent,
  formatTime,
  isHttpUrl,
  label,
  platformLabel,
} from '../lib/format';
import { Bar, BarList } from './Bars';
import { EmptyState, PlatformBadge } from './util';

export function Stat({ value, label: text, to, tone }: { value: ReactNode; label: string; to?: string; tone?: string }) {
  const body = (
    <>
      <div className="value">{value}</div>
      <div className="label">{text}</div>
    </>
  );
  const className = `stat${tone ? ` stat-${tone}` : ''}`;
  return to ? (
    <Link className={`${className} stat-link`} to={to}>
      {body}
    </Link>
  ) : (
    <div className={className}>{body}</div>
  );
}

export function TotalsGrid({ totals }: { totals: Totals }) {
  return (
    <div className="stat-grid">
      <Stat value={formatNumber(totals.posts)} label="Published posts" />
      <Stat value={formatNumber(totals.withMetrics)} label="Posts with metrics" />
      <Stat value={formatCompact(totals.views)} label="Views" />
      <Stat value={formatCompact(totals.likes)} label="Likes" />
      <Stat value={formatCompact(totals.comments)} label="Comments" />
      <Stat value={formatCompact(totals.shares)} label="Shares" />
      <Stat value={formatCompact(totals.saves)} label="Saves" />
      <Stat value={formatCompact(totals.clicks)} label="Clicks" />
      <Stat value={formatPercent(totals.engagementRate)} label="Engagement rate" />
    </div>
  );
}

/** Breakdown rows as a table with a CSS bar for views. */
export function BreakdownTable({
  rows,
  heading,
  format = (value: string) => value,
  linkFor,
}: {
  rows: BreakdownRow[];
  heading: string;
  format?: (label: string) => string;
  linkFor?: (row: BreakdownRow) => string;
}) {
  if (rows.length === 0) {
    return <p className="muted small">Nothing published in this scope yet.</p>;
  }
  const maxViews = Math.max(...rows.map((row) => row.views), 0);
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>{heading}</th>
            <th className="num">Posts</th>
            <th style={{ width: '26%' }}>Views</th>
            <th className="num">Engagement</th>
            <th className="num">Likes</th>
            <th className="num">Comments</th>
            <th className="num">Shares</th>
            <th className="num">Saves</th>
            <th className="num">Clicks</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <td>{linkFor ? <Link to={linkFor(row)}>{format(row.label)}</Link> : format(row.label)}</td>
              <td className="num">{formatNumber(row.posts)}</td>
              <td>
                <div className="bar-cell">
                  <Bar value={row.views} max={maxViews} />
                  <span>{formatCompact(row.views)}</span>
                </div>
              </td>
              <td className="num">{formatPercent(row.engagementRate)}</td>
              <td className="num">{formatNumber(row.likes)}</td>
              <td className="num">{formatNumber(row.comments)}</td>
              <td className="num">{formatNumber(row.shares)}</td>
              <td className="num">{formatNumber(row.saves)}</td>
              <td className="num">{formatNumber(row.clicks)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Published posts with their headline numbers; each links to its content detail. */
export function PostList({ posts, empty }: { posts: PostSummary[]; empty: ReactNode }) {
  if (posts.length === 0) return <p className="muted small">{empty}</p>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Hook</th>
            <th>Platform</th>
            <th className="num">Views</th>
            <th className="num">Engagement</th>
            <th>Published</th>
          </tr>
        </thead>
        <tbody>
          {posts.map((post) => (
            <tr key={post.id}>
              <td>
                <Link to={`/approvals/${post.contentId}`}>{post.hook}</Link>
                <div className="muted small">
                  {post.persona} / {post.campaign} - {label(post.contentType)}
                  {post.missionMetric != null ? ` - mission metric ${post.missionMetric}` : ''}
                </div>
              </td>
              <td>
                <PlatformBadge platform={post.platform} />
                {post.publishedVia === 'MANUAL_EXPORT' && <div className="muted small">manual export</div>}
                {isHttpUrl(post.platformUrl) && (
                  <div>
                    <a className="small" href={post.platformUrl ?? undefined} target="_blank" rel="noreferrer">
                      Open post
                    </a>
                  </div>
                )}
              </td>
              <td className="num">{formatNumber(post.views)}</td>
              <td className="num">{formatPercent(post.engagementRate)}</td>
              <td className="nowrap">{formatDate(post.publishedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function InsightList({ insights, empty }: { insights: Insight[]; empty: ReactNode }) {
  if (insights.length === 0) return <p className="muted small">{empty}</p>;
  return (
    <>
      {insights.map((insight) => (
        <div className="card insight" key={insight.id}>
          <div className="card-title">{insight.insight}</div>
          <div className="small">
            <span className="muted">Do next:</span> {insight.actionRecommendation}
          </div>
          <div className="small muted">Evidence: {insight.evidence}</div>
          <div className="row small muted" style={{ marginTop: 6 }}>
            <span className="badge">Confidence {Math.round(insight.confidence * 100)}%</span>
            {insight.persona?.name && <span>{insight.persona.name}</span>}
            {insight.campaign?.name && <span>{insight.campaign.name}</span>}
            <span>{formatDate(insight.createdAt)}</span>
          </div>
        </div>
      ))}
    </>
  );
}

/** Local clock time of a UTC hour today, to make "best hours" easier to read. */
function localTimeOfUtcHour(hourUtc: number): string {
  const now = new Date();
  return formatTime(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hourUtc)));
}

/** The whole analytics overview (GET /analytics/overview), used globally and per persona. */
export function AnalyticsOverviewView({ data }: { data: AnalyticsOverview }) {
  if (data.totals.posts === 0) {
    return (
      <EmptyState title="No published posts in this scope yet">
        Analytics start once an approved item is published. Approve something in the{' '}
        <Link to="/approvals">approval queue</Link>, then fetch platform metrics or enter them by hand on
        the campaign page.
      </EmptyState>
    );
  }
  return (
    <>
      <TotalsGrid totals={data.totals} />
      {data.totals.withMetrics === 0 && (
        <div className="infobox">
          None of these posts has metrics yet. Use "Fetch platform metrics now" on the Analytics page, or
          enter numbers by hand on the campaign page (manual exports always need that).
        </div>
      )}

      <h2>By platform</h2>
      <BreakdownTable rows={data.byPlatform} heading="Platform" format={platformLabel} />
      <h2>By campaign</h2>
      <BreakdownTable rows={data.byCampaign} heading="Campaign" linkFor={(row) => `/campaigns/${row.key}`} />
      <h2>By content type</h2>
      <BreakdownTable rows={data.byContentType} heading="Content type" format={label} />

      <div className="grid-2">
        <div>
          <h2>Best hooks</h2>
          <PostList posts={data.bestHooks} empty="No post has views recorded yet." />
        </div>
        <div>
          <h2>Worst hooks</h2>
          <PostList
            posts={data.worstHooks}
            empty="Needs at least four posts with views before a worst list means anything."
          />
        </div>
      </div>

      <h2>Best posting hours (UTC)</h2>
      <p className="note" style={{ marginTop: 0 }}>
        Hours are in UTC, ranked by engagement rate of the posts published in that hour.
      </p>
      <BarList
        rows={data.bestPostingHours.map((hour) => ({
          key: String(hour.hourUtc),
          label: `${String(hour.hourUtc).padStart(2, '0')}:00 UTC`,
          sub: `${hour.posts} post(s), ${formatCompact(hour.views)} views - about ${localTimeOfUtcHour(hour.hourUtc)} your time`,
          value: hour.engagementRate,
        }))}
        format={formatPercent}
        tone="green"
        empty="No post has views recorded yet."
      />

      <div className="grid-2">
        <div>
          <h2>Top videos</h2>
          <PostList posts={data.topVideos} empty="No short video has views recorded yet." />
        </div>
        <div>
          <h2>Top text posts</h2>
          <PostList posts={data.topTextPosts} empty="No text post has views recorded yet." />
        </div>
      </div>

      <h2>AI learning insights</h2>
      <InsightList
        insights={data.insights}
        empty="No learnings yet. A campaign needs at least two posts with metrics; then run the learning loop on its page."
      />
    </>
  );
}
