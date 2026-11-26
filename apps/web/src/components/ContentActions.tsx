// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import { api, type ContentItem, type GenerationResult, type PublishResult } from '../api';
import { REGENERATE_ACTIONS, VIDEO_STAGES } from '../lib/enums';
import { formatDateTime, fromLocalInput, label, platformLabel, toLocalInput } from '../lib/format';
import { ConfirmButton } from './ConfirmButton';
import { ContentEditForm } from './ContentEditForm';
import { Field } from './Field';
import { isVideoPending } from './VideoPanel';
import { notifyApprovalsChanged, useAction } from './util';

/** What an action did, reported to the page so it can reload and tell the operator. */
export interface ActionOutcome {
  ok: boolean;
  message: string;
  /** Set when a regenerate produced a replacement draft (the old one is archived). */
  replacementId?: string;
}

const REVIEWABLE: readonly string[] = ['PENDING_APPROVAL', 'NEEDS_EDIT'];
const EDITABLE: readonly string[] = ['PENDING_APPROVAL', 'NEEDS_EDIT', 'REJECTED'];
const SCHEDULABLE: readonly string[] = ['PENDING_APPROVAL', 'NEEDS_EDIT', 'APPROVED', 'SCHEDULED'];
const NOT_ARCHIVABLE: readonly string[] = ['ARCHIVED', 'PUBLISHED', 'PUBLISHING'];

/** Why Approve is unavailable right now, or null when the item can be approved. */
export function approveBlockReason(item: ContentItem): string | null {
  if (item.status === 'NEEDS_EDIT') return 'Guardrail blockers must be edited away first.';
  if (item.status !== 'PENDING_APPROVAL') return `Only items pending approval can be approved (this one is ${label(item.status)}).`;
  if (!item.guardrailResult) return 'No guardrail result: regenerate this item first.';
  if (item.guardrailResult.blockers.length > 0) return 'Guardrail blockers must be edited away first.';
  if (isVideoPending(item)) {
    const stage = VIDEO_STAGES.find((s) => s.status === item.videoAsset?.status)?.label ?? 'in progress';
    return `The final video is still rendering (${stage}). Approve once it is ready.`;
  }
  return null;
}

type Mode = 'edit' | 'reject' | 'schedule' | 'regenerate' | null;

/**
 * Every action that is valid for an item's current status: approve, reject,
 * edit, regenerate quick actions, schedule, archive, and the publish retries
 * for failed items. Used by the content queue, the approval queue and the
 * approval detail page so the rules live in one place.
 */
export function ContentActions({
  item,
  onDone,
  showRegenerate = false,
}: {
  item: ContentItem;
  onDone: (outcome: ActionOutcome) => void;
  /** Keep the regenerate quick actions open (approval detail page). */
  showRegenerate?: boolean;
}) {
  const action = useAction();
  const [mode, setMode] = useState<Mode>(null);
  const [reason, setReason] = useState('');
  const [when, setWhen] = useState(toLocalInput(item.scheduledFor));
  const [instruction, setInstruction] = useState('');

  const canReview = REVIEWABLE.includes(item.status);
  const canEdit = EDITABLE.includes(item.status);
  const canSchedule = SCHEDULABLE.includes(item.status);
  const canArchive = !NOT_ARCHIVABLE.includes(item.status);
  const blockReason = approveBlockReason(item);
  // Approved items publish as soon as their schedule is cleared or in the past.
  const isApproved = item.status === 'APPROVED' || item.status === 'SCHEDULED';

  /** Runs one action, then reports the outcome (the server state may have changed either way). */
  async function perform<T>(
    fn: () => Promise<T>,
    describe: (value: T) => string,
    extra?: (value: T) => Partial<ActionOutcome>,
  ) {
    const result = await action.run(fn);
    notifyApprovalsChanged();
    if (result.ok) {
      setMode(null);
      onDone({ ok: true, message: describe(result.value), ...extra?.(result.value) });
    } else {
      onDone({ ok: false, message: result.error });
    }
  }

  const approve = () =>
    perform(
      () => api.post<ContentItem>(`/approvals/${item.id}/approve`, {}),
      (updated) =>
        updated.status === 'SCHEDULED'
          ? `Approved. It will publish on ${formatDateTime(updated.scheduledFor)}.`
          : updated.status === 'PUBLISHED'
            ? 'Approved and published. Without a connected account it was exported for manual upload.'
            : `Approved. Status is now ${label(updated.status)}.`,
    );

  const reject = () =>
    perform(
      () => api.post<ContentItem>(`/approvals/${item.id}/reject`, { reason: reason.trim() }),
      () => 'Rejected. The reason was saved as learning memory.',
    );

  const regenerate = (quickAction: string, text: string) =>
    perform(
      () =>
        api.post<GenerationResult>(`/approvals/${item.id}/regenerate`, {
          action: quickAction,
          ...(instruction.trim() ? { instruction: instruction.trim() } : {}),
        }),
      () => `${text}: a replacement draft was generated and this one was archived.`,
      (result) => ({ replacementId: result.content.id }),
    );

  const schedule = (scheduledFor: string | null) =>
    perform(
      () => api.post<ContentItem>(`/content/${item.id}/schedule`, { scheduledFor }),
      (updated) =>
        updated.status === 'PUBLISHED'
          ? 'Published now.'
          : updated.scheduledFor
            ? `Scheduled for ${formatDateTime(updated.scheduledFor)}.`
            : 'Schedule cleared.',
    );

  const publish = (manual: boolean) =>
    perform(
      () => api.post<PublishResult>(`/publish/${item.id}`, manual ? { manual: true } : {}),
      (result) =>
        result.provider === 'MANUAL_EXPORT'
          ? 'Exported for manual upload. Open the item to download the bundle.'
          : `Published to ${platformLabel(result.provider)}.`,
    );

  const archive = () =>
    perform(
      () => api.del<ContentItem>(`/content/${item.id}`),
      () => 'Archived.',
    );

  const toggle = (next: Exclude<Mode, null>) => setMode((current) => (current === next ? null : next));
  const scheduledIso = fromLocalInput(when);
  const scheduleInPast = scheduledIso != null && new Date(scheduledIso).getTime() <= Date.now();

  const regeneratePanel = (
    <div className="stack inline-form">
      <div className="card-title">Regenerate</div>
      <p className="note">
        Each button generates a replacement draft with that instruction and archives this one. If the
        generation fails, this draft is left untouched.
      </p>
      <div className="row">
        {REGENERATE_ACTIONS.map((quick) => (
          <button
            key={quick.action}
            type="button"
            className="secondary"
            disabled={action.busy}
            onClick={() => regenerate(quick.action, quick.label)}
          >
            {quick.label}
          </button>
        ))}
      </div>
      <Field label="Custom instruction" hint="Optional. Replaces the built-in instruction of whichever button you click.">
        <input
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          placeholder="For example: open with a question"
        />
      </Field>
    </div>
  );

  return (
    <div className="actions">
      {item.status === 'FAILED' && (
        <div className="errbox" role="alert">
          <div className="box-title">Publishing failed</div>
          {item.lastError ?? 'The platform did not report a reason.'}
          <div className="row" style={{ marginTop: 8 }}>
            <button type="button" disabled={action.busy} onClick={() => publish(false)}>
              Retry publish
            </button>
            <button type="button" className="secondary" disabled={action.busy} onClick={() => publish(true)}>
              Export manually instead
            </button>
          </div>
        </div>
      )}

      {action.busy && (
        <p className="muted small" role="status">
          <span className="spinner" aria-hidden="true" />
          Working... generation and publishing can take a little while.
        </p>
      )}
      {action.error && (
        <div className="errbox" role="alert">
          {action.error}
        </div>
      )}

      <div className="row">
        {canReview && (
          <button
            type="button"
            className="approve"
            disabled={action.busy || blockReason !== null}
            title={blockReason ?? 'Approve this item'}
            onClick={approve}
          >
            Approve
          </button>
        )}
        {canEdit && (
          <button type="button" className="secondary" disabled={action.busy} onClick={() => toggle('edit')}>
            Edit
          </button>
        )}
        {canReview && (
          <button type="button" className="danger" disabled={action.busy} onClick={() => toggle('reject')}>
            Reject
          </button>
        )}
        {canEdit && !showRegenerate && (
          <button type="button" className="secondary" disabled={action.busy} onClick={() => toggle('regenerate')}>
            Regenerate...
          </button>
        )}
        {canSchedule && (
          <button type="button" className="secondary" disabled={action.busy} onClick={() => toggle('schedule')}>
            Schedule
          </button>
        )}
        {item.status === 'APPROVED' && (
          <button type="button" disabled={action.busy} onClick={() => publish(false)}>
            Publish now
          </button>
        )}
        {canArchive && (
          <ConfirmButton
            label="Archive"
            confirmLabel="Yes, archive"
            message={
              isApproved
                ? 'Archive this item? It will not be published.'
                : 'Archive this item? It leaves the queues and cannot be restored from here.'
            }
            disabled={action.busy}
            onConfirm={archive}
          />
        )}
      </div>
      {canReview && blockReason && <p className="note">Approve is disabled: {blockReason}</p>}

      {mode === 'edit' && (
        <ContentEditForm
          item={item}
          busy={action.busy}
          onCancel={() => setMode(null)}
          onSave={(edits) =>
            perform(
              () => api.post<ContentItem>(`/approvals/${item.id}/edit`, edits),
              (updated) =>
                updated.status === 'NEEDS_EDIT'
                  ? 'Saved, but the guardrails still block this draft. Check the blockers.'
                  : 'Saved. Guardrails passed; the draft is pending approval again.',
            )
          }
        />
      )}

      {mode === 'reject' && (
        <div className="stack inline-form">
          <div className="card-title">Reject this draft</div>
          <Field
            label="Reason"
            required
            hint="Saved with the approval history. It also becomes learning memory for the persona (a failed hook), so future drafts avoid the same mistake."
          >
            <textarea
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="For example: the joke about the product feels forced"
            />
          </Field>
          <div className="row">
            <button type="button" className="danger solid" disabled={action.busy || reason.trim() === ''} onClick={reject}>
              Reject draft
            </button>
            <button type="button" className="secondary" disabled={action.busy} onClick={() => setMode(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {mode === 'schedule' && (
        <div className="stack inline-form">
          <div className="card-title">Publish time</div>
          <Field
            label="Publish at (your local time)"
            hint={
              isApproved
                ? 'This item is already approved: a future time reschedules it, while clearing the time or picking a past one publishes it right away.'
                : 'Sets when the item publishes once it is approved. Leave it empty to publish immediately on approval.'
            }
          >
            <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
          </Field>
          <div className="row">
            {isApproved && scheduleInPast ? (
              <ConfirmButton
                label="Save (publishes now)"
                className=""
                confirmLabel="Yes, publish now"
                message="That time is in the past, so this publishes immediately."
                disabled={action.busy}
                onConfirm={() => schedule(scheduledIso)}
              />
            ) : (
              <button type="button" disabled={action.busy || scheduledIso === null} onClick={() => schedule(scheduledIso)}>
                Save time
              </button>
            )}
            {item.scheduledFor &&
              (isApproved ? (
                <ConfirmButton
                  label="Clear time (publishes now)"
                  className="secondary"
                  confirmLabel="Yes, publish now"
                  message="Clearing the time publishes this approved item immediately."
                  disabled={action.busy}
                  onConfirm={() => schedule(null)}
                />
              ) : (
                <button type="button" className="secondary" disabled={action.busy} onClick={() => schedule(null)}>
                  Clear time
                </button>
              ))}
            <button type="button" className="secondary" disabled={action.busy} onClick={() => setMode(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {canEdit && (showRegenerate || mode === 'regenerate') && regeneratePanel}
    </div>
  );
}
