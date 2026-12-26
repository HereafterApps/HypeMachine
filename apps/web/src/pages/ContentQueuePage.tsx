// Copyright (c) 2026 Raahil Kulshreshtha

import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type CampaignListItem, type ContentItem, type PersonaListItem } from '../api';
import { ProductFilter } from '../components/ProductFilter';
import { ContentCard } from '../components/ContentCard';
import type { ActionOutcome } from '../components/ContentActions';
import { Check, EnumSelect, Field } from '../components/Field';
import { isVideoPending } from '../components/VideoPanel';
import { EmptyState, ErrorBox, Flash, Loading, useLoad, usePolling, type FlashMessage } from '../components/util';
import { CONTENT_STATUSES, CONTENT_TYPES, PLATFORMS, RISK_LEVELS } from '../lib/enums';
import { fromDateInput, platformLabel } from '../lib/format';

const TAKE_OPTIONS = ['50', '100', '200'];
const FILTER_KEYS = [
  'productId',
  'personaId',
  'campaignId',
  'platform',
  'contentType',
  'status',
  'riskLevel',
  'scheduledFrom',
  'scheduledTo',
] as const;

/** A URL value is only used when it is one the API accepts; anything else is ignored. */
function pick(value: string | null, allowed: readonly string[]): string {
  return value && allowed.includes(value) ? value : '';
}

/**
 * Content queue (product-plan section 6.8): every generated item.
 * Filters live in the query string so links such as /content?status=FAILED work.
 */
export function ContentQueuePage() {
  const [params, setParams] = useSearchParams();
  const [flash, setFlash] = useState<FlashMessage | null>(null);
  const personas = useLoad(() => api.get<PersonaListItem[]>('/personas'));
  const campaigns = useLoad(() => api.get<CampaignListItem[]>('/campaigns'));

  const filters = {
    productId: params.get('productId') ?? '',
    personaId: params.get('personaId') ?? '',
    campaignId: params.get('campaignId') ?? '',
    platform: pick(params.get('platform'), PLATFORMS),
    contentType: pick(params.get('contentType'), CONTENT_TYPES),
    status: pick(params.get('status'), CONTENT_STATUSES),
    riskLevel: pick(params.get('riskLevel'), RISK_LEVELS),
    scheduledFrom: /^\d{4}-\d{2}-\d{2}$/.test(params.get('scheduledFrom') ?? '') ? (params.get('scheduledFrom') ?? '') : '',
    scheduledTo: /^\d{4}-\d{2}-\d{2}$/.test(params.get('scheduledTo') ?? '') ? (params.get('scheduledTo') ?? '') : '',
  };
  const take = pick(params.get('take'), TAKE_OPTIONS) || '100';
  const showArchived = params.get('archived') === '1';

  // The API takes instants; the date inputs are whole local days.
  const query = useMemo(() => {
    const search = new URLSearchParams();
    for (const key of ['productId', 'personaId', 'campaignId', 'platform', 'contentType', 'status', 'riskLevel'] as const) {
      if (filters[key]) search.set(key, filters[key]);
    }
    const from = filters.scheduledFrom ? fromDateInput(filters.scheduledFrom) : null;
    const to = filters.scheduledTo ? fromDateInput(filters.scheduledTo, true) : null;
    if (from) search.set('scheduledFrom', from);
    if (to) search.set('scheduledTo', to);
    search.set('take', take);
    return search.toString();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.toString()]);

  const { data: items, error, loading, reload, refresh } = useLoad(
    () => api.get<ContentItem[]>(`/content?${query}`),
    [query],
  );
  usePolling(Boolean(items?.some(isVideoPending)), refresh, 5000);

  const setFilter = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    // Changing the product drops a campaign that belongs to another one.
    const campaign = campaigns.data?.find((c) => c.id === filters.campaignId);
    if (key === 'productId' && value && campaign && campaign.productId !== value) next.delete('campaignId');
    setParams(next, { replace: true });
  };
  const activeFilters = FILTER_KEYS.filter((key) => filters[key] !== '').length;
  const clearFilters = () => setParams(new URLSearchParams(), { replace: true });

  // Regenerating archives the old draft, so archived items pile up; they stay
  // hidden unless asked for (or when the status filter names them).
  const hideArchived = !showArchived && filters.status === '';
  const visible = items?.filter((item) => !hideArchived || item.status !== 'ARCHIVED') ?? [];
  const hiddenCount = (items?.length ?? 0) - visible.length;

  const onDone = (outcome: ActionOutcome) => {
    setFlash(outcome);
    refresh();
  };

  // Campaign choices follow the product and persona filters.
  const campaignOptions = (campaigns.data ?? []).filter(
    (campaign) =>
      (!filters.personaId || campaign.personaId === filters.personaId) &&
      (!filters.productId || campaign.productId === filters.productId),
  );

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Content Queue</h1>
          <p className="page-sub">Every generated item, whatever its status. Filter, review, schedule or retry.</p>
        </div>
        <button type="button" className="secondary" onClick={reload} disabled={loading}>
          Refresh
        </button>
      </div>

      <div className="card filters">
        <ProductFilter value={filters.productId} onChange={(value) => setFilter('productId', value)} />
        <Field label="Persona">
          <select value={filters.personaId} onChange={(e) => setFilter('personaId', e.target.value)}>
            <option value="">All personas</option>
            {personas.data?.map((persona) => (
              <option key={persona.id} value={persona.id}>
                {persona.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Campaign">
          <select value={filters.campaignId} onChange={(e) => setFilter('campaignId', e.target.value)}>
            <option value="">All campaigns</option>
            {campaignOptions.map((campaign) => (
              <option key={campaign.id} value={campaign.id}>
                {campaign.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Platform">
          <EnumSelect
            value={filters.platform}
            options={PLATFORMS}
            emptyLabel="All platforms"
            format={platformLabel}
            onChange={(value) => setFilter('platform', value)}
          />
        </Field>
        <Field label="Content type">
          <EnumSelect
            value={filters.contentType}
            options={CONTENT_TYPES}
            emptyLabel="All types"
            onChange={(value) => setFilter('contentType', value)}
          />
        </Field>
        <Field label="Status">
          <EnumSelect
            value={filters.status}
            options={CONTENT_STATUSES}
            emptyLabel="All statuses"
            onChange={(value) => setFilter('status', value)}
          />
        </Field>
        <Field label="Risk level">
          <EnumSelect
            value={filters.riskLevel}
            options={RISK_LEVELS}
            emptyLabel="Any risk"
            onChange={(value) => setFilter('riskLevel', value)}
          />
        </Field>
        <Field label="Scheduled from">
          <input type="date" value={filters.scheduledFrom} onChange={(e) => setFilter('scheduledFrom', e.target.value)} />
        </Field>
        <Field label="Scheduled to">
          <input type="date" value={filters.scheduledTo} onChange={(e) => setFilter('scheduledTo', e.target.value)} />
        </Field>
        <Field label="Show newest">
          <select value={take} onChange={(e) => setFilter('take', e.target.value === '100' ? '' : e.target.value)}>
            {TAKE_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {option} items
              </option>
            ))}
          </select>
        </Field>
        <div className="filters-foot">
          <Check checked={showArchived} onChange={(checked) => setFilter('archived', checked ? '1' : '')}>
            Include archived items
          </Check>
          {activeFilters > 0 && (
            <button type="button" className="link-button" onClick={clearFilters}>
              Clear {activeFilters} filter(s)
            </button>
          )}
        </div>
      </div>

      <ErrorBox message={personas.error ?? campaigns.error}>
        {(personas.error ?? campaigns.error) && <span> (the persona and campaign filters may be incomplete)</span>}
      </ErrorBox>
      <ErrorBox message={error} />

      {items && (
        <p className="muted small">
          Showing {visible.length} item(s), newest first
          {items.length >= Number(take) ? ` (limited to the newest ${take}; narrow the filters to see older ones)` : ''}
          {hiddenCount > 0 ? `. ${hiddenCount} archived item(s) hidden.` : '.'}
        </p>
      )}
      {loading && !items && <Loading />}

      {items && visible.length === 0 && hiddenCount > 0 && (
        <EmptyState title="Only archived items match">
          <button type="button" className="link-button" onClick={() => setFilter('archived', '1')}>
            Include archived items
          </button>{' '}
          to see them.
        </EmptyState>
      )}
      {items && visible.length === 0 && hiddenCount === 0 && (
        <EmptyState title={activeFilters > 0 ? 'No items match these filters' : 'Nothing has been generated yet'}>
          {activeFilters > 0 ? (
            <>
              Loosen or{' '}
              <button type="button" className="link-button" onClick={clearFilters}>
                clear the filters
              </button>{' '}
              to see more.
            </>
          ) : (
            <>
              Open a <Link to="/campaigns">campaign</Link> and use Generate Now, or add a schedule so drafts
              arrive on their own.
            </>
          )}
        </EmptyState>
      )}

      {visible.map((item) => (
        <ContentCard key={item.id} item={item} onDone={onDone} onChanged={refresh} />
      ))}

      <Flash flash={flash} onClose={() => setFlash(null)} />
    </>
  );
}
