// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { ContentItem } from '../api';
import { formatDateTime, formatRelative, label, riskLevelOf } from '../lib/format';
import { ContentActions, type ActionOutcome } from './ContentActions';
import { GuardrailBadge, GuardrailPanel } from './GuardrailPanel';
import { VideoPanel } from './VideoPanel';
import { PlatformBadge, RiskBadge, StatusBadge } from './util';

const PREVIEW_LIMIT = 420;

/** One generated item with its preview, checks and every action valid for its status. */
export function ContentCard({
  item,
  onDone,
  onChanged,
}: {
  item: ContentItem;
  /** An action finished (successfully or not): reload and tell the operator. */
  onDone: (outcome: ActionOutcome) => void;
  /** Something changed without a message (for example a render was queued). */
  onChanged: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const body = item.bodyText ?? item.script ?? item.caption ?? '';
  const long = body.length > PREVIEW_LIMIT;
  const shown = long && !expanded ? `${body.slice(0, PREVIEW_LIMIT).trimEnd()}...` : body;

  return (
    <div className={`card content-card status-edge-${item.status}`}>
      <div className="row">
        <PlatformBadge platform={item.platform} />
        <span className="badge">{label(item.contentType)}</span>
        {item.format && <span className="badge">{label(item.format)}</span>}
        <StatusBadge status={item.status} />
        <RiskBadge level={riskLevelOf(item)} />
        <GuardrailBadge result={item.guardrailResult} />
        <span className="muted small grow">
          {item.campaign?.product && <strong>{item.campaign.product.name}: </strong>}
          {item.persona?.name ?? 'Unknown persona'} / {item.campaign?.name ?? 'Unknown campaign'}
        </span>
        <Link className="small" to={`/approvals/${item.id}`}>
          Open detail
        </Link>
      </div>

      {item.title && <div className="card-title content-title">{item.title}</div>}
      {item.hook && (
        <div className="small">
          <span className="muted">Hook:</span> "{item.hook}"
        </div>
      )}
      {shown && <pre className="body-preview">{shown}</pre>}
      {long && (
        <button type="button" className="link-button small" onClick={() => setExpanded((v) => !v)}>
          {expanded ? 'Show less' : 'Show all'}
        </button>
      )}
      {item.script && item.caption && item.bodyText == null && (
        <div className="small">
          <span className="muted">Caption:</span> {item.caption}
        </div>
      )}
      {item.hashtags.length > 0 && <div className="small muted">{item.hashtags.join(' ')}</div>}
      {item.cta && (
        <div className="small">
          <span className="muted">CTA:</span> {item.cta}
        </div>
      )}

      <div className="row small muted meta-row">
        <span>Created {formatRelative(item.createdAt)}</span>
        {item.scheduledFor && <span>Publish time: {formatDateTime(item.scheduledFor)}</span>}
        {item.sourceCitations.length > 0 && <span>{item.sourceCitations.length} source citation(s)</span>}
      </div>

      <VideoPanel item={item} onChanged={onChanged} compact />
      <GuardrailPanel result={item.guardrailResult} collapsible />
      <ContentActions item={item} onDone={onDone} />
    </div>
  );
}
