// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import { api, type CampaignDetail, type Schedule } from '../api';
import { formatDateTime, formatRelative, label } from '../lib/format';
import { ConfirmButton } from './ConfirmButton';
import {
  ScheduleFields,
  TimezoneDatalist,
  describeCadence,
  describeQuietHours,
  newScheduleDraft,
  schedulePayload,
  scheduleProblem,
  type ScheduleDraft,
} from './ScheduleFields';
import { EmptyState, ErrorBox, PlatformBadge, useAction } from './util';

function ScheduleRow({
  schedule,
  campaign,
  onChanged,
}: {
  schedule: Schedule;
  campaign: CampaignDetail;
  onChanged: () => void;
}) {
  const action = useAction();
  const base = `/campaigns/${campaign.id}/schedules/${schedule.id}`;
  const quiet = describeQuietHours(schedule.quietHoursStart, schedule.quietHoursEnd, schedule.timezone);
  const running = schedule.isActive && campaign.status === 'ACTIVE' && campaign.persona.status === 'ACTIVE';

  const setActive = async (isActive: boolean) => {
    const result = await action.run(() => api.patch<Schedule>(base, { isActive }));
    if (result.ok) onChanged();
  };

  return (
    <div className="card">
      <div className="row">
        <PlatformBadge platform={schedule.platform} />
        <span className="badge">{label(schedule.contentType)}</span>
        <span className={`badge ${schedule.isActive ? 'status-ACTIVE' : 'status-PAUSED'}`}>
          {schedule.isActive ? 'Active' : 'Paused'}
        </span>
        <span className="grow">{describeCadence(schedule)}</span>
        {schedule.isActive ? (
          <button type="button" className="secondary" disabled={action.busy} onClick={() => setActive(false)}>
            Pause
          </button>
        ) : (
          <button type="button" disabled={action.busy} onClick={() => setActive(true)}>
            Resume
          </button>
        )}
        <ConfirmButton
          label="Delete"
          confirmLabel="Yes, delete"
          message="Delete this schedule? Drafts it already generated are kept."
          disabled={action.busy}
          onConfirm={async () => {
            const result = await action.run(() => api.del<{ deleted: boolean }>(base));
            if (result.ok) onChanged();
          }}
        />
      </div>
      <div className="row small muted" style={{ marginTop: 6 }}>
        <span>
          Next run:{' '}
          {running && schedule.nextRunAt
            ? `${formatDateTime(schedule.nextRunAt)} (${formatRelative(schedule.nextRunAt)})`
            : schedule.isActive
              ? 'not running while the campaign or persona is paused'
              : 'paused'}
        </span>
        {schedule.maxDailyCount != null && <span>Max {schedule.maxDailyCount} per day</span>}
        {quiet && <span>{quiet}</span>}
        {schedule.cadenceType !== 'CRON' && <span>Timezone {schedule.timezone}</span>}
      </div>
      <ErrorBox message={action.error} />
    </div>
  );
}

/** Schedules tab of a campaign: add, pause / resume, delete. */
export function CampaignSchedules({ campaign, onChanged }: { campaign: CampaignDetail; onChanged: () => void }) {
  const [draft, setDraft] = useState<ScheduleDraft>(() => newScheduleDraft());
  const add = useAction();

  if (campaign.campaignType === 'DEBUNK') {
    return (
      <div className="infobox">
        <div className="box-title">Schedules are not available for Debunk campaigns</div>
        A human picks every debunk topic, one item at a time, so there is no automated cadence. Use the
        Generate card on the Overview tab and enter the specific claim to check.
      </div>
    );
  }

  const submit = async () => {
    const problem = scheduleProblem(draft);
    if (problem) {
      add.setError(problem);
      return;
    }
    const result = await add.run(
      () => api.post<Schedule>(`/campaigns/${campaign.id}/schedules`, schedulePayload(draft)),
      'Schedule added. Its first run is on the next scheduler pass.',
    );
    if (result.ok) {
      setDraft(newScheduleDraft({ timezone: draft.timezone }));
      onChanged();
    }
  };

  return (
    <div className="stack">
      <TimezoneDatalist />
      {campaign.schedules.length === 0 ? (
        <EmptyState title="No schedules yet">
          Add one below so drafts arrive on their own. Without a schedule this campaign only generates when
          you ask it to on the Overview tab.
        </EmptyState>
      ) : (
        <div>
          {campaign.schedules.map((schedule) => (
            <ScheduleRow key={schedule.id} schedule={schedule} campaign={campaign} onChanged={onChanged} />
          ))}
        </div>
      )}

      <div className="card stack">
        <div className="card-title">Add a schedule</div>
        <ScheduleFields draft={draft} onChange={(changes) => setDraft((d) => ({ ...d, ...changes }))} />
        <ErrorBox message={add.error} />
        {add.ok && <div className="okbox">{add.ok}</div>}
        <div>
          <button type="button" disabled={add.busy} onClick={submit}>
            {add.busy ? 'Adding...' : 'Add schedule'}
          </button>
        </div>
      </div>
    </div>
  );
}
