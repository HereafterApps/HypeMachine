// Copyright (c) 2026 Raahil Kulshreshtha

import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  api,
  type Campaign,
  type CampaignAnalytics,
  type CampaignDetail,
  type ContentItem,
  type Insight,
  type PersonaListItem,
  type ProductListItem,
  type PublicAccount,
} from '../api';
import { InsightList, Stat } from '../components/AnalyticsView';
import {
  BasicsFields,
  GuardrailFields,
  StrategyFields,
  campaignFormProblem,
  campaignPayload,
  campaignToForm,
  guardrailPayload,
  guardrailsToForm,
  type CampaignForm,
  type GuardrailForm,
} from '../components/CampaignFields';
import { CampaignCountdown } from '../components/CampaignCountdown';
import { CampaignGenerate } from '../components/CampaignGenerate';
import { CampaignSchedules } from '../components/CampaignSchedules';
import { CampaignSources } from '../components/CampaignSources';
import { ConfirmButton } from '../components/ConfirmButton';
import { PublishedRow } from '../components/PublishedRow';
import { Tabs } from '../components/Tabs';
import { EmptyState, ErrorBox, Loading, OkBox, StatusBadge, useAction, useLoad } from '../components/util';
import { formatCompact, formatDate, label } from '../lib/format';

const TABS = ['overview', 'settings', 'guardrails', 'schedules', 'sources'] as const;
type TabKey = (typeof TABS)[number];

export function CampaignDashboardPage() {
  const { id } = useParams<{ id: string }>();
  return <CampaignView key={id} id={id ?? ''} />;
}

/** Edit basics and strategy (PATCH /campaigns/:id). */
function SettingsTab({ campaign, onSaved }: { campaign: CampaignDetail; onSaved: () => void }) {
  const [form, setForm] = useState<CampaignForm>(() => campaignToForm(campaign));
  const products = useLoad(() => api.get<ProductListItem[]>('/products'));
  const accounts = useLoad(
    () => api.get<PublicAccount[]>(`/personas/${campaign.personaId}/accounts`),
    [campaign.personaId],
  );
  const personas = useLoad(() => api.get<PersonaListItem[]>('/personas'));
  const save = useAction();
  const patch = (changes: Partial<CampaignForm>) => setForm((current) => ({ ...current, ...changes }));

  useEffect(() => {
    setForm(campaignToForm(campaign));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaign.updatedAt]);

  const submit = async () => {
    const problem = campaignFormProblem(form);
    if (problem) {
      save.setError(problem);
      return;
    }
    const result = await save.run(
      () => api.patch<Campaign>(`/campaigns/${campaign.id}`, campaignPayload(form, campaign)),
      'Campaign saved.',
    );
    if (result.ok) onSaved();
  };

  return (
    <div className="stack" style={{ maxWidth: 860 }}>
      <div className="card stack">
        <div className="card-title">Basics</div>
        <ErrorBox message={products.error ?? accounts.error ?? personas.error} />
        <BasicsFields
          form={form}
          onChange={patch}
          original={campaign}
          products={products.data ?? (campaign.product ? [campaign.product] : [])}
          accounts={accounts.data ?? undefined}
        />
      </div>
      <div className="card stack">
        <div className="card-title">Strategy</div>
        <StrategyFields form={form} onChange={patch} original={campaign} personas={personas.data ?? []} />
      </div>
      <ErrorBox message={save.error} />
      <OkBox message={save.ok} />
      <div className="row">
        <button type="button" disabled={save.busy} onClick={submit}>
          {save.busy ? 'Saving...' : 'Save changes'}
        </button>
        <button type="button" className="secondary" disabled={save.busy} onClick={() => setForm(campaignToForm(campaign))}>
          Discard changes
        </button>
      </div>
    </div>
  );
}

/** Edit guardrails (PATCH /campaigns/:id with `guardrails`). */
function GuardrailsTab({ campaign, onSaved }: { campaign: CampaignDetail; onSaved: () => void }) {
  const [form, setForm] = useState<GuardrailForm>(() => guardrailsToForm(campaign.guardrailConfig));
  const save = useAction();

  const submit = async () => {
    const result = await save.run(
      () => api.patch<Campaign>(`/campaigns/${campaign.id}`, { guardrails: guardrailPayload(form) }),
      'Guardrails saved. They apply to the next draft; existing drafts are re-checked when edited.',
    );
    if (result.ok) onSaved();
  };

  return (
    <div className="card stack" style={{ maxWidth: 860 }}>
      <div className="card-title">Campaign guardrails</div>
      <GuardrailFields form={form} onChange={(changes) => setForm((current) => ({ ...current, ...changes }))} />
      <ErrorBox message={save.error} />
      <OkBox message={save.ok} />
      <div className="row">
        <button type="button" disabled={save.busy} onClick={submit}>
          {save.busy ? 'Saving...' : 'Save guardrails'}
        </button>
        <button
          type="button"
          className="secondary"
          disabled={save.busy}
          onClick={() => setForm(guardrailsToForm(campaign.guardrailConfig))}
        >
          Discard changes
        </button>
      </div>
    </div>
  );
}

function Learnings({
  campaignId,
  insights,
  onChanged,
}: {
  campaignId: string;
  insights: Insight[];
  onChanged: () => void;
}) {
  const action = useAction();
  const run = async () => {
    const result = await action.run(
      () => api.post<{ insight: Insight | null; reason?: string }>(`/analytics/insights/${campaignId}`),
      (value) => (value.insight ? 'New learning insight generated and saved to persona memory.' : (value.reason ?? 'No new insight.')),
    );
    if (result.ok) onChanged();
  };
  return (
    <>
      <div className="row-between">
        <h2>Latest learnings</h2>
        <button type="button" className="secondary" disabled={action.busy} onClick={run}>
          {action.busy ? 'Running...' : 'Run the learning loop'}
        </button>
      </div>
      <ErrorBox message={action.error} />
      {action.ok && <div className="infobox">{action.ok}</div>}
      <InsightList
        insights={insights.slice(0, 3)}
        empty="No learnings yet. Publish at least two items, record their metrics, then run the learning loop."
      />
      {insights.length > 3 && (
        <p className="small">
          <Link to={`/analytics?campaignId=${encodeURIComponent(campaignId)}`}>See all {insights.length} learnings in Analytics</Link>
        </p>
      )}
    </>
  );
}

/** Build-spec section 5 Screen 4: campaign dashboard, extended into the campaign's control page. */
function CampaignView({ id }: { id: string }) {
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const tab: TabKey = (TABS as readonly string[]).includes(requested ?? '') ? (requested as TabKey) : 'overview';

  const campaignLoad = useLoad(() => api.get<CampaignDetail>(`/campaigns/${id}`), [id]);
  const analyticsLoad = useLoad(() => api.get<CampaignAnalytics>(`/campaigns/${id}/analytics`), [id]);
  const contentLoad = useLoad(
    () => api.get<ContentItem[]>(`/content?campaignId=${encodeURIComponent(id)}&take=200`),
    [id],
  );
  const status = useAction();
  const campaign = campaignLoad.data;

  const reloadActivity = () => {
    contentLoad.refresh();
    analyticsLoad.refresh();
  };

  const setStatus = async (next: 'ACTIVE' | 'PAUSED', message: string) => {
    const result = await status.run(() => api.patch<Campaign>(`/campaigns/${id}`, { status: next }), message);
    if (result.ok) campaignLoad.refresh();
  };
  const archive = async () => {
    const result = await status.run(() => api.del<Campaign>(`/campaigns/${id}`), 'Campaign archived.');
    if (result.ok) campaignLoad.refresh();
  };

  if (!campaign) {
    return (
      <>
        <div className="page-head">
          <h1>Campaign</h1>
          <Link to="/campaigns">Back to campaigns</Link>
        </div>
        {campaignLoad.loading && <Loading />}
        <ErrorBox
          message={campaignLoad.error === 'Not found' ? 'This campaign does not exist. It may have been deleted.' : campaignLoad.error}
        />
      </>
    );
  }

  const analytics = analyticsLoad.data;
  // Newest first (the API returns them unordered).
  const publishedPosts = [...(analytics?.posts ?? [])].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  const content = contentLoad.data ?? [];
  const count = (...statuses: string[]) => content.filter((item) => statuses.includes(item.status)).length;
  const pending = count('PENDING_APPROVAL');
  const needsEdit = count('NEEDS_EDIT');
  const queueLink = (statusFilter?: string) =>
    `/content?campaignId=${encodeURIComponent(id)}${statusFilter ? `&status=${statusFilter}` : ''}`;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumbs">
            <Link to="/campaigns">Campaigns</Link> /{' '}
            {campaign.product && (
              <>
                <Link to={`/products/${campaign.product.id}`}>{campaign.product.name}</Link> /{' '}
              </>
            )}
            <Link to={`/personas/${campaign.personaId}`}>{campaign.persona.name}</Link>
          </div>
          <h1>{campaign.name}</h1>
          <div className="row small" style={{ marginTop: 6 }}>
            <StatusBadge status={campaign.status} />
            <span className="badge">{label(campaign.campaignType)}</span>
            <span className="muted">Optimize for {label(campaign.optimizationTarget).toLowerCase()}</span>
            {campaign.subject && <span className="muted">Subject: {campaign.subject}</span>}
            {(campaign.startDate || campaign.endDate) && (
              <span className="muted">
                {campaign.startDate ? formatDate(campaign.startDate) : 'No start'} to{' '}
                {campaign.endDate ? formatDate(campaign.endDate) : 'open end'}
              </span>
            )}
          </div>
        </div>
        <div className="row head-actions">
          {campaign.status === 'ACTIVE' && (
            <button type="button" className="secondary" disabled={status.busy} onClick={() => setStatus('PAUSED', 'Campaign paused.')}>
              Pause
            </button>
          )}
          {campaign.status === 'PAUSED' && (
            <button type="button" disabled={status.busy} onClick={() => setStatus('ACTIVE', 'Campaign resumed.')}>
              Resume
            </button>
          )}
          {campaign.status === 'ARCHIVED' ? (
            <button type="button" disabled={status.busy} onClick={() => setStatus('ACTIVE', 'Campaign restored.')}>
              Restore
            </button>
          ) : (
            <ConfirmButton
              label="Archive"
              confirmLabel="Yes, archive"
              message="Archive this campaign? It stops generating; published posts stay live."
              disabled={status.busy}
              onConfirm={archive}
            />
          )}
        </div>
      </div>

      {campaign.status === 'PAUSED' && (
        <div className="warnbox">This campaign is paused: schedules do not run and nothing can be generated until it is resumed.</div>
      )}
      {campaign.status === 'ARCHIVED' && <div className="warnbox">This campaign is archived. Restore it to use it again.</div>}
      {campaign.product && campaign.product.status !== 'ACTIVE' && (
        <div className="warnbox">
          The product <Link to={`/products/${campaign.product.id}`}>{campaign.product.name}</Link> is{' '}
          {label(campaign.product.status).toLowerCase()}, so this campaign cannot generate.
        </div>
      )}
      {campaign.persona.status !== 'ACTIVE' && (
        <div className="warnbox">
          The persona <Link to={`/personas/${campaign.personaId}`}>{campaign.persona.name}</Link> is{' '}
          {label(campaign.persona.status).toLowerCase()}, so this campaign cannot generate.
        </div>
      )}
      <ErrorBox message={campaignLoad.error ?? status.error} />
      <OkBox message={status.ok} />

      <Tabs
        tabs={[
          { key: 'overview', label: 'Overview' },
          { key: 'settings', label: 'Basics and strategy' },
          { key: 'guardrails', label: 'Guardrails' },
          { key: 'schedules', label: 'Schedules', count: campaign.schedules.length },
          { key: 'sources', label: 'Sources', count: campaign.sources.length },
        ]}
        active={tab}
        onChange={(key) => setParams(key === 'overview' ? {} : { tab: key }, { replace: true })}
      />

      {tab === 'overview' && (
        <>
          <ErrorBox message={analyticsLoad.error ? `Stats could not be loaded: ${analyticsLoad.error}` : null} />
          <ErrorBox message={contentLoad.error ? `Content counts could not be loaded: ${contentLoad.error}` : null} />
          <div className="stat-grid">
            <Stat value={analytics ? analytics.posts.length : '-'} label="Published posts" to={queueLink('PUBLISHED')} />
            <Stat value={pending} label="Pending approval" to={queueLink('PENDING_APPROVAL')} tone={pending > 0 ? 'amber' : undefined} />
            <Stat value={needsEdit} label="Needs edit" to={queueLink('NEEDS_EDIT')} tone={needsEdit > 0 ? 'orange' : undefined} />
            <Stat value={count('SCHEDULED')} label="Scheduled" to={queueLink('SCHEDULED')} />
            <Stat value={count('FAILED')} label="Failed publishes" to={queueLink('FAILED')} tone={count('FAILED') > 0 ? 'red' : undefined} />
            <Stat value={analytics ? formatCompact(analytics.totals.views) : '-'} label="Total views" />
            <Stat value={analytics ? formatCompact(analytics.totals.likes) : '-'} label="Likes" />
            <Stat value={analytics ? formatCompact(analytics.totals.comments) : '-'} label="Comments" />
            <Stat value={analytics ? formatCompact(analytics.totals.shares) : '-'} label="Shares" />
            <Stat value={analytics ? analytics.insights.length : '-'} label="Learnings" />
          </div>

          <CampaignGenerate campaign={campaign} onGenerated={reloadActivity} />
          {pending + needsEdit > 0 && (
            <p className="small">
              <Link to="/approvals">{pending + needsEdit} item(s) from this campaign are waiting in the approval queue</Link>
            </p>
          )}

          <Learnings campaignId={campaign.id} insights={analytics?.insights ?? []} onChanged={analyticsLoad.refresh} />

          <h2>Published</h2>
          {analyticsLoad.loading && !analytics && <Loading />}
          {analytics && analytics.posts.length === 0 && (
            <EmptyState title="Nothing published yet">
              Generate a draft above, then approve it in the <Link to="/approvals">approval queue</Link>. Published
              posts show up here with their metrics.
            </EmptyState>
          )}
          {publishedPosts.map((post) => (
            <PublishedRow key={post.id} post={post} onSaved={analyticsLoad.refresh} />
          ))}
        </>
      )}

      {tab === 'settings' && <SettingsTab campaign={campaign} onSaved={campaignLoad.refresh} />}
      {tab === 'guardrails' && <GuardrailsTab campaign={campaign} onSaved={campaignLoad.refresh} />}
      {tab === 'schedules' && (
        <>
          <CampaignSchedules campaign={campaign} onChanged={campaignLoad.refresh} />
          {campaign.campaignType !== 'DEBUNK' && <CampaignCountdown campaign={campaign} onPlanned={reloadActivity} />}
        </>
      )}
      {tab === 'sources' && <CampaignSources campaign={campaign} onChanged={campaignLoad.refresh} />}
    </>
  );
}
