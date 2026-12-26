// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type ContentItem } from '../api';
import { ProductFilter } from '../components/ProductFilter';
import { ContentCard } from '../components/ContentCard';
import type { ActionOutcome } from '../components/ContentActions';
import { isVideoPending } from '../components/VideoPanel';
import { EmptyState, ErrorBox, Flash, Loading, useLoad, usePolling, type FlashMessage } from '../components/util';

/** Build-spec section 5 Screen 3: the core screen. Nothing publishes until Approved. */
export function ApprovalsPage() {
  const [params, setParams] = useSearchParams();
  const productId = params.get('productId') ?? '';
  const { data: items, error, loading, reload, refresh } = useLoad(
    () => api.get<ContentItem[]>(`/approvals${productId ? `?productId=${encodeURIComponent(productId)}` : ''}`),
    [productId],
  );
  const [flash, setFlash] = useState<FlashMessage | null>(null);

  // Keep render progress moving without the operator pressing Refresh.
  usePolling(Boolean(items?.some(isVideoPending)), refresh, 5000);

  const onDone = (outcome: ActionOutcome) => {
    setFlash(outcome);
    refresh();
  };

  const ready = items?.filter((item) => item.status === 'PENDING_APPROVAL').length ?? 0;
  const needsEdit = items?.filter((item) => item.status === 'NEEDS_EDIT').length ?? 0;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Approvals {items ? `(${items.length})` : ''}</h1>
          <p className="page-sub">
            Nothing here publishes until you approve it. Guardrail blockers must be edited away first.
          </p>
        </div>
        <button type="button" className="secondary" onClick={reload} disabled={loading}>
          Refresh
        </button>
      </div>

      <div className="card filters">
        <ProductFilter
          value={productId}
          onChange={(value) => setParams(value ? { productId: value } : {}, { replace: true })}
        />
      </div>

      {items && items.length > 0 && (
        <div className="row summary-row">
          <span className="badge status-PENDING_APPROVAL">{ready} ready for review</span>
          <span className="badge status-NEEDS_EDIT">{needsEdit} need an edit</span>
          <span className="muted small">Oldest first.</span>
        </div>
      )}

      <ErrorBox message={error} />
      {loading && !items && <Loading />}
      {items?.length === 0 && (
        <EmptyState title={productId ? 'Nothing is waiting for this product' : 'The approval queue is clear'}>
          New drafts appear here as soon as they are generated. To get one now, open a{' '}
          <Link to="/campaigns">campaign</Link> and use Generate Now, or check the{' '}
          <Link to="/calendar">calendar</Link> for the next scheduled generation.
        </EmptyState>
      )}
      {items?.map((item) => <ContentCard key={item.id} item={item} onDone={onDone} onChanged={refresh} />)}

      <Flash flash={flash} onClose={() => setFlash(null)} />
    </>
  );
}
