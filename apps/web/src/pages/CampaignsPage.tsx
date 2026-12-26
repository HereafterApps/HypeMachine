// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type CampaignListItem } from '../api';
import { CampaignCard } from '../components/CampaignCard';
import { Check } from '../components/Field';
import { EmptyState, ErrorBox, Loading, useLoad } from '../components/util';

/** Campaign list (product-plan section 6.6), grouped by product. */
export function CampaignsPage() {
  const { data: campaigns, error, loading } = useLoad(() => api.get<CampaignListItem[]>('/campaigns'));
  const [showArchived, setShowArchived] = useState(false);

  const archivedCount = campaigns?.filter((campaign) => campaign.status === 'ARCHIVED').length ?? 0;
  const visible = campaigns?.filter((campaign) => showArchived || campaign.status !== 'ARCHIVED') ?? [];

  // Products in name order; campaigns without one come last.
  const groups = new Map<string, { name: string; campaigns: CampaignListItem[] }>();
  for (const campaign of visible) {
    const group = groups.get(campaign.productId ?? '') ?? { name: campaign.product?.name ?? 'No product', campaigns: [] };
    group.campaigns.push(campaign);
    groups.set(campaign.productId ?? '', group);
  }
  const ordered = [...groups.entries()].sort(
    (a, b) => Number(a[0] === '') - Number(b[0] === '') || a[1].name.localeCompare(b[1].name),
  );

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Campaigns</h1>
          <p className="page-sub">A campaign is one push for one product, posted by one persona.</p>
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

      {ordered.map(([productId, group]) => (
        <section key={productId}>
          <h2>
            {productId ? <Link to={`/products/${productId}`}>{group.name}</Link> : group.name}{' '}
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
