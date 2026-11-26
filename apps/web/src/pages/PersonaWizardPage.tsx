// Copyright (c) 2026 Raahil Kulshreshtha

import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, type Persona, type PersonaTemplate, type Templates } from '../api';
import { AccountsPanel } from '../components/AccountsPanel';
import { MemoryPanel, type StarterMemory } from '../components/MemoryPanel';
import { PersonaAssetsPanel } from '../components/PersonaAssetsPanel';
import {
  AvatarIdField,
  CameraStyleField,
  EMPTY_PERSONA_FORM,
  IdentityFields,
  MemoryEnabledField,
  PersonalityFields,
  VoiceIdField,
  personaFormProblem,
  personaPayload,
  personaToForm,
  type PersonaForm,
} from '../components/PersonaFields';
import { Stepper, type StepDef } from '../components/Stepper';
import { ErrorBox, Loading, useAction, useLoad } from '../components/util';
import { CAMERA_STYLES, PERSONA_TYPES } from '../lib/enums';

const STEPS = [
  { key: 'identity', label: 'Basic identity' },
  { key: 'personality', label: 'Personality' },
  { key: 'visual', label: 'Visual identity' },
  { key: 'voice', label: 'Voice' },
  { key: 'accounts', label: 'Platform accounts' },
  { key: 'memory', label: 'Memory' },
] as const;
type StepKey = (typeof STEPS)[number]['key'];
/** Steps that work on a saved persona and are therefore locked until it exists. */
const AFTER_CREATE: readonly StepKey[] = ['visual', 'voice', 'accounts', 'memory'];

/** The API reports a duplicate name as a raw database error; say it plainly instead. */
function friendlyCreateError(message: string): string {
  return /unique constraint/i.test(message)
    ? 'A persona with this name already exists. Choose a different name.'
    : message;
}

/**
 * Persona setup wizard (product-plan section 6.4). Steps 1 and 2 collect the
 * fields and create the persona; steps 3 to 6 then work on the saved persona
 * and can each be skipped. The persona id is kept in the URL so a reload
 * resumes the wizard instead of creating a second persona.
 */
export function PersonaWizardPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const resumeId = params.get('persona');
  const templates = useLoad(() => api.get<Templates>('/templates'));
  const save = useAction();

  const [step, setStep] = useState<StepKey>('identity');
  const [form, setForm] = useState<PersonaForm>(EMPTY_PERSONA_FORM);
  const [persona, setPersona] = useState<Persona | null>(null);
  const [templateKey, setTemplateKey] = useState('');
  const [starters, setStarters] = useState<StarterMemory[]>([]);
  const [resumeError, setResumeError] = useState<string | null>(null);

  const patch = (changes: Partial<PersonaForm>) => setForm((current) => ({ ...current, ...changes }));

  // Resume after a reload: load the persona named in the URL.
  useEffect(() => {
    if (!resumeId || persona) return;
    let cancelled = false;
    api
      .get<Persona>(`/personas/${resumeId}`)
      .then((loaded) => {
        if (cancelled) return;
        setPersona(loaded);
        setForm(personaToForm(loaded));
        setStep((current) => (current === 'identity' ? 'visual' : current));
      })
      .catch((e: unknown) => {
        if (!cancelled) setResumeError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [resumeId, persona]);

  const applyTemplate = (template: PersonaTemplate | undefined) => {
    setTemplateKey(template?.key ?? '');
    if (!template) {
      setStarters([]);
      return;
    }
    const values = template.values;
    setForm((current) => ({
      ...current,
      ...values,
      // Templates are plain strings; only keep values the API accepts.
      personaType: (PERSONA_TYPES as readonly string[]).includes(values.personaType) ? values.personaType : 'CUSTOM',
      cameraStyle: (CAMERA_STYLES as readonly string[]).includes(values.cameraStyle) ? values.cameraStyle : '',
      // A template without a name keeps whatever was typed already.
      name: values.name || current.name,
    }));
    setStarters(template.memories);
  };

  const goTo = (next: StepKey) => {
    save.reset();
    setStep(next);
  };

  /** Creates the persona the first time, updates it afterwards. */
  const saveAndContinue = async (next: StepKey | null) => {
    const problem = personaFormProblem(form);
    if (problem) {
      save.setError(problem);
      return;
    }
    const result = await save.run(() =>
      persona
        ? api.patch<Persona>(`/personas/${persona.id}`, personaPayload(form))
        : api.post<Persona>('/personas', personaPayload(form)),
    );
    if (!result.ok) {
      save.setError(friendlyCreateError(result.error));
      return;
    }
    if (!persona) {
      setPersona(result.value);
      setParams({ persona: result.value.id }, { replace: true });
    }
    if (next) setStep(next);
    else navigate(`/personas/${result.value.id}`);
  };

  const steps: StepDef[] = STEPS.map((s, index) => ({
    key: s.key,
    label: s.label,
    done: persona != null && index < STEPS.findIndex((x) => x.key === step),
    disabled: !persona && AFTER_CREATE.includes(s.key),
  }));

  const footer = (primary: string, next: StepKey | null, options: { skip?: boolean } = {}) => (
    <div className="wizard-nav">
      <button type="button" disabled={save.busy} onClick={() => saveAndContinue(next)}>
        {save.busy ? 'Saving...' : primary}
      </button>
      {options.skip && next && (
        <button type="button" className="secondary" disabled={save.busy} onClick={() => goTo(next)}>
          Skip this step
        </button>
      )}
      {persona && (
        <Link className="small" to={`/personas/${persona.id}`}>
          Finish later: open the persona page
        </Link>
      )}
    </div>
  );

  if (resumeId && !persona && !resumeError) return <Loading label="Loading the persona you were setting up..." />;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumbs">
            <Link to="/personas">Personas</Link>
          </div>
          <h1>{persona ? `Set up ${persona.name}` : 'New persona'}</h1>
        </div>
      </div>

      <ErrorBox message={resumeError ? `Could not load the persona to resume: ${resumeError}` : null} />
      <Stepper steps={steps} current={step} onSelect={(key) => goTo(key as StepKey)} />
      {!persona && (
        <p className="note">
          Steps 1 and 2 create the persona. The remaining steps add to it and can each be skipped and done
          later from the persona page.
        </p>
      )}

      <div className="card stack wizard-card">
        {step === 'identity' && (
          <>
            {!persona && (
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
                  {templates.data?.personas.map((template) => (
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
            )}
            <IdentityFields form={form} onChange={patch} />
            <ErrorBox message={save.error} />
            <div className="wizard-nav">
              {persona ? (
                <button type="button" disabled={save.busy} onClick={() => saveAndContinue('personality')}>
                  {save.busy ? 'Saving...' : 'Save and continue'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    const problem = personaFormProblem(form);
                    if (problem) save.setError(problem);
                    else goTo('personality');
                  }}
                >
                  Continue to personality
                </button>
              )}
            </div>
          </>
        )}

        {step === 'personality' && (
          <>
            <PersonalityFields form={form} onChange={patch} />
            <ErrorBox message={save.error} />
            <div className="wizard-nav">
              <button type="button" className="secondary" disabled={save.busy} onClick={() => goTo('identity')}>
                Back
              </button>
              <button type="button" disabled={save.busy} onClick={() => saveAndContinue('visual')}>
                {save.busy ? 'Saving...' : persona ? 'Save and continue' : 'Create persona and continue'}
              </button>
            </div>
          </>
        )}

        {step === 'visual' && persona && (
          <>
            <p className="small muted" style={{ margin: 0 }}>
              Upload a face reference and a room background. The video pipeline uses the default of each
              type; without them it renders on a plain background.
            </p>
            <PersonaAssetsPanel personaId={persona.id} types={['FACE_REFERENCE', 'ROOM_BACKGROUND']} />
            <div className="form-row">
              <div style={{ flex: 1 }}>
                <CameraStyleField form={form} onChange={patch} />
              </div>
              <div style={{ flex: 1 }}>
                <AvatarIdField form={form} onChange={patch} />
              </div>
            </div>
            <ErrorBox message={save.error} />
            {footer('Save and continue', 'voice', { skip: true })}
          </>
        )}

        {step === 'voice' && persona && (
          <>
            <p className="small muted" style={{ margin: 0 }}>
              Upload a voice sample for reference and, if you have one, the voice id from your voice provider.
            </p>
            <PersonaAssetsPanel personaId={persona.id} types={['VOICE_SAMPLE']} />
            <VoiceIdField form={form} onChange={patch} />
            <ErrorBox message={save.error} />
            {footer('Save and continue', 'accounts', { skip: true })}
          </>
        )}

        {step === 'accounts' && persona && (
          <>
            <AccountsPanel personaId={persona.id} />
            <div className="wizard-nav">
              <button type="button" onClick={() => goTo('memory')}>
                Continue to memory
              </button>
              <button type="button" className="secondary" onClick={() => goTo('memory')}>
                Skip this step
              </button>
            </div>
          </>
        )}

        {step === 'memory' && persona && (
          <>
            <MemoryEnabledField form={form} onChange={patch} />
            <MemoryPanel personaId={persona.id} starters={starters} />
            <ErrorBox message={save.error} />
            {footer('Finish and open the persona', null)}
          </>
        )}
      </div>
    </>
  );
}
