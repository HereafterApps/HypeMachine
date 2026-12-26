// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, type Campaign, type CampaignTemplate, type PersonaListItem, type ProductListItem, type PublicAccount, type Templates } from '../api';
import {
  BasicsFields,
  EMPTY_CAMPAIGN_FORM,
  EMPTY_GUARDRAIL_FORM,
  GuardrailFields,
  StrategyFields,
  campaignFormProblem,
  campaignPayload,
  guardrailPayload,
  guestProblem,
  type CampaignForm,
  type GuardrailForm,
} from '../components/CampaignFields';
import {
  ScheduleFields,
  TimezoneDatalist,
  describeCadence,
  describeQuietHours,
  newScheduleDraft,
  schedulePayload,
  scheduleProblem,
  type ScheduleDraft,
} from '../components/ScheduleFields';
import {
  SourceFields,
  newSourceDraft,
  sourcePayload,
  sourceProblem,
  type SourceDraft,
} from '../components/SourceFields';
import { Stepper } from '../components/Stepper';
import { ErrorBox, PlatformBadge, errorMessage, useLoad } from '../components/util';
import {
  CAMPAIGN_TYPES,
  DIRECTNESS_LEVELS,
  OPTIMIZATION_TARGETS,
  PLUG_FREQUENCIES,
  SCHEDULE_CONTENT_TYPES,
  TARGET_PLATFORMS,
} from '../lib/enums';
import { joinLines, label } from '../lib/format';

const STEPS = [
  { key: 'basics', label: 'Basics' },
  { key: 'strategy', label: 'Strategy' },
  { key: 'sources', label: 'Source material' },
  { key: 'schedules', label: 'Schedules' },
  { key: 'guardrails', label: 'Guardrails' },
] as const;
type StepKey = (typeof STEPS)[number]['key'];

const oneOf = (value: string | undefined, allowed: readonly string[], fallback: string) =>
  value && allowed.includes(value) ? value : fallback;

/** Fields a template fills with facts about its own example product. */
const NO_PRODUCT_TEXT = {
  subject: '',
  targetAudience: '',
  productName: '',
  productDescription: '',
  productUrl: '',
  mainMessage: '',
  productLine: '',
} as const;

/** The API reports a duplicate name as a raw database error; say it plainly instead. */
function friendlyCreateError(message: string): string {
  return /unique constraint/i.test(message)
    ? 'This persona already has a campaign with this name. Choose a different name.'
    : message;
}

/** A campaign that exists already, plus the follow-up items still to attach to it. */
interface Created {
  campaign: Campaign;
  /** Draft keys of sources / schedules that were saved. */
  saved: string[];
  /** Draft key to error text for the ones that failed. */
  failures: Record<string, string>;
}

/**
 * Campaign setup wizard (product-plan section 6.7, build-spec Screen 2).
 * Nothing is saved until "Create campaign". The campaign is created once;
 * its sources and schedules are attached afterwards, and if one of those
 * calls fails the wizard stays on the created campaign and retries only what
 * is missing, so a resubmit can never create a duplicate campaign.
 */
export function NewCampaignPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const personas = useLoad(() => api.get<PersonaListItem[]>('/personas'));
  const products = useLoad(() => api.get<ProductListItem[]>('/products'));
  const templates = useLoad(() => api.get<Templates>('/templates'));

  const [step, setStep] = useState<StepKey>('basics');
  const [form, setForm] = useState<CampaignForm>({ 
    ...EMPTY_CAMPAIGN_FORM,
    personaId: params.get('personaId') ?? '',
    productId: params.get('productId') ?? '',
  });
  const accounts = useLoad<PublicAccount[] | null>(
    () => (form.personaId ? api.get<PublicAccount[]>(`/personas/${form.personaId}/accounts`) : Promise.resolve(null)),
    [form.personaId],
  );
  const [guardrails, setGuardrails] = useState<GuardrailForm>(EMPTY_GUARDRAIL_FORM);
  const [sources, setSources] = useState<SourceDraft[]>([]);
  const [schedules, setSchedules] = useState<ScheduleDraft[]>([]);
  const [sourceDraft, setSourceDraft] = useState<SourceDraft>(() => newSourceDraft());
  const [scheduleDraft, setScheduleDraft] = useState<ScheduleDraft>(() => newScheduleDraft());
  const [templateKey, setTemplateKey] = useState('');
  const [rowError, setRowError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);

  const isDebunk = form.campaignType === 'DEBUNK';
  // Something typed into the source editor that was never added to the list.
  const sourceDraftDirty = Boolean(
    sourceDraft.title.trim() || sourceDraft.content.trim() || sourceDraft.url.trim() || sourceDraft.fileUrl,
  );
  /** Without this, a template's example product would override the chosen one. */
  const templateFits = (template: CampaignTemplate | undefined, productId: string) =>
    !template?.values.productName ||
    !productId ||
    products.data?.find((product) => product.id === productId)?.name === template.values.productName;
  const patch = (changes: Partial<CampaignForm>) => {
    const template = templates.data?.campaigns.find((t) => t.key === templateKey);
    const clear = changes.productId !== undefined && !templateFits(template, changes.productId);
    setForm((current) => ({ ...current, ...(clear ? NO_PRODUCT_TEXT : {}), ...changes }));
  };

  const applyTemplate = (template: CampaignTemplate | undefined) => {
    setTemplateKey(template?.key ?? '');
    if (!template) return;
    const values = template.values;
    setForm((current) => ({
      ...current,
      // A template without a name keeps whatever was typed already.
      name: values.name || current.name,
      campaignType: oneOf(values.campaignType, CAMPAIGN_TYPES, 'CUSTOM'),
      objective: values.objective,
      subject: values.subject,
      targetAudience: values.targetAudience,
      productName: values.productName,
      productDescription: values.productDescription,
      productUrl: values.productUrl,
      directnessLevel: oneOf(values.directnessLevel, DIRECTNESS_LEVELS, 'CASUAL'),
      plugFrequency: oneOf(values.plugFrequency, PLUG_FREQUENCIES, 'WHEN_NATURAL'),
      plugPercentage: values.plugPercentage != null ? String(values.plugPercentage) : current.plugPercentage,
      mainMessage: values.mainMessage,
      productLine: values.productLine,
      optimizationTarget: oneOf(values.optimizationTarget, OPTIMIZATION_TARGETS, 'REACH'),
      ...(templateFits(template, current.productId) ? {} : NO_PRODUCT_TEXT),
    }));
    setGuardrails((current) => ({
      ...current,
      allowedTopics: joinLines(template.guardrails.allowedTopics),
      bannedTopics: joinLines(template.guardrails.bannedTopics),
      allowedClaims: joinLines(template.guardrails.allowedClaims),
      bannedClaims: joinLines(template.guardrails.bannedClaims),
      wordsToAvoid: joinLines(template.guardrails.wordsToAvoid),
    }));
    setSchedules(
      template.schedules.map((schedule) =>
        newScheduleDraft({
          platform: oneOf(schedule.platform, TARGET_PLATFORMS, 'X'),
          contentType: oneOf(schedule.contentType, SCHEDULE_CONTENT_TYPES, 'TEXT_POST'),
          cadenceType: schedule.cadenceType,
          intervalMinutes: schedule.intervalMinutes != null ? String(schedule.intervalMinutes) : '720',
          cronExpression: schedule.cronExpression ?? '0 19 * * *',
          maxDailyCount: schedule.maxDailyCount != null ? String(schedule.maxDailyCount) : '',
        }),
      ),
    );
  };

  const goTo = (next: StepKey) => {
    setRowError(null);
    setError(null);
    setStep(next);
  };
  const stepIndex = STEPS.findIndex((s) => s.key === step);
  const previous = STEPS[stepIndex - 1]?.key;
  const next = STEPS[stepIndex + 1]?.key;

  const addSource = () => {
    const problem = sourceProblem(sourceDraft);
    if (problem) {
      setRowError(problem);
      return;
    }
    setRowError(null);
    setSources((list) => [...list, sourceDraft]);
    setSourceDraft(newSourceDraft({ type: sourceDraft.type }));
  };

  const addSchedule = () => {
    const problem = scheduleProblem(scheduleDraft);
    if (problem) {
      setRowError(problem);
      return;
    }
    setRowError(null);
    setSchedules((list) => [...list, scheduleDraft]);
    setScheduleDraft(newScheduleDraft({ timezone: scheduleDraft.timezone }));
  };

  /**
   * Creates the campaign (once), then attaches whatever sources and schedules
   * are not saved yet. Safe to call again after a partial failure.
   */
  const submit = async () => {
    const problem = campaignFormProblem(form);
    if (!created && problem) {
      setError(problem);
      if (problem === guestProblem(form)) setStep('strategy');
      else if (step !== 'basics' && step !== 'strategy') setStep('basics');
      return;
    }
    setBusy(true);
    setError(null);
    let state = created;
    try {
      if (!state) {
        const campaign = await api.post<Campaign>('/campaigns', {
          ...campaignPayload(form),
          guardrails: guardrailPayload(guardrails),
        });
        state = { campaign, saved: [], failures: {} };
        setCreated(state);
      }
    } catch (e) {
      setError(friendlyCreateError(errorMessage(e)));
      setBusy(false);
      return;
    }

    const campaignId = state.campaign.id;
    const saved = [...state.saved];
    const failures: Record<string, string> = {};
    // DEBUNK topics are human-picked per item (build-spec section 7.1): no auto schedules.
    const pending: { key: string; run: () => Promise<unknown> }[] = [
      ...sources.map((source) => ({
        key: source.key,
        run: () => api.post(`/campaigns/${campaignId}/sources`, sourcePayload(source)),
      })),
      ...(isDebunk
        ? []
        : schedules.map((schedule) => ({
            key: schedule.key,
            run: () => api.post(`/campaigns/${campaignId}/schedules`, schedulePayload(schedule)),
          }))),
    ].filter((item) => !saved.includes(item.key));

    for (const item of pending) {
      try {
        await item.run();
        saved.push(item.key);
      } catch (e) {
        failures[item.key] = errorMessage(e);
      }
    }
    setBusy(false);
    if (Object.keys(failures).length === 0) {
      navigate(`/campaigns/${campaignId}`);
      return;
    }
    setCreated({ campaign: state.campaign, saved, failures });
  };

  const scheduleSummary = (schedule: ScheduleDraft) =>
    [
      label(schedule.contentType),
      describeCadence({
        cadenceType: schedule.cadenceType,
        intervalMinutes: Number(schedule.intervalMinutes) || null,
        cronExpression: schedule.cronExpression,
        timezone: schedule.timezone,
      }),
      schedule.maxDailyCount ? `max ${schedule.maxDailyCount} per day` : null,
      describeQuietHours(
        schedule.quietHoursStart === '' ? null : Number(schedule.quietHoursStart),
        schedule.quietHoursEnd === '' ? null : Number(schedule.quietHoursEnd),
        schedule.timezone,
      ),
    ]
      .filter(Boolean)
      .join(' - ');

  // ---------- after the campaign exists: finish the leftovers ----------
  if (created) {
    const failedSources = sources.filter((source) => created.failures[source.key]);
    const failedSchedules = schedules.filter((schedule) => created.failures[schedule.key]);
    const remaining = failedSources.length + failedSchedules.length;
    return (
      <>
        <div className="page-head">
          <h1>Campaign created: {created.campaign.name}</h1>
        </div>
        <div className="card stack" style={{ maxWidth: 820 }}>
          {remaining > 0 ? (
            <div className="warnbox">
              The campaign was created, but {remaining} item(s) could not be added. The campaign is saved, so
              nothing is lost: retry below, drop the failing items, or add them later from the campaign page.
            </div>
          ) : (
            <div className="okbox">The campaign is saved and nothing else is waiting. Open it to continue.</div>
          )}
          {failedSources.map((source) => (
            <div key={source.key} className="errbox">
              <div className="row-between">
                <strong>Source: {source.title}</strong>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => setSources((list) => list.filter((s) => s.key !== source.key))}
                >
                  Drop this source
                </button>
              </div>
              {created.failures[source.key]}
            </div>
          ))}
          {failedSchedules.map((schedule) => (
            <div key={schedule.key} className="errbox">
              <div className="row-between">
                <strong>Schedule: {scheduleSummary(schedule)}</strong>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => setSchedules((list) => list.filter((s) => s.key !== schedule.key))}
                >
                  Drop this schedule
                </button>
              </div>
              {created.failures[schedule.key]}
            </div>
          ))}
          <ErrorBox message={error} />
          <div className="row">
            {remaining > 0 && (
              <button type="button" disabled={busy} onClick={submit}>
                {busy ? 'Retrying...' : `Retry ${remaining} remaining item(s)`}
              </button>
            )}
            <Link className={remaining > 0 ? 'button secondary' : 'button'} to={`/campaigns/${created.campaign.id}`}>
              Open the campaign
            </Link>
          </div>
        </div>
      </>
    );
  }

  // ---------- the wizard ----------
  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumbs">
            <Link to="/campaigns">Campaigns</Link>
          </div>
          <h1>New campaign</h1>
        </div>
      </div>

      <Stepper
        steps={STEPS.map((s, index) => ({ key: s.key, label: s.label, done: index < stepIndex }))}
        current={step}
        onSelect={(key) => goTo(key as StepKey)}
      />
      <TimezoneDatalist />

      <div className="card stack wizard-card">
        {step === 'basics' && (
          <>
            <div className="template-picker">
              <div className="card-title">Start from a template</div>
              <ErrorBox message={templates.error ? `Templates could not be loaded: ${templates.error}` : null} />
              <div className="choice-grid">
                <button
                  type="button"
                  className={`choice${templateKey === '' ? ' selected' : ''}`}
                  onClick={() => applyTemplate(undefined)}
                >
                  <strong>Blank</strong>
                  <span className="small muted">Fill in every field yourself.</span>
                </button>
                {templates.data?.campaigns.map((template) => (
                  <button
                    type="button"
                    key={template.key}
                    className={`choice${templateKey === template.key ? ' selected' : ''}`}
                    onClick={() => applyTemplate(template)}
                  >
                    <strong>{template.label}</strong>
                    <span className="small muted">{template.summary}</span>
                  </button>
                ))}
              </div>
            </div>
            <ErrorBox message={personas.error ? `Personas could not be loaded: ${personas.error}` : null} />
            {personas.data?.length === 0 && (
              <div className="warnbox">
                There is no persona yet, and a campaign needs one. <Link to="/personas/new">Create a persona first</Link>.
              </div>
            )}
            <ErrorBox message={products.error ?? accounts.error} />
            {products.data?.length === 0 && (
              <div className="infobox">
                No product yet. <Link to="/products/new">Add one</Link> to reuse its facts, budget and accounts in every
                campaign.
              </div>
            )}
            <BasicsFields
              form={form}
              onChange={patch}
              personas={personas.data ?? []}
              products={products.data ?? []}
              accounts={accounts.loading ? undefined : (accounts.data ?? undefined)}
            />
          </>
        )}

        {step === 'strategy' && <StrategyFields form={form} onChange={patch} personas={personas.data ?? []} />}

        {step === 'sources' && (
          <>
            <p className="small muted" style={{ margin: 0 }}>
              Source material is what the generator knows about the product or topic: notes, links and files.
              Add as many as you like; this step is optional.
            </p>
            {sources.length > 0 && (
              <div className="stack">
                {sources.map((source) => (
                  <div key={source.key} className="list-row">
                    <span className="badge">{label(source.type)}</span>
                    <strong>{source.title}</strong>
                    <span className="muted small grow ellipsis">
                      {[source.content && 'notes', source.url && 'link', source.fileUrl && `file ${source.fileName}`]
                        .filter(Boolean)
                        .join(', ')}
                    </span>
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => setSources((list) => list.filter((s) => s.key !== source.key))}
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="subcard stack">
              <div className="card-title">Add a source</div>
              <SourceFields draft={sourceDraft} onChange={(changes) => setSourceDraft((d) => ({ ...d, ...changes }))} />
              <ErrorBox message={rowError} />
              <div>
                <button type="button" className="secondary" onClick={addSource}>
                  Add source to the list
                </button>
              </div>
            </div>
          </>
        )}

        {step === 'schedules' &&
          (isDebunk ? (
            <div className="infobox">
              <div className="box-title">Schedules are not available for Debunk campaigns</div>
              A human picks every debunk topic, one item at a time, so there is no automated cadence. After
              creating the campaign, generate each item from its page by entering the specific claim to check.
            </div>
          ) : (
            <>
              <p className="small muted" style={{ margin: 0 }}>
                Each schedule generates one kind of draft for one platform on a cadence. Drafts always wait in
                the approval queue; nothing is posted on its own.
              </p>
              {schedules.length === 0 && (
                <div className="infobox">
                  No schedules yet. Without one, this campaign only generates when you click Generate on its page.
                </div>
              )}
              {schedules.map((schedule) => (
                <div key={schedule.key} className="list-row">
                  <PlatformBadge platform={schedule.platform} />
                  <span className="grow">{scheduleSummary(schedule)}</span>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => setSchedules((list) => list.filter((s) => s.key !== schedule.key))}
                  >
                    Remove
                  </button>
                </div>
              ))}
              <div className="subcard stack">
                <div className="card-title">Add a schedule</div>
                <ScheduleFields draft={scheduleDraft} onChange={(changes) => setScheduleDraft((d) => ({ ...d, ...changes }))} />
                <ErrorBox message={rowError} />
                <div>
                  <button type="button" className="secondary" onClick={addSchedule}>
                    Add schedule to the list
                  </button>
                </div>
              </div>
            </>
          ))}

        {step === 'guardrails' && (
          <>
            <GuardrailFields form={guardrails} onChange={(changes) => setGuardrails((g) => ({ ...g, ...changes }))} />
            <div className="subcard">
              <div className="card-title">Ready to create</div>
              <p className="small" style={{ margin: 0 }}>
                {form.name.trim() || 'Unnamed campaign'} - {label(form.campaignType)} - {sources.length} source(s)
                {isDebunk ? ', no schedules (Debunk)' : `, ${schedules.length} schedule(s)`}
              </p>
              {sourceDraftDirty && (
                <p className="note">
                  The source you started typing in step 3 is not on the list yet, so it will not be saved.{' '}
                  <button type="button" className="link-button" onClick={() => goTo('sources')}>
                    Go back and add it
                  </button>
                </p>
              )}
              {!isDebunk && schedules.length === 0 && (
                <p className="note">
                  No schedule is on the list, so this campaign will only generate when you ask it to.{' '}
                  <button type="button" className="link-button" onClick={() => goTo('schedules')}>
                    Add a schedule
                  </button>
                </p>
              )}
            </div>
          </>
        )}

        <ErrorBox message={error} />
        <div className="wizard-nav">
          {previous && (
            <button type="button" className="secondary" disabled={busy} onClick={() => goTo(previous)}>
              Back
            </button>
          )}
          {next ? (
            <button type="button" onClick={() => goTo(next)}>
              Continue to {STEPS[stepIndex + 1]?.label.toLowerCase()}
            </button>
          ) : (
            <button type="button" disabled={busy} onClick={submit}>
              {busy ? 'Creating...' : 'Create campaign'}
            </button>
          )}
        </div>
      </div>
    </>
  );
}
