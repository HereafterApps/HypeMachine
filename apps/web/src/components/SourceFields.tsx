// Copyright (c) 2026 Raahil Kulshreshtha

import { SOURCE_TYPES } from '../lib/enums';
import { EnumSelect, Field } from './Field';
import { UploadButton } from './UploadButton';

/** A piece of campaign source material while it is being edited. */
export interface SourceDraft {
  /** Stable React key for unsaved rows. */
  key: string;
  type: string;
  title: string;
  content: string;
  url: string;
  /** Stored URL of an uploaded file, once uploaded. */
  fileUrl: string;
  fileName: string;
}

let draftCounter = 0;

export function newSourceDraft(overrides: Partial<SourceDraft> = {}): SourceDraft {
  draftCounter += 1;
  return {
    key: `source-${draftCounter}`,
    type: 'USER_NOTE',
    title: '',
    content: '',
    url: '',
    fileUrl: '',
    fileName: '',
    ...overrides,
  };
}

export function sourceProblem(draft: SourceDraft): string | null {
  if (!draft.title.trim()) return 'Give the source a title.';
  if (!draft.content.trim() && !draft.url.trim() && !draft.fileUrl) {
    return 'Add notes, a URL, or a file: a source needs at least one of them.';
  }
  return null;
}

/** Request body for POST /campaigns/:id/sources. */
export function sourcePayload(draft: SourceDraft): Record<string, unknown> {
  return {
    type: draft.type,
    title: draft.title.trim(),
    ...(draft.content.trim() ? { content: draft.content.trim() } : {}),
    ...(draft.url.trim() ? { url: draft.url.trim() } : {}),
    ...(draft.fileUrl ? { fileUrl: draft.fileUrl } : {}),
  };
}

const TYPE_HINTS: Record<string, string> = {
  PRODUCT_DOC: 'Product documentation: what it does and how it works.',
  BRAND_GUIDELINES: 'Voice, wording and visual rules of the brand.',
  WEBSITE_COPY: 'Text from the website or landing page.',
  APP_SCREENSHOT: 'Screenshot of the product. Uploaded images are also used as b-roll in videos.',
  APP_VIDEO: 'Demo or screen recording. Uploaded clips are also used as b-roll in videos.',
  USER_NOTE: 'Your own notes for the generator.',
  COMPETITOR: 'Notes about competitors.',
  CLAIM_BANK: 'Approved claims and proof points.',
  FAQ: 'Questions people ask, with the answers.',
  CUSTOM: 'Anything else worth knowing.',
};

/** Source form: typed by source type, with notes, a URL and an optional uploaded file. */
export function SourceFields({
  draft,
  onChange,
}: {
  draft: SourceDraft;
  onChange: (patch: Partial<SourceDraft>) => void;
}) {
  const media = draft.type === 'APP_SCREENSHOT' ? 'image/*' : draft.type === 'APP_VIDEO' ? 'video/*' : undefined;
  return (
    <div className="stack">
      <div className="form-row">
        <Field label="Source type" hint={TYPE_HINTS[draft.type]} style={{ flex: 1 }}>
          <EnumSelect value={draft.type} options={SOURCE_TYPES} onChange={(type) => onChange({ type })} />
        </Field>
        <Field label="Title" required style={{ flex: 2 }}>
          <input value={draft.title} onChange={(e) => onChange({ title: e.target.value })} placeholder="Launch notes" />
        </Field>
      </div>
      <Field label="Notes" hint="Pasted text is what the generator reads.">
        <textarea rows={3} value={draft.content} onChange={(e) => onChange({ content: e.target.value })} />
      </Field>
      <Field label="URL" hint="Optional link to the source. Without notes, the link itself is passed to the generator.">
        <input value={draft.url} onChange={(e) => onChange({ url: e.target.value })} placeholder="https://" />
      </Field>
      <div className="row">
        <UploadButton
          folder="campaign-assets"
          accept={media}
          label={draft.fileUrl ? 'Replace file' : 'Upload a file'}
          onUploaded={(result, file) => {
            onChange({
              fileUrl: result.url,
              fileName: file.name,
              // A file alone still needs a title; default it to the file name.
              ...(draft.title.trim() ? {} : { title: file.name }),
            });
          }}
        />
        {draft.fileUrl ? (
          <>
            <span className="small">Attached: {draft.fileName || 'uploaded file'}</span>
            <button type="button" className="link-button" onClick={() => onChange({ fileUrl: '', fileName: '' })}>
              Remove file
            </button>
          </>
        ) : (
          <span className="note">Optional: PDFs, screenshots, demo videos. Files are stored for previews and video b-roll.</span>
        )}
      </div>
    </div>
  );
}
