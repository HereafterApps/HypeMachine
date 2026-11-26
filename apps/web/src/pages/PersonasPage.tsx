// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type PersonaListItem } from '../api';
import { Check } from '../components/Field';
import { PersonaAvatar, faceUrlOf } from '../components/PersonaAvatar';
import { EmptyState, ErrorBox, Loading, StatusBadge, useLoad } from '../components/util';
import { formatHandle, label, platformLabel } from '../lib/format';

function PersonaCard({ persona }: { persona: PersonaListItem }) {
  const activeCampaigns = persona.campaigns.filter((campaign) => campaign.status === 'ACTIVE').length;
  const connected = persona.platformAccounts.filter((account) => account.authStatus === 'CONNECTED');
  const other = persona.platformAccounts.filter((account) => account.authStatus !== 'CONNECTED');

  return (
    <Link to={`/personas/${persona.id}`} className={`card card-link persona-card${persona.status === 'ARCHIVED' ? ' dimmed' : ''}`}>
      <div className="row" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}>
        <PersonaAvatar name={persona.name} url={faceUrlOf(persona.assets)} />
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="row">
            <span className="card-title" style={{ margin: 0 }}>
              {persona.name}
            </span>
            <StatusBadge status={persona.status} />
          </div>
          <div className="muted small">{label(persona.personaType)}</div>
        </div>
      </div>
      <p className="small clamp-3">{persona.description || <span className="muted">No description yet.</span>}</p>
      <div className="row small">
        <span>
          <strong>{activeCampaigns}</strong> <span className="muted">active campaign(s)</span>
        </span>
        <span>
          <strong>{persona._count.generatedContent}</strong> <span className="muted">content item(s)</span>
        </span>
        <span>
          <strong>{persona._count.memories}</strong> <span className="muted">memories</span>
        </span>
      </div>
      <div className="row small" style={{ marginTop: 8 }}>
        {persona.platformAccounts.length === 0 && <span className="muted">No platform accounts connected</span>}
        {connected.map((account) => (
          <span key={`${account.platform}-${account.handle}`} className="badge auth-CONNECTED" title={`${formatHandle(account.handle)}: connected`}>
            {platformLabel(account.platform)}
          </span>
        ))}
        {other.map((account) => (
          <span
            key={`${account.platform}-${account.handle}`}
            className={`badge auth-${account.authStatus}`}
            title={`${formatHandle(account.handle)}: ${label(account.authStatus)}`}
          >
            {platformLabel(account.platform)}
            {account.authStatus === 'EXPIRED' ? ' (expired)' : ''}
          </span>
        ))}
      </div>
      <div className="note" style={{ marginTop: 8 }}>
        Disclosure: "{persona.disclosureText}"
      </div>
    </Link>
  );
}

/** Persona list (product-plan section 6.3). Personas are durable; campaigns come and go. */
export function PersonasPage() {
  const { data: personas, error, loading } = useLoad(() => api.get<PersonaListItem[]>('/personas'));
  const [showArchived, setShowArchived] = useState(false);

  const archivedCount = personas?.filter((persona) => persona.status === 'ARCHIVED').length ?? 0;
  const visible = personas?.filter((persona) => showArchived || persona.status !== 'ARCHIVED') ?? [];

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Personas</h1>
          <p className="page-sub">Disclosed AI characters. Each one keeps its voice, look and memory across campaigns.</p>
        </div>
        <Link className="button" to="/personas/new">
          New persona
        </Link>
      </div>
      <ErrorBox message={error} />
      {loading && !personas && <Loading />}
      {archivedCount > 0 && (
        <div style={{ marginBottom: 12 }}>
          <Check checked={showArchived} onChange={setShowArchived}>
            Show {archivedCount} archived persona(s)
          </Check>
        </div>
      )}
      <div className="grid">
        {visible.map((persona) => (
          <PersonaCard key={persona.id} persona={persona} />
        ))}
      </div>
      {personas && visible.length === 0 && (
        <EmptyState title={archivedCount > 0 ? 'All personas are archived' : 'No personas yet'}>
          {archivedCount > 0 ? (
            'Show the archived ones above to restore one, or create a new persona.'
          ) : (
            <>
              A persona is the character that posts. <Link to="/personas/new">Create your first persona</Link>:
              the wizard starts from a template and asks for the mandatory AI disclosure text.
            </>
          )}
        </EmptyState>
      )}
    </>
  );
}
