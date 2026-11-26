// Copyright (c) 2026 Raahil Kulshreshtha

import { OAUTH_PLATFORMS, SCHEDULE_CONTENT_TYPES, TARGET_PLATFORMS } from '../lib/enums';
import { label, localTimezone, platformLabel } from '../lib/format';
import { EnumSelect, Field } from './Field';

/** A schedule row while it is being edited (numbers stay strings until saved). */
export interface ScheduleDraft {
  /** Stable React key for unsaved rows. */
  key: string;
  platform: string;
  contentType: string;
  cadenceType: 'INTERVAL' | 'CRON';
  intervalMinutes: string;
  cronExpression: string;
  timezone: string;
  maxDailyCount: string;
  quietHoursStart: string;
  quietHoursEnd: string;
}

let draftCounter = 0;

export function newScheduleDraft(overrides: Partial<ScheduleDraft> = {}): ScheduleDraft {
  draftCounter += 1;
  return {
    key: `schedule-${draftCounter}`,
    platform: 'X',
    contentType: 'TEXT_POST',
    cadenceType: 'INTERVAL',
    intervalMinutes: '720',
    cronExpression: '0 19 * * *',
    timezone: localTimezone(),
    maxDailyCount: '',
    quietHoursStart: '',
    quietHoursEnd: '',
    ...overrides,
  };
}

function wholeNumber(text: string): number | null {
  if (text.trim() === '') return null;
  const value = Number(text);
  return Number.isInteger(value) ? value : null;
}

/** What stops this row from being saved, or null. */
export function scheduleProblem(draft: ScheduleDraft): string | null {
  if (draft.cadenceType === 'INTERVAL') {
    const minutes = wholeNumber(draft.intervalMinutes);
    if (minutes === null || minutes <= 0) return 'Interval must be a whole number of minutes above zero.';
  } else if (draft.cronExpression.trim().split(/\s+/).length < 5) {
    return 'A cron expression has five parts: minute hour day-of-month month day-of-week.';
  }
  if (!draft.timezone.trim()) return 'Timezone is required (for example UTC or Asia/Kolkata).';
  if (draft.maxDailyCount.trim() !== '') {
    const max = wholeNumber(draft.maxDailyCount);
    if (max === null || max <= 0) return 'Max per day must be a whole number above zero, or empty.';
  }
  if ((draft.quietHoursStart === '') !== (draft.quietHoursEnd === '')) {
    return 'Set both quiet-hour ends, or neither.';
  }
  return null;
}

/** Request body for POST /campaigns/:id/schedules. */
export function schedulePayload(draft: ScheduleDraft): Record<string, unknown> {
  const max = wholeNumber(draft.maxDailyCount);
  const quietStart = wholeNumber(draft.quietHoursStart);
  const quietEnd = wholeNumber(draft.quietHoursEnd);
  return {
    platform: draft.platform,
    contentType: draft.contentType,
    cadenceType: draft.cadenceType,
    ...(draft.cadenceType === 'INTERVAL'
      ? { intervalMinutes: Number(draft.intervalMinutes) }
      : { cronExpression: draft.cronExpression.trim() }),
    timezone: draft.timezone.trim(),
    ...(max !== null ? { maxDailyCount: max } : {}),
    ...(quietStart !== null && quietEnd !== null ? { quietHoursStart: quietStart, quietHoursEnd: quietEnd } : {}),
  };
}

function describeInterval(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? 'every day' : `every ${minutes / 1440} days`;
  if (minutes % 60 === 0) return minutes === 60 ? 'every hour' : `every ${minutes / 60} hours`;
  return `every ${minutes} minutes`;
}

/** "every 12 hours" or "cron 0 19 * * * (Asia/Kolkata)". */
export function describeCadence(schedule: {
  cadenceType: string;
  intervalMinutes: number | null;
  cronExpression: string | null;
  timezone: string;
}): string {
  if (schedule.cadenceType === 'CRON') {
    return `cron ${schedule.cronExpression ?? '(missing)'} (${schedule.timezone})`;
  }
  return schedule.intervalMinutes ? describeInterval(schedule.intervalMinutes) : 'interval not set';
}

export function describeQuietHours(start: number | null, end: number | null, timezone: string): string | null {
  if (start == null || end == null) return null;
  const hour = (h: number) => `${String(h).padStart(2, '0')}:00`;
  return `quiet ${hour(start)} to ${hour(end)} (${timezone})`;
}

const HOURS = Array.from({ length: 24 }, (_, hour) => String(hour));

/** Timezone names the browser knows, for the suggestion list (not every browser exposes them). */
function timezoneNames(): string[] {
  const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
  return typeof intl.supportedValuesOf === 'function' ? ['UTC', ...intl.supportedValuesOf('timeZone')] : ['UTC'];
}
const TIMEZONES = timezoneNames();
const TIMEZONE_LIST_ID = 'hype-timezones';

/**
 * Suggestion list shared by every schedule row's timezone input. Render it
 * once on any page that shows ScheduleFields.
 */
export function TimezoneDatalist() {
  return (
    <datalist id={TIMEZONE_LIST_ID}>
      {TIMEZONES.map((zone) => (
        <option key={zone} value={zone} />
      ))}
    </datalist>
  );
}

export function ScheduleFields({
  draft,
  onChange,
}: {
  draft: ScheduleDraft;
  onChange: (patch: Partial<ScheduleDraft>) => void;
}) {
  const minutes = wholeNumber(draft.intervalMinutes);
  return (
    <div className="stack">
      <div className="form-row">
        <Field label="Platform" style={{ flex: 1 }}>
          <EnumSelect value={draft.platform} options={TARGET_PLATFORMS} format={platformLabel} onChange={(platform) => onChange({ platform })} />
        </Field>
        <Field label="Content type" style={{ flex: 1 }}>
          <EnumSelect value={draft.contentType} options={SCHEDULE_CONTENT_TYPES} onChange={(contentType) => onChange({ contentType })} />
        </Field>
        <Field label="Cadence" style={{ flex: 1 }}>
          <select
            value={draft.cadenceType}
            onChange={(e) => onChange({ cadenceType: e.target.value === 'CRON' ? 'CRON' : 'INTERVAL' })}
          >
            <option value="INTERVAL">Every N minutes</option>
            <option value="CRON">Cron expression</option>
          </select>
        </Field>
        {draft.cadenceType === 'INTERVAL' ? (
          <Field
            label="Interval (minutes)"
            hint={minutes && minutes > 0 ? `Runs ${describeInterval(minutes)}.` : 'For example 720 for twice a day.'}
            style={{ flex: 1 }}
          >
            <input
              type="number"
              min={1}
              step={1}
              value={draft.intervalMinutes}
              onChange={(e) => onChange({ intervalMinutes: e.target.value })}
            />
          </Field>
        ) : (
          <Field label="Cron expression" hint="minute hour day month weekday, for example 0 19 * * * for 19:00 daily." style={{ flex: 1 }}>
            <input className="mono" value={draft.cronExpression} onChange={(e) => onChange({ cronExpression: e.target.value })} />
          </Field>
        )}
      </div>
      <div className="form-row">
        <Field label="Timezone" hint="Used for cron times and quiet hours." style={{ flex: 2 }}>
          <input list={TIMEZONE_LIST_ID} value={draft.timezone} onChange={(e) => onChange({ timezone: e.target.value })} />
        </Field>
        <Field label="Max per day" hint="Optional cap, counted per UTC day." style={{ flex: 1 }}>
          <input
            type="number"
            min={1}
            step={1}
            value={draft.maxDailyCount}
            onChange={(e) => onChange({ maxDailyCount: e.target.value })}
          />
        </Field>
        <Field label="Quiet hours from" hint="No generation from this hour..." style={{ flex: 1 }}>
          <EnumSelect
            value={draft.quietHoursStart}
            options={HOURS}
            emptyLabel="None"
            format={(hour) => `${hour.padStart(2, '0')}:00`}
            onChange={(quietHoursStart) => onChange({ quietHoursStart })}
          />
        </Field>
        <Field label="Quiet hours until" hint="...until this hour." style={{ flex: 1 }}>
          <EnumSelect
            value={draft.quietHoursEnd}
            options={HOURS}
            emptyLabel="None"
            format={(hour) => `${hour.padStart(2, '0')}:00`}
            onChange={(quietHoursEnd) => onChange({ quietHoursEnd })}
          />
        </Field>
      </div>
      {!(OAUTH_PLATFORMS as readonly string[]).includes(draft.platform) && (
        <p className="note" style={{ margin: 0 }}>
          {platformLabel(draft.platform)} content is exported for manual upload after approval; it is never posted automatically.
        </p>
      )}
      {draft.contentType === 'SHORT_VIDEO' && (
        <p className="note" style={{ margin: 0 }}>
          {label(draft.contentType)} drafts also render a final video before they can be approved.
        </p>
      )}
    </div>
  );
}
