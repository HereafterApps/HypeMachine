// Copyright (c) 2026 Raahil Kulshreshtha

import { Link } from 'react-router-dom';
import { api, type DashboardData, type JobLog, type ProductListItem, type QueueStatus } from '../api';
import { InsightList, PostList, Stat } from '../components/AnalyticsView';
import { ProductCard } from '../components/ProductCard';
import { EmptyState, ErrorBox, Loading, PlatformBadge, useLoad } from '../components/util';
import {
  formatCompact,
  formatDateTime,
  formatNumber,
  formatPercent,
  formatRelative,
  label,
  platformLabel,
} from '../lib/format';

/** Where a failed job can be fixed: its content item, else its campaign, else the jobs table. */
function jobFixLink(job: JobLog): { to: string; text: string } {
  if (job.contentId) return { to: `/approvals/${job.contentId}`, text: 'Open the item' };
  if (job.campaignId) return { to: `/campaigns/${job.campaignId}`, text: 'Open the campaign' };
  return { to: '/settings?jobStatus=FAILED', text: 'Open the jobs table' };
}

function QueueTable({ queue }: { queue: QueueStatus | null }) {
  if (!queue) {
    return (
      <p className="muted small">
        The job system is not running in this API process, so nothing is generated or published on a schedule.
      </p>
    );
  }
  return (
    <>
      <p className="small" style={{ marginTop: 0 }}>
        Driver: <span className="badge">{queue.driver}</span>{' '}
        <span className="muted">
          {queue.driver === 'inline'
            ? 'Jobs run inside the API process and are not kept across restarts.'
            : 'Jobs are queued in Redis and survive restarts.'}
        </span>
      </p>
      {queue.counts ? (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Queue</th>
                <th className="num">Waiting</th>
                <th className="num">Active</th>
                <th className="num">Failed</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(queue.counts).map(([name, counts]) => (
                <tr key={name}>
                  <td>{label(name)}</td>
                  <td className="num">{counts.waiting}</td>
                  <td className="num">{counts.active}</td>
                  <td className={`num${counts.failed > 0 ? ' text-red' : ''}`}>{counts.failed}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted small">Queue counts are not available right now.</p>
      )}
    </>
  );
}

/** Dashboard (product-plan section 6.2): what is the influence factory doing right now? */
export function DashboardPage() {
  const { data, error, loading, reload } = useLoad(() => api.get<DashboardData>('/dashboard'));
  const products = useLoad(() => api.get<ProductListItem[]>('/products'));
  const active = products.data?.filter((product) => product.status === 'ACTIVE') ?? [];

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Dashboard</h1>
          <p className="page-sub">What your personas are doing right now, and what needs you.</p>
        </div>
        <button type="button" className="secondary" 
          onClick={() => {
            reload();
            products.refresh();
          }}
          disabled={loading}>
          Refresh
        </button>
      </div>
      <ErrorBox message={error ?? products.error} />
      {loading && !data && <Loading />}
      {active.length > 0 && (
        <>
          <h2>
            <Link to="/products">Products</Link>
          </h2>
          <div className="grid" style={{ marginBottom: 20 }}>
            {active.map((product) => (
              <ProductCard key={product.id} product={product} />
            ))}
          </div>
        </>
      )}
      {data && <DashboardBody data={data} />}
    </>
  );
}

function DashboardBody({ data }: { data: DashboardData }) {
  const { counts, totals } = data;
  const nothingYet = counts.activePersonas === 0 && counts.postsPublished === 0 && counts.pendingApprovals === 0;
  const problems = counts.failedPublishes + data.failedJobs.length;

  return (
    <>
      {nothingYet && (
        <EmptyState title="Nothing is running yet">
          Start with four steps: <Link to="/products/new">add a product</Link>,{' '}
          <Link to="/personas/new">create a persona</Link>, then{' '}
          <Link to="/campaigns/new">create a campaign</Link> for it, then generate a first draft from the
          campaign page and approve it here.
        </EmptyState>
      )}

      <div className="stat-grid">
        <Stat
          value={formatNumber(counts.pendingApprovals)}
          label="Pending approvals"
          to="/approvals"
          tone={counts.pendingApprovals > 0 ? 'amber' : undefined}
        />
        <Stat
          value={formatNumber(counts.needsEdit)}
          label="Needs edit"
          to="/content?status=NEEDS_EDIT"
          tone={counts.needsEdit > 0 ? 'orange' : undefined}
        />
        <Stat value={formatNumber(counts.scheduledToday)} label="Scheduled today (UTC)" to="/content?status=SCHEDULED" />
        <Stat value={formatNumber(counts.videosGenerated)} label="Videos generated" to="/assets?folder=Generated%20Videos" />
        <Stat value={formatNumber(counts.postsPublished)} label="Posts published" to="/content?status=PUBLISHED" />
        <Stat value={formatCompact(totals.views)} label="Total views" to="/analytics" />
        <Stat value={formatPercent(totals.engagementRate)} label="Engagement rate" to="/analytics" />
        <Stat value={data.topPlatform ? platformLabel(data.topPlatform) : '-'} label="Top platform" to="/analytics" />
      </div>

      <div className="card best-hook">
        <div className="label">Best hook</div>
        {data.bestHook ? (
          <>
            <Link className="best-hook-text" to={`/approvals/${data.bestHook.contentId}`}>
              "{data.bestHook.hook}"
            </Link>
            <div className="row small muted">
              <PlatformBadge platform={data.bestHook.platform} />
              <span>
                {data.bestHook.persona} / {data.bestHook.campaign}
              </span>
              <span>{formatNumber(data.bestHook.views)} views</span>
              <span>{formatPercent(data.bestHook.engagementRate)} engagement</span>
            </div>
          </>
        ) : (
          <div className="muted small">Appears once a published post has views recorded.</div>
        )}
      </div>

      <div className="grid-2">
        <section>
          <div className="row-between">
            <h2>
              Active personas ({counts.activePersonas}) and campaigns ({counts.activeCampaigns})
            </h2>
            <Link className="small" to="/personas">
              All personas
            </Link>
          </div>
          {data.activePersonas.length === 0 ? (
            <p className="muted small">
              No active persona. <Link to="/personas/new">Create one</Link> or resume a paused one.
            </p>
          ) : (
            <div className="card list-card">
              {data.activePersonas.map((persona) => (
                <Link key={persona.id} to={`/personas/${persona.id}`} className="list-row">
                  <strong>{persona.name}</strong>
                  <span className="muted small">{label(persona.personaType)}</span>
                </Link>
              ))}
              {counts.activePersonas > data.activePersonas.length && (
                <div className="muted small">Showing the {data.activePersonas.length} most recently updated.</div>
              )}
            </div>
          )}
        </section>

        <section>
          <div className="row-between">
            <h2>Next scheduled generations</h2>
            <Link className="small" to="/calendar">
              Calendar
            </Link>
          </div>
          {data.nextGenerations.length === 0 ? (
            <p className="muted small">
              Nothing is scheduled. Add a schedule on a <Link to="/campaigns">campaign</Link> so drafts arrive on
              their own.
            </p>
          ) : (
            <div className="card list-card">
              {data.nextGenerations.map((generation) => (
                <Link key={generation.id} to={`/campaigns/${generation.campaignId}?tab=schedules`} className="list-row">
                  <PlatformBadge platform={generation.platform} />
                  <span className="grow">
                    {label(generation.contentType)}{' '}
                    <span className="muted small">
                      {generation.persona} / {generation.campaign}
                    </span>
                  </span>
                  <span className="small nowrap" title={formatDateTime(generation.nextRunAt)}>
                    {formatRelative(generation.nextRunAt)}
                  </span>
                </Link>
              ))}
            </div>
          )}
        </section>
      </div>

      <div className="grid-2">
        <section>
          <h2>Recent published</h2>
          <PostList
            posts={data.recentPublished}
            empty="Nothing published yet. Approved items show up here the moment they go out."
          />
        </section>
        <section>
          <h2>Top-performing content</h2>
          <PostList
            posts={data.topContent}
            empty="No post has views recorded yet. Fetch platform metrics on the Analytics page, or enter them on a campaign."
          />
        </section>
      </div>

      <div className="grid-2">
        <section>
          <h2>Latest AI learnings</h2>
          <InsightList
            insights={data.latestInsights}
            empty="No learnings yet. A campaign needs two posts with metrics before the learning loop has something to compare."
          />
        </section>

        <section>
          <h2>Failed jobs and failed publishes</h2>
          {problems === 0 ? (
            <div className="okbox">Nothing has failed. {counts.failedJobs24h === 0 ? 'No failed jobs in the last 24 hours.' : ''}</div>
          ) : (
            <>
              {counts.failedPublishes > 0 && (
                <div className="errbox">
                  {counts.failedPublishes} approved item(s) failed to publish.{' '}
                  <Link to="/content?status=FAILED">Retry them or export them manually</Link>
                </div>
              )}
              {data.failedJobs.length > 0 && (
                <div className="card list-card">
                  <div className="row-between small">
                    <span className="muted">
                      Latest failed jobs ({counts.failedJobs24h} in the last 24 hours)
                    </span>
                    <Link to="/settings?jobStatus=FAILED">Jobs table</Link>
                  </div>
                  {data.failedJobs.map((job) => {
                    const fix = jobFixLink(job);
                    return (
                      <div key={job.id} className="job-row">
                        <div className="row">
                          <span className="badge status-FAILED">{job.jobName}</span>
                          <span className="muted small grow">{formatRelative(job.createdAt)}</span>
                          <Link className="small" to={fix.to}>
                            {fix.text}
                          </Link>
                        </div>
                        <div className="small clamp-3">{job.error ?? 'No error text was recorded.'}</div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          <h2>Queue status</h2>
          <div className="card">
            <QueueTable queue={data.queue} />
          </div>
        </section>
      </div>
    </>
  );
}
