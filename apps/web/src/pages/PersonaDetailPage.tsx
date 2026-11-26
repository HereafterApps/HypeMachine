// Copyright (c) 2026 Raahil Kulshreshtha

import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { api, type AnalyticsOverview, type ContentItem, type Persona, type PersonaDetail } from '../api';
import { AccountsPanel } from '../components/AccountsPanel';
import { AnalyticsOverviewView } from '../components/AnalyticsView';
import { ConfirmButton } from '../components/ConfirmButton';
import { ContentCard } from '../components/ContentCard';
import type { ActionOutcome } from '../components/ContentActions';
import { MemoryPanel } from '../components/MemoryPanel';
import { PersonaAssetsPanel } from '../components/PersonaAssetsPanel';
import { PersonaAvatar, faceUrlOf } from '../components/PersonaAvatar';
import {
  AvatarIdField,
  CameraStyleField,
  IdentityFields,
  MemoryEnabledField,
  PersonalityFields,
  VoiceIdField,
  personaFormProblem,
  personaPayload,
  personaToForm,
  type PersonaForm,
} from '../components/PersonaFields';
import { Tabs } from '../components/Tabs';
import {
  EmptyState,
  ErrorBox,
  Flash,
  KeyValues,
  Loading,
  OkBox,
  StatusBadge,
  useAction,
  useLoad,
  type FlashMessage,
} from '../components/util';
import { formatDate, label } from '../lib/format';

const TABS = ['overview', 'memory', 'assets', 'accounts', 'campaigns', 'content', 'analytics'] as const;
type TabKey = (typeof TABS)[number];

export function PersonaDetailPage() {
  const { id } = useParams<{ id: string }>();
  return <PersonaDetailView key={id} id={id ?? ''} />;
}

/** Overview tab: edit every stored field. */
function OverviewTab({ persona, onSaved }: { persona: PersonaDetail; onSaved: () => void }) {
  const [form, setForm] = useState<PersonaForm>(() => personaToForm(persona));
  const save = useAction();
  const patch = (changes: Partial<PersonaForm>) => setForm((current) => ({ ...current, ...changes }));

  // Pick up server-side changes (for example after a status change reloads the persona).
  useEffect(() => {
    setForm(personaToForm(persona));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [persona.updatedAt]);

  const submit = async () => {
    const problem = personaFormProblem(form);
    if (problem) {
      save.setError(problem);
      return;
    }
    const result = await save.run(
      () => api.patch<Persona>(`/personas/${persona.id}`, personaPayload(form)),
      'Persona saved.',
    );
    if (result.ok) onSaved();
  };

  return (
    <div className="split">
      <div className="split-main">
        <div className="card stack">
          <div className="card-title">Identity</div>
          <IdentityFields form={form} onChange={patch} />
        </div>
        <div className="card stack">
          <div className="card-title">Personality</div>
          <PersonalityFields form={form} onChange={patch} />
        </div>
        <div className="card stack">
          <div className="card-title">Video and voice defaults</div>
          <CameraStyleField form={form} onChange={patch} />
          <AvatarIdField form={form} onChange={patch} />
          <VoiceIdField form={form} onChange={patch} />
        </div>
        <div className="card stack">
          <div className="card-title">Memory</div>
          <MemoryEnabledField form={form} onChange={patch} />
        </div>
        <ErrorBox message={save.error} />
        <OkBox message={save.ok} />
        <div className="row">
          <button type="button" disabled={save.busy} onClick={submit}>
            {save.busy ? 'Saving...' : 'Save changes'}
          </button>
          <button type="button" className="secondary" disabled={save.busy} onClick={() => setForm(personaToForm(persona))}>
            Discard changes
          </button>
        </div>
      </div>
      <aside className="split-side">
        <div className="card">
          <div className="card-title">At a glance</div>
          <KeyValues
            rows={[
              { label: 'Status', value: <StatusBadge status={persona.status} /> },
              { label: 'Type', value: label(persona.personaType) },
              { label: 'Slug', value: <span className="mono">{persona.slug}</span> },
              { label: 'Created', value: formatDate(persona.createdAt) },
              {
                label: 'Campaigns',
                value: `${persona.campaigns.filter((c) => c.status === 'ACTIVE').length} active of ${persona.campaigns.length}`,
              },
              { label: 'Accounts', value: String(persona.platformAccounts.length) },
              { label: 'Assets', value: String(persona.assets.length) },
            ]}
          />
        </div>
      </aside>
    </div>
  );
}

function CampaignsTab({ persona }: { persona: PersonaDetail }) {
  return (
    <>
      <div className="row-between" style={{ marginBottom: 12 }}>
        <span className="muted small">Campaigns are disposable missions attached to this persona.</span>
        <Link className="button" to={`/campaigns/new?personaId=${encodeURIComponent(persona.id)}`}>
          New campaign for {persona.name}
        </Link>
      </div>
      {persona.campaigns.length === 0 ? (
        <EmptyState title="No campaigns yet">
          Create a campaign to give {persona.name} something to talk about: a product, a topic, or a claim to
          check.
        </EmptyState>
      ) : (
        <div className="grid">
          {persona.campaigns.map((campaign) => (
            <Link key={campaign.id} to={`/campaigns/${campaign.id}`} className="card card-link">
              <div className="row">
                <span className="card-title" style={{ margin: 0 }}>
                  {campaign.name}
                </span>
                <StatusBadge status={campaign.status} />
              </div>
              <div className="muted small">{label(campaign.campaignType)}</div>
              <p className="small clamp-3">{campaign.objective || <span className="muted">No objective set.</span>}</p>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}

function ContentTab({ personaId }: { personaId: string }) {
  const { data, error, loading, refresh } = useLoad(
    () => api.get<ContentItem[]>(`/content?personaId=${encodeURIComponent(personaId)}&take=100`),
    [personaId],
  );
  const [flash, setFlash] = useState<FlashMessage | null>(null);
  const onDone = (outcome: ActionOutcome) => {
    setFlash(outcome);
    refresh();
  };
  const items = data?.filter((item) => item.status !== 'ARCHIVED') ?? [];

  return (
    <>
      <div className="row-between" style={{ marginBottom: 12 }}>
        <span className="muted small">The newest 100 items for this persona, archived ones hidden.</span>
        <Link to={`/content?personaId=${encodeURIComponent(personaId)}`}>Open in the content queue with filters</Link>
      </div>
      <ErrorBox message={error} />
      {loading && !data && <Loading />}
      {data && items.length === 0 && (
        <EmptyState title="No content yet">
          Content appears once one of this persona's campaigns generates a draft. Open a campaign and use
          Generate Now.
        </EmptyState>
      )}
      {items.map((item) => (
        <ContentCard key={item.id} item={item} onDone={onDone} onChanged={refresh} />
      ))}
      <Flash flash={flash} onClose={() => setFlash(null)} />
    </>
  );
}

function AnalyticsTab({ personaId }: { personaId: string }) {
  const { data, error, loading } = useLoad(
    () => api.get<AnalyticsOverview>(`/analytics/overview?personaId=${encodeURIComponent(personaId)}`),
    [personaId],
  );
  return (
    <>
      <ErrorBox message={error} />
      {loading && !data && <Loading />}
      {data && <AnalyticsOverviewView data={data} />}
    </>
  );
}

function PersonaDetailView({ id }: { id: string }) {
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const tab: TabKey = (TABS as readonly string[]).includes(requested ?? '') ? (requested as TabKey) : 'overview';
  const { data: persona, error, loading, refresh } = useLoad(() => api.get<PersonaDetail>(`/personas/${id}`), [id]);
  const status = useAction();

  const setStatus = async (next: 'ACTIVE' | 'PAUSED', message: string) => {
    const result = await status.run(() => api.patch<Persona>(`/personas/${id}`, { status: next }), message);
    if (result.ok) refresh();
  };
  const archive = async () => {
    const result = await status.run(() => api.del<Persona>(`/personas/${id}`), 'Persona archived.');
    if (result.ok) refresh();
  };

  if (!persona) {
    return (
      <>
        <div className="page-head">
          <h1>Persona</h1>
          <Link to="/personas">Back to personas</Link>
        </div>
        {loading && <Loading />}
        <ErrorBox message={error === 'Not found' ? 'This persona does not exist. It may have been deleted.' : error} />
      </>
    );
  }

  return (
    <>
      <div className="page-head">
        <div className="row" style={{ flexWrap: 'nowrap', alignItems: 'center' }}>
          <PersonaAvatar name={persona.name} url={faceUrlOf(persona.assets)} large />
          <div>
            <div className="crumbs">
              <Link to="/personas">Personas</Link>
            </div>
            <h1>{persona.name}</h1>
            <div className="row" style={{ marginTop: 6 }}>
              <StatusBadge status={persona.status} />
              <span className="muted small">{label(persona.personaType)}</span>
            </div>
          </div>
        </div>
        <div className="row head-actions">
          {persona.status === 'ACTIVE' && (
            <button type="button" className="secondary" disabled={status.busy} onClick={() => setStatus('PAUSED', 'Persona paused.')}>
              Pause
            </button>
          )}
          {persona.status === 'PAUSED' && (
            <button type="button" disabled={status.busy} onClick={() => setStatus('ACTIVE', 'Persona resumed.')}>
              Resume
            </button>
          )}
          {persona.status === 'ARCHIVED' ? (
            <button type="button" disabled={status.busy} onClick={() => setStatus('ACTIVE', 'Persona restored.')}>
              Restore
            </button>
          ) : (
            <ConfirmButton
              label="Archive"
              confirmLabel="Yes, archive"
              message="Archive this persona? Its campaigns stop generating until it is restored."
              disabled={status.busy}
              onConfirm={archive}
            />
          )}
        </div>
      </div>

      {persona.status === 'PAUSED' && (
        <div className="warnbox">This persona is paused: its campaigns do not generate or publish scheduled items until it is resumed.</div>
      )}
      {persona.status === 'ARCHIVED' && <div className="warnbox">This persona is archived. Restore it to use it again.</div>}
      <ErrorBox message={error ?? status.error} />
      <OkBox message={status.ok} />

      <Tabs
        tabs={[
          { key: 'overview', label: 'Overview' },
          { key: 'memory', label: 'Memory' },
          { key: 'assets', label: 'Assets', count: persona.assets.length },
          { key: 'accounts', label: 'Accounts', count: persona.platformAccounts.length },
          { key: 'campaigns', label: 'Campaigns', count: persona.campaigns.length },
          { key: 'content', label: 'Content' },
          { key: 'analytics', label: 'Analytics' },
        ]}
        active={tab}
        onChange={(key) => setParams(key === 'overview' ? {} : { tab: key }, { replace: true })}
      />

      {tab === 'overview' && <OverviewTab persona={persona} onSaved={refresh} />}
      {tab === 'memory' && <MemoryPanel personaId={persona.id} />}
      {tab === 'assets' && <PersonaAssetsPanel personaId={persona.id} onChanged={refresh} />}
      {tab === 'accounts' && <AccountsPanel personaId={persona.id} onChanged={refresh} />}
      {tab === 'campaigns' && <CampaignsTab persona={persona} />}
      {tab === 'content' && <ContentTab personaId={persona.id} />}
      {tab === 'analytics' && <AnalyticsTab personaId={persona.id} />}
    </>
  );
}
