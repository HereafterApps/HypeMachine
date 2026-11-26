// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import { api, type PersonaMemory } from '../api';
import { MEMORY_TYPES } from '../lib/enums';
import { formatDate, label } from '../lib/format';
import { ConfirmButton } from './ConfirmButton';
import { EnumSelect, Field } from './Field';
import { EmptyState, ErrorBox, Loading, useAction, useLoad } from './util';

export interface StarterMemory {
  type: string;
  title: string;
  content: string;
  importance: number;
}

function MemoryRow({
  memory,
  personaId,
  onChanged,
}: {
  memory: PersonaMemory;
  personaId: string;
  onChanged: () => void;
}) {
  const action = useAction();
  return (
    <div className="memory-row">
      <div className="row">
        <strong className="grow">{memory.title}</strong>
        <span className="muted small" title="How strongly this memory is weighted when generating">
          Importance {Math.round(memory.importance * 100)}%
        </span>
        <ConfirmButton
          label="Delete"
          confirmLabel="Yes, delete"
          message="Delete this memory? It cannot be restored."
          disabled={action.busy}
          onConfirm={async () => {
            const result = await action.run(() =>
              api.del<{ deleted: boolean }>(`/personas/${personaId}/memory/${memory.id}`),
            );
            if (result.ok) onChanged();
          }}
        />
      </div>
      <div className="small">{memory.content}</div>
      <div className="muted small">
        Updated {formatDate(memory.updatedAt)}
        {memory.source ? ` - source: ${memory.source}` : ''}
      </div>
      <ErrorBox message={action.error} />
    </div>
  );
}

/**
 * Persona memory: search, add, delete, grouped by type. `starters` are
 * template memories offered for one-click adding in the persona wizard.
 */
export function MemoryPanel({ personaId, starters = [] }: { personaId: string; starters?: StarterMemory[] }) {
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const { data, error, loading, refresh } = useLoad(
    () =>
      api.get<PersonaMemory[]>(
        `/personas/${personaId}/memory${query ? `?q=${encodeURIComponent(query)}` : ''}`,
      ),
    [personaId, query],
  );
  const add = useAction();
  const [draft, setDraft] = useState({ type: 'BACKSTORY', title: '', content: '', importance: 0.5 });
  const [addedStarters, setAddedStarters] = useState<string[]>([]);

  const create = (memory: StarterMemory, source?: string) =>
    api.post<PersonaMemory>(`/personas/${personaId}/memory`, {
      type: memory.type,
      title: memory.title.trim(),
      content: memory.content.trim(),
      importance: memory.importance,
      ...(source ? { source } : {}),
    });

  const addDraft = async () => {
    const result = await add.run(() => create(draft, 'operator'), 'Memory added.');
    if (result.ok) {
      setDraft((d) => ({ ...d, title: '', content: '' }));
      refresh();
    }
  };

  const pendingStarters = starters.filter((starter) => !addedStarters.includes(starter.title));
  const addStarters = async (list: StarterMemory[]) => {
    await add.run(async () => {
      for (const starter of list) {
        await create(starter, 'template');
        // Track each one as it lands so a failure midway never re-adds the earlier ones.
        setAddedStarters((done) => [...done, starter.title]);
      }
    }, `Added ${list.length} starter memor${list.length === 1 ? 'y' : 'ies'}.`);
    // Reload even after a failure: some of the list may have been added.
    refresh();
  };

  // The API ranks by relevance but returns non-matching memories too, so a
  // search is narrowed here to memories that actually mention a search word.
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (memory: PersonaMemory) => {
    const haystack = `${memory.title} ${memory.content} ${memory.type}`.toLowerCase();
    return words.some((word) => haystack.includes(word));
  };
  const shown = (data ?? []).filter((memory) => words.length === 0 || matches(memory));
  const types = [...MEMORY_TYPES, ...new Set(shown.map((m) => m.type).filter((t) => !(MEMORY_TYPES as readonly string[]).includes(t)))];

  return (
    <div className="stack">
      {pendingStarters.length > 0 && (
        <div className="card">
          <div className="row-between">
            <div className="card-title">Starter memories from the template</div>
            <button type="button" disabled={add.busy} onClick={() => addStarters(pendingStarters)}>
              Add all {pendingStarters.length}
            </button>
          </div>
          {pendingStarters.map((starter) => (
            <div key={starter.title} className="memory-row">
              <div className="row">
                <span className="badge">{label(starter.type)}</span>
                <strong className="grow">{starter.title}</strong>
                <button type="button" className="secondary" disabled={add.busy} onClick={() => addStarters([starter])}>
                  Add
                </button>
              </div>
              <div className="small">{starter.content}</div>
            </div>
          ))}
        </div>
      )}

      <div className="card stack">
        <div className="card-title">Add a memory</div>
        <div className="form-row">
          <Field label="Type" style={{ flex: 1 }}>
            <EnumSelect value={draft.type} options={MEMORY_TYPES} onChange={(type) => setDraft((d) => ({ ...d, type }))} />
          </Field>
          <Field label="Title" required style={{ flex: 2 }}>
            <input
              value={draft.title}
              onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
              placeholder="Signature line"
            />
          </Field>
          <Field label={`Importance: ${Math.round(draft.importance * 100)}%`} style={{ flex: 1 }}>
            <input
              type="range"
              min={0}
              max={1}
              step={0.1}
              value={draft.importance}
              onChange={(e) => setDraft((d) => ({ ...d, importance: Number(e.target.value) }))}
            />
          </Field>
        </div>
        <Field label="Content" required hint="What the persona should remember, in a sentence or two.">
          <textarea rows={2} value={draft.content} onChange={(e) => setDraft((d) => ({ ...d, content: e.target.value }))} />
        </Field>
        <ErrorBox message={add.error} />
        {add.ok && <div className="okbox">{add.ok}</div>}
        <div>
          <button type="button" disabled={add.busy || !draft.title.trim() || !draft.content.trim()} onClick={addDraft}>
            {add.busy ? 'Adding...' : 'Add memory'}
          </button>
        </div>
      </div>

      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(input.trim());
        }}
      >
        <input
          className="grow"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Search memories"
          aria-label="Search memories"
        />
        <button type="submit" className="secondary">
          Search
        </button>
        {query && (
          <button
            type="button"
            className="link-button"
            onClick={() => {
              setInput('');
              setQuery('');
            }}
          >
            Clear search
          </button>
        )}
      </form>

      <ErrorBox message={error} />
      {loading && !data && <Loading />}
      {data && shown.length === 0 && (
        <EmptyState title={query ? `No memory mentions "${query}"` : 'No memories yet'}>
          {query
            ? 'Try another word, or clear the search to see everything.'
            : 'Add a first memory above: a signature line, a piece of backstory, or a behavior to avoid. Rejected hooks and campaign learnings are added here automatically.'}
        </EmptyState>
      )}
      {data && shown.length > 0 && (
        <p className="muted small" style={{ margin: 0 }}>
          {query
            ? `${shown.length} match(es), most relevant first within each type.`
            : `Showing the ${shown.length} most relevant memories (the API returns at most 50).`}
        </p>
      )}
      {types.map((type) => {
        const group = shown.filter((memory) => memory.type === type);
        if (group.length === 0) return null;
        return (
          <div className="card" key={type}>
            <div className="card-title">
              {label(type)} <span className="muted">({group.length})</span>
            </div>
            {group.map((memory) => (
              <MemoryRow key={memory.id} memory={memory} personaId={personaId} onChanged={refresh} />
            ))}
          </div>
        );
      })}
    </div>
  );
}
