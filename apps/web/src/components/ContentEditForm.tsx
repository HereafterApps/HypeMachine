// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import type { ContentItem } from '../api';
import { joinLines, parseHashtags, splitLines } from '../lib/format';
import { Field } from './Field';

type TextKey = 'title' | 'hook' | 'script' | 'caption' | 'bodyText' | 'cta';

const TEXT_LABELS: Record<TextKey, string> = {
  title: 'Title',
  hook: 'Hook',
  script: 'Script',
  caption: 'Caption',
  bodyText: 'Body',
  cta: 'Call to action',
};

/** Text fields each content type normally carries (others appear only when already set). */
function fieldsFor(item: ContentItem): TextKey[] {
  const defaults: TextKey[] =
    item.contentType === 'SHORT_VIDEO'
      ? ['title', 'hook', 'script', 'caption', 'cta']
      : item.contentType === 'TEXT_POST' || item.contentType === 'THREAD'
        ? ['hook', 'bodyText', 'cta']
        : ['bodyText'];
  const all: TextKey[] = ['title', 'hook', 'script', 'caption', 'bodyText', 'cta'];
  return all.filter((key) => defaults.includes(key) || item[key] != null);
}

/**
 * Inline editor for a draft. Only fields that actually changed are sent, so
 * an untouched empty field never overwrites a value that was never set.
 * Saving re-runs the guardrails on the server.
 */
export function ContentEditForm({
  item,
  busy,
  onSave,
  onCancel,
}: {
  item: ContentItem;
  busy: boolean;
  onSave: (edits: Record<string, unknown>) => void | Promise<void>;
  onCancel: () => void;
}) {
  const keys = fieldsFor(item);
  const [text, setText] = useState<Record<TextKey, string>>({
    title: item.title ?? '',
    hook: item.hook ?? '',
    script: item.script ?? '',
    caption: item.caption ?? '',
    bodyText: item.bodyText ?? '',
    cta: item.cta ?? '',
  });
  const [hashtags, setHashtags] = useState(item.hashtags.join(' '));
  const [citations, setCitations] = useState(joinLines(item.sourceCitations));
  const [instruction, setInstruction] = useState('');

  const save = () => {
    const edits: Record<string, unknown> = {};
    for (const key of keys) {
      if (text[key] !== (item[key] ?? '')) edits[key] = text[key];
    }
    // Compare the raw text so an untouched field is never re-normalized.
    if (hashtags !== item.hashtags.join(' ')) edits.hashtags = parseHashtags(hashtags);
    if (citations !== joinLines(item.sourceCitations)) edits.sourceCitations = splitLines(citations);
    if (instruction.trim()) edits.editInstruction = instruction.trim();
    void onSave(edits);
  };

  const isVideo = item.contentType === 'SHORT_VIDEO';

  return (
    <div className="stack inline-form">
      <div className="card-title">Edit draft</div>
      {keys.map((key) => (
        <Field key={key} label={TEXT_LABELS[key]}>
          {key === 'script' || key === 'bodyText' || key === 'caption' ? (
            <textarea
              rows={key === 'caption' ? 3 : 7}
              value={text[key]}
              onChange={(e) => setText((t) => ({ ...t, [key]: e.target.value }))}
            />
          ) : (
            <input value={text[key]} onChange={(e) => setText((t) => ({ ...t, [key]: e.target.value }))} />
          )}
        </Field>
      ))}
      <Field label="Hashtags" hint="Separate with spaces or commas.">
        <input value={hashtags} onChange={(e) => setHashtags(e.target.value)} />
      </Field>
      <Field
        label="Source citations"
        hint="One per line. Debunk content needs at least one primary source before it can be approved."
      >
        <textarea rows={3} value={citations} onChange={(e) => setCitations(e.target.value)} />
      </Field>
      <Field label="Edit note" hint="Optional. Saved with the approval history to explain what changed.">
        <input value={instruction} onChange={(e) => setInstruction(e.target.value)} />
      </Field>
      {isVideo && (
        <p className="note">
          Changing the script or title makes the rendered video stale, so a new render is queued automatically.
        </p>
      )}
      <div className="row">
        <button type="button" disabled={busy} onClick={save}>
          {busy ? 'Saving...' : 'Save and re-run guardrails'}
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}
