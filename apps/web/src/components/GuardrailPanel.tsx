// Copyright (c) 2026 Raahil Kulshreshtha

import { useState } from 'react';
import type { GuardrailResult } from '../api';

export function GuardrailBadge({ result }: { result: GuardrailResult | null }) {
  if (!result) return <span className="badge">No guardrail result</span>;
  return result.passed ? (
    <span className="badge low">Guardrails passed</span>
  ) : (
    <span className="badge high">Guardrails blocked</span>
  );
}

/**
 * Blockers, warnings, required edits and the full checklist for one item.
 * `collapsible` hides the checklist behind a toggle (list screens).
 */
export function GuardrailPanel({
  result,
  collapsible = false,
}: {
  result: GuardrailResult | null;
  collapsible?: boolean;
}) {
  const [open, setOpen] = useState(!collapsible);

  if (!result) {
    return (
      <div className="warnbox">
        This item has no guardrail result, so it cannot be approved. Regenerate it to run the checks.
      </div>
    );
  }

  return (
    <div className="guardrails">
      {result.blockers.length > 0 && (
        <div className="errbox">
          <div className="box-title">Blockers (must be edited away before approval)</div>
          <ul className="plain-list">
            {result.blockers.map((blocker, i) => (
              <li key={i}>{blocker}</li>
            ))}
          </ul>
        </div>
      )}
      {result.warnings.length > 0 && (
        <div className="warnbox">
          <div className="box-title">Warnings</div>
          <ul className="plain-list">
            {result.warnings.map((warning, i) => (
              <li key={i}>{warning}</li>
            ))}
          </ul>
        </div>
      )}
      {result.requiredEdits.length > 0 && (
        <div className="warnbox">
          <div className="box-title">Required edits</div>
          <ul className="plain-list">
            {result.requiredEdits.map((edit, i) => (
              <li key={i}>{edit}</li>
            ))}
          </ul>
        </div>
      )}
      {collapsible && result.checklist.length > 0 && (
        <button type="button" className="link-button small" onClick={() => setOpen((v) => !v)}>
          {open ? 'Hide' : 'Show'} guardrail checklist ({result.checklist.filter((c) => c.passed).length} of{' '}
          {result.checklist.length} passed)
        </button>
      )}
      {open &&
        (result.checklist.length > 0 ? (
          <ul className="checklist">
            {result.checklist.map((check, i) => (
              <li key={i} className={check.passed ? 'ok' : 'bad'}>
                <span className="check-mark" aria-hidden="true" />
                <span>
                  <span className="sr-only">{check.passed ? 'Passed: ' : 'Failed: '}</span>
                  {check.label}
                  {check.detail ? <span className="muted"> - {check.detail}</span> : null}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted small">The guardrail run returned no checklist items.</p>
        ))}
    </div>
  );
}
