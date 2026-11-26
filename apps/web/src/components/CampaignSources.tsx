// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import { api, type CampaignDetail, type CampaignSource } from '../api';
import { formatDate, isHttpUrl, label } from '../lib/format';
import { AuthedMedia } from './AuthedMedia';
import { ConfirmButton } from './ConfirmButton';
import {
  SourceFields,
  newSourceDraft,
  sourcePayload,
  sourceProblem,
  type SourceDraft,
} from './SourceFields';
import { EmptyState, ErrorBox, useAction } from './util';

function SourceRow({
  source,
  campaignId,
  onChanged,
}: {
  source: CampaignSource;
  campaignId: string;
  onChanged: () => void;
}) {
  const action = useAction();
  return (
    <div className="card">
      <div className="row">
        <span className="badge">{label(source.type)}</span>
        <strong className="grow">{source.title}</strong>
        <span className="muted small">Added {formatDate(source.createdAt)}</span>
        <ConfirmButton
          label="Delete"
          confirmLabel="Yes, delete"
          message="Delete this source? Future drafts will no longer use it."
          disabled={action.busy}
          onConfirm={async () => {
            const result = await action.run(() =>
              api.del<{ deleted: boolean }>(`/campaigns/${campaignId}/sources/${source.id}`),
            );
            if (result.ok) onChanged();
          }}
        />
      </div>
      {source.content && <pre className="body-preview clamp-pre">{source.content}</pre>}
      {source.url &&
        (isHttpUrl(source.url) ? (
          <a className="small" href={source.url} target="_blank" rel="noreferrer">
            {source.url}
          </a>
        ) : (
          <span className="small mono">{source.url}</span>
        ))}
      {source.fileUrl && (
        <AuthedMedia url={source.fileUrl} alt={source.title} autoLoad={false} loadLabel="Preview attached file" className="source-media" />
      )}
      <ErrorBox message={action.error} />
    </div>
  );
}

/** Sources tab of a campaign: the material the generator draws on. */
export function CampaignSources({ campaign, onChanged }: { campaign: CampaignDetail; onChanged: () => void }) {
  const [draft, setDraft] = useState<SourceDraft>(() => newSourceDraft());
  const add = useAction();

  const submit = async () => {
    const problem = sourceProblem(draft);
    if (problem) {
      add.setError(problem);
      return;
    }
    const result = await add.run(
      () => api.post<CampaignSource>(`/campaigns/${campaign.id}/sources`, sourcePayload(draft)),
      'Source added. The next generation will use it.',
    );
    if (result.ok) {
      setDraft(newSourceDraft({ type: draft.type }));
      onChanged();
    }
  };

  return (
    <div className="stack">
      {campaign.sources.length === 0 ? (
        <EmptyState title="No source material yet">
          Add notes, links or files below. The more the generator knows about the product or topic, the less
          it has to guess.
        </EmptyState>
      ) : (
        <div>
          {campaign.sources.map((source) => (
            <SourceRow key={source.id} source={source} campaignId={campaign.id} onChanged={onChanged} />
          ))}
        </div>
      )}

      <div className="card stack">
        <div className="card-title">Add a source</div>
        <SourceFields draft={draft} onChange={(changes) => setDraft((d) => ({ ...d, ...changes }))} />
        <ErrorBox message={add.error} />
        {add.ok && <div className="okbox">{add.ok}</div>}
        <div>
          <button type="button" disabled={add.busy} onClick={submit}>
            {add.busy ? 'Adding...' : 'Add source'}
          </button>
        </div>
      </div>
    </div>
  );
}
