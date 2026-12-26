// Copyright (c) 2026 Raahil Kulshreshtha

import { Link, useSearchParams } from 'react-router-dom';
import {
  api,
  type AnalyticsOverview,
  type CampaignListItem,
  type CostReport,
  type IngestResult,
  type PersonaListItem,
} from '../api';
import { AnalyticsOverviewView, Stat } from '../components/AnalyticsView';
import { BarList } from '../components/Bars';
import { ProductFilter } from '../components/ProductFilter';
import { Field } from '../components/Field';
import { ErrorBox, Loading, OkBox, useAction, useLoad } from '../components/util';
import { formatCompact, formatNumber, formatUsd, label } from '../lib/format';

const CATEGORY_LABELS: Record<string, string> = {
  llm: 'Text generation (LLM)',
  voice: 'Voice',
  avatar: 'Avatar video',
  render: 'Rendering',
};

function Costs({ costs }: { costs: CostReport }) {
  return (
    <>
      <p className="note" style={{ marginTop: 0 }}>
        Costs are approximate: text generation is priced from token usage, voice and avatar from provider list
        prices, and local rendering, storage and publishing count as zero. They cover every persona and
        campaign, whatever the filter above.
      </p>
      <div className="stat-grid">
        <Stat value={formatUsd(costs.totalUsd)} label="Total spend" />
        <Stat value={formatUsd(costs.costPerPublishedPostUsd)} label="Cost per published post" />
        <Stat value={formatUsd(costs.costPer1kViewsUsd)} label="Cost per 1,000 views" />
        <Stat value={formatNumber(costs.publishedPosts)} label="Published posts" />
        <Stat value={formatCompact(costs.totalViews)} label="Total views" />
      </div>
      {costs.totalUsd === 0 && (
        <div className="infobox">
          No paid usage has been recorded yet. Costs appear after the first generation that uses a paid provider.
        </div>
      )}
      <div className="grid-2">
        <div className="card">
          <div className="card-title">By category</div>
          <BarList
            rows={Object.entries(costs.categories).map(([key, value]) => ({
              key,
              label: CATEGORY_LABELS[key] ?? label(key),
              value,
            }))}
            format={formatUsd}
            tone="purple"
            empty="No cost categories recorded."
          />
        </div>
        <div className="card">
          <div className="card-title">By job type</div>
          <BarList
            rows={[...costs.byJob]
              .sort((a, b) => b.costUsd - a.costUsd)
              .map((job) => ({ key: job.jobName, label: job.jobName, value: job.costUsd }))}
            format={formatUsd}
            tone="purple"
            empty="No job has recorded a cost yet."
          />
        </div>
        <div className="card">
          <div className="card-title">By campaign</div>
          <BarList
            rows={costs.byCampaign.map((campaign) => ({
              key: campaign.id,
              label: <Link to={`/campaigns/${campaign.id}`}>{campaign.name}</Link>,
              value: campaign.costUsd,
            }))}
            format={formatUsd}
            tone="purple"
            empty="No campaign has recorded a cost yet."
          />
        </div>
        <div className="card">
          <div className="card-title">By persona</div>
          <BarList
            rows={costs.byPersona.map((persona) => ({
              key: persona.id,
              label: <Link to={`/personas/${persona.id}`}>{persona.name}</Link>,
              value: persona.costUsd,
            }))}
            format={formatUsd}
            tone="purple"
            empty="No persona has recorded a cost yet."
          />
        </div>
      </div>
    </>
  );
}

/** Analytics (product-plan sections 6.12 and 25): performance, learnings and cost. */
export function AnalyticsPage() {
  const [params, setParams] = useSearchParams();
  const productId = params.get('productId') ?? '';
  const personaId = params.get('personaId') ?? '';
  const campaignId = params.get('campaignId') ?? '';
  const personas = useLoad(() => api.get<PersonaListItem[]>('/personas'));
  const campaigns = useLoad(() => api.get<CampaignListItem[]>('/campaigns'));

  const query = new URLSearchParams();
  if (productId) query.set('productId', productId);
  if (personaId) query.set('personaId', personaId);
  if (campaignId) query.set('campaignId', campaignId);
  const queryString = query.toString();

  const overview = useLoad(
    () => api.get<AnalyticsOverview>(`/analytics/overview${queryString ? `?${queryString}` : ''}`),
    [queryString],
  );
  const costs = useLoad(() => api.get<CostReport>('/analytics/costs'));
  const ingest = useAction();

  const setFilter = (key: 'productId' | 'personaId' | 'campaignId', value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    // A campaign has one persona and one product: changing either drops a campaign that no longer fits.
    if (key !== 'campaignId') {
      const campaign = campaigns.data?.find((c) => c.id === campaignId);
      if (campaign && value && campaign[key] !== value) next.delete('campaignId');
    }
    setParams(next, { replace: true });
  };

  const fetchMetrics = async () => {
    const result = await ingest.run(
      () => api.post<IngestResult>('/analytics/ingest'),
      (value) =>
        `Checked ${value.scanned} live post(s): ${value.fetched} updated, ${value.skipped} skipped (no connected account or no metrics API), ${value.failed} failed.`,
    );
    if (result.ok) {
      overview.refresh();
      costs.refresh();
    }
  };

  const campaignOptions = (campaigns.data ?? []).filter(
    (campaign) =>
      (!personaId || campaign.personaId === personaId) && (!productId || campaign.productId === productId),
  );

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Analytics</h1>
          <p className="page-sub">How published content performs, what the AI learned from it, and what it cost.</p>
        </div>
        <button type="button" disabled={ingest.busy} onClick={fetchMetrics}>
          {ingest.busy ? 'Fetching...' : 'Fetch platform metrics now'}
        </button>
      </div>
      <ErrorBox message={ingest.error} />
      <OkBox message={ingest.ok} />
      <p className="note" style={{ marginTop: 0 }}>
        Metrics are fetched automatically every 6 hours for posts published through a connected account.
        Manual exports have no metrics API: enter their numbers on the campaign page.
      </p>

      <div className="card filters">
        <ProductFilter value={productId} onChange={(value) => setFilter('productId', value)} />
        <Field label="Persona">
          <select value={personaId} onChange={(e) => setFilter('personaId', e.target.value)}>
            <option value="">All personas</option>
            {personas.data?.map((persona) => (
              <option key={persona.id} value={persona.id}>
                {persona.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Campaign">
          <select value={campaignId} onChange={(e) => setFilter('campaignId', e.target.value)}>
            <option value="">All campaigns</option>
            {campaignOptions.map((campaign) => (
              <option key={campaign.id} value={campaign.id}>
                {campaign.name}
              </option>
            ))}
          </select>
        </Field>
        {(productId || personaId || campaignId) && (
          <div className="filters-foot">
            <button type="button" className="link-button" onClick={() => setParams({}, { replace: true })}>
              Clear filters
            </button>
          </div>
        )}
      </div>
      <ErrorBox message={personas.error ?? campaigns.error} />

      <ErrorBox message={overview.error} />
      {overview.loading && !overview.data && <Loading />}
      {overview.data && <AnalyticsOverviewView data={overview.data} />}

      <h2>Costs</h2>
      <ErrorBox message={costs.error} />
      {costs.loading && !costs.data && <Loading />}
      {costs.data && <Costs costs={costs.data} />}
    </>
  );
}
