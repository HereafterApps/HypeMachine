// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type CampaignDetail } from '../api';
import { COUNTDOWN_CONTENT_TYPES, TARGET_PLATFORMS } from '../lib/enums';
import { formatDateTime, fromLocalInput, label, platformLabel } from '../lib/format';
import { Check, EnumSelect, Field } from './Field';
import { ErrorBox, PlatformBadge, notifyApprovalsChanged, useAction } from './util';

const DAYS = [14, 7, 3, 1, 0];
const MAX_TARGETS = 6;
const DAY_MS = 86_400_000;

interface Target {
  platform: string;
  contentType: string;
}

/** Plans teaser posts up to a launch day, plus the launch post itself. */
export function CampaignCountdown({ campaign, onPlanned }: { campaign: CampaignDetail; onPlanned: () => void }) {
  const action = useAction();
  const [launch, setLaunch] = useState('');
  const [days, setDays] = useState<number[]>([7, 3, 1, 0]);
  const [targets, setTargets] = useState<Target[]>([]);
  const [next, setNext] = useState<Target>({ platform: 'X', contentType: 'TEXT_POST' });

  const launchAt = fromLocalInput(launch);
  const dates = launchAt
    ? [...days]
        .sort((a, b) => b - a)
        .map((day) => ({ day, at: new Date(new Date(launchAt).getTime() - day * DAY_MS) }))
        .filter((slot) => slot.at.getTime() > Date.now())
    : [];
  const drafts = dates.length * targets.length;
  const isAdded = targets.some((t) => t.platform === next.platform && t.contentType === next.contentType);

  const plan = async () => {
    const result = await action.run(
      () =>
        api.post<{ drafts: number; skippedDays: number[] }>(`/campaigns/${campaign.id}/countdown`, {
          launchAt,
          daysBefore: days,
          targets,
        }),
      (value) =>
        `${value.drafts} draft(s) are being written. They appear in Approvals one by one.` +
        (value.skippedDays.length > 0 ? ` Days already past were skipped: ${value.skippedDays.join(', ')}.` : ''),
    );
    if (!result.ok) return;
    // Cleared so a second click cannot plan the same countdown twice.
    setTargets([]);
    notifyApprovalsChanged();
    onPlanned();
  };

  return (
    <div className="card stack" style={{ marginTop: 16 }}>
      <div className="card-title" style={{ margin: 0 }}>
        Launch countdown
      </div>
      <p className="note" style={{ margin: 0 }}>
        Writes a teaser for each day you pick and a launch post for the day itself. Each one waits for your approval.
        A teaser you approve too late is not posted.
      </p>
      <Field label="Launch day and time" required hint="Your local time. Every post goes out at this time of day.">
        <input type="datetime-local" value={launch} onChange={(e) => setLaunch(e.target.value)} />
      </Field>
      <fieldset className="check-group">
        <legend>Post on</legend>
        {DAYS.map((day) => (
          <Check
            key={day}
            checked={days.includes(day)}
            onChange={(on) => setDays((list) => (on ? [...list, day] : list.filter((d) => d !== day)))}
          >
            {day === 0 ? 'Launch day' : `${day} day(s) before`}
          </Check>
        ))}
      </fieldset>
      <div className="form-row">
        <Field label="Platform" style={{ flex: 1 }}>
          <EnumSelect
            value={next.platform}
            options={TARGET_PLATFORMS}
            format={platformLabel}
            onChange={(platform) => setNext((t) => ({ ...t, platform }))}
          />
        </Field>
        <Field label="Content type" style={{ flex: 1 }}>
          <EnumSelect
            value={next.contentType}
            options={COUNTDOWN_CONTENT_TYPES}
            onChange={(contentType) => setNext((t) => ({ ...t, contentType }))}
          />
        </Field>
      </div>
      <div>
        <button
          type="button"
          className="secondary"
          disabled={isAdded || targets.length >= MAX_TARGETS}
          onClick={() => setTargets((list) => [...list, next])}
        >
          Add this platform
        </button>
      </div>
      {targets.map((target) => (
        <div key={`${target.platform}-${target.contentType}`} className="list-row">
          <PlatformBadge platform={target.platform} />
          <span className="grow">{label(target.contentType)}</span>
          <button
            type="button"
            className="link-button"
            onClick={() => setTargets((list) => list.filter((t) => t !== target))}
          >
            Remove
          </button>
        </div>
      ))}
      {drafts > 0 && (
        <p className="small" style={{ margin: 0 }}>
          This makes {drafts} draft(s), for: {dates.map((slot) => formatDateTime(slot.at)).join('; ')}.
        </p>
      )}
      <ErrorBox message={action.error} />
      {action.ok && (
        <div className="okbox" role="status">
          {action.ok} <Link to="/approvals">Open Approvals</Link>
        </div>
      )}
      <div>
        <button type="button" disabled={action.busy || drafts === 0 || campaign.status !== 'ACTIVE'} onClick={plan}>
          {action.busy ? 'Planning...' : 'Write the countdown drafts'}
        </button>
      </div>
    </div>
  );
}
