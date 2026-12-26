// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type CampaignDetail, type GenerationResult } from '../api';
import { CONTENT_FORMATS, GENERATE_CONTENT_TYPES, REPLY_CONTENT_TYPES, TARGET_PLATFORMS } from '../lib/enums';
import { fromLocalInput, label, platformLabel } from '../lib/format';
import { EnumSelect, Field } from './Field';
import { ErrorBox, notifyApprovalsChanged, useAction } from './util';

/** POST /generation/run answers with a plain list, or { results, failures } on a partial failure. */
type RunAllResponse =
  | GenerationResult[]
  | { results: GenerationResult[]; failures: { platform: string; contentType: string; error: string }[] };

function GeneratedLinks({ results }: { results: GenerationResult[] }) {
  if (results.length === 0) return null;
  return (
    <div className="okbox">
      Generated {results.length} draft(s). Nothing publishes until you approve it:
      <ul className="plain-list">
        {results.map((result) => (
          <li key={result.content.id}>
            <Link to={`/approvals/${result.content.id}`}>
              {platformLabel(result.content.platform)} {label(result.content.contentType).toLowerCase()}:{' '}
              {result.content.title ?? result.content.hook ?? 'open draft'}
            </Link>
            {!result.guardrails.passed && ' (guardrails blocked it: needs an edit)'}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Generation controls of a campaign: "Generate Now" across its schedules and
 * a one-off form. Debunk campaigns only have the one-off form, with the
 * human-picked claim as a required field.
 */
export function CampaignGenerate({ campaign, onGenerated }: { campaign: CampaignDetail; onGenerated: () => void }) {
  const isDebunk = campaign.campaignType === 'DEBUNK';
  const action = useAction();
  const [results, setResults] = useState<GenerationResult[]>([]);
  const [partialFailures, setPartialFailures] = useState<string[]>([]);
  const [showOneOff, setShowOneOff] = useState(isDebunk);
  const [form, setForm] = useState({
    platform: 'X',
    contentType: 'TEXT_POST',
    format: '',
    extraInstructions: '',
    scheduledFor: '',
    replyingTo: '',
    claimToDebunk: '',
  });
  const set = (changes: Partial<typeof form>) => setForm((current) => ({ ...current, ...changes }));

  const activeSchedules = campaign.schedules.filter((schedule) => schedule.isActive).length;
  const isReply = REPLY_CONTENT_TYPES.includes(form.contentType);

  // The API refuses to generate for a paused / archived campaign or persona.
  const blocked =
    campaign.status !== 'ACTIVE'
      ? `This campaign is ${label(campaign.status).toLowerCase()}. Resume it to generate.`
      : campaign.persona.status !== 'ACTIVE'
        ? `The persona ${campaign.persona.name} is ${label(campaign.persona.status).toLowerCase()}. Resume it to generate.`
        : campaign.product && campaign.product.status !== 'ACTIVE'
          ? `The product ${campaign.product.name} is ${label(campaign.product.status).toLowerCase()}. Resume it to generate.`
          : null;

  const finish = (generated: GenerationResult[], failures: string[]) => {
    setResults(generated);
    setPartialFailures(failures);
    notifyApprovalsChanged();
    onGenerated();
  };

  const runAll = async () => {
    setResults([]);
    setPartialFailures([]);
    const result = await action.run(() => api.post<RunAllResponse>('/generation/run', { campaignId: campaign.id }));
    if (!result.ok) return;
    if (Array.isArray(result.value)) {
      finish(result.value, []);
    } else {
      finish(
        result.value.results,
        result.value.failures.map(
          (failure) => `${platformLabel(failure.platform)} ${label(failure.contentType).toLowerCase()}: ${failure.error}`,
        ),
      );
    }
  };

  const oneOffProblem =
    isDebunk && form.claimToDebunk.trim().length < 5
      ? 'Enter the specific claim to check (at least 5 characters).'
      : form.contentType === 'REPLY' || form.contentType === 'DM_REPLY'
        ? form.replyingTo.trim() === ''
          ? 'Paste the comment or message this reply answers.'
          : null
        : null;

  const runOne = async () => {
    setResults([]);
    setPartialFailures([]);
    const scheduledFor = fromLocalInput(form.scheduledFor);
    const result = await action.run(() =>
      api.post<GenerationResult>(`/generation/run/${campaign.id}`, {
        platform: form.platform,
        contentType: form.contentType,
        ...(form.format && !isReply ? { format: form.format } : {}),
        ...(form.extraInstructions.trim() ? { extraInstructions: form.extraInstructions.trim() } : {}),
        ...(scheduledFor ? { scheduledFor } : {}),
        ...(isReply && form.replyingTo.trim() ? { replyingTo: form.replyingTo.trim() } : {}),
        ...(isDebunk ? { claimToDebunk: form.claimToDebunk.trim() } : {}),
      }),
    );
    if (!result.ok) return;
    set({ claimToDebunk: '', replyingTo: '', extraInstructions: '' });
    finish([result.value], []);
  };

  return (
    <div className="card stack">
      <div className="card-title">Generate</div>
      {blocked && <div className="warnbox">{blocked}</div>}

      {isDebunk ? (
        <div className="note">
          Debunk topics are human-picked per item. Enter the specific claim; the generated correction must
          cite a primary source and contain no advocacy.
        </div>
      ) : (
        <div className="row">
          <button type="button" disabled={action.busy || blocked !== null || activeSchedules === 0} onClick={runAll}>
            {action.busy ? 'Generating...' : `Generate Now (${activeSchedules} active schedule(s))`}
          </button>
          <button type="button" className="secondary" onClick={() => setShowOneOff((v) => !v)}>
            {showOneOff ? 'Hide one-off form' : 'Generate a one-off item'}
          </button>
          <span className="note">
            {activeSchedules === 0
              ? 'No active schedule: add one in the Schedules tab, or generate a one-off item.'
              : 'Drafts land in the approval queue; nothing publishes on its own.'}
          </span>
        </div>
      )}

      {showOneOff && (
        <div className="subcard stack">
          <div className="card-title">{isDebunk ? 'Debunk a claim' : 'One-off item'}</div>
          {isDebunk && (
            <Field label="Claim to debunk" required>
              <input
                value={form.claimToDebunk}
                onChange={(e) => set({ claimToDebunk: e.target.value })}
                placeholder='For example: "the viral clip shows the whole exchange"'
              />
            </Field>
          )}
          <div className="form-row">
            <Field label="Platform" style={{ flex: 1 }}>
              <EnumSelect value={form.platform} options={TARGET_PLATFORMS} format={platformLabel} onChange={(platform) => set({ platform })} />
            </Field>
            <Field label="Content type" style={{ flex: 1 }}>
              <EnumSelect value={form.contentType} options={GENERATE_CONTENT_TYPES} onChange={(contentType) => set({ contentType })} />
            </Field>
            {!isReply && !isDebunk && (
              <Field label="Kind of post" style={{ flex: 1 }}>
                <EnumSelect
                  value={form.format}
                  options={CONTENT_FORMATS}
                  emptyLabel="Next in turn"
                  onChange={(format) => set({ format })}
                />
              </Field>
            )}
            <Field label="Publish time" hint="Optional, your local time. Empty publishes on approval." style={{ flex: 1 }}>
              <input type="datetime-local" value={form.scheduledFor} onChange={(e) => set({ scheduledFor: e.target.value })} />
            </Field>
          </div>
          {isReply && (
            <Field
              label="Replying to"
              required={form.contentType !== 'WHATSAPP_MESSAGE'}
              hint="The comment or message being answered. Replies are only for the persona's own posts and opted-in conversations."
            >
              <textarea rows={2} value={form.replyingTo} onChange={(e) => set({ replyingTo: e.target.value })} />
            </Field>
          )}
          <Field label="Extra instructions" hint="Optional steer for this one item.">
            <textarea
              rows={2}
              value={form.extraInstructions}
              onChange={(e) => set({ extraInstructions: e.target.value })}
              placeholder="For example: react to this week's product update"
            />
          </Field>
          {oneOffProblem && <p className="note">{oneOffProblem}</p>}
          <div>
            <button type="button" disabled={action.busy || blocked !== null || oneOffProblem !== null} onClick={runOne}>
              {action.busy ? 'Generating...' : isDebunk ? 'Generate debunk draft' : 'Generate this item'}
            </button>
          </div>
        </div>
      )}

      {action.busy && <p className="muted small">Generating can take up to a minute per item.</p>}
      <ErrorBox message={action.error} />
      {partialFailures.length > 0 && (
        <div className="errbox">
          <div className="box-title">Some schedules failed to generate</div>
          <ul className="plain-list">
            {partialFailures.map((failure, i) => (
              <li key={i}>{failure}</li>
            ))}
          </ul>
        </div>
      )}
      <GeneratedLinks results={results} />
    </div>
  );
}
