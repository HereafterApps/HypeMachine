// Copyright (c) 2026 Raahil Kulshreshtha

import type { Campaign, GuardrailConfig, Product, PublicAccount } from '../api';
import {
  AGGRESSION_LEVELS,
  CAMPAIGN_FORMATS,
  CAMPAIGN_TYPES,
  DIRECTNESS_LEVELS,
  DUO_FORMATS,
  MISSION_CAMPAIGN_TYPES,
  MISSION_OPTIMIZATION_TARGETS,
  OPTIMIZATION_TARGETS,
  PLUG_FREQUENCIES,
} from '../lib/enums';
import { formatHandle, fromDateInput, joinLines, label, platformLabel, splitLines, toDateInput } from '../lib/format';
import { readCompetitorRules } from '../lib/narrow';
import { Check, EnumSelect, Field } from './Field';

// ---------- basics + strategy ----------

export interface CampaignForm {
  personaId: string;
  /** Empty means no product. */
  productId: string;
  formats: string[];
  /** Second character for debates and skits; empty means none. */
  guestPersonaId: string;
  /** Empty means any account the product may use. */
  accountIds: string[];
  name: string;
  campaignType: string;
  objective: string;
  targetAudience: string;
  productName: string;
  productDescription: string;
  productUrl: string;
  subject: string;
  /** Date input values (local calendar days). */
  startDate: string;
  endDate: string;
  mainMessage: string;
  productLine: string;
  directnessLevel: string;
  plugFrequency: string;
  plugPercentage: string;
  optimizationTarget: string;
  primaryKpi: string;
  /** One per line. */
  secondaryKpis: string;
}

export const EMPTY_CAMPAIGN_FORM: CampaignForm = {
  personaId: '',
  productId: '',
  formats: [],
  guestPersonaId: '',
  accountIds: [],
  name: '',
  campaignType: 'PRODUCT_HYPE',
  objective: '',
  targetAudience: '',
  productName: '',
  productDescription: '',
  productUrl: '',
  subject: '',
  startDate: '',
  endDate: '',
  mainMessage: '',
  productLine: '',
  directnessLevel: 'CASUAL',
  plugFrequency: 'WHEN_NATURAL',
  plugPercentage: '50',
  optimizationTarget: 'REACH',
  primaryKpi: '',
  secondaryKpis: '',
};

export function campaignToForm(campaign: Campaign & { accounts: { accountId: string }[] }): CampaignForm {
  return {
    personaId: campaign.personaId,
    productId: campaign.productId ?? '',
    formats: campaign.formats,
    guestPersonaId: campaign.guestPersonaId ?? '',
    accountIds: campaign.accounts.map((entry) => entry.accountId),
    name: campaign.name,
    campaignType: campaign.campaignType,
    objective: campaign.objective,
    targetAudience: campaign.targetAudience ?? '',
    productName: campaign.productName ?? '',
    productDescription: campaign.productDescription ?? '',
    productUrl: campaign.productUrl ?? '',
    subject: campaign.subject ?? '',
    startDate: toDateInput(campaign.startDate),
    endDate: toDateInput(campaign.endDate),
    mainMessage: campaign.mainMessage ?? '',
    productLine: campaign.productLine ?? '',
    directnessLevel: campaign.directnessLevel,
    plugFrequency: campaign.plugFrequency,
    plugPercentage: campaign.plugPercentage != null ? String(campaign.plugPercentage) : '50',
    optimizationTarget: campaign.optimizationTarget,
    primaryKpi: campaign.primaryKpi ?? '',
    secondaryKpis: joinLines(campaign.secondaryKpis),
  };
}

export function isMissionType(campaignType: string): boolean {
  return MISSION_CAMPAIGN_TYPES.includes(campaignType);
}

/** Optimization targets a campaign type may use (mission types are locked, build-spec section 2.7). */
export function targetsFor(campaignType: string): readonly string[] {
  return isMissionType(campaignType) ? MISSION_OPTIMIZATION_TARGETS : OPTIMIZATION_TARGETS;
}

/** The target that will actually be saved: a locked type never keeps a reach / engagement target. */
export function effectiveTarget(form: CampaignForm): string {
  const allowed = targetsFor(form.campaignType);
  return allowed.includes(form.optimizationTarget) ? form.optimizationTarget : (allowed[0] ?? 'CLARITY');
}

export function usesTwoCharacters(form: CampaignForm): boolean {
  return form.formats.some((format) => DUO_FORMATS.includes(format));
}

/** What is wrong with the second character, a choice made in the strategy fields. */
export function guestProblem(form: CampaignForm): string | null {
  if (!usesTwoCharacters(form)) return null;
  if (isMissionType(form.campaignType)) return `${label(form.campaignType)} campaigns cannot use debates or skits.`;
  if (!form.guestPersonaId) return 'Debates and skits need a second character.';
  if (form.guestPersonaId === form.personaId) return 'The second character must be a different one.';
  return null;
}

export function campaignFormProblem(form: CampaignForm): string | null {
  if (!form.personaId) return 'Pick the persona that runs this campaign.';
  if (!form.name.trim()) return 'Give the campaign a name.';
  if (form.startDate && form.endDate && form.endDate < form.startDate) return 'The end date is before the start date.';
  if (form.plugFrequency === 'CUSTOM_PERCENTAGE') {
    const percent = Number(form.plugPercentage);
    if (!Number.isInteger(percent) || percent < 0 || percent > 100) {
      return 'Plug percentage must be a whole number from 0 to 100.';
    }
  }
  return guestProblem(form);
}

const OPTIONAL_TEXT = [
  'targetAudience',
  'productName',
  'productDescription',
  'productUrl',
  'subject',
  'mainMessage',
  'productLine',
  'primaryKpi',
] as const;

/**
 * Request body for POST /campaigns (no `original`) or PATCH /campaigns/:id.
 *
 * The API accepts strings but not null for optional text, so a field is
 * cleared by sending an empty string. Two exceptions are never sent empty:
 * - subject: an empty (instead of missing) subject would switch off the
 *   fallback to the product name in the cross-persona coordination check.
 * - dates: the API cannot clear a date once it is set.
 */
export function campaignPayload(form: CampaignForm, original?: Campaign): Record<string, unknown> {
  const body: Record<string, unknown> = {
    name: form.name.trim(),
    productId: form.productId || null,
    formats: form.formats,
    guestPersonaId: usesTwoCharacters(form) ? form.guestPersonaId : null,
    accountIds: form.accountIds,
    campaignType: form.campaignType,
    objective: form.objective.trim(),
    optimizationTarget: effectiveTarget(form),
    directnessLevel: form.directnessLevel,
    plugFrequency: form.plugFrequency,
    secondaryKpis: splitLines(form.secondaryKpis),
  };
  if (!original) body.personaId = form.personaId;
  for (const key of OPTIONAL_TEXT) {
    const value = form[key].trim();
    if (value) body[key] = value;
    else if (original && original[key] && key !== 'subject') body[key] = '';
  }
  if (form.plugFrequency === 'CUSTOM_PERCENTAGE') body.plugPercentage = Number(form.plugPercentage);
  const start = form.startDate ? fromDateInput(form.startDate) : null;
  // The end date is inclusive: the campaign runs through the end of that day.
  const end = form.endDate ? fromDateInput(form.endDate, true) : null;
  if (start) body.startDate = start;
  if (end) body.endDate = end;
  return body;
}

type FormProps = {
  form: CampaignForm;
  onChange: (patch: Partial<CampaignForm>) => void;
  /** Set when editing an existing campaign (some fields cannot be cleared once set). */
  original?: Campaign;
};

export function DebunkWarning() {
  return (
    <div className="warnbox">
      Debunk campaigns: no advocacy. Content ends at "is this claim accurate?". Every debunk topic is
      picked by a human per item (no automated schedules), and every item needs a primary-source
      citation before it can be approved.
    </div>
  );
}

/** Adds or removes one value of a checkbox group. */
function toggled(values: string[], value: string, on: boolean): string[] {
  return on ? [...values, value] : values.filter((v) => v !== value);
}

/** Which of the character's accounts this campaign posts to. */
function AccountChoice({ form, onChange, accounts }: FormProps & { accounts: PublicAccount[] }) {
  if (accounts.length === 0) {
    return (
      <p className="note" style={{ margin: 0 }}>
        This persona has no linked accounts yet. Approved posts are exported for you to upload by hand.
      </p>
    );
  }
  return (
    <fieldset className="check-group">
      <legend>Accounts to post to</legend>
      {accounts.map((account) => (
        <Check
          key={account.id}
          checked={form.accountIds.includes(account.id)}
          onChange={(on) => onChange({ accountIds: toggled(form.accountIds, account.id, on) })}
        >
          {platformLabel(account.platform)} {formatHandle(account.handle)}
        </Check>
      ))}
      <span className="hint">
        Leave all empty to use any account the product is allowed to use. Picking one here also allows the
        product to use it.
      </span>
    </fieldset>
  );
}

export function BasicsFields({
  form,
  onChange,
  original,
  personas,
  products,
  accounts,
}: FormProps & {
  products: Product[];
  /** Accounts of the chosen persona; undefined while none is chosen or they are loading. */
  accounts?: PublicAccount[];
  /** Persona choices; omit when the persona is fixed (editing). */
  personas?: { id: string; name: string; status: string }[];
}) {
  const canonical = CAMPAIGN_TYPES.slice(0, 4);
  const legacy = CAMPAIGN_TYPES.slice(4);
  const product = products.find((entry) => entry.id === form.productId);
  // With a product, these only hold what this campaign says differently.
  const productFields = (
    <>
      <Field label="Target audience">
        <input
          value={form.targetAudience}
          onChange={(e) => onChange({ targetAudience: e.target.value })}
          placeholder={product ? (product.targetAudience ?? '') : 'parents, students, teachers'}
        />
      </Field>
      <div className="form-row">
        <Field label="Product or topic name" style={{ flex: 1 }}>
          <input
            value={form.productName}
            onChange={(e) => onChange({ productName: e.target.value })}
            placeholder={product?.name}
          />
        </Field>
        <Field label="Product URL" style={{ flex: 1 }}>
          <input
            value={form.productUrl}
            onChange={(e) => onChange({ productUrl: e.target.value })}
            placeholder={product?.url ?? 'https://'}
          />
        </Field>
      </div>
      <Field label="Product or topic description">
        <textarea
          rows={2}
          value={form.productDescription}
          onChange={(e) => onChange({ productDescription: e.target.value })}
          placeholder={product?.description}
        />
      </Field>
    </>
  );
  const overrides = [form.targetAudience, form.productName, form.productUrl, form.productDescription].filter((v) =>
    v.trim(),
  ).length;
  return (
    <>
      <Field label="Product" hint="Its facts, brand voice, budget and accounts apply to this campaign.">
        <select value={form.productId} onChange={(e) => onChange({ productId: e.target.value })}>
          <option value="">No product</option>
          {products.map((entry) => (
            <option key={entry.id} value={entry.id} disabled={entry.status === 'ARCHIVED'}>
              {entry.name}
              {entry.status !== 'ACTIVE' ? ` (${label(entry.status).toLowerCase()})` : ''}
            </option>
          ))}
        </select>
      </Field>
      {personas && (
        <Field label="Persona" required hint="The character that posts for this campaign. It cannot be changed later.">
          <select value={form.personaId} onChange={(e) => onChange({ personaId: e.target.value, accountIds: [] })}>
            <option value="">Select a persona</option>
            {personas.map((persona) => (
              <option key={persona.id} value={persona.id} disabled={persona.status === 'ARCHIVED'}>
                {persona.name}
                {persona.status !== 'ACTIVE' ? ` (${label(persona.status).toLowerCase()})` : ''}
              </option>
            ))}
          </select>
        </Field>
      )}
      <div className="form-row">
        <Field label="Campaign name" required style={{ flex: 2 }}>
          <input value={form.name} onChange={(e) => onChange({ name: e.target.value })} placeholder="GuidedGenius Launch" />
        </Field>
        <Field label="Type" style={{ flex: 1 }}>
          <select value={form.campaignType} onChange={(e) => onChange({ campaignType: e.target.value })}>
            <optgroup label="Main types">
              {canonical.map((type) => (
                <option key={type} value={type}>
                  {label(type)}
                </option>
              ))}
            </optgroup>
            <optgroup label="Other types">
              {legacy.map((type) => (
                <option key={type} value={type}>
                  {label(type)}
                </option>
              ))}
            </optgroup>
          </select>
        </Field>
      </div>
      {form.campaignType === 'DEBUNK' && <DebunkWarning />}
      {isMissionType(form.campaignType) && form.campaignType !== 'DEBUNK' && (
        <div className="infobox">
          Mission campaign: it is never optimized for raw reach or engagement, only for clarity or completion.
        </div>
      )}
      <Field label="Objective" hint="What this campaign should achieve, in one sentence.">
        <input
          value={form.objective}
          onChange={(e) => onChange({ objective: e.target.value })}
          placeholder="Get people curious about the app"
        />
      </Field>
      {product ? (
        <details open={overrides > 0 || undefined}>
          <summary>Say something different from {product.name} in this campaign ({overrides} set)</summary>
          <div className="stack" style={{ marginTop: 12 }}>
            {productFields}
          </div>
        </details>
      ) : (
        productFields
      )}
      {accounts && <AccountChoice form={form} onChange={onChange} accounts={accounts} />}
      <Field
        label="Subject"
        hint={
          original?.subject && !form.subject.trim()
            ? 'A subject cannot be cleared once set; the saved one stays. Type a new subject to change it.'
            : 'Coordination key: two different personas cannot run active campaigns on the same subject at once. Defaults to the product name.'
        }
      >
        <input value={form.subject} onChange={(e) => onChange({ subject: e.target.value })} placeholder="GuidedGenius" />
      </Field>
      <div className="form-row">
        <Field
          label="Start date"
          style={{ flex: 1 }}
          hint={original?.startDate && !form.startDate ? 'A date cannot be cleared once set; the saved one stays.' : undefined}
        >
          <input type="date" value={form.startDate} onChange={(e) => onChange({ startDate: e.target.value })} />
        </Field>
        <Field
          label="End date"
          style={{ flex: 1 }}
          hint={
            original?.endDate && !form.endDate
              ? 'A date cannot be cleared once set; the saved one stays.'
              : 'Optional. Scheduled generation stops after this day.'
          }
        >
          <input type="date" value={form.endDate} onChange={(e) => onChange({ endDate: e.target.value })} />
        </Field>
      </div>
    </>
  );
}

export function StrategyFields({
  form,
  onChange,
  personas,
}: FormProps & { personas: { id: string; name: string; status: string }[] }) {
  const mission = isMissionType(form.campaignType);
  return (
    <>
      <fieldset className="check-group">
        <legend>Kinds of post</legend>
        {CAMPAIGN_FORMATS.map((format) => (
          <Check
            key={format}
            checked={form.formats.includes(format)}
            // Still clickable when ticked, so a type change never leaves it stuck.
            disabled={mission && DUO_FORMATS.includes(format) && !form.formats.includes(format)}
            onChange={(on) => onChange({ formats: toggled(form.formats, format, on) })}
          >
            {label(format)}
          </Check>
        ))}
        <span className="hint">
          The campaign takes turns between the ones you tick. Leave all empty for no fixed kind. Teasers and launch
          posts come from the countdown planner. Debates and skits put two characters in one short video.
        </span>
      </fieldset>
      {usesTwoCharacters(form) && (
        <Field
          label="Second character"
          required
          hint={
            personas.some((persona) => persona.id !== form.personaId)
              ? "Appears in the video and is labelled as AI too. Posts still go out only on the main persona's accounts."
              : 'There is only one persona so far. Create another one on the Personas page first.'
          }
        >
          <select value={form.guestPersonaId} onChange={(e) => onChange({ guestPersonaId: e.target.value })}>
            <option value="">Select a character</option>
            {personas
              .filter((persona) => persona.id !== form.personaId)
              .map((persona) => (
                <option key={persona.id} value={persona.id} disabled={persona.status === 'ARCHIVED'}>
                  {persona.name}
                  {persona.status !== 'ACTIVE' ? ` (${label(persona.status).toLowerCase()})` : ''}
                </option>
              ))}
          </select>
        </Field>
      )}
      <Field label="Main message" hint="The one idea every post should leave behind.">
        <textarea rows={2} value={form.mainMessage} onChange={(e) => onChange({ mainMessage: e.target.value })} />
      </Field>
      <Field label="Product line" hint="How the persona mentions the product, in their own words.">
        <textarea rows={2} value={form.productLine} onChange={(e) => onChange({ productLine: e.target.value })} />
      </Field>
      <div className="form-row">
        <Field label="Directness" hint="How openly the product is mentioned." style={{ flex: 1 }}>
          <EnumSelect value={form.directnessLevel} options={DIRECTNESS_LEVELS} onChange={(directnessLevel) => onChange({ directnessLevel })} />
        </Field>
        <Field label="Plug frequency" hint="How often a post mentions the product." style={{ flex: 1 }}>
          <EnumSelect value={form.plugFrequency} options={PLUG_FREQUENCIES} onChange={(plugFrequency) => onChange({ plugFrequency })} />
        </Field>
        {form.plugFrequency === 'CUSTOM_PERCENTAGE' && (
          <Field label="Plug percentage" hint="Share of posts with a plug, 0 to 100." style={{ flex: 1 }}>
            <input
              type="number"
              min={0}
              max={100}
              step={1}
              value={form.plugPercentage}
              onChange={(e) => onChange({ plugPercentage: e.target.value })}
            />
          </Field>
        )}
      </div>
      <Field
        label="Optimize for"
        hint={
          mission
            ? `Locked to clarity or completion for ${label(form.campaignType)} campaigns: the learning loop must not chase reach or engagement here.`
            : 'What the learning loop tries to improve.'
        }
      >
        <EnumSelect
          value={effectiveTarget(form)}
          options={targetsFor(form.campaignType)}
          onChange={(optimizationTarget) => onChange({ optimizationTarget })}
        />
      </Field>
      <div className="form-row">
        <Field label="Primary KPI" hint="Optional." style={{ flex: 1 }}>
          <input value={form.primaryKpi} onChange={(e) => onChange({ primaryKpi: e.target.value })} placeholder="views" />
        </Field>
        <Field label="Secondary KPIs" hint="Optional, one per line." style={{ flex: 1 }}>
          <textarea rows={2} value={form.secondaryKpis} onChange={(e) => onChange({ secondaryKpis: e.target.value })} />
        </Field>
      </div>
    </>
  );
}

// ---------- guardrails ----------

export interface GuardrailForm {
  allowedTopics: string;
  bannedTopics: string;
  allowedClaims: string;
  bannedClaims: string;
  requiredDisclosures: string;
  wordsToAvoid: string;
  aggressionLevel: string;
  competitorNames: string;
  allowCompetitorMentions: boolean;
}

export const EMPTY_GUARDRAIL_FORM: GuardrailForm = {
  allowedTopics: '',
  bannedTopics: '',
  allowedClaims: '',
  bannedClaims: '',
  requiredDisclosures: '',
  wordsToAvoid: '',
  aggressionLevel: 'NORMAL',
  competitorNames: '',
  allowCompetitorMentions: false,
};

export function guardrailsToForm(config: GuardrailConfig | null | undefined): GuardrailForm {
  if (!config) return EMPTY_GUARDRAIL_FORM;
  const competitors = readCompetitorRules(config);
  return {
    allowedTopics: joinLines(config.allowedTopics),
    bannedTopics: joinLines(config.bannedTopics),
    allowedClaims: joinLines(config.allowedClaims),
    bannedClaims: joinLines(config.bannedClaims),
    requiredDisclosures: joinLines(config.requiredDisclosures),
    wordsToAvoid: joinLines(config.wordsToAvoid),
    aggressionLevel: config.aggressionLevel,
    competitorNames: joinLines(competitors.names),
    allowCompetitorMentions: competitors.allowCompetitorMentions,
  };
}

/** The `guardrails` object of POST / PATCH /campaigns (always the full set). */
export function guardrailPayload(form: GuardrailForm) {
  return {
    allowedTopics: splitLines(form.allowedTopics),
    bannedTopics: splitLines(form.bannedTopics),
    allowedClaims: splitLines(form.allowedClaims),
    bannedClaims: splitLines(form.bannedClaims),
    requiredDisclosures: splitLines(form.requiredDisclosures),
    wordsToAvoid: splitLines(form.wordsToAvoid),
    aggressionLevel: form.aggressionLevel,
    competitorRules: {
      allowCompetitorMentions: form.allowCompetitorMentions,
      names: splitLines(form.competitorNames),
    },
  };
}

export function GuardrailFields({
  form,
  onChange,
}: {
  form: GuardrailForm;
  onChange: (patch: Partial<GuardrailForm>) => void;
}) {
  type ListKey = Exclude<keyof GuardrailForm, 'allowCompetitorMentions' | 'aggressionLevel'>;
  const list = (key: ListKey, title: string, hint: string) => (
    <Field label={title} hint={hint} style={{ flex: 1 }}>
      <textarea
        rows={3}
        value={form[key]}
        onChange={(e) => onChange({ [key]: e.target.value } as Partial<GuardrailForm>)}
      />
    </Field>
  );
  return (
    <>
      <p className="note" style={{ margin: 0 }}>
        One entry per line. Every draft is checked against these rules; a blocker keeps it out of approval
        until it is edited. The platform-wide rules (AI disclosure, no advocacy, own channels only) always apply.
      </p>
      <div className="form-row">
        {list('allowedTopics', 'Allowed topics', 'Leave empty to allow any topic that is not banned.')}
        {list('bannedTopics', 'Banned topics', 'Drafts touching these are blocked.')}
      </div>
      <div className="form-row">
        {list('allowedClaims', 'Allowed claims', 'Product claims the persona may make.')}
        {list('bannedClaims', 'Banned claims', 'Claims that must never appear.')}
      </div>
      <div className="form-row">
        {list('requiredDisclosures', 'Required disclosures', 'Text every post must carry, besides the persona disclosure.')}
        {list('wordsToAvoid', 'Words to avoid', 'Words or phrases to keep out of drafts.')}
      </div>
      <div className="form-row">
        <Field label="Aggression level" hint="How sharp the tone may get." style={{ flex: 1 }}>
          <EnumSelect value={form.aggressionLevel} options={AGGRESSION_LEVELS} onChange={(aggressionLevel) => onChange({ aggressionLevel })} />
        </Field>
        {list('competitorNames', 'Competitor names', 'Names the checks should recognize as competitors.')}
      </div>
      <Check checked={form.allowCompetitorMentions} onChange={(allowCompetitorMentions) => onChange({ allowCompetitorMentions })}>
        Allow drafts to mention these competitors by name
      </Check>
    </>
  );
}
