// Copyright (c) 2026 Raahil Kulshreshtha

import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type CalendarData, type CalendarEvent, type CalendarEventType } from '../api';
import { Field } from '../components/Field';
import { EmptyState, ErrorBox, Loading, PlatformBadge, StatusBadge, useLoad } from '../components/util';
import { formatTime, localTimezone, platformLabel, toDateInput } from '../lib/format';

const EVENT_TYPES: { type: CalendarEventType; label: string }[] = [
  { type: 'GENERATION', label: 'Scheduled generation' },
  { type: 'SCHEDULED_POST', label: 'Scheduled post' },
  { type: 'PUBLISHED', label: 'Published' },
  { type: 'FAILED_JOB', label: 'Failed job' },
  { type: 'CAMPAIGN_START', label: 'Campaign start' },
  { type: 'CAMPAIGN_END', label: 'Campaign end' },
];
const TYPE_LABEL = Object.fromEntries(EVENT_TYPES.map((entry) => [entry.type, entry.label])) as Record<
  CalendarEventType,
  string
>;

const MAX_CHIPS = 4;

const monthTitle = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' });
const dayTitle = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
const weekdayShort = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}
function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}
/** Weeks start on Monday. */
function startOfWeek(date: Date): Date {
  const day = startOfDay(date);
  return addDays(day, -((day.getDay() + 6) % 7));
}
function parseDay(value: string | null): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '');
  if (!match) return startOfDay(new Date());
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? startOfDay(new Date()) : date;
}

/** Where an event leads: its content item, else its campaign, else the jobs table. */
function eventLink(event: CalendarEvent): string {
  if (event.type === 'GENERATION' && event.campaignId) return `/campaigns/${event.campaignId}?tab=schedules`;
  if (event.contentId) return `/approvals/${event.contentId}`;
  if (event.campaignId) return `/campaigns/${event.campaignId}`;
  return '/settings?jobStatus=FAILED';
}

function EventChip({ event }: { event: CalendarEvent }) {
  return (
    <Link
      to={eventLink(event)}
      className={`cal-event ev-${event.type}`}
      title={`${TYPE_LABEL[event.type]} at ${formatTime(event.at)}: ${event.title}${event.campaign ? ` (${event.campaign})` : ''}`}
    >
      <span className="cal-time">{formatTime(event.at)}</span> {event.title}
    </Link>
  );
}

/**
 * Calendar (product-plan section 6.10): scheduled generations, scheduled
 * posts, published posts, failed jobs and campaign start / end dates.
 * All times are shown in the browser's local timezone.
 */
export function CalendarPage() {
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'week' ? 'week' : 'month';
  const anchor = parseDay(params.get('date'));
  const platform = params.get('platform') ?? '';
  const campaignId = params.get('campaignId') ?? '';
  const [hidden, setHidden] = useState<CalendarEventType[]>([]);

  // Visible range: a full 6-week grid for the month view, Monday to Sunday for the week view.
  const range = useMemo(() => {
    const first =
      view === 'month' ? startOfWeek(new Date(anchor.getFullYear(), anchor.getMonth(), 1)) : startOfWeek(anchor);
    const dayCount = view === 'month' ? 42 : 7;
    const days = Array.from({ length: dayCount }, (_, index) => addDays(first, index));
    const end = new Date(addDays(first, dayCount).getTime() - 1);
    return { first, end, days };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, anchor.getTime()]);

  const { data, error, loading, reload } = useLoad(
    () =>
      api.get<CalendarData>(
        `/calendar?from=${encodeURIComponent(range.first.toISOString())}&to=${encodeURIComponent(range.end.toISOString())}`,
      ),
    [range.first.getTime(), range.end.getTime()],
  );

  const update = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setParams(next, { replace: true });
  };
  const move = (direction: -1 | 1) => {
    const target =
      view === 'month'
        ? new Date(anchor.getFullYear(), anchor.getMonth() + direction, 1)
        : addDays(anchor, 7 * direction);
    update({ date: toDateInput(target) });
  };

  const events = data?.events ?? [];
  const platforms = [...new Set(events.map((event) => event.platform).filter((p): p is string => Boolean(p)))].sort();
  const campaigns = new Map<string, string>();
  for (const event of events) {
    if (event.campaignId && event.campaign) campaigns.set(event.campaignId, event.campaign);
  }

  const shown = events.filter(
    (event) =>
      !hidden.includes(event.type) &&
      (!platform || event.platform === platform) &&
      (!campaignId || event.campaignId === campaignId),
  );
  // Bucket by local calendar day.
  const byDay = new Map<string, CalendarEvent[]>();
  for (const event of shown) {
    const key = toDateInput(event.at);
    byDay.set(key, [...(byDay.get(key) ?? []), event]);
  }
  const today = toDateInput(new Date());

  const title =
    view === 'month'
      ? monthTitle.format(anchor)
      : `${shortDate.format(range.first)} to ${shortDate.format(addDays(range.first, 6))}, ${range.first.getFullYear()}`;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Calendar</h1>
          <p className="page-sub">
            What will generate, what will post, what posted and what failed. Times are in your local timezone (
            {localTimezone()}).
          </p>
        </div>
        <button type="button" className="secondary" onClick={reload} disabled={loading}>
          Refresh
        </button>
      </div>

      <div className="card cal-toolbar">
        <div className="row">
          <button type="button" className="secondary" onClick={() => move(-1)}>
            Previous
          </button>
          <button type="button" className="secondary" onClick={() => update({ date: '' })}>
            Today
          </button>
          <button type="button" className="secondary" onClick={() => move(1)}>
            Next
          </button>
          <strong className="cal-title">{title}</strong>
          <span className="grow" />
          <div className="segmented" role="group" aria-label="Calendar view">
            <button type="button" className={view === 'month' ? 'active' : ''} onClick={() => update({ view: '' })}>
              Month
            </button>
            <button type="button" className={view === 'week' ? 'active' : ''} onClick={() => update({ view: 'week' })}>
              Week
            </button>
          </div>
        </div>
        <div className="form-row" style={{ marginTop: 12 }}>
          <Field label="Platform" style={{ flex: 1 }}>
            <select value={platform} onChange={(e) => update({ platform: e.target.value })}>
              <option value="">All platforms</option>
              {/* Keep a filter from the URL selectable even when this range has no such event. */}
              {[...new Set([...platforms, ...(platform ? [platform] : [])])].map((p) => (
                <option key={p} value={p}>
                  {platformLabel(p)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Campaign" style={{ flex: 1 }}>
            <select value={campaignId} onChange={(e) => update({ campaignId: e.target.value })}>
              <option value="">All campaigns</option>
              {[...campaigns.entries()].map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
              {campaignId && !campaigns.has(campaignId) && <option value={campaignId}>Selected campaign</option>}
            </select>
          </Field>
        </div>
        <div className="cal-legend" aria-label="Event types (click to show or hide)">
          {EVENT_TYPES.map((entry) => {
            const off = hidden.includes(entry.type);
            return (
              <button
                type="button"
                key={entry.type}
                className={`legend-item${off ? ' off' : ''}`}
                aria-pressed={!off}
                title={off ? 'Hidden: click to show' : 'Shown: click to hide'}
                onClick={() =>
                  setHidden((current) => (off ? current.filter((t) => t !== entry.type) : [...current, entry.type]))
                }
              >
                <span className={`legend-dot ev-${entry.type}`} aria-hidden="true" />
                {entry.label}
              </button>
            );
          })}
        </div>
      </div>

      <ErrorBox message={error} />
      {loading && !data && <Loading />}

      {data && shown.length === 0 && (
        <EmptyState title="Nothing on the calendar for this range">
          {events.length > 0 ? (
            'The filters hide every event in this range. Clear the platform or campaign filter, or re-enable an event type in the legend.'
          ) : (
            <>
              Add a schedule to a <Link to="/campaigns">campaign</Link> to see upcoming generations here, or move to
              another period.
            </>
          )}
        </EmptyState>
      )}

      {data && view === 'month' && (
        <div className="table-wrap">
          <div className="cal-grid">
            {range.days.slice(0, 7).map((day) => (
              <div key={`head-${day.getTime()}`} className="cal-weekday">
                {weekdayShort.format(day)}
              </div>
            ))}
            {range.days.map((day) => {
              const key = toDateInput(day);
              const dayEvents = byDay.get(key) ?? [];
              const outside = day.getMonth() !== anchor.getMonth();
              return (
                <div key={key} className={`cal-cell${outside ? ' outside' : ''}${key === today ? ' today' : ''}`}>
                  <button
                    type="button"
                    className="cal-daynum"
                    title="Open this week"
                    onClick={() => update({ view: 'week', date: key })}
                  >
                    {day.getDate()}
                  </button>
                  {dayEvents.slice(0, MAX_CHIPS).map((event) => (
                    <EventChip key={`${event.type}-${event.id}`} event={event} />
                  ))}
                  {dayEvents.length > MAX_CHIPS && (
                    <button type="button" className="link-button small" onClick={() => update({ view: 'week', date: key })}>
                      +{dayEvents.length - MAX_CHIPS} more
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {data && view === 'week' && (
        <div className="stack">
          {range.days.map((day) => {
            const key = toDateInput(day);
            const dayEvents = byDay.get(key) ?? [];
            return (
              <div key={key} className={`card cal-day${key === today ? ' today' : ''}`}>
                <div className="card-title">
                  {dayTitle.format(day)}
                  {key === today && <span className="badge status-APPROVED">Today</span>}
                  <span className="muted small"> {dayEvents.length} event(s)</span>
                </div>
                {dayEvents.length === 0 ? (
                  <div className="muted small">Nothing planned.</div>
                ) : (
                  dayEvents.map((event) => (
                    <Link key={`${event.type}-${event.id}`} to={eventLink(event)} className="list-row cal-row">
                      <span className="cal-time nowrap">{formatTime(event.at)}</span>
                      <span className={`badge ev-badge ev-${event.type}`}>{TYPE_LABEL[event.type]}</span>
                      <span className="grow">
                        {event.title}
                        {(event.persona || event.campaign) && (
                          <span className="muted small">
                            {' '}
                            {[event.persona, event.campaign].filter(Boolean).join(' / ')}
                          </span>
                        )}
                      </span>
                      {event.platform && <PlatformBadge platform={event.platform} />}
                      {event.status && <StatusBadge status={event.status} />}
                    </Link>
                  ))
                )}
              </div>
            );
          })}
        </div>
      )}
      {data && (
        <p className="note">
          Scheduled generations are projected forward from each active schedule's next run (at most 60 per
          schedule), so very frequent schedules may not fill the whole range.
        </p>
      )}
    </>
  );
}
