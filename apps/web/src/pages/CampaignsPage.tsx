// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type CampaignListItem } from '../api';
import { Check } from '../components/Field';
import { EmptyState, ErrorBox, Loading, PlatformBadge, StatusBadge, useLoad } from '../components/util';
import { formatDateTime, formatRelative, label } from '../lib/format';

/** Earliest upcoming run among a campaign's active schedules. */
function nextGeneration(campaign: CampaignListItem): string | null {
  const times = campaign.schedules
    .filter((schedule) => schedule.isActive && schedule.nextRunAt)
    .map((schedule) => schedule.nextRunAt as string)
    .sort();
  return times[0] ?? null;
}

function CampaignCard({ campaign }: { campaign: CampaignListItem }) {
  const platforms = [...new Set(campaign.schedules.map((schedule) => schedule.platform))];
  const next = nextGeneration(campaign);
  const pending = campaign.generatedContent.length;
  const isDebunk = campaign.campaignType === 'DEBUNK';

  return (
    <Link to={`/campaigns/${campaign.id}`} className={`card card-link${campaign.status === 'ARCHIVED' ? ' dimmed' : ''}`}>
      <div className="row">
        <span className="card-title" style={{ margin: 0 }}>
          {campaign.name}
        </span>
        <StatusBadge status={campaign.status} />
        <span className="badge">{label(campaign.campaignType)}</span>
      </div>
      <p className="small clamp-3">{campaign.objective || <span className="muted">No objective set.</span>}</p>
      <div className="row small">
        {platforms.length > 0 ? (
          platforms.map((platform) => <PlatformBadge key={platform} platform={platform} />)
        ) : (
          <span className="muted">{isDebunk ? 'No schedules: every item is human-picked' : 'No schedules yet'}</span>
        )}
      </div>
      <dl className="kv compact" style={{ marginTop: 10 }}>
        <div className="kv-row">
          <dt>Next generation</dt>
          <dd>
            {campaign.status !== 'ACTIVE'
              ? `None while ${label(campaign.status).toLowerCase()}`
              : next
                ? `${formatDateTime(next)} (${formatRelative(next)})`
                : 'Not scheduled'}
          </dd>
        </div>
        <div className="kv-row">
          <dt>Pending approvals</dt>
          <dd>{pending > 0 ? <span className="badge status-PENDING_APPROVAL">{pending} waiting</span> : 'None'}</dd>
        </div>
        <div className="kv-row">
          <dt>Items generated</dt>
          <dd>{campaign._count.generatedContent}</dd>
        </div>
      </dl>
    </Link>
  );
}

/** Campaign list (product-plan section 6.6), grouped by persona. */
export function CampaignsPage() {
  const { data: campaigns, error, loading } = useLoad(() => api.get<CampaignListItem[]>('/campaigns'));
  const [showArchived, setShowArchived] = useState(false);

  const archivedCount = campaigns?.filter((campaign) => campaign.status === 'ARCHIVED').length ?? 0;
  const visible = campaigns?.filter((campaign) => showArchived || campaign.status !== 'ARCHIVED') ?? [];

  // Group by persona, personas in name order.
  const groups = new Map<string, { name: string; campaigns: CampaignListItem[] }>();
  for (const campaign of visible) {
    const group = groups.get(campaign.personaId) ?? { name: campaign.persona.name, campaigns: [] };
    group.campaigns.push(campaign);
    groups.set(campaign.personaId, group);
  }
  const ordered = [...groups.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Campaigns</h1>
          <p className="page-sub">A campaign is a disposable mission attached to one durable persona.</p>
        </div>
        <Link className="button" to="/campaigns/new">
          New campaign
        </Link>
      </div>
      <ErrorBox message={error} />
      {loading && !campaigns && <Loading />}
      {archivedCount > 0 && (
        <Check checked={showArchived} onChange={setShowArchived}>
          Show {archivedCount} archived campaign(s)
        </Check>
      )}

      {ordered.map(([personaId, group]) => (
        <section key={personaId}>
          <h2>
            <Link to={`/personas/${personaId}`}>{group.name}</Link>{' '}
            <span className="muted">({group.campaigns.length})</span>
          </h2>
          <div className="grid">
            {group.campaigns.map((campaign) => (
              <CampaignCard key={campaign.id} campaign={campaign} />
            ))}
          </div>
        </section>
      ))}

      {campaigns && visible.length === 0 && (
        <EmptyState title={archivedCount > 0 ? 'All campaigns are archived' : 'No campaigns yet'}>
          {archivedCount > 0 ? (
            'Show the archived ones above to restore one, or create a new campaign.'
          ) : (
            <>
              <Link to="/campaigns/new">Create a campaign</Link> to tell a persona what to talk about. You need a{' '}
              <Link to="/personas">persona</Link> first.
            </>
          )}
        </EmptyState>
      )}
    </>
  );
}
