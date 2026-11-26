// Copyright (c) 2026 Raahil Kulshreshtha

import type { Persona } from '../api';
import { CAMERA_STYLES, PERSONA_TYPES } from '../lib/enums';
import { Check, EnumSelect, Field } from './Field';

/** Every persona field the API stores, as form state (strings stay strings while typing). */
export interface PersonaForm {
  name: string;
  personaType: string;
  description: string;
  disclosureText: string;
  defaultLanguage: string;
  tone: string;
  backstory: string;
  worldview: string;
  speakingStyle: string;
  humorStyle: string;
  cameraStyle: string;
  avatarId: string;
  voiceId: string;
  memoryEnabled: boolean;
}

export const EMPTY_PERSONA_FORM: PersonaForm = {
  name: '',
  personaType: 'VIRTUAL_INFLUENCER',
  description: '',
  disclosureText: 'Virtual AI-driven character.',
  defaultLanguage: 'en',
  tone: '',
  backstory: '',
  worldview: '',
  speakingStyle: '',
  humorStyle: '',
  cameraStyle: '',
  avatarId: '',
  voiceId: '',
  memoryEnabled: true,
};

export function personaToForm(persona: Persona): PersonaForm {
  return {
    name: persona.name,
    personaType: persona.personaType,
    description: persona.description,
    disclosureText: persona.disclosureText,
    defaultLanguage: persona.defaultLanguage,
    tone: persona.tone,
    backstory: persona.backstory,
    worldview: persona.worldview,
    speakingStyle: persona.speakingStyle,
    humorStyle: persona.humorStyle,
    cameraStyle: persona.cameraStyle ?? '',
    avatarId: persona.avatarId ?? '',
    voiceId: persona.voiceId ?? '',
    memoryEnabled: persona.memoryEnabled,
  };
}

/** Request body for POST / PATCH /personas. Empty optional ids are sent as null to clear them. */
export function personaPayload(form: PersonaForm) {
  return {
    name: form.name.trim(),
    personaType: form.personaType,
    description: form.description,
    disclosureText: form.disclosureText.trim(),
    defaultLanguage: form.defaultLanguage.trim() || 'en',
    tone: form.tone,
    backstory: form.backstory,
    worldview: form.worldview,
    speakingStyle: form.speakingStyle,
    humorStyle: form.humorStyle,
    cameraStyle: form.cameraStyle || null,
    avatarId: form.avatarId.trim() || null,
    voiceId: form.voiceId.trim() || null,
    memoryEnabled: form.memoryEnabled,
  };
}

/** Returns what is still missing before the persona can be saved, or null. */
export function personaFormProblem(form: PersonaForm): string | null {
  if (!form.name.trim()) return 'Give the persona a name.';
  if (!form.disclosureText.trim()) return 'Disclosure text is mandatory: every persona is openly labeled as AI.';
  return null;
}

type FieldsProps = {
  form: PersonaForm;
  onChange: (patch: Partial<PersonaForm>) => void;
};

export function IdentityFields({ form, onChange }: FieldsProps) {
  return (
    <>
      <div className="form-row">
        <Field label="Name" required style={{ flex: 2 }}>
          <input value={form.name} onChange={(e) => onChange({ name: e.target.value })} placeholder="Professor Steve" />
        </Field>
        <Field label="Type" style={{ flex: 1 }}>
          <EnumSelect value={form.personaType} options={PERSONA_TYPES} onChange={(personaType) => onChange({ personaType })} />
        </Field>
      </div>
      <Field label="Short description" hint="One or two sentences: who this character is and what they talk about.">
        <textarea rows={2} value={form.description} onChange={(e) => onChange({ description: e.target.value })} />
      </Field>
      <Field
        label="Disclosure text"
        required
        hint="Mandatory. Every persona is openly AI: this text goes in the bio, is burned into every video, and ships with every manual export. A persona never claims to be a real human."
      >
        <input value={form.disclosureText} onChange={(e) => onChange({ disclosureText: e.target.value })} />
      </Field>
      <div className="form-row">
        <Field label="Tone" style={{ flex: 2 }}>
          <input value={form.tone} onChange={(e) => onChange({ tone: e.target.value })} placeholder="warm, blunt, amused" />
        </Field>
        <Field label="Language" hint="Language code, for example en." style={{ flex: 1 }}>
          <input value={form.defaultLanguage} onChange={(e) => onChange({ defaultLanguage: e.target.value })} />
        </Field>
      </div>
    </>
  );
}

export function PersonalityFields({ form, onChange }: FieldsProps) {
  return (
    <>
      <Field label="Backstory" hint="Where the character comes from. Used as context for every generation.">
        <textarea rows={4} value={form.backstory} onChange={(e) => onChange({ backstory: e.target.value })} />
      </Field>
      <Field label="Worldview" hint="What the character believes and keeps coming back to.">
        <textarea rows={3} value={form.worldview} onChange={(e) => onChange({ worldview: e.target.value })} />
      </Field>
      <div className="form-row">
        <Field label="Speaking style" style={{ flex: 1 }}>
          <input
            value={form.speakingStyle}
            onChange={(e) => onChange({ speakingStyle: e.target.value })}
            placeholder="short sentences, dry asides"
          />
        </Field>
        <Field label="Humor style" style={{ flex: 1 }}>
          <input
            value={form.humorStyle}
            onChange={(e) => onChange({ humorStyle: e.target.value })}
            placeholder="dry, self-deprecating"
          />
        </Field>
      </div>
    </>
  );
}

/** Video pipeline defaults: framing and the provider ids used for avatar and voice. */
export function CameraStyleField({ form, onChange }: FieldsProps) {
  return (
    <Field label="Camera style" hint="Default framing for this persona's videos.">
      <EnumSelect
        value={form.cameraStyle}
        options={CAMERA_STYLES}
        emptyLabel="Not set"
        onChange={(cameraStyle) => onChange({ cameraStyle })}
      />
    </Field>
  );
}

export function AvatarIdField({ form, onChange }: FieldsProps) {
  return (
    <Field
      label="Avatar provider id"
      hint="Optional. The avatar id from your avatar video provider. Leave empty to render from the face reference image."
    >
      <input value={form.avatarId} onChange={(e) => onChange({ avatarId: e.target.value })} />
    </Field>
  );
}

export function VoiceIdField({ form, onChange }: FieldsProps) {
  return (
    <Field
      label="Provider voice id"
      hint="Optional. The voice id from your voice provider. Leave empty to use the provider's default voice."
    >
      <input value={form.voiceId} onChange={(e) => onChange({ voiceId: e.target.value })} />
    </Field>
  );
}

export function MemoryEnabledField({ form, onChange }: FieldsProps) {
  return (
    <Check checked={form.memoryEnabled} onChange={(memoryEnabled) => onChange({ memoryEnabled })}>
      Memory enabled for this persona (lore, campaign learnings and rejected hooks carry across campaigns)
    </Check>
  );
}
