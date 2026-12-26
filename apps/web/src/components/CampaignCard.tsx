// Copyright (c) 2026 Raahil Kulshreshtha

import { Link } from 'react-router-dom';
import type { CampaignListItem } from '../api';
import { formatDateTime, formatRelative, label } from '../lib/format';
import { PlatformBadge, StatusBadge } from './util';

/** Earliest upcoming run among a campaign's active schedules. */
function nextGeneration(campaign: CampaignListItem): string | null {
  const times = campaign.schedules
    .filter((schedule) => schedule.isActive && schedule.nextRunAt)
    .map((schedule) => schedule.nextRunAt as string)
    .sort();
  return times[0] ?? null;
}

export function CampaignCard({ campaign }: { campaign: CampaignListItem }) {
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
      <div className="small muted">{campaign.persona.name}</div>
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
